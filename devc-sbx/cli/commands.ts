// The commands: up, down, rm, status, audit, reload, exec, init. Every host effect goes through
// `Deps`, so tests drive them with a fake runner and a temp home.

import { fromFileUrl } from '@std/path';
import {
  buildUpArgs,
  type ContainerInfo,
  dockerExecArgv,
  loginShellArgv,
  parseUpOutcome,
} from '@devc-tools/core/container.ts';
import type { DevcontainerRunner } from '@devc-tools/core/devcontainer.ts';
// devc's own runner: re-execs this program with the hidden `__devcontainer` subcommand, which
// runs the embedded devcontainer CLI (devc-core's Node runner needs a `node` binary).
import { selfExecDevcontainerRunner } from '../../devc/devcontainer_selfexec.ts';
import { resolveRemoteEnv } from '@devc-tools/core/default_config.ts';
import { mountSpecProblems } from '@devc-tools/core/mount_check.ts';
import { isNotFound } from '@devc-tools/core/errors.ts';
import {
  HOST_TARGET,
  initConfig,
  loadConfig,
  type SandboxConfig,
  unsafeWarning,
  type WorkspaceMode,
  writeNewFile,
} from './config.ts';
import { LABEL_SOURCE, proxySourceHash } from './proxy_image.ts';
import { EXIT, SandboxError, usageError } from './errors.ts';
import {
  cacheRoot,
  configDir,
  DEFAULT_PROFILE,
  type StatePaths,
  statePaths,
  userDevcontainerCandidates,
  userDevcontainerPathForProfile,
} from './paths.ts';
import {
  assertBindSourcesExist,
  guardMergedConfiguration,
  guardUserLayer,
  loadUserDevcontainer,
  ownedTargetsFor,
  type Risk,
  riskWarning,
  STARTER_USER_DEVCONTAINER,
} from './user_devcontainer.ts';
import type { ConfigObject } from '@devc-tools/core/merge.ts';
import {
  assertValidPolicy,
  generatePlaceholder,
  PLACEHOLDER_RE,
  type Policy,
  policySummary,
  policyText,
  resolvePolicy,
} from './policy.ts';
import {
  containerLabels,
  LABEL_ID,
  LABEL_ROLE,
  labelArgs,
  PROXY_ALIAS,
  PROXY_CACHE_VOLUME,
  PROXY_IMAGE,
  PROXY_POLICY_PATH,
  PROXY_PORT,
  PROXY_SECRETS_DIR,
  PROXY_STATE_DIR,
  resourceNames,
  sandboxId,
  workspaceVolumeName,
} from './resources.ts';
import {
  assertFolderAllowed,
  createHooksDirs,
  type FolderPlan,
  layoutLine,
  planFolder,
} from './folder.ts';
import {
  auditReport,
  type AuditSnapshot,
  compareSnapshots,
  readSnapshot,
  takeSnapshot,
  writeSnapshot,
} from './audit.ts';
import {
  agentNoteText,
  bindWorkspace,
  buildDevcontainerConfig,
  dockerfileText,
  gitconfigText,
  volumeWorkspace,
  type WorkspaceSpec,
} from './sandbox_config.ts';
import {
  type ContainerRow,
  Docker,
  ghToken,
  hostGitIdentity,
} from './docker.ts';
import { realRunner, type Runner } from './runner.ts';
import {
  enableRelativeWorktreesAtUp,
  type RelativeWorktreesOutcome,
} from './relative_worktrees.ts';

export const VERSION = '0.1.0';

export interface Deps {
  runner: Runner;
  devcontainer: DevcontainerRunner;
  home: string;
  out(line: string): void;
  err(line: string): void;
  /** `Deno.build.os`. */
  platform: string;
  uid: number | null;
  gid: number | null;
  /** The proxy's source dir (its Dockerfile), built when the image is missing. */
  proxySource: string;
  now(): Date;
  /** Whether stdin and stdout are a terminal (exec's `-t`, rm's confirmation). */
  isTty: boolean;
  /** Prints `question` and reads one line from the terminal; null at end of input. */
  ask(question: string): Promise<string | null>;
}

export function defaultDeps(): Deps {
  const home = Deno.env.get('HOME');
  if (!home) throw new SandboxError('HOME is not set');
  return {
    runner: realRunner,
    devcontainer: selfExecDevcontainerRunner,
    home,
    out: (l) => console.log(l),
    err: (l) => console.error(l),
    platform: Deno.build.os,
    uid: Deno.uid(),
    gid: Deno.gid(),
    proxySource: fromFileUrl(new URL('../proxy', import.meta.url)),
    now: () => new Date(),
    isTty: Deno.stdin.isTerminal() && Deno.stdout.isTerminal(),
    ask: (q) => Promise.resolve(prompt(q.trimEnd())),
  };
}

/** The folder's real path (cwd by default); it must be a directory. */
export async function resolveFolder(arg: string | undefined): Promise<string> {
  const path = arg ?? Deno.cwd();
  let real: string;
  try {
    real = await Deno.realPath(path);
  } catch {
    throw usageError(`no such folder: ${path}`);
  }
  if (!(await Deno.stat(real)).isDirectory) {
    throw usageError(`not a folder: ${path}`);
  }
  return real;
}

/** Writes `text` to `path` in place (same inode, so a running bind mount sees it) with `mode`. */
async function writeInPlace(path: string, text: string, mode: number) {
  await Deno.writeTextFile(path, text, { mode });
  await Deno.chmod(path, mode);
}

async function readPolicy(path: string): Promise<Policy | null> {
  try {
    return JSON.parse(await Deno.readTextFile(path)) as Policy;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw new SandboxError(
      `${path} is not readable JSON; run "devc-sbx up" again`,
    );
  }
}

async function writeCredential(
  paths: StatePaths,
  token: string,
): Promise<void> {
  await Deno.mkdir(paths.secretsDir, { recursive: true, mode: 0o700 });
  await Deno.chmod(paths.secretsDir, 0o700);
  await writeInPlace(paths.token, token + '\n', 0o600);
}

function byRole(rows: ContainerRow[], role: string): ContainerRow | undefined {
  return rows.find((r) => r.role === role);
}

/** Prints audit findings so they are hard to miss. */
function shout(deps: Deps, title: string, lines: string[]): void {
  deps.err('');
  deps.err(`!! ${title}`);
  for (const l of lines) deps.err(`!!   ${l}`);
  deps.err('');
}

/**
 * At `up`: a stored snapshot with findings is reported and kept (so they keep being reported
 * until accepted); otherwise a fresh snapshot is written. `prepare` runs between the comparison
 * and the fresh snapshot, and returns the git dirs whose config devc-sbx itself changed; in a
 * kept snapshot, each of those whose config had not changed since is updated to the new config,
 * so devc-sbx's own change is never a finding.
 */
async function auditAtUp(
  deps: Deps,
  folder: string,
  paths: StatePaths,
  prepare: () => Promise<string[]>,
) {
  const existing = await readSnapshot(paths.audit);
  const before = existing !== null && existing.folder === folder
    ? await takeSnapshot(folder, deps.now())
    : null;
  const changed = await prepare();
  if (existing !== null && before !== null) {
    const findings = compareSnapshots(existing, before);
    if (findings.length > 0) {
      if (changed.length > 0) {
        await absorbOwnChanges(existing, before, folder, changed, deps.now());
        await writeSnapshot(paths.audit, existing);
      }
      shout(
        deps,
        'git metadata changed since the last snapshot (not accepted yet):',
        [
          ...auditReport(findings, existing),
          'The snapshot is kept. Check these, then run "devc-sbx audit --accept".',
        ],
      );
      return;
    }
  }
  await writeSnapshot(paths.audit, await takeSnapshot(folder, deps.now()));
}

/**
 * In `kept`, the config hash of each `changed` git dir whose hash `before` matched it becomes the
 * folder's current one.
 */
async function absorbOwnChanges(
  kept: AuditSnapshot,
  before: AuditSnapshot,
  folder: string,
  changed: string[],
  now: Date,
) {
  const after = await takeSnapshot(folder, now);
  const at = (s: AuditSnapshot, path: string) =>
    s.entries.find((e) => e.path === path);
  for (const g of changed) {
    const k = at(kept, g);
    const b = at(before, g);
    const a = at(after, g);
    if (k && b && a && k.config === b.config) k.config = a.config;
  }
}

/**
 * At a volume-mode `up`: a snapshot left by an earlier bind-mode `up` is removed when the folder
 * still matches it, and kept (reported, so `down` and `audit` keep reporting it until accepted)
 * when it does not.
 */
async function leftoverSnapshotAtUp(
  deps: Deps,
  folder: string,
  paths: StatePaths,
) {
  const existing = await readSnapshot(paths.audit);
  if (existing === null) return;
  let findings: string[] = [];
  if (existing.folder === folder) {
    try {
      findings = compareSnapshots(
        existing,
        await takeSnapshot(folder, deps.now()),
      );
    } catch (err) {
      findings = [
        `the folder could not be read (${
          err instanceof Error ? err.message : err
        })`,
      ];
    }
  }
  if (findings.length === 0) {
    await Deno.remove(paths.audit);
    return;
  }
  shout(
    deps,
    'git metadata changed since the last bind-mode snapshot (not accepted yet):',
    [
      ...auditReport(findings, existing),
      'The snapshot is kept. Check these, then run "devc-sbx audit --accept".',
    ],
  );
}

/** `--user` for the proxy on a Linux engine, where it must read the 0600 credential file. */
async function proxyUser(deps: Deps, docker: Docker): Promise<string | null> {
  if (deps.platform !== 'linux' || deps.uid === null || deps.gid === null) {
    return null;
  }
  if (await docker.isDesktop()) return null;
  return `${deps.uid}:${deps.gid}`;
}

/** The `unsafe` and risky-settings warnings, to stderr, once per run. */
function printWarnings(
  deps: Deps,
  config: SandboxConfig | null,
  risks: readonly Risk[],
): void {
  const unsafe = config === null ? null : unsafeWarning(config.unsafe);
  if (unsafe !== null) deps.err(unsafe);
  const risky = riskWarning(risks);
  if (risky !== null) deps.err(risky);
}

/** The risky settings recorded at the last `up`, or null when there is no record. */
async function savedRisks(paths: StatePaths): Promise<Risk[] | null> {
  try {
    const raw = JSON.parse(await Deno.readTextFile(paths.warnings));
    return Array.isArray(raw) ? raw as Risk[] : null;
  } catch {
    return null;
  }
}

/** What the last `up` mounted as the workspace (`StatePaths.workspace`). */
export interface WorkspaceState {
  mode: WorkspaceMode;
  /** The workspace's path in the sandbox. */
  target: string;
  /** Volume mode's workspace volume. */
  volume?: string;
}

async function readWorkspaceState(
  paths: StatePaths,
): Promise<WorkspaceState | null> {
  try {
    const raw = JSON.parse(await Deno.readTextFile(paths.workspace));
    return raw?.mode === 'bind' || raw?.mode === 'volume'
      ? raw as WorkspaceState
      : null;
  } catch {
    return null;
  }
}

/**
 * The sandbox's workspace mode: what its last `up` mounted, or (never up, or up before this was
 * recorded) what the config says; bind when neither is known.
 */
async function workspaceModeOf(
  deps: Deps,
  paths: StatePaths,
): Promise<WorkspaceMode> {
  const saved = await readWorkspaceState(paths);
  if (saved !== null) return saved.mode;
  try {
    return (await loadConfig(deps.home, DEFAULT_PROFILE)).config.workspace.mode;
  } catch {
    return 'bind';
  }
}

/** The `workspace:` line for volume mode. */
function volumeLine(volume: string, target: string): string {
  return `volume ${volume} at ${target} (nothing written to this machine)`;
}

/** The user devcontainer file and its layer (`{}` when there is none). */
async function userDevcontainer(
  home: string,
  profile: string,
): Promise<{ path: string | null; layer: ConfigObject }> {
  const path = await userDevcontainerPathForProfile(profile, home);
  return {
    path,
    layer: path === null ? {} : await loadUserDevcontainer(path),
  };
}

export interface UpOptions {
  maxRepos?: number;
}

/** Plans `folder` under the config's `workspace.target` (`"host"`: no target). */
async function planWithConfig(
  deps: Deps,
  folder: string,
  config: SandboxConfig,
  maxRepos?: number,
): Promise<FolderPlan> {
  return await planFolder(folder, {
    home: deps.home,
    maxRepos,
    target: config.workspace.target === HOST_TARGET
      ? undefined
      : config.workspace.target,
  });
}

export async function up(
  deps: Deps,
  folderArg: string | undefined,
  opts: UpOptions = {},
): Promise<number> {
  const folder = await resolveFolder(folderArg);
  assertFolderAllowed(folder, deps.home);
  const profile = DEFAULT_PROFILE;
  const { config } = await loadConfig(deps.home, profile);
  const userFile = await userDevcontainer(deps.home, profile);

  const id = await sandboxId(folder);
  const volumeMode = config.workspace.mode === 'volume';
  // Volume mode never walks, mounts or reads the folder: it only names the sandbox.
  const plan = volumeMode
    ? null
    : await planWithConfig(deps, folder, config, opts.maxRepos);
  const workspace: WorkspaceSpec = plan === null
    ? volumeWorkspace(
      folder,
      workspaceVolumeName(id),
      config.workspace.target,
    )
    : bindWorkspace(plan);

  // The user file's guards and missing bind sources, before Docker is touched.
  const guardCtx = {
    home: deps.home,
    folder,
    containerFolder: workspace.workspaceFolder,
    unsafe: config.unsafe,
    ...ownedTargetsFor(plan, volumeMode ? config.workspace.target : null),
  };
  let risks: Risk[] = [];
  if (userFile.path !== null) {
    const guarded = await guardUserLayer(
      userFile.layer,
      userFile.path,
      guardCtx,
    );
    await assertBindSourcesExist(userFile.path, guarded.binds);
    risks = guarded.risks;
  }

  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const token = await ghToken(deps.runner);

  const names = resourceNames(id);
  const paths = statePaths(deps.home, id);
  const proxyLabels = containerLabels(id, 'proxy', folder, profile);
  const sandboxLabels = containerLabels(id, 'sandbox', folder, profile);
  if (/[,"]/.test(paths.dir)) {
    throw usageError(
      `${paths.dir} holds a comma or quote and cannot be mounted`,
    );
  }

  const existing = await docker.containers(id);
  const proxyRow = byRole(existing, 'proxy');
  const sandboxRow = byRole(existing, 'sandbox');
  if (proxyRow?.state === 'running' && sandboxRow?.state === 'running') {
    deps.out(`devc-sbx: ${folder} is already up (${names.sandbox}).`);
    deps.out(
      'Run "devc-sbx down" first to pick up folder or config changes,',
    );
    deps.out('or "devc-sbx reload" for repo rule changes only.');
    printWarnings(deps, config, (await savedRisks(paths)) ?? risks);
    return EXIT.ok;
  }
  await docker.removeContainers(existing.map((r) => r.id));

  // The sandbox's devcontainer config, checked by the devcontainer CLI's own merged view (which
  // adds what Features and the image declare) before anything is started.
  await Deno.mkdir(paths.devcontainerDir, { recursive: true });
  const placeholder = generatePlaceholder();
  await writeInPlace(
    `${paths.devcontainerDir}/Dockerfile`,
    dockerfileText(
      config.image,
      volumeMode ? workspace.workspaceFolder : null,
    ),
    0o644,
  );
  const merged = buildDevcontainerConfig({
    config,
    workspace,
    placeholder,
    network: names.network,
    containerName: names.sandbox,
    labels: {
      'devc-sbx.folder': sandboxLabels['devc-sbx.folder'],
      'devc-sbx.profile': profile,
    },
    caCertPath: paths.caCert,
    gitconfigPath: paths.gitconfig,
    agentNotePath: paths.agentNote,
    userLayer: userFile.layer,
  });
  const problems = mountSpecProblems(merged, folder);
  if (problems.length > 0) {
    throw new SandboxError(
      [
        'the sandbox config has invalid mounts:',
        ...problems.map((p) => `  ${p.entry}: ${p.reason}`),
      ].join('\n'),
    );
  }
  await writeInPlace(
    paths.devcontainerJson,
    JSON.stringify(merged, null, 2) + '\n',
    0o644,
  );
  const read = await deps.devcontainer.run([
    'read-configuration',
    '--workspace-folder',
    folder,
    '--config',
    paths.devcontainerJson,
    '--include-merged-configuration',
    '--include-features-configuration',
    '--id-label',
    `${LABEL_ID}=${id}`,
    '--id-label',
    `${LABEL_ROLE}=sandbox`,
  ]);
  if (read.code !== 0) {
    throw new SandboxError(
      `reading the sandbox's merged configuration failed (exit code ${read.code}); not starting it`,
    );
  }
  risks = [
    ...risks,
    ...await guardMergedConfiguration(
      read.stdout,
      merged,
      config.image,
      guardCtx,
    ),
  ];
  await writeInPlace(paths.warnings, JSON.stringify(risks) + '\n', 0o644);

  await ensureProxyImage(deps, docker);

  // Host state. The sandbox mounts none of policy.json or secrets/.
  const policy = resolvePolicy(config, placeholder);
  assertValidPolicy(policy);
  await writeInPlace(paths.policy, policyText(policy), 0o644);
  await writeCredential(paths, token);

  // Set in auditAtUp's callback (so not narrowed to null here).
  let relative = null as RelativeWorktreesOutcome | null;
  if (volumeMode) await leftoverSnapshotAtUp(deps, folder, paths);
  else {
    // Before the snapshot (it records the new configs) and before any container starts.
    await auditAtUp(deps, folder, paths, async () => {
      relative = await enableRelativeWorktreesAtUp(deps.runner, plan!);
      for (const w of relative.warnings) deps.err(w);
      return relative.changed;
    });
  }

  await docker.ensureInternalNetwork(names.network, {
    [LABEL_ID]: id,
  });
  // The proxy listens only on its address in these subnets, so it is not reachable from other
  // containers on the default bridge network it joins for internet access.
  const internalSubnets = await docker.networkSubnets(names.network);
  await docker.ensureVolume(PROXY_CACHE_VOLUME, {});
  if (volumeMode) {
    // Kept by `down`; `devc-sbx rm` removes it (by this label).
    await docker.ensureVolume(workspaceVolumeName(id), { [LABEL_ID]: id });
  }

  const user = await proxyUser(deps, docker);
  const userArgs = user === null ? [] : ['--user', user];
  if (user !== null) {
    // The shared state volume takes the image's owner when first created; the proxy runs as the
    // host user here (so it can read the 0600 credential), and needs to own it.
    await docker.must(
      [
        'run',
        '--rm',
        '--user',
        '0:0',
        '--entrypoint',
        'chown',
        '-v',
        `${PROXY_CACHE_VOLUME}:${PROXY_STATE_DIR}`,
        PROXY_IMAGE,
        '-R',
        user,
        PROXY_STATE_DIR,
      ],
      'preparing the proxy state volume',
    );
  }

  const pem = await docker.must(
    [
      'run',
      '--rm',
      ...userArgs,
      '-v',
      `${PROXY_CACHE_VOLUME}:${PROXY_STATE_DIR}`,
      PROXY_IMAGE,
      'ca-cert',
      '--state-dir',
      PROXY_STATE_DIR,
    ],
    "reading the proxy's CA certificate",
  );
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new SandboxError('the proxy printed no CA certificate');
  }
  await writeInPlace(paths.caCert, pem, 0o644);
  await writeInPlace(`${paths.devcontainerDir}/ca.crt`, pem, 0o644);

  await docker.must(
    [
      'run',
      '-d',
      '--name',
      names.proxy,
      ...labelArgs(proxyLabels),
      '--network',
      names.network,
      '--network-alias',
      PROXY_ALIAS,
      ...userArgs,
      '-v',
      `${PROXY_CACHE_VOLUME}:${PROXY_STATE_DIR}`,
      '--mount',
      `type=bind,source=${paths.policy},target=${PROXY_POLICY_PATH},readonly`,
      '--mount',
      `type=bind,source=${paths.secretsDir},target=${PROXY_SECRETS_DIR},readonly`,
      PROXY_IMAGE,
      '--policy',
      PROXY_POLICY_PATH,
      '--state-dir',
      PROXY_STATE_DIR,
      '--listen',
      `:${PROXY_PORT}`,
      '--listen-net',
      internalSubnets.join(','),
      '--credential-file',
      `${PROXY_SECRETS_DIR}/github-token`,
    ],
    'starting the proxy',
  );
  // The proxy alone reaches the internet: the default bridge network as well as the internal one.
  // It does not listen there (--listen-net above), whichever happens first.
  await docker.must(
    ['network', 'connect', 'bridge', names.proxy],
    'connecting the proxy to the internet',
  );

  if (plan !== null) await createHooksDirs(plan);

  const host = await hostGitIdentity(deps.runner, cacheRoot(deps.home));
  const identity = {
    name: config.git.name ?? host.name,
    email: config.git.email ?? host.email,
  };
  if (identity.name === undefined && identity.email === undefined) {
    deps.err(
      'devc-sbx: no git user.name/email in the config or your git config; commits in the sandbox will need one (set "git" in the config).',
    );
  }
  await writeInPlace(
    paths.gitconfig,
    gitconfigText(identity, config.workspace.target !== HOST_TARGET),
    0o644,
  );
  await writeInPlace(
    paths.agentNote,
    agentNoteText(config.workspace.mode, workspace.workspaceFolder),
    0o644,
  );
  const state: WorkspaceState = {
    mode: config.workspace.mode,
    target: workspace.workspaceFolder,
    ...(volumeMode ? { volume: workspaceVolumeName(id) } : {}),
  };
  await writeInPlace(
    paths.workspace,
    JSON.stringify(state, null, 2) + '\n',
    0o644,
  );

  printWarnings(deps, config, risks);
  deps.out('Starting the sandbox container…');
  const args = buildUpArgs({
    localFolder: folder,
    worktree: false,
    rebuild: true,
    noCache: false,
    mergedConfigPath: paths.devcontainerJson,
    mode: 'zero-config',
    idLabels: [
      `${LABEL_ID}=${id}`,
      `${LABEL_ROLE}=sandbox`,
    ],
  });
  const { code, stdout } = await deps.devcontainer.run(args);
  const outcome = parseUpOutcome(stdout);
  if (outcome === null || outcome.outcome !== 'success') {
    const why = outcome === null ? `exit code ${code}, no outcome` : String(
      outcome.message ?? outcome.description ?? JSON.stringify(outcome),
    );
    throw new SandboxError(
      `starting the sandbox failed: ${why}. The proxy is still running; "devc-sbx down" removes it.`,
    );
  }
  const info: ContainerInfo = {
    containerId: String(outcome.containerId),
    remoteUser: String(outcome.remoteUser ?? 'root'),
    remoteWorkspaceFolder: String(
      outcome.remoteWorkspaceFolder ?? workspace.workspaceFolder,
    ),
    remoteEnv: resolveRemoteEnv(merged, workspace.workspaceFolder, folder),
  };
  await writeInPlace(
    paths.connection,
    JSON.stringify(info, null, 2) + '\n',
    0o644,
  );

  deps.out(`devc-sbx is up for ${folder}`);
  if (plan !== null) {
    deps.out(
      `  repos: ${
        plan.checkouts.filter((c) => c.kind !== 'bare').length
      } (git metadata frozen)`,
    );
    deps.out(`  workspace: ${layoutLine(plan)}`);
    if (relative?.summary) deps.out(relative.summary);
  } else {
    deps.out(
      `  workspace: ${
        volumeLine(workspaceVolumeName(id), workspace.workspaceFolder)
      }`,
    );
  }
  for (const l of policySummary(policy)) deps.out(l);
  deps.out('Open a shell in it with "devc-sbx exec".');
  return EXIT.ok;
}

/** Stops and removes the containers and the network, then audits. */
export async function down(
  deps: Deps,
  folderArg: string | undefined,
  opts: { acceptAudit?: boolean } = {},
): Promise<number> {
  const folder = await resolveFolder(folderArg);
  const id = await sandboxId(folder);
  const names = resourceNames(id);
  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const rows = await docker.containers(id);
  await docker.removeContainers(rows.map((r) => r.id));
  const removedNetwork = await docker.removeNetwork(names.network);
  deps.out(
    rows.length === 0 && !removedNetwork
      ? `devc-sbx: nothing was running for ${folder}`
      : `devc-sbx: stopped and removed the sandbox for ${folder} (volumes kept)`,
  );
  return await runAudit(deps, folder, {
    accept: opts.acceptAudit,
    atDown: true,
  });
}

async function runAudit(
  deps: Deps,
  folder: string,
  opts: { accept?: boolean; atDown?: boolean },
): Promise<number> {
  const paths = statePaths(deps.home, await sandboxId(folder));
  const snap = await readSnapshot(paths.audit);
  if (snap === null && (await workspaceModeOf(deps, paths)) === 'volume') {
    // Nothing of the folder is mounted, and nothing in the volume is read on this machine.
    deps.out('git audit: none (volume workspace)');
    return EXIT.ok;
  }
  if (snap === null) {
    if (opts.accept) {
      await Deno.mkdir(paths.dir, { recursive: true });
      await writeSnapshot(paths.audit, await takeSnapshot(folder, deps.now()));
      deps.out('git audit: snapshot taken');
      return EXIT.ok;
    }
    if (opts.atDown) {
      deps.out('git audit: no snapshot for this folder (it was never up)');
      return EXIT.ok;
    }
    throw usageError(
      `no git audit snapshot for ${folder}; "devc-sbx up" takes one, or "devc-sbx audit --accept" takes one now`,
    );
  }
  const now = await takeSnapshot(folder, deps.now());
  const findings = compareSnapshots(snap, now);
  const report = auditReport(findings, snap);
  if (findings.length === 0) {
    deps.out(`git audit: ${report[0]}`);
    return EXIT.ok;
  }
  if (opts.atDown) {
    shout(
      deps,
      'git audit: git metadata in the folder changed while sandboxed:',
      report,
    );
  } else {
    for (const l of report) deps.out(l);
  }
  if (opts.accept) {
    await writeSnapshot(paths.audit, now);
    deps.out('git audit: accepted; the snapshot now matches the folder');
    return EXIT.ok;
  }
  deps.err(
    'Check each change before running git on the host in that repo; then "devc-sbx audit --accept".',
  );
  return EXIT.audit;
}

export async function audit(
  deps: Deps,
  folderArg: string | undefined,
  opts: { accept?: boolean } = {},
): Promise<number> {
  return await runAudit(deps, await resolveFolder(folderArg), opts);
}

export async function status(
  deps: Deps,
  folderArg: string | undefined,
): Promise<number> {
  const folder = await resolveFolder(folderArg);
  const id = await sandboxId(folder);
  const names = resourceNames(id);
  const paths = statePaths(deps.home, id);
  deps.out(`folder: ${folder}`);
  deps.out(`sandbox id: ${id}`);

  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const rows = await docker.containers(id);
  for (const role of ['proxy', 'sandbox']) {
    const r = byRole(rows, role);
    deps.out(
      `${role}: ${r === undefined ? 'not created' : `${r.state} (${r.name})`}`,
    );
  }
  deps.out(
    `network: ${
      (await docker.networkExists(names.network)) ? names.network : 'none'
    }`,
  );

  let config: SandboxConfig | null = null;
  try {
    config = (await loadConfig(
      deps.home,
      byRole(rows, 'proxy')?.profile || DEFAULT_PROFILE,
    ))
      .config;
  } catch (err) {
    deps.out(`config: ${err instanceof Error ? err.message : err}`);
  }

  const saved = await readWorkspaceState(paths);
  const mode: WorkspaceMode = saved?.mode ?? config?.workspace.mode ?? 'bind';
  const sandboxRunning = byRole(rows, 'sandbox')?.state === 'running';
  if (config !== null && config.workspace.mode !== mode) {
    deps.out(
      `workspace mode: the sandbox is ${mode}, the config says ${config.workspace.mode}; "devc-sbx down" and "up" to apply`,
    );
  }

  let plan: FolderPlan | null = null;
  let volumeTarget: string | null = null;
  if (mode === 'volume') {
    const volume = saved?.volume ?? workspaceVolumeName(id);
    volumeTarget = saved?.target ?? config?.workspace.target ?? '/workspaces';
    deps.out(
      `workspace: ${volumeLine(volume, volumeTarget)}${
        (await docker.volumeExists(volume)) ? '' : ' (not created yet)'
      }`,
    );
    if (sandboxRunning) {
      for (const l of await unpushedWork(deps, folder, volumeTarget)) {
        deps.out(`  ${l}`);
      }
    } else {
      deps.out('  start it (devc-sbx up) to see unpushed work');
    }
  } else {
    try {
      plan = config === null
        ? await planFolder(folder, { home: deps.home })
        : await planWithConfig(deps, folder, config);
      const count = (k: string) =>
        plan!.checkouts.filter((c) => c.kind === k).length;
      deps.out(
        `repos: ${count('primary')} repos, ${count('worktree')} worktrees, ${
          count('linked') + count('bare')
        } other git dirs`,
      );
    } catch (err) {
      deps.out(
        `repos: cannot be sandboxed: ${
          err instanceof Error ? err.message : err
        }`,
      );
    }
    if (config !== null && plan !== null) {
      let running: string | null = null;
      if (sandboxRunning) {
        try {
          const conn = JSON.parse(await Deno.readTextFile(paths.connection));
          if (typeof conn.remoteWorkspaceFolder === 'string') {
            running = conn.remoteWorkspaceFolder;
          }
        } catch { /* no saved connection: nothing to compare */ }
      }
      deps.out(
        `workspace: ${layoutLine(plan)}${
          running !== null && running !== plan.workspaceFolder
            ? ` — the running sandbox has it at ${running}; "devc-sbx down" and "up" to apply`
            : ''
        }`,
      );
    }
  }

  let userRisks: Risk[] = [];
  try {
    const user = await userDevcontainer(deps.home, DEFAULT_PROFILE);
    deps.out(`user devcontainer: ${user.path ?? 'none'}`);
    if (user.path !== null && config !== null) {
      userRisks = (await guardUserLayer(user.layer, user.path, {
        home: deps.home,
        folder,
        containerFolder: volumeTarget ?? plan?.workspaceFolder ?? folder,
        unsafe: config.unsafe,
        ...ownedTargetsFor(plan, volumeTarget),
      })).risks;
    }
  } catch (err) {
    deps.out(
      `user devcontainer: ${err instanceof Error ? err.message : err}`,
    );
  }
  printWarnings(deps, config, (await savedRisks(paths)) ?? userRisks);

  const policy = await readPolicy(paths.policy);
  if (policy !== null) {
    deps.out('policy:');
    for (const l of policySummary(policy)) deps.out(l);
  }

  const snap = await readSnapshot(paths.audit);
  if (snap === null) {
    deps.out(
      mode === 'volume'
        ? 'git audit: none (volume workspace)'
        : 'git audit: no snapshot',
    );
  } else {
    const findings = compareSnapshots(
      snap,
      await takeSnapshot(folder, deps.now()),
    );
    deps.out(
      findings.length === 0
        ? `git audit: clean since ${snap.taken}`
        : `git audit: ${findings.length} change(s) since ${snap.taken}; run "devc-sbx audit"`,
    );
  }
  return EXIT.ok;
}

/** Re-resolves the policy and credential for the running proxy, then SIGHUPs it. */
export async function reload(
  deps: Deps,
  folderArg: string | undefined,
): Promise<number> {
  const folder = await resolveFolder(folderArg);
  const id = await sandboxId(folder);
  const paths = statePaths(deps.home, id);
  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const proxy = byRole(await docker.containers(id), 'proxy');
  if (proxy === undefined || proxy.state !== 'running') {
    throw new SandboxError(
      `no running sandbox for ${folder}; start one with "devc-sbx up"`,
    );
  }
  // By the label, not by assuming the default: profiles drop in here.
  const { config } = await loadConfig(
    deps.home,
    proxy.profile || DEFAULT_PROFILE,
  );
  const old = await readPolicy(paths.policy);
  if (old === null || !PLACEHOLDER_RE.test(String(old.placeholder))) {
    throw new SandboxError(
      `the sandbox's policy at ${paths.policy} is missing; run "devc-sbx down" and "devc-sbx up"`,
    );
  }
  const policy = resolvePolicy(config, old.placeholder);
  assertValidPolicy(policy);
  const token = await ghToken(deps.runner);
  await writeInPlace(paths.policy, policyText(policy), 0o644);
  await writeCredential(paths, token);
  await docker.signal(proxy.id, 'HUP');
  deps.out('devc-sbx: proxy reloaded with:');
  for (const l of policySummary(policy)) deps.out(l);
  deps.out(
    'Changes to agents, herdr, git, image, workspace, unsafe or the user devcontainer take "down" and "up".',
  );
  return EXIT.ok;
}

/** At most this many lines of the sandbox's unpushed-work report are read. */
const UNPUSHED_MAX_LINES = 2000;
/** At most this many repos are listed; the rest are counted. */
const UNPUSHED_MAX_REPOS = 50;

/**
 * Lists, in the sandbox (never on this machine: the repos' config and hooks are agent-written),
 * every repo under `$1`: its branches and their upstream state, and its uncommitted file count.
 */
const UNPUSHED_SCRIPT = `
find "$1" -name .git -prune -print 2>/dev/null | sort | while IFS= read -r g; do
  r=\${g%/.git}
  printf 'repo\\t%s\\n' "$r"
  git -C "$r" for-each-ref --format='branch%09%(refname:short)%09%(upstream)%09%(upstream:track,nobracket)' refs/heads 2>/dev/null
  printf 'dirty\\t%s\\n' "$(git -C "$r" status --porcelain 2>/dev/null | wc -l)"
done
`;

/** Untrusted text from the sandbox: control characters (tabs included) dropped. */
function clean(text: string): string {
  // deno-lint-ignore no-control-regex
  return text.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
}

/**
 * Parses {@link UNPUSHED_SCRIPT}'s output (untrusted: capped, control characters stripped) into
 * one line per repo with something to push or commit; repos with nothing are omitted.
 */
export function unpushedLines(stdout: string): string[] {
  const repos: Array<{ path: string; branches: string[]; dirty: number }> = [];
  for (const raw of stdout.split('\n').slice(0, UNPUSHED_MAX_LINES)) {
    const f = raw.split('\t').map(clean);
    const cur = repos.at(-1);
    if (f[0] === 'repo' && f[1]) {
      repos.push({ path: f[1], branches: [], dirty: 0 });
    } else if (f[0] === 'branch' && cur !== undefined && f[1]) {
      const [, branch, upstream = '', track = ''] = f;
      const ahead = /ahead (\d+)/.exec(track)?.[1];
      if (upstream === '') cur.branches.push(`${branch} (no upstream)`);
      else if (track === 'gone') {
        cur.branches.push(`${branch} (upstream gone)`);
      } else if (ahead !== undefined) {
        cur.branches.push(`${ahead} unpushed commit(s) on ${branch}`);
      }
    } else if (f[0] === 'dirty' && cur !== undefined) {
      cur.dirty = Number.parseInt(f[1] ?? '', 10) || 0;
    }
  }
  const lines = repos
    .filter((r) => r.branches.length > 0 || r.dirty > 0)
    .map((r) => {
      const parts = [];
      if (r.branches.length > 0) parts.push(r.branches.join(', '));
      if (r.dirty > 0) parts.push(`${r.dirty} uncommitted file(s)`);
      return `${r.path}: ${parts.join('; ')}`;
    });
  if (lines.length > UNPUSHED_MAX_REPOS) {
    const more = lines.length - UNPUSHED_MAX_REPOS;
    return [
      ...lines.slice(0, UNPUSHED_MAX_REPOS),
      `… and ${more} more repo(s)`,
    ];
  }
  return lines;
}

/** The running sandbox's unpushed work under `target`, as {@link unpushedLines}. */
async function unpushedWork(
  deps: Deps,
  folder: string,
  target: string,
): Promise<string[]> {
  let result: { code: number; stdout: string };
  try {
    result = await execCaptured(deps, folder, [
      'sh',
      '-c',
      UNPUSHED_SCRIPT,
      'sh',
      target,
    ]);
  } catch (err) {
    return [
      `unpushed work could not be listed: ${
        err instanceof Error ? err.message : err
      }`,
    ];
  }
  if (result.code !== 0) {
    return [
      `unpushed work could not be listed (exit code ${result.code})`,
    ];
  }
  const lines = unpushedLines(result.stdout);
  return lines.length === 0 ? ['no unpushed work found'] : lines;
}

/**
 * Removes the sandbox for the folder: its containers and network, the volumes labelled with its
 * id, and its state dir; after listing them (and, in volume mode, the unpushed work) and asking.
 * Never the folder, the proxy's shared cache or an unlabelled volume.
 */
export async function rm(
  deps: Deps,
  folderArg: string | undefined,
  opts: { yes?: boolean } = {},
): Promise<number> {
  const folder = await resolveFolder(folderArg);
  const id = await sandboxId(folder);
  const names = resourceNames(id);
  const paths = statePaths(deps.home, id);
  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const rows = await docker.containers(id);
  const network = await docker.networkExists(names.network);
  const volumes = await docker.volumes(id);
  let stateDir = true;
  try {
    await Deno.lstat(paths.dir);
  } catch {
    stateDir = false;
  }
  if (rows.length === 0 && !network && volumes.length === 0 && !stateDir) {
    deps.out(`devc-sbx: no sandbox for ${folder}`);
    return EXIT.ok;
  }

  const mode = await workspaceModeOf(deps, paths);
  const workspaceVolume = workspaceVolumeName(id);
  const sandbox = byRole(rows, 'sandbox');
  deps.out(`devc-sbx rm removes the sandbox for ${folder}:`);
  for (const r of rows) deps.out(`  container ${r.name} (${r.state})`);
  if (network) deps.out(`  network ${names.network}`);
  for (const v of volumes) {
    deps.out(`  volume ${v}`);
    if (v !== workspaceVolume) continue;
    if (sandbox?.state === 'running') {
      const target = (await readWorkspaceState(paths))?.target ??
        '/workspaces';
      for (const l of await unpushedWork(deps, folder, target)) {
        deps.out(`    ${l}`);
      }
    } else {
      deps.out(
        '    the sandbox is not running, so unpushed work cannot be listed; run devc-sbx up to see it first',
      );
    }
  }
  if (stateDir) {
    deps.out(
      `  state ${paths.dir} (policy, credential, git audit snapshot, generated config)`,
    );
  }
  deps.out(`  the folder ${folder} is not touched`);
  if (mode === 'bind') {
    // The last look at the folder's git metadata before the snapshot goes.
    await runAudit(deps, folder, { atDown: true });
  }

  if (!opts.yes) {
    if (!deps.isTty) {
      throw usageError('rm needs --yes when not run from a terminal');
    }
    const answer = (await deps.ask('Remove these? [y/N] '))?.trim()
      .toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      deps.out('devc-sbx: nothing removed');
      return EXIT.runtime;
    }
  }

  await docker.removeContainers(rows.map((r) => r.id));
  await docker.removeNetwork(names.network);
  await docker.removeVolumes(volumes);
  if (stateDir) await Deno.remove(paths.dir, { recursive: true });
  deps.out(`devc-sbx: removed the sandbox for ${folder}`);
  return EXIT.ok;
}

/** How to reach the running sandbox container, for devc-core's exec argv builder. */
export async function sandboxConnection(
  deps: Deps,
  folder: string,
): Promise<ContainerInfo> {
  const id = await sandboxId(folder);
  const paths = statePaths(deps.home, id);
  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const sandbox = byRole(await docker.containers(id), 'sandbox');
  if (sandbox === undefined || sandbox.state !== 'running') {
    throw new SandboxError(
      `no running sandbox for ${folder}; start one with "devc-sbx up"`,
    );
  }
  let saved: Partial<ContainerInfo> = {};
  try {
    saved = JSON.parse(await Deno.readTextFile(paths.connection));
  } catch { /* fall back to the defaults below */ }
  return {
    containerId: sandbox.id,
    remoteUser: saved.remoteUser ?? 'root',
    remoteWorkspaceFolder: saved.remoteWorkspaceFolder ?? folder,
    remoteEnv: saved.remoteEnv ?? {},
  };
}

/** A shell (or `cmd`) in the sandbox, through devc-core's `docker exec` argv builder. */
export async function exec(
  deps: Deps,
  folderArg: string | undefined,
  cmd: string[],
): Promise<number> {
  const info = await sandboxConnection(deps, await resolveFolder(folderArg));
  const argv = dockerExecArgv(info, {
    interactive: true,
    tty: deps.isTty,
    cmd: cmd.length > 0 ? cmd : loginShellArgv(),
  });
  return await deps.runner.interactive('docker', argv);
}

/** `cmd` in the sandbox with its output captured (no terminal). */
export async function execCaptured(
  deps: Deps,
  folder: string,
  cmd: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const info = await sandboxConnection(deps, folder);
  return await deps.runner.run('docker', dockerExecArgv(info, { cmd }));
}

/**
 * Writes each missing file: `config.jsonc` and the user devcontainer `devc.jsonc` (not when any
 * user devcontainer candidate exists). Never overwrites; exit 2 only when nothing was written.
 */
export async function init(deps: Deps): Promise<number> {
  let wrote = 0;
  const config = await initConfig(deps.home);
  deps.out(`${config.wrote ? 'wrote' : 'kept'} ${config.path}`);
  if (config.wrote) wrote++;
  const dir = configDir(deps.home);
  const existing = await userDevcontainerCandidates(dir);
  if (existing.length > 0) {
    for (const p of existing) deps.out(`kept ${p}`);
  } else {
    const path = `${dir}/devc.jsonc`;
    if (await writeNewFile(path, STARTER_USER_DEVCONTAINER)) {
      deps.out(`wrote ${path}`);
      wrote++;
    } else {
      deps.out(`kept ${path}`);
    }
  }
  if (wrote === 0) {
    throw usageError(
      `nothing to write: the files in ${dir} exist; edit them instead`,
    );
  }
  if (config.wrote) {
    deps.out(
      'List the GitHub repos the sandbox may use under "github.repos" in config.jsonc.',
    );
  }
  return EXIT.ok;
}

/**
 * Builds the proxy image from the checkout when it is missing, or when its source label differs
 * from the checkout's source hash (or is absent). Without a checkout, an existing image is used
 * as is.
 */
async function ensureProxyImage(deps: Deps, docker: Docker): Promise<void> {
  let haveSource = true;
  try {
    await Deno.stat(`${deps.proxySource}/Dockerfile`);
  } catch {
    haveSource = false;
  }
  const label = await docker.imageLabel(PROXY_IMAGE, LABEL_SOURCE);
  if (!haveSource) {
    if (label === null) {
      throw new SandboxError(
        `the proxy image ${PROXY_IMAGE} is missing and there is no proxy source at ${deps.proxySource} to build it from`,
      );
    }
    return;
  }
  const source = await proxySourceHash(deps.proxySource);
  if (label === source) return;
  deps.out(
    label === null
      ? `Building the proxy image ${PROXY_IMAGE} (first run only)…`
      : `Rebuilding the proxy image ${PROXY_IMAGE} (its source changed)…`,
  );
  await docker.build(PROXY_IMAGE, deps.proxySource, { [LABEL_SOURCE]: source });
}
