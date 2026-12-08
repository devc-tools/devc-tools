// The commands: up, down, rm, status, reload, exec, init. Every host effect goes through
// `Deps`, so tests drive them with a fake runner and a temp home.

import { basename, fromFileUrl } from '@std/path';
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
import { mountSpecProblems, shellQuote } from '@devc-tools/core/mount_check.ts';
import { isNotFound } from '@devc-tools/core/errors.ts';
import {
  HOST_TARGET,
  initConfig,
  loadConfig,
  type SandboxConfig,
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
  herdrVolumeName,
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
  agentNoteText,
  bindWorkspace,
  buildDevcontainerConfig,
  dockerfileText,
  gitconfigText,
  loginEnvText,
  sandboxEnvFor,
  type SandboxSpec,
  volumeWorkspace,
  type WorkspaceSpec,
} from './sandbox_config.ts';
import {
  type ContainerRow,
  Docker,
  githubCredential,
  hostGitIdentity,
} from './docker.ts';
import { realRunner, type Runner } from './runner.ts';
import {
  anthropicPolicy,
  CLAUDE_KEY,
  CLAUDE_NOT_CONFIGURED_NOTE,
  CLAUDE_PLACEHOLDER_RE,
  type ClaudeCredential,
  type ClaudeKind,
  generateClaudePlaceholder,
  KIND_NAME,
  placeholderKind,
  readClaudeCredential,
} from './claude.ts';
import { CLAUDE_AGENTS, type JiraService } from './config.ts';
import {
  generateJiraPlaceholder,
  JIRA_PLACEHOLDER_RE,
  jiraLoginCommand,
  jiraLoginError,
  jiraPolicy,
  readJiraCredential,
  resolveCloudId,
} from './jira.ts';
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
  /** Whether stdin and stdout are a terminal (exec's `-t`, rm's confirmation). */
  isTty: boolean;
  /** Prints `question` and reads one line from the terminal; null at end of input. */
  ask(question: string): Promise<string | null>;
  /** An environment variable of this terminal (a credential's `env` source). */
  env(name: string): string | undefined;
  /** This program as shell words, already quoted ({@link selfCommand}): the printed `hc` line's. */
  self: string;
  /** HTTP from the host (the Jira site's cloud id); never called directly. */
  fetch: typeof globalThis.fetch;
}

/**
 * The shell words that run this program: the compiled binary, or `deno run` with this program's
 * permissions and its main module (the user's shell alias is not visible to `hc`'s `sh`).
 */
export function selfCommand(execPath: string, mainModule: string): string {
  if (basename(execPath) !== 'deno') return shellQuote(execPath);
  return [
    shellQuote(execPath),
    'run --allow-run --allow-read --allow-write --allow-env --allow-sys --allow-net',
    shellQuote(fromFileUrl(new URL(mainModule))),
  ].join(' ');
}

/**
 * The sandbox's Herdr machine name: herdr-core's own `clean_name` rule on the folder's basename
 * (lowercased; characters outside `[a-z0-9._-]` become `-`; leading ones not `[a-z0-9]` dropped;
 * at most 32 characters; `sandbox` when nothing is left).
 */
export function herdrMachineName(folder: string): string {
  const name = basename(folder)
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 32);
  return name === '' ? 'sandbox' : name;
}

/** `up`'s two `herdr:` lines: the `hc` commands that add the sandbox to Herdr and update it. */
export function herdrLines(self: string, folder: string): string[] {
  const name = herdrMachineName(folder);
  const via = shellQuote(`${self} exec ${shellQuote(folder)} -- sh -c`);
  return [
    `  herdr: add it to Herdr once: hc machine add --name ${name} --install --via ${via}`,
    `  herdr: after a rebuild: hc machine update ${name}`,
  ];
}

/**
 * `up`'s `herdr:` lines, after asking the host's `hc` about this sandbox. Listed (a `--via`
 * machine named {@link herdrMachineName} whose command execs this folder): `up` runs
 * `hc machine update` itself, since a rebuilt sandbox has no herdr-core in it. Not listed: only the
 * `add` line. `hc` missing, or its answer unreadable: both lines, as `up` cannot tell. Never fails.
 */
export async function herdrStatus(
  runner: Runner,
  self: string,
  folder: string,
): Promise<string[]> {
  const [add, update] = herdrLines(self, folder);
  const name = herdrMachineName(folder);
  let machines: unknown;
  try {
    const ls = await runner.run('hc', ['machine', 'ls', '--json']);
    if (ls.code !== 0) return [add, update];
    machines = (JSON.parse(ls.stdout) as { machines?: unknown })?.machines;
  } catch {
    return [add, update];
  }
  if (!Array.isArray(machines)) return [add, update];
  // hc's `target` for a --via machine is the --via command as given (`hc machine ls --json`,
  // hc 0.1.23). Match its folder part only, so a moved devc-sbx binary still matches.
  const tail = ` exec ${shellQuote(folder)} -- sh -c`;
  const listed = machines.some((m) =>
    m !== null && typeof m === 'object' && m.name === name && m.via === true &&
    typeof m.target === 'string' && m.target.endsWith(tail)
  );
  if (!listed) return [add];
  let res;
  try {
    res = await runner.run('hc', ['machine', 'update', name]);
  } catch (e) {
    res = { code: -1, stdout: '', stderr: (e as Error).message };
  }
  if (res.code === 0) return [`  herdr: updated ${name} in Herdr`];
  const why = (res.stderr.trim() || res.stdout.trim()).split('\n').at(-1) ||
    `exit ${res.code}`;
  return [`  herdr: hc machine update ${name} failed: ${why}`, update];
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
    isTty: Deno.stdin.isTerminal() && Deno.stdout.isTerminal(),
    ask: (q) => Promise.resolve(prompt(q.trimEnd())),
    env: (name) => Deno.env.get(name),
    self: selfCommand(Deno.execPath(), Deno.mainModule),
    fetch: (input, init) => fetch(input, init),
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

/**
 * Writes the proxy's credential files (0600 in the 0700 `secrets/`): the GitHub token, and the
 * Claude credential and the Jira token or, for one not configured, no file for it.
 */
async function writeCredential(
  paths: StatePaths,
  token: string,
  claude: ClaudeCredential | null,
  jira: string | null,
): Promise<void> {
  await Deno.mkdir(paths.secretsDir, { recursive: true, mode: 0o700 });
  await Deno.chmod(paths.secretsDir, 0o700);
  await writeInPlace(paths.token, token + '\n', 0o600);
  for (
    const [path, value] of [
      [paths.anthropicCredential, claude?.value ?? null],
      [paths.jiraCredential, jira],
    ] as const
  ) {
    if (value !== null) {
      await writeInPlace(path, value + '\n', 0o600);
    } else {
      await Deno.remove(path).catch((err) => {
        if (!isNotFound(err)) throw err;
      });
    }
  }
}

/** The configured Jira token and the site's cloud id, read on the host; null when not set. */
async function jiraCredential(
  config: SandboxConfig,
  deps: Deps,
): Promise<{ token: string; cloudId: string } | null> {
  const jira = config.services.jira;
  if (jira === undefined) return null;
  const token = await readJiraCredential(jira.credential, deps);
  return { token, cloudId: await resolveCloudId(deps.fetch, jira.site) };
}

/** The configured Claude credential, read on the host; null when `services.claude` is not set. */
async function claudeCredential(
  config: SandboxConfig,
  deps: Deps,
): Promise<ClaudeCredential | null> {
  const source = config.services.claude?.credential;
  return source === undefined
    ? null
    : await readClaudeCredential(source, config.agents, deps);
}

function byRole(rows: ContainerRow[], role: string): ContainerRow | undefined {
  return rows.find((r) => r.role === role);
}

/** `--user` for the proxy on a Linux engine, where it must read the 0600 credential file. */
async function proxyUser(deps: Deps, docker: Docker): Promise<string | null> {
  if (deps.platform !== 'linux' || deps.uid === null || deps.gid === null) {
    return null;
  }
  if (await docker.isDesktop()) return null;
  return `${deps.uid}:${deps.gid}`;
}

/** The risky-settings warning, to stderr, once per run. */
function printWarnings(deps: Deps, risks: readonly Risk[]): void {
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
  /** `build`: replace a running sandbox instead of stopping at "already up". */
  rebuild?: boolean;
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
  if (
    !opts.rebuild && proxyRow?.state === 'running' &&
    sandboxRow?.state === 'running'
  ) {
    deps.out(`devc-sbx: ${folder} is already up (${names.sandbox}).`);
    deps.out(
      'Run "devc-sbx build" to pick up folder or config changes,',
    );
    deps.out('or "devc-sbx reload" for repo rule changes only.');
    printWarnings(deps, (await savedRisks(paths)) ?? risks);
    return EXIT.ok;
  }
  // Read only now: a running sandbox reads no credential. Before anything is removed or started.
  const token = await githubCredential(config.services.github.credential, deps);
  const claude = await claudeCredential(config, deps);
  const jira = await jiraCredential(config, deps);
  await docker.removeContainers(existing.map((r) => r.id));

  // The sandbox's devcontainer config, checked by the devcontainer CLI's own merged view (which
  // adds what Features and the image declare) before anything is started.
  await Deno.mkdir(paths.devcontainerDir, { recursive: true });
  const placeholder = generatePlaceholder();
  const claudePlaceholder = claude === null
    ? undefined
    : generateClaudePlaceholder(claude.kind);
  const jiraPlaceholder = jira === null
    ? undefined
    : generateJiraPlaceholder(placeholder);
  await writeInPlace(
    `${paths.devcontainerDir}/Dockerfile`,
    dockerfileText(
      config.image,
      volumeMode ? workspace.workspaceFolder : null,
      { acli: jira !== null },
    ),
    0o644,
  );
  const sandboxSpec: SandboxSpec = {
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
    loginEnvPath: paths.loginEnv,
    userLayer: userFile.layer,
    claudePlaceholder,
    herdrVolume: herdrVolumeName(id),
  };
  const merged = buildDevcontainerConfig(sandboxSpec);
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
  const policy = resolvePolicy(
    config,
    placeholder,
    claudePlaceholder === undefined
      ? undefined
      : anthropicPolicy(claudePlaceholder),
    jira === null || jiraPlaceholder === undefined
      ? undefined
      : jiraPolicy(jiraPlaceholder, config.services.jira!, jira.cloudId),
  );
  assertValidPolicy(policy);
  await writeInPlace(paths.policy, policyText(policy), 0o644);
  await writeCredential(paths, token, claude, jira?.token ?? null);

  // Before any container starts.
  let relative: RelativeWorktreesOutcome | null = null;
  if (!volumeMode) {
    relative = await enableRelativeWorktreesAtUp(deps.runner, plan!);
    for (const w of relative.warnings) deps.err(w);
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
  // herdr-core's state and the Herdr app's layout; kept by `down`, removed by `rm` (by label).
  await docker.ensureVolume(herdrVolumeName(id), { [LABEL_ID]: id });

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
      '--anthropic-credential-file',
      `${PROXY_SECRETS_DIR}/anthropic-credential`,
      '--jira-credential-file',
      `${PROXY_SECRETS_DIR}/jira-token`,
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
  // The same environment for login shells: herdr-core's terminals get only what one exports.
  await writeInPlace(
    paths.loginEnv,
    loginEnvText(sandboxEnvFor(sandboxSpec)),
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

  printWarnings(deps, risks);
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
  if (policy.jira !== undefined) {
    // The proxy has the policy and the token: acli checks the placeholder online at login.
    await jiraLogin(
      (cmd) => deps.runner.run('docker', dockerExecArgv(info, { cmd })),
      policy.jira.placeholder,
      config.services.jira!,
    );
  }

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
  if (claude === null && config.agents.some((a) => CLAUDE_AGENTS.includes(a))) {
    deps.out(CLAUDE_NOT_CONFIGURED_NOTE);
  }
  for (const l of await herdrStatus(deps.runner, deps.self, folder)) {
    deps.out(l);
  }
  deps.out('Open a shell in it with "devc-sbx exec".');
  return EXIT.ok;
}

/**
 * Logs acli in, in the sandbox, with the Jira placeholder. A failure is exit 1 (the sandbox is
 * left running).
 */
async function jiraLogin(
  run: (
    cmd: string[],
  ) => Promise<{ code: number; stdout: string; stderr: string }>,
  placeholder: string,
  service: JiraService,
): Promise<void> {
  const res = await run(
    jiraLoginCommand(placeholder, service.site, service.email),
  );
  if (res.code !== 0) throw jiraLoginError(res.stdout, res.stderr);
}

/**
 * `up`, replacing the sandbox if it is running: the containers are removed only after the
 * credentials are read, so a failure there leaves the running sandbox as it was. Volumes and the
 * network are kept, as by `down`.
 */
export async function build(
  deps: Deps,
  folderArg: string | undefined,
  opts: UpOptions = {},
): Promise<number> {
  return await up(deps, folderArg, { ...opts, rebuild: true });
}

/** Stops and removes the containers and the network. */
export async function down(
  deps: Deps,
  folderArg: string | undefined,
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
  return EXIT.ok;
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
      `workspace mode: the sandbox is ${mode}, the config says ${config.workspace.mode}; "devc-sbx build" to apply`,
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
            ? ` — the running sandbox has it at ${running}; "devc-sbx build" to apply`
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
        ...ownedTargetsFor(plan, volumeTarget),
      })).risks;
    }
  } catch (err) {
    deps.out(
      `user devcontainer: ${err instanceof Error ? err.message : err}`,
    );
  }
  printWarnings(deps, (await savedRisks(paths)) ?? userRisks);

  const policy = await readPolicy(paths.policy);
  if (policy !== null) {
    deps.out('policy:');
    for (const l of policySummary(policy)) deps.out(l);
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
      `the sandbox's policy at ${paths.policy} is missing; run "devc-sbx build"`,
    );
  }
  const oldClaude = old.anthropic?.placeholder;
  if (
    oldClaude !== undefined && !CLAUDE_PLACEHOLDER_RE.test(String(oldClaude))
  ) {
    throw new SandboxError(
      `the sandbox's policy at ${paths.policy} is damaged; run "devc-sbx build"`,
    );
  }
  const oldJira = old.jira;
  if (
    oldJira !== undefined &&
    !JIRA_PLACEHOLDER_RE.test(String(oldJira.placeholder))
  ) {
    throw new SandboxError(
      `the sandbox's policy at ${paths.policy} is damaged; run "devc-sbx build"`,
    );
  }
  // acli is installed in the image only when services.jira was set at up.
  if ((oldJira !== undefined) !== (config.services.jira !== undefined)) {
    throw usageError(
      `services.jira: the sandbox was started ${
        oldJira === undefined ? 'without' : 'with'
      } it; run "devc-sbx build" to change it`,
    );
  }
  const token = await githubCredential(config.services.github.credential, deps);
  const claude = await claudeCredential(config, deps);
  const jira = await jiraCredential(config, deps);
  // The sandbox's env was set at up: the Claude credential's kind (or its absence) cannot change.
  const was: ClaudeKind | null = oldClaude === undefined
    ? null
    : placeholderKind(oldClaude);
  const now = claude?.kind ?? null;
  if (was !== now) {
    const name = (k: ClaudeKind | null) =>
      k === null ? 'no Claude credential' : KIND_NAME[k];
    throw usageError(
      `${CLAUDE_KEY}: the sandbox was started with ${
        name(was)
      } and the config now gives ${
        name(now)
      }; run "devc-sbx build" to change it`,
    );
  }
  const policy = resolvePolicy(
    config,
    old.placeholder,
    oldClaude === undefined ? undefined : anthropicPolicy(oldClaude),
    oldJira === undefined || jira === null
      ? undefined
      : jiraPolicy(oldJira.placeholder, config.services.jira!, jira.cloudId),
  );
  assertValidPolicy(policy);
  await writeInPlace(paths.policy, policyText(policy), 0o644);
  await writeCredential(paths, token, claude, jira?.token ?? null);
  await docker.signal(proxy.id, 'HUP');
  const nowJira = policy.jira;
  if (
    oldJira !== undefined && nowJira !== undefined &&
    (oldJira.site !== nowJira.site || oldJira.email !== nowJira.email)
  ) {
    // acli's stored login names the site and email: log in again, through the reloaded proxy.
    await jiraLogin(
      (cmd) => execCaptured(deps, folder, cmd),
      nowJira.placeholder,
      config.services.jira!,
    );
  }
  deps.out('devc-sbx: proxy reloaded with:');
  for (const l of policySummary(policy)) deps.out(l);
  deps.out(
    'Changes to agents, git, image, workspace or the user devcontainer take "devc-sbx build".',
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
      `  state ${paths.dir} (policy, credential, generated config)`,
    );
  }
  deps.out(`  the folder ${folder} is not touched`);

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
