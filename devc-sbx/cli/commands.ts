// The commands: up, build, down, rm, status, ls, service, exec, init. Every host effect goes through
// `Deps`, so tests drive them with a fake runner and a temp home.

import {
  type AppPort,
  appPortLine,
  appPortsText,
  forwardArgs,
  parseAppPorts,
} from './ports.ts';
import { PROG } from './prog.ts';
import { basename, fromFileUrl, resolve } from '@std/path';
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
import { selfExecDevcontainerRunner } from '../../devcontainer-selfexec/devcontainer_selfexec.ts';
import { resolveRemoteEnv } from '@devc-tools/core/default_config.ts';
import { loginEnvText } from '@devc-tools/core/login_env.ts';
import { mountSpecProblems, shellQuote } from '@devc-tools/core/mount_check.ts';
import { isNotFound } from '@devc-tools/core/errors.ts';
import {
  CONFIG_FILE,
  DEFAULT_TARGET,
  type HerdrMode,
  homeStarterConfig,
  HOST_FOLDER_TARGET,
  HOST_TARGET,
  initConfig,
  type LoadedConfig,
  loadSandboxConfig,
  matchRepo,
  parseConfigText,
  redefinedProfileLines,
  REPO_KEY_RE,
  REPO_PATTERN_RE,
  type SandboxConfig,
  type WorkspaceMode,
  writeNewFile,
} from './config.ts';
import {
  type Applied,
  appliedAfterLive,
  appliedAtStart,
  buildItems,
  checkoutsOf,
  type DevcFile,
  devcFiles,
  type FolderNow,
  liveChanges,
  readApplied,
  sameDevc,
  serviceBuildItems,
  serviceNames,
  writeApplied,
} from './config_diff.ts';
import {
  checkName,
  damagedStateError,
  isValidName,
  listSandboxEntries,
  nameFromFolder,
  OlderRecordError,
  readSandboxRecord,
  resolveName,
  type SandboxMode,
  type SandboxRecord,
  writeSandboxRecord,
} from './names.ts';
import {
  checkoutCounts,
  commandFor,
  HEADING,
  type Hint,
  hintLines,
  plural,
  tildePath,
  warning,
} from './output.ts';
import {
  isLocalProxyImage,
  LABEL_SOURCE,
  PROXY_IMAGE_ENV,
  proxyImageRef,
  proxySourceHash,
  readReleasedProxyHash,
} from './proxy_image.ts';
import { EXIT, SandboxError, usageError } from './errors.ts';
import {
  cacheRoot,
  configDir,
  DEFAULT_PROFILE,
  HOME_CONFIG_DIR as HOME_CONFIG_DIR_NAME,
  HOME_DEVCONTAINER_DIR,
  HOME_DEVCONTAINER_NAMES,
  HOME_MOUNT_DIR,
  homeConfigDir,
  homeConfigPath,
  homeDevcontainerDir,
  homeDevcontainerPath,
  homeMountDir,
  SANDBOX_HOME_TARGET,
  type StatePaths,
  statePaths,
  userDevcontainerCandidates,
  userDevcontainerPathForProfile,
} from './paths.ts';
import {
  assertBindSourcesExist,
  type GuardContext,
  guardMergedConfiguration,
  guardUserLayer,
  initializeCommandRisks,
  isLegacyRepoRisk,
  loadUserDevcontainer,
  ownedTargetsFor,
  refuseGlobalLocalFeatures,
  rewriteHomeLocalFeatures,
  type Risk,
  riskWarning,
  STARTER_HOME_DEVCONTAINER,
  STARTER_USER_DEVCONTAINER,
} from './user_devcontainer.ts';
import { type ConfigObject, mergeConfigs } from '@devc-tools/core/merge.ts';
import {
  assertFolderClearOfHomes,
  assertHomeAllowed,
  assertHomeDevcontainer,
  assertHomeNotNested,
  assertHomeTrusted,
  findSandboxHome,
  knownHomeConfigDirs,
  knownHomeDevcontainerDirs,
} from './home.ts';
import {
  assertValidPolicy,
  credentialEntries,
  entryAccess,
  generatePlaceholder,
  PLACEHOLDER_RE,
  type Policy,
  policyEntries,
  policySummary,
  policyText,
  repoText,
  resolvePolicy,
} from './policy.ts';
import {
  CAPTURE_ENV,
  containerLabels,
  herdrVolumeName,
  LABEL_CAPTURE,
  LABEL_NAME,
  LABEL_PORTS,
  LABEL_ROLE,
  labelArgs,
  PROXY_ALIAS,
  PROXY_CACHE_VOLUME,
  PROXY_POLICY_PATH,
  PROXY_PORT,
  PROXY_SECRETS_DIR,
  PROXY_SERVICES_DIR,
  PROXY_STATE_DIR,
  resourceNames,
  SANDBOX_SERVICE_DETAILS_DIR,
  SANDBOX_SERVICES_DIR,
  workspaceVolumeName,
} from './resources.ts';
import {
  assertFolderAllowed,
  createHooksDirs,
  type FolderPlan,
  planFolder,
} from './folder.ts';
import {
  agentNoteText,
  buildDevcontainerConfig,
  dockerfileText,
  gitconfigText,
  hostWorkspace,
  sandboxEnvFor,
  type SandboxSpec,
  startedLoginEnv,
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
  cloneCommand,
  isWantedRepo,
  type SandboxRun,
  workspaceRepos,
} from './workspace_repos.ts';
import {
  type ClaudeCredential,
  claudeEntry,
  claudeEnv,
  generateClaudePlaceholder,
  KIND_NAME,
  placeholderKind,
  readClaudeCredential,
} from './claude.ts';
import {
  jiraEntry,
  jiraLoginCommand,
  jiraLoginError,
  readJiraCredential,
  resolveCloudId,
} from './jira.ts';
import {
  checkGoogleLogin,
  gcloudEntry,
  gcloudEnv,
  parseGoogleLogin,
  readGcloudCredential,
} from './gcloud.ts';
import {
  cloudflareAccess,
  cloudflareChanges,
  cloudflareEntry,
  cloudflareEnv,
  readCloudflareCredential,
} from './cloudflare.ts';
import { readCredential } from './credential.ts';
import {
  accessText,
  authText,
  customEntry,
  type PolicyCredential,
  SERVICE_PLACEHOLDER_RE,
} from './services.ts';
import {
  offerRelativeWorktrees,
  type RelativeRepo,
  repoName,
} from './relative_worktrees.ts';
import {
  assertUserMountsClear,
  createUserMountHooksDirs,
  planUserMounts,
  userMountLine,
  type UserMountPlan,
  userMountRelativeRepos,
  userMountSpecs,
  withUserMountsOwned,
} from './user_mounts.ts';
import {
  annotate,
  type Ruleset,
  serviceLines,
  serviceNames as rulesetServiceNames,
  serviceRuleLines,
  summaryLines,
} from './policy_view.ts';
import {
  detailsFileName,
  type DetailsInput,
  serviceDetailsText,
} from './service_details.ts';

export interface Deps {
  runner: Runner;
  devcontainer: DevcontainerRunner;
  home: string;
  /** The current folder: what `[NAME]` resolves from when no NAME is given. */
  cwd: string;
  out(line: string): void;
  err(line: string): void;
  /** `Deno.build.os`. */
  platform: string;
  uid: number | null;
  gid: number | null;
  /** The proxy's source dir (its Dockerfile), built when the image is missing. */
  proxySource: string;
  /** `Deno.build.standalone`: a compiled devc-sbx, which pulls its released proxy image. */
  standalone: boolean;
  /**
   * The proxy source hash a compiled devc-sbx embeds (proxy_source.json): its released proxy
   * image is `:src-<first 16>`. Null when missing (a from-source run, or an older binary).
   */
  releasedProxyHash: string | null;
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
  if (basename(execPath) !== 'deno') return shellWord(execPath);
  return [
    shellWord(execPath),
    'run --allow-run --allow-read --allow-write --allow-env --allow-sys --allow-net',
    shellWord(fromFileUrl(new URL(mainModule))),
  ].join(' ');
}

/** `value` as one shell word: as it is when nothing in it is special to `sh`, else quoted. */
function shellWord(value: string): string {
  return /^[A-Za-z0-9_\/.:=@%+,-]+$/.test(value) ? value : shellQuote(value);
}

/**
 * The sandbox's Herdr machine name: `devc-sbx-<name>`. The name rules (names.ts) keep it within
 * herdr-core's own (`[a-z0-9._-]`, at most 32 characters).
 */
export function herdrMachineName(name: string): string {
  return `devc-sbx-${name}`;
}

/** The command Herdr reaches the sandbox through (`--via`), unquoted. */
function herdrVia(self: string, name: string): string {
  // Names are shell-safe by construction: no quoting of `name` needed.
  return `${self} exec ${name} -- sh -c`;
}

/** The `hc machine add …` line that adds the sandbox to Herdr, as a hint prints it. */
export function herdrAddCommand(self: string, name: string): string {
  return `hc machine add --name ${herdrMachineName(name)} --install --via ${
    shellQuote(herdrVia(self, name))
  }`;
}

/**
 * Whether the host's `hc machine ls --json` lists the sandbox's machine: a `--via` machine named
 * {@link herdrMachineName} whose command execs this sandbox. null when `hc` is not on PATH or its
 * answer is unreadable. Never fails.
 */
export async function herdrListed(
  runner: Runner,
  sandbox: string,
): Promise<boolean | null> {
  const name = herdrMachineName(sandbox);
  let machines: unknown;
  try {
    const ls = await runner.run('hc', ['machine', 'ls', '--json']);
    if (ls.code !== 0) return null;
    machines = (JSON.parse(ls.stdout) as { machines?: unknown })?.machines;
  } catch {
    return null;
  }
  if (!Array.isArray(machines)) return null;
  // hc's `target` for a --via machine is the --via command as given (`hc machine ls --json`,
  // hc 0.1.23). Match its sandbox part only, so a moved devc-sbx binary still matches.
  const tail = ` exec ${sandbox} -- sh -c`;
  return machines.some((m) =>
    m !== null && typeof m === 'object' && m.name === name && m.via === true &&
    typeof m.target === 'string' && m.target.endsWith(tail)
  );
}

/** Runs `hc <args>`: null when it succeeds, else why (the last line of its output). */
async function runHc(runner: Runner, args: string[]): Promise<string | null> {
  let res;
  try {
    res = await runner.run('hc', args);
  } catch (e) {
    res = { code: -1, stdout: '', stderr: (e as Error).message };
  }
  if (res.code === 0) return null;
  return (res.stderr.trim() || res.stdout.trim()).split('\n').at(-1) ||
    `exit ${res.code}`;
}

/**
 * Herdr after `up` (`config.herdr`: `mode`). After a start (`running` false): a listed machine is
 * updated (a new container has no herdr-core in it); one not listed is added (`auto`, or `prompt`
 * answered yes on a terminal) or its `hc machine add` line is a hint. On a running sandbox only a
 * missing machine is acted on, and `off` or `prompt` off a terminal print nothing. `hc` missing
 * or unreadable: nothing. Prints `  herdr: …` lines and warnings; returns the hint rows. Never
 * fails.
 */
export async function herdrAfterUp(
  deps: Deps,
  name: string,
  mode: HerdrMode,
  running: boolean,
): Promise<Hint[]> {
  const listed = await herdrListed(deps.runner, name);
  if (listed === null) return [];
  const machine = herdrMachineName(name);
  if (listed) {
    if (running) return [];
    const why = await runHc(deps.runner, ['machine', 'update', machine]);
    if (why === null) {
      deps.out(`  herdr: updated ${machine}`);
      return [];
    }
    deps.err(warning(`hc machine update ${machine} failed: ${why}`));
    return [[`hc machine update ${machine}`, 'update it in Herdr']];
  }
  const addHint: Hint = [herdrAddCommand(deps.self, name), 'add it to Herdr'];
  if (mode === 'prompt' && deps.isTty) {
    const answer =
      (await deps.ask(`Add this sandbox to Herdr as ${machine}? [Y/n] `))
        ?.trim().toLowerCase();
    if (answer !== '' && answer !== 'y' && answer !== 'yes') return [addHint];
  } else if (mode !== 'auto') {
    return running ? [] : [addHint];
  }
  const why = await runHc(deps.runner, [
    'machine',
    'add',
    '--name',
    machine,
    '--install',
    '--via',
    herdrVia(deps.self, name),
  ]);
  if (why === null) {
    deps.out(`  herdr: added as ${machine}`);
    return [];
  }
  deps.err(warning(`hc machine add ${machine} failed: ${why}`));
  return [addHint];
}

export function defaultDeps(): Deps {
  const home = Deno.env.get('HOME');
  if (!home) throw new SandboxError('HOME is not set');
  return {
    runner: realRunner,
    devcontainer: selfExecDevcontainerRunner,
    home,
    cwd: Deno.cwd(),
    out: (l) => console.log(l),
    err: (l) => console.error(l),
    platform: Deno.build.os,
    uid: Deno.uid(),
    gid: Deno.gid(),
    proxySource: fromFileUrl(new URL('../proxy', import.meta.url)),
    standalone: Deno.build.standalone,
    releasedProxyHash: readReleasedProxyHash(),
    isTty: Deno.stdin.isTerminal() && Deno.stdout.isTerminal(),
    ask: (q) => Promise.resolve(prompt(q.trimEnd())),
    env: (name) => Deno.env.get(name),
    self: selfCommand(Deno.execPath(), Deno.mainModule),
    fetch: (input, init) => fetch(input, init),
  };
}

/** The real path of `up`'s PATH (relative to `cwd`); it must be a directory. */
export async function resolveFolder(
  path: string,
  cwd: string = Deno.cwd(),
): Promise<string> {
  let real: string;
  try {
    real = await Deno.realPath(resolve(cwd, path));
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
      `${path} is not readable JSON; run "${PROG} up" again`,
    );
  }
}

/** Writes the proxy's GitHub token (0600 in the 0700 `secrets/`). */
async function writeCredential(
  paths: StatePaths,
  token: string,
): Promise<void> {
  await Deno.mkdir(paths.secretsDir, { recursive: true, mode: 0o700 });
  await Deno.chmod(paths.secretsDir, 0o700);
  await writeInPlace(paths.token, token + '\n', 0o600);
}

/** Every configured service credential besides GitHub's, read on the host. */
interface ServiceSecrets {
  claude: ClaudeCredential | null;
  /** The Jira token and the site's cloud id. */
  jira: { token: string; cloudId: string } | null;
  /** The Google login, as the one line of JSON the proxy is given. */
  gcloud: string | null;
  /** The Cloudflare API token. */
  cloudflare: string | null;
  /** Each custom service's token, by name. */
  custom: Record<string, string>;
}

/**
 * Reads every configured service credential (Claude, Jira and its site's cloud id, the Google
 * login, checked once at Google's token endpoint, Cloudflare, the custom services'), before anything is
 * written or started.
 */
async function readServiceSecrets(
  config: SandboxConfig,
  deps: Deps,
): Promise<ServiceSecrets> {
  const s = config.services;
  const claude = s.claude === undefined ? null : await readClaudeCredential(
    s.claude.credential.source,
    config.agents,
    deps,
  );
  const jira = s.jira === undefined ? null : {
    token: await readJiraCredential(s.jira.credential.source, deps),
    cloudId: await resolveCloudId(deps.fetch, s.jira.site),
  };
  let gcloud: string | null = null;
  if (s.gcloud !== undefined) {
    gcloud = await readGcloudCredential(s.gcloud.credential.source, deps);
    await checkGoogleLogin(deps.fetch, parseGoogleLogin(gcloud));
  }
  const cloudflare = s.cloudflare === undefined
    ? null
    : await readCloudflareCredential(s.cloudflare.credential.source, deps);
  const custom: Record<string, string> = {};
  for (const [name, c] of Object.entries(s.custom)) {
    custom[name] = await readCredential(
      c.credential.source,
      `services.${name}.credential.source`,
      deps,
    );
  }
  return { claude, jira, gcloud, cloudflare, custom };
}

/** The value of a configured service's secret file. */
function secretOf(secrets: ServiceSecrets, service: string): string | null {
  if (service === 'claude') return secrets.claude?.value ?? null;
  if (service === 'jira') return secrets.jira?.token ?? null;
  if (service === 'gcloud') return secrets.gcloud;
  if (service === 'cloudflare') return secrets.cloudflare;
  return secrets.custom[service] ?? null;
}

/**
 * The `credentials` entry of a configured service, with its placeholder (made for it, or kept
 * from the running policy).
 */
function entryFor(
  config: SandboxConfig,
  secrets: ServiceSecrets,
  service: string,
  placeholder: string,
): PolicyCredential {
  if (service === 'claude') return claudeEntry(placeholder);
  if (service === 'jira') {
    return jiraEntry(placeholder, config.services.jira!, secrets.jira!.cloudId);
  }
  if (service === 'gcloud') {
    return gcloudEntry(placeholder, config.services.gcloud!);
  }
  if (service === 'cloudflare') {
    return cloudflareEntry(placeholder, config.services.cloudflare!);
  }
  return customEntry(service, placeholder, config.services.custom[service]);
}

/** Entries in the policy's order: Claude, Cloudflare, gcloud, Jira, then the custom services by name. */
function sortEntries(entries: PolicyCredential[]): PolicyCredential[] {
  const order = ['claude', 'cloudflare', 'gcloud', 'jira'];
  const rank = (s: string) =>
    order.includes(s) ? order.indexOf(s) : order.length;
  return [...entries].sort((a, b) =>
    rank(a.service) - rank(b.service) ||
    (a.service < b.service ? -1 : a.service > b.service ? 1 : 0)
  );
}

/**
 * A new placeholder for each configured service: Claude's with its kind's prefix, the others
 * plain; each different from the GitHub one and from each other.
 */
function newPlaceholders(
  config: SandboxConfig,
  secrets: ServiceSecrets,
  github: string,
): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set([github]);
  for (const name of serviceNames(config.services)) {
    let ph: string;
    do {
      ph = name === 'claude'
        ? generateClaudePlaceholder(secrets.claude!.kind)
        : generatePlaceholder();
    } while (taken.has(ph));
    taken.add(ph);
    out.set(name, ph);
  }
  return out;
}

/**
 * Brings the service files in line with the policy's `entries`: each entry's secret (0600 in the
 * 0700 `secrets/services/`; a null value leaves the file as it is) and its placeholder (0444 in
 * `services/`, which the sandbox mounts read-only), and GitHub's placeholder as
 * `services/github`; files of services no longer listed go. The services whose secret file
 * changed.
 */
async function writeServiceFiles(
  paths: StatePaths,
  githubPlaceholder: string,
  entries: PolicyCredential[],
  values: Map<string, string | null>,
): Promise<string[]> {
  await Deno.mkdir(paths.secretsDir, { recursive: true, mode: 0o700 });
  await Deno.chmod(paths.secretsDir, 0o700);
  await Deno.mkdir(paths.serviceSecretsDir, { recursive: true, mode: 0o700 });
  await Deno.chmod(paths.serviceSecretsDir, 0o700);
  await Deno.mkdir(paths.servicePlaceholdersDir, { recursive: true });
  await Deno.chmod(paths.servicePlaceholdersDir, 0o755);
  const listed = new Set(entries.map((e) => e.service));
  const changed: string[] = [];
  await writePlaceholderFile(
    `${paths.servicePlaceholdersDir}/github`,
    githubPlaceholder,
  );
  for (const e of entries) {
    const value = values.get(e.service) ?? null;
    const secret = `${paths.serviceSecretsDir}/${e.service}`;
    if (value !== null && (await readSecret(secret)) !== value) {
      await writeInPlace(secret, value + '\n', 0o600);
      changed.push(e.service);
    }
    await writePlaceholderFile(
      `${paths.servicePlaceholdersDir}/${e.service}`,
      e.placeholder,
    );
  }
  for await (const f of Deno.readDir(paths.serviceSecretsDir)) {
    if (!listed.has(f.name)) {
      await removeIfExists(`${paths.serviceSecretsDir}/${f.name}`);
    }
  }
  for await (const f of Deno.readDir(paths.servicePlaceholdersDir)) {
    if (!listed.has(f.name) && f.name !== 'github') {
      await removeIfExists(`${paths.servicePlaceholdersDir}/${f.name}`);
    }
  }
  return changed;
}

/** A placeholder file (0444), rewritten only when its value differs. */
async function writePlaceholderFile(
  file: string,
  placeholder: string,
): Promise<void> {
  if ((await readSecret(file)) === placeholder) return;
  await removeIfExists(file);
  await Deno.writeTextFile(file, placeholder + '\n', { mode: 0o444 });
  await Deno.chmod(file, 0o444);
}

/**
 * Makes `path` an empty folder, mode 0555: mounted read-only over the home's `.devc-sbx/` and
 * `mount/` in the sandbox. Anything found in it is exit 1 (devc-sbx never writes there).
 */
async function ensureEmptyDir(path: string): Promise<void> {
  try {
    await Deno.mkdir(path, { mode: 0o555 });
  } catch (err) {
    if (!(err instanceof Deno.errors.AlreadyExists)) throw err;
  }
  const info = await Deno.lstat(path);
  if (!info.isDirectory) {
    throw new SandboxError(`${path} must be an empty folder`);
  }
  for await (const _ of Deno.readDir(path)) {
    throw new SandboxError(
      `${path} must be an empty folder (it hides parts of the home in the sandbox); empty it`,
    );
  }
  await Deno.chmod(path, 0o555);
}

async function removeIfExists(path: string): Promise<void> {
  await Deno.remove(path).catch((err) => {
    if (!isNotFound(err)) throw err;
  });
}

/** The suffix of the container `up` creates while it replaces a running sandbox's proxy. */
const PROXY_NEXT_SUFFIX = '-proxy-next';

/**
 * A sandbox's container in `role`. A `devc-sbx-<name>-proxy-next` left by a failed proxy swap
 * carries the proxy's labels and is never picked.
 */
function byRole(rows: ContainerRow[], role: string): ContainerRow | undefined {
  return rows.find((r) =>
    r.role === role && !r.name.endsWith(PROXY_NEXT_SUFFIX)
  );
}

/**
 * Brings a sandbox's forwarder in line with `ports` (the user files' `appPort`): created when
 * missing, replaced alone when it is not running, opens other ports or runs another proxy image,
 * removed with its network when there are none. Returns the lines to print, none when nothing
 * changed. The sandbox works without it, so a failure (a port in use) is a warning, and nothing
 * half-made is left for the next `up`.
 */
async function ensureForwarder(
  deps: Deps,
  docker: Docker,
  record: SandboxRecord,
  ports: readonly AppPort[],
  existing: ContainerRow | undefined,
): Promise<string[]> {
  const name = record.name;
  const names = resourceNames(name);
  const wanted = appPortsText(ports);
  try {
    if (ports.length === 0) {
      if (existing === undefined) return [];
      await docker.removeContainers([existing.id]);
      await docker.removeNetwork(names.hostNetwork);
      return ['ports closed'];
    }
    if (
      existing?.state === 'running' &&
      await docker.containerLabel(existing.id, LABEL_PORTS) === wanted &&
      await proxyImageDrift(deps, docker, existing.id) === null
    ) {
      return [];
    }
    const image = (await ensureProxyImage(deps, docker)).ref;
    if (existing !== undefined) await docker.removeContainers([existing.id]);
    await docker.ensureBridgeNetwork(names.hostNetwork, { [LABEL_NAME]: name });
    const subnets = await docker.networkSubnets(names.hostNetwork);
    const { publish, pairs } = forwardArgs(ports);
    await docker.must(
      [
        'create',
        '--name',
        names.forward,
        ...labelArgs({
          ...containerLabels(
            name,
            'forward',
            record.mode,
            record.folder,
            DEFAULT_PROFILE,
            record.home,
          ),
          [LABEL_PORTS]: wanted,
        }),
        '--network',
        names.hostNetwork,
        ...publish,
        // It spans two networks: it pipes connections and must never route between them.
        '--sysctl',
        'net.ipv4.ip_forward=0',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--read-only',
        image,
        'forward',
        // Only on the network Docker publishes from: the sandbox cannot connect to it.
        '--listen-net',
        subnets.join(','),
        '--to',
        names.sandbox,
        ...pairs,
      ],
      'creating the port forwarder',
    );
    await docker.must(
      ['network', 'connect', names.network, names.forward],
      'connecting the port forwarder to the sandbox',
    );
    await docker.must(['start', names.forward], 'starting the port forwarder');
    return ports.map(appPortLine);
  } catch (err) {
    if (!(err instanceof SandboxError)) throw err;
    try {
      await docker.removeIfExists(names.forward);
      await docker.removeNetwork(names.hostNetwork);
    } catch {
      // The warning below names the first problem; the next `up` tries again.
    }
    deps.err(
      warning(
        `appPort: no port is open (${err.message}); fix it and run "${
          commandFor('up', name, null)
        }"`,
      ),
    );
    return [];
  }
}

/** `--user` for the proxy on a Linux engine, where it must read the 0600 credential file. */
async function proxyUser(deps: Deps, docker: Docker): Promise<string | null> {
  if (deps.platform !== 'linux' || deps.uid === null || deps.gid === null) {
    return null;
  }
  if (await docker.isDesktop()) return null;
  return `${deps.uid}:${deps.gid}`;
}

/** The risky-settings warning, to stderr, once per run, naming the user file (`userPath`). */
function printWarnings(
  deps: Deps,
  risks: readonly Risk[],
  userPath: string | null,
): void {
  const risky = riskWarning(risks, basename(userPath ?? 'devc.jsonc'));
  if (risky !== null) deps.err(risky);
}

/** The risky settings recorded at the last `up`, or null when there is no record. */
async function savedRisks(paths: StatePaths): Promise<Risk[] | null> {
  try {
    const raw = JSON.parse(await Deno.readTextFile(paths.warnings));
    // An older up's "git repo, no freezes" risk: such repos are now frozen or refused.
    return Array.isArray(raw)
      ? (raw as Risk[]).filter((r) => !isLegacyRepoRisk(r))
      : null;
  } catch {
    return null;
  }
}

/** What the last `up` mounted as the workspace (`StatePaths.workspace`). */
export interface WorkspaceState {
  /** The workspace's path in the sandbox. */
  target: string;
  /** A volume sandbox's workspace volume. */
  volume?: string;
  /**
   * The user file's writable bind sources (real paths): folders this sandbox can write, inside
   * which a sandbox home is refused (`home.ts`).
   */
  userBinds?: string[];
}

/** Each path's real path (as given when it cannot be resolved), sorted, once each. */
async function realPaths(paths: readonly string[]): Promise<string[]> {
  const out = new Set<string>();
  for (const p of paths) {
    try {
      out.add(await Deno.realPath(p));
    } catch {
      out.add(p);
    }
  }
  return [...out].sort();
}

async function readWorkspaceState(
  paths: StatePaths,
): Promise<WorkspaceState | null> {
  try {
    const raw = JSON.parse(await Deno.readTextFile(paths.workspace));
    return typeof raw?.target === 'string' ? raw as WorkspaceState : null;
  } catch {
    return null;
  }
}

/** The `workspace:` line for volume mode. */
function volumeLine(volume: string, target: string): string {
  return `volume ${volume} at ${target} (nothing written to this machine)`;
}

/**
 * The user devcontainer layer: the global file, and for a sandbox made from a home the home's
 * file layered over it (devc's merge). `path` names it in messages: the one file's path, both
 * joined by ` + `, or null when there is none (`layer` then `{}`). `layers` are each file on its
 * own, for refusals that name the file a setting is in.
 */
interface UserDevcontainer {
  path: string | null;
  layer: ConfigObject;
  files: string[];
  layers: { path: string; layer: ConfigObject }[];
}

async function userDevcontainer(
  home: string,
  profile: string,
  sandboxHome: string | null = null,
  devcontainerDir: string | null = null,
): Promise<UserDevcontainer> {
  if (sandboxHome !== null) await assertHomeDevcontainer(sandboxHome, home);
  const global = await userDevcontainerPathForProfile(profile, home);
  const local = sandboxHome === null
    ? null
    : await homeDevcontainerPath(sandboxHome);
  const files = [global, local].filter((p): p is string => p !== null);
  const layers = [];
  for (const path of files) {
    let layer = await loadUserDevcontainer(path);
    if (path === global) refuseGlobalLocalFeatures(layer, path);
    else if (sandboxHome !== null && devcontainerDir !== null) {
      // Local Features resolve against the written config's folder (the state dir).
      layer = rewriteHomeLocalFeatures(
        layer,
        path,
        sandboxHome,
        devcontainerDir,
      );
    }
    layers.push({ path, layer });
  }
  return {
    path: files.length === 0 ? null : files.join(' + '),
    layer: layers.length === 1
      ? layers[0].layer
      : mergeConfigs(layers.map((l) => l.layer)),
    files,
    layers,
  };
}

/**
 * Guards the user devcontainer layer: with two files, each on its own first (a refusal names the
 * file it is in), then the merged layer, which is what the sandbox gets.
 */
async function guardUserDevcontainer(
  user: UserDevcontainer,
  ctx: GuardContext,
): Promise<Awaited<ReturnType<typeof guardUserLayer>>> {
  if (user.layers.length > 1) {
    for (const l of user.layers) await guardUserLayer(l.layer, l.path, ctx);
  }
  return await guardUserLayer(user.layer, user.path!, ctx);
}

/**
 * The config of a sandbox made from `sandboxHome` (null: the global config alone), after the
 * home is checked to be one no sandbox can have written.
 */
async function sandboxConfig(
  deps: Deps,
  sandboxHome: string | null,
  missing: 'error' | 'defaults' = 'error',
): Promise<LoadedConfig> {
  if (sandboxHome !== null) {
    await assertHomeTrusted(sandboxHome, deps.home);
    await assertHomeDevcontainer(sandboxHome, deps.home);
  }
  return await loadSandboxConfig(deps.home, sandboxHome, { missing });
}

/** `home: ~/some-sbx (volume; config: config.jsonc + .devc-sbx/config.jsonc)`. */
function homeLine(
  sandboxHome: string,
  mode: WorkspaceMode,
  files: string[],
  home: string,
): string {
  const shown = files.map((f) =>
    f.startsWith(`${sandboxHome}/`)
      ? f.slice(sandboxHome.length + 1)
      : basename(f)
  );
  return `home: ${tildePath(sandboxHome, home)} (${mode}; config: ${
    shown.length === 0 ? 'defaults' : shown.join(' + ')
  })`;
}

/** `home: ~/some-sbx at /sbx-home (read-only; …)`: the home's mount in the sandbox. */
function homeMountLine(sandboxHome: string, home: string): string {
  return `home: ${
    tildePath(sandboxHome, home)
  } at ${SANDBOX_HOME_TARGET} (read-only; ${HOME_CONFIG_DIR_NAME} and ${HOME_MOUNT_DIR} hidden)`;
}

/**
 * The home's `workspace.mode` when it no longer says what the sandbox was created as (the mode is
 * fixed then): the note `up` and `status` print, or null.
 */
function modeDrift(
  record: SandboxRecord,
  config: SandboxConfig,
): string | null {
  const mode = config.workspace.mode;
  if (mode === null || mode === record.mode) return null;
  return `workspace.mode: "${mode}" is not applied; the sandbox is ${record.mode} (fixed when created; ${PROG} rm then up)`;
}

/** {@link LABEL_CAPTURE}'s value on a proxy in the GitHub API capture mode. */
const CAPTURE_GITHUB_API = 'github-api';

/**
 * Whether `up` starts the proxy in the GitHub API capture mode: {@link CAPTURE_ENV} is `1`. Unset
 * or empty: no. Anything else is a usage error, so a typo never silently picks either.
 */
export function captureRequested(deps: Deps): boolean {
  const v = deps.env(CAPTURE_ENV);
  if (v === undefined || v === '') return false;
  if (v === '1') return true;
  throw usageError(`${CAPTURE_ENV} must be 1 or unset (got "${v}")`);
}

/** The warning lines `up` and `status` print while a sandbox's proxy is in the capture mode. */
export function captureWarningLines(name: string): string[] {
  return [
    warning(
      `GITHUB API CAPTURE IS ON for ${name}: the proxy forwards every api.github.com and uploads.github.com request with your real GitHub token, applying no rule, and logs each one.`,
    ),
    warning(
      `for the capture pass on a throwaway test repo only (devc-sbx/capture/github/capture.sh); end it with "${PROG} down ${name}" and an up without ${CAPTURE_ENV}.`,
    ),
  ];
}

export interface UpOptions {
  /** `--name`: the sandbox's name (default: the home's). */
  name?: string;
  /** `build`: replace a running sandbox instead of stopping at "already up". */
  rebuild?: boolean;
}

/**
 * Plans the home's `folder` where the sandbox mounts it: in host mode at the config's
 * `workspace.target` (`"host"`: no target), in volume mode at {@link HOST_FOLDER_TARGET}.
 */
async function planWithConfig(
  deps: Deps,
  folder: string,
  config: SandboxConfig,
  mode: WorkspaceMode,
): Promise<FolderPlan> {
  return await planFolder(folder, {
    home: deps.home,
    maxRepos: config.workspace.maxRepos,
    target: mode === 'volume'
      ? HOST_FOLDER_TARGET
      : config.workspace.target === HOST_TARGET
      ? undefined
      : config.workspace.target,
  });
}

/**
 * When the sandbox's gitconfig asks for relative worktrees (any `workspace.target` but `"host"`):
 * the offer to enable them in the frozen repos that lack them (the folder's and the user mounts').
 * Before any container starts; never throws.
 */
async function relativeWorktreesAtUp(
  deps: Deps,
  config: SandboxConfig,
  plan: FolderPlan | null,
  userMounts: readonly UserMountPlan[],
  paths: StatePaths,
): Promise<void> {
  if (config.workspace.target === HOST_TARGET) return;
  const repos: RelativeRepo[] = [
    ...(plan === null ? [] : plan.frozenGitDirs.map((g) => ({
      gitDir: g,
      label: repoName(plan.folder, g),
    }))),
    ...userMountRelativeRepos(userMounts, deps.home),
  ];
  await offerRelativeWorktrees(deps, repos, paths.relativeDeclined);
}

/** Exit 2: no sandbox has this name. */
function unknownSandbox(name: string): SandboxError {
  return usageError(`no sandbox named ${name}; "${PROG} ls" lists them`);
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await Deno.stat(path)).isDirectory;
  } catch {
    return false;
  }
}

/** An existing record `up` restarts: its home and its folder must still be there. */
async function assertRecordUsable(record: SandboxRecord): Promise<void> {
  const name = record.name;
  if (!(await isDirectory(homeConfigDir(record.home)))) {
    throw usageError(
      `sandbox "${name}" comes from the home ${record.home}, which is gone; "${PROG} rm ${name}" removes the sandbox`,
    );
  }
  if (!(await isDirectory(record.folder))) {
    throw usageError(
      `sandbox "${name}" mounts ${record.folder}, which no longer exists; "${PROG} rm ${name}" removes the sandbox`,
    );
  }
}

/** The record named `name`; `build` treats a damaged one as none. */
async function existingRecord(
  deps: Deps,
  name: string,
  rebuild: boolean | undefined,
): Promise<SandboxRecord | null> {
  try {
    return await readSandboxRecord(deps.home, name);
  } catch (err) {
    if (
      !rebuild || !(err instanceof SandboxError) ||
      err instanceof OlderRecordError
    ) {
      throw err;
    }
    return null;
  }
}

/** Where a record comes from, for the "name taken" refusal. */
function recordWhere(r: SandboxRecord): string {
  return `from the home ${r.home}`;
}

/**
 * Which sandbox `up [--path P] [--name NAME]` is about, before Docker is touched: its record (the
 * existing one, or the one a new sandbox gets) and whether it is new. `--name` of an existing
 * sandbox is that sandbox, from anywhere; otherwise the sandbox home holding P (default: the
 * current folder) makes (or names) the sandbox. `build` treats a damaged record as none.
 */
async function upTarget(
  deps: Deps,
  pathArg: string | undefined,
  opts: UpOptions,
): Promise<{ record: SandboxRecord; isNew: boolean }> {
  const where = pathArg === undefined
    ? deps.cwd
    : await resolveFolder(pathArg, deps.cwd);
  const sandboxHome = await findSandboxHome(where);
  if (sandboxHome === null) {
    if (opts.name !== undefined) {
      const existing = await existingRecord(
        deps,
        checkName(opts.name),
        opts.rebuild,
      );
      if (existing !== null) {
        await assertRecordUsable(existing);
        return { isNew: false, record: existing };
      }
    }
    throw usageError(
      `${where} is not in a sandbox home; run "${PROG} init --host" or "--volume" there to make one`,
    );
  }
  return await homeUpTarget(deps, sandboxHome, opts);
}

/**
 * `up` in the sandbox home `sandboxHome`: the sandbox named after the home (or `--name`). An
 * existing NAME is used as its record says; without `--name`, an existing sandbox of that name
 * must be this home's. A new sandbox takes the home's `workspace.mode` and mounts its `mount/`.
 */
async function homeUpTarget(
  deps: Deps,
  sandboxHome: string,
  opts: UpOptions,
): Promise<{ record: SandboxRecord; isNew: boolean }> {
  assertHomeAllowed(sandboxHome, deps.home);
  const name = opts.name !== undefined
    ? checkName(opts.name)
    : nameFromFolder(sandboxHome);
  const existing = await existingRecord(deps, name, opts.rebuild);
  if (existing !== null) {
    if (opts.name === undefined && existing.home !== sandboxHome) {
      throw usageError(
        `sandbox "${name}" is not this home's (${
          recordWhere(existing)
        }); use --name for a sandbox from ${sandboxHome}`,
      );
    }
    await assertRecordUsable(existing);
    return { isNew: false, record: existing };
  }
  const { config } = await sandboxConfig(deps, sandboxHome);
  const mount = homeMountDir(sandboxHome);
  let info: Deno.FileInfo | null = null;
  try {
    info = await Deno.lstat(mount);
  } catch { /* absent */ }
  if (info === null || !info.isDirectory) {
    throw usageError(
      `${mount}/ is ${
        info === null ? 'missing' : 'not a folder'
      }; create it (it is mounted at ${
        config.workspace.mode === 'volume'
          ? HOST_FOLDER_TARGET
          : config.workspace.target === HOST_TARGET
          ? 'its own path'
          : config.workspace.target
      })`,
    );
  }
  return {
    isNew: true,
    record: {
      name,
      mode: config.workspace.mode!,
      home: sandboxHome,
      folder: await Deno.realPath(mount),
    },
  };
}

/**
 * `up [--path P] [--name NAME]`: starts the sandbox of the home holding P (default: the current
 * folder), named after the home unless named; an existing sandbox restarts as it was created. A
 * running one (both containers) is brought in line with the config instead ({@link converge});
 * `build` replaces it.
 */
export async function up(
  deps: Deps,
  pathArg: string | undefined,
  opts: UpOptions = {},
): Promise<number> {
  const { record, isNew } = await upTarget(deps, pathArg, opts);
  const name = record.name;
  const volumeMode = record.mode === 'volume';
  const folder = record.folder;
  const sandboxHome = record.home;
  // No sandbox may mount a known home's .devc-sbx/ (nor the one this sandbox comes from), nor
  // its .devcontainer/ writable.
  const homeDirs = await knownHomeConfigDirs(deps.home, sandboxHome);
  const homeDevcDirs = await knownHomeDevcontainerDirs(deps.home, sandboxHome);
  assertFolderAllowed(folder, deps.home);
  assertFolderClearOfHomes(folder, homeDirs, homeDevcDirs);
  const profile = DEFAULT_PROFILE;
  const capture = captureRequested(deps);
  const loaded = await sandboxConfig(deps, sandboxHome);
  const { config, files: configFiles } = loaded;
  // Printed after the services line: a global profile the home's config replaces.
  const profileLines = redefinedProfileLines(
    loaded,
    (p) => tildePath(p, deps.home),
  );
  if (volumeMode && config.workspace.target === HOST_TARGET) {
    throw usageError(
      `${CONFIG_FILE}: workspace.target: "${HOST_TARGET}" is for a host-mode sandbox (mount/ at its own path); a volume sandbox needs a path such as ${DEFAULT_TARGET}`,
    );
  }
  const paths = statePaths(deps.home, name);
  const userFile = await userDevcontainer(
    deps.home,
    profile,
    sandboxHome,
    paths.devcontainerDir,
  );
  const devc = await devcFiles(userFile.files);
  const ports = parseAppPorts(
    userFile.layer.appPort,
    userFile.path ?? 'devc.jsonc',
  );
  // Printed under the heading: where the config comes from, and what of it is not applied.
  const headLines: string[] = [
    homeLine(sandboxHome, record.mode, configFiles, deps.home),
  ];
  const drift = modeDrift(record, config);
  if (drift !== null) headLines.push(drift);

  // The home's mount/ is walked and mounted in both modes: the workspace in host mode, at /host
  // in volume mode. The devcontainer CLI's local folder is the home in both. An
  // existing sandbox's folder that cannot be walked any more is refused only once it is known not
  // to be running (a running one gets it as a `needs build:` item).
  let plan: FolderPlan | null = null;
  let planError: SandboxError | null = null;
  try {
    plan = await planWithConfig(deps, folder, config, record.mode);
  } catch (err) {
    if (isNew || !(err instanceof SandboxError)) throw err;
    planError = err;
  }
  const localFolder = sandboxHome;
  const workspace: WorkspaceSpec | null = plan === null
    ? null
    : volumeMode
    ? volumeWorkspace(
      workspaceVolumeName(name),
      config.workspace.target,
      plan,
    )
    : hostWorkspace(plan);

  // The user file's guards and missing bind sources, before Docker is touched.
  const guardCtx: GuardContext | null = workspace === null ? null : {
    home: deps.home,
    folder: localFolder,
    containerFolder: workspace.workspaceFolder,
    ...ownedTargetsFor(plan, volumeMode ? config.workspace.target : null),
    homeConfigDirs: homeDirs,
    homeDevcontainerDirs: homeDevcDirs,
  };
  let risks: Risk[] = [];
  let userMounts: UserMountPlan[] = [];
  let userBinds: string[] = [];
  if (userFile.path !== null && guardCtx !== null) {
    const guarded = await guardUserDevcontainer(userFile, guardCtx);
    await assertBindSourcesExist(userFile.path, guarded.binds, sandboxHome);
    // Recorded at start (workspace.json): a sandbox home inside one is refused.
    userBinds = await realPaths(guarded.writable.map((b) => b.source));
    risks = [
      ...guarded.risks,
      ...(volumeMode
        ? []
        : initializeCommandRisks(userFile.layer, sandboxHome)),
    ];
    // The git repos the user file's writable binds reach: frozen like the folder's.
    userMounts = await planUserMounts(userFile.path, guarded, {
      home: deps.home,
      maxRepos: config.workspace.maxRepos,
    });
    assertUserMountsClear(
      userFile.path,
      guarded,
      userMounts,
      workspace === null ? [] : [workspace.workspaceMount, ...workspace.mounts],
    );
  }

  const docker = new Docker(deps.runner);
  await docker.assertRunning();

  const names = resourceNames(name);
  if (/[,"]/.test(paths.dir)) {
    throw usageError(
      `${paths.dir} holds a comma or quote and cannot be mounted`,
    );
  }

  const existing = await docker.containers(name);
  if (isNew && !opts.rebuild) {
    // Labelled resources without a record: not a sandbox `up` can restart as it was.
    if (
      existing.length > 0 || (await docker.volumes(name)).length > 0 ||
      await docker.networkExists(names.network)
    ) {
      throw damagedStateError();
    }
  }
  const proxyRow = byRole(existing, 'proxy');
  const sandboxRow = byRole(existing, 'sandbox');
  if (
    !opts.rebuild && !isNew && proxyRow?.state === 'running' &&
    sandboxRow?.state === 'running'
  ) {
    if (capture) {
      throw usageError(
        `${CAPTURE_ENV} applies when a sandbox starts, and ${name} is running; run "${PROG} down ${name}" first`,
      );
    }
    if (
      await docker.containerLabel(proxyRow.id, LABEL_CAPTURE) ===
        CAPTURE_GITHUB_API
    ) {
      for (const l of captureWarningLines(name)) deps.err(l);
    }
    printWarnings(deps, (await savedRisks(paths)) ?? risks, userFile.path);
    return await converge(deps, {
      name,
      record,
      headLines,
      profileLines,
      config,
      devc,
      plan,
      planError,
      userMounts,
      paths,
      docker,
      proxy: proxyRow,
      ports,
      forwarder: byRole(existing, 'forward'),
    });
  }
  if (planError !== null) throw planError;
  return await start(deps, {
    record,
    headLines,
    profileLines,
    userBinds,
    isNew,
    rebuild: opts.rebuild ?? false,
    config,
    userFile,
    devc,
    plan,
    workspace: workspace!,
    guardCtx: guardCtx!,
    userMounts,
    risks,
    paths,
    docker,
    existing,
    ports,
    capture,
  });
}

/** What {@link up} found, for a start. */
interface StartContext {
  record: SandboxRecord;
  /** Lines printed under the heading (the home, an unapplied `workspace.mode`). */
  headLines: string[];
  /** `profile "work" redefined by …` lines, printed after the services line. */
  profileLines: string[];
  /** The user file's writable bind sources (real paths), for `workspace.json`. */
  userBinds: string[];
  isNew: boolean;
  rebuild: boolean;
  /** Start the proxy in the GitHub API capture mode ({@link CAPTURE_ENV}). */
  capture: boolean;
  config: SandboxConfig;
  userFile: { path: string | null; layer: ConfigObject };
  devc: DevcFile | null;
  plan: FolderPlan | null;
  workspace: WorkspaceSpec;
  guardCtx: GuardContext;
  /** The user file's writable binds that hold repos, with their freezes. */
  userMounts: UserMountPlan[];
  risks: Risk[];
  paths: StatePaths;
  docker: Docker;
  /** The sandbox's containers, removed before the new ones start. */
  existing: ContainerRow[];
  /** The user files' `appPort`. */
  ports: AppPort[];
}

/** Starts a new or stopped sandbox (or replaces a running one, for `build`). */
/**
 * The proxy container's arguments after `docker run -d` (`start`) or `docker create` (the swap in
 * `converge`): one list, so the two cannot drift.
 */
function proxyContainerArgs(o: {
  containerName: string;
  labels: Record<string, string>;
  network: string;
  userArgs: string[];
  paths: StatePaths;
  image: string;
  internalSubnets: string[];
  capture: boolean;
}): string[] {
  return [
    '--name',
    o.containerName,
    ...labelArgs(o.labels),
    '--network',
    o.network,
    '--network-alias',
    PROXY_ALIAS,
    ...o.userArgs,
    '-v',
    `${PROXY_CACHE_VOLUME}:${PROXY_STATE_DIR}`,
    '--mount',
    `type=bind,source=${o.paths.policy},target=${PROXY_POLICY_PATH},readonly`,
    '--mount',
    `type=bind,source=${o.paths.secretsDir},target=${PROXY_SECRETS_DIR},readonly`,
    o.image,
    '--policy',
    PROXY_POLICY_PATH,
    '--state-dir',
    PROXY_STATE_DIR,
    '--listen',
    `:${PROXY_PORT}`,
    '--listen-net',
    o.internalSubnets.join(','),
    '--credential-file',
    `${PROXY_SECRETS_DIR}/github-token`,
    '--service-credentials-dir',
    PROXY_SERVICES_DIR,
    ...(o.capture ? ['--capture-github-api'] : []),
  ];
}

/** The CA certificate (PEM) the proxy `image` serves, from the shared state volume. */
async function readProxyCa(
  docker: Docker,
  image: string,
  userArgs: string[],
): Promise<string> {
  // Docker gives an empty volume the image directory's owner at every mount, not only the first,
  // which would undo `start`'s chown to the host user; `nocopy` keeps it. This run writes the CA,
  // so the volume is not empty for the mounts after it.
  const nocopy = userArgs.length > 0 ? ':nocopy' : '';
  const pem = await docker.must(
    [
      'run',
      '--rm',
      ...userArgs,
      '-v',
      `${PROXY_CACHE_VOLUME}:${PROXY_STATE_DIR}${nocopy}`,
      image,
      'ca-cert',
      '--state-dir',
      PROXY_STATE_DIR,
    ],
    "reading the proxy's CA certificate",
  );
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new SandboxError('the proxy printed no CA certificate');
  }
  return pem;
}

async function start(deps: Deps, ctx: StartContext): Promise<number> {
  const { record, config, userFile, plan, workspace, guardCtx, paths, docker } =
    ctx;
  const name = record.name;
  const volumeMode = record.mode === 'volume';
  const folder = record.folder;
  const localFolder = record.home;
  const profile = DEFAULT_PROFILE;
  const names = resourceNames(name);
  const sandboxHome = record.home;
  const proxyLabels = {
    ...containerLabels(
      name,
      'proxy',
      record.mode,
      folder,
      profile,
      sandboxHome,
    ),
    ...(ctx.capture ? { [LABEL_CAPTURE]: CAPTURE_GITHUB_API } : {}),
  };
  const sandboxLabels = containerLabels(
    name,
    'sandbox',
    record.mode,
    folder,
    profile,
    sandboxHome,
  );
  let risks = ctx.risks;

  // Read before anything is removed or started: a failure leaves a running sandbox as it was.
  const token = await githubCredential(
    config.services.github.credential.source,
    deps,
  );
  const secrets = await readServiceSecrets(config, deps);
  // The sandbox exists from here on: before the first Docker resource is created.
  if (ctx.isNew) await writeSandboxRecord(deps.home, record);
  await docker.removeContainers(ctx.existing.map((r) => r.id));

  // The sandbox's devcontainer config, checked by the devcontainer CLI's own merged view (which
  // adds what Features and the image declare) before anything is started.
  await Deno.mkdir(paths.devcontainerDir, { recursive: true });
  await ensureEmptyDir(paths.empty);
  const placeholder = generatePlaceholder();
  const placeholders = newPlaceholders(config, secrets, placeholder);
  const entries = sortEntries(
    [...placeholders].map(([svc, ph]) => entryFor(config, secrets, svc, ph)),
  );
  await writeInPlace(
    `${paths.devcontainerDir}/Dockerfile`,
    dockerfileText(
      config.image,
      volumeMode ? workspace.workspaceFolder : null,
      {
        acli: config.services.jira !== undefined,
        gcloud: config.services.gcloud !== undefined,
      },
    ),
    0o644,
  );
  const sandboxSpec: SandboxSpec = {
    config,
    workspace,
    placeholder,
    network: names.network,
    containerName: names.sandbox,
    hostname: name,
    // The name and role labels are the devcontainer CLI's --id-label ones.
    labels: Object.fromEntries(
      Object.entries(sandboxLabels).filter(([k]) =>
        k !== LABEL_NAME && k !== LABEL_ROLE
      ),
    ),
    caCertPath: paths.caCert,
    gitconfigPath: paths.gitconfig,
    agentNotePath: paths.agentNote,
    loginEnvPath: paths.loginEnv,
    userLayer: userFile.layer,
    claudePlaceholder: placeholders.get('claude'),
    cloudflarePlaceholder: placeholders.get('cloudflare'),
    customPlaceholders: Object.fromEntries(
      Object.keys(config.services.custom).map((n) => [n, placeholders.get(n)!]),
    ),
    servicePlaceholdersPath: paths.servicePlaceholdersDir,
    policyTextPath: paths.policyText,
    serviceDetailsPath: paths.serviceDetailsDir,
    herdrVolume: herdrVolumeName(name),
    userMountFreezes: userMountSpecs(ctx.userMounts),
    homeMount: {
      source: await Deno.realPath(record.home),
      empty: paths.empty,
    },
  };
  const merged = buildDevcontainerConfig(sandboxSpec);
  const problems = mountSpecProblems(merged, localFolder);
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
    localFolder,
    '--config',
    paths.devcontainerJson,
    '--include-merged-configuration',
    '--include-features-configuration',
    '--id-label',
    `${LABEL_NAME}=${name}`,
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
      withUserMountsOwned(guardCtx, ctx.userMounts),
    ),
  ];
  await writeInPlace(paths.warnings, JSON.stringify(risks) + '\n', 0o644);

  const proxyImage = (await ensureProxyImage(deps, docker)).ref;

  // Host state. The sandbox mounts none of policy.json or secrets/.
  const policy = resolvePolicy(config, placeholder, entries);
  assertValidPolicy(policy);
  await writeInPlace(paths.policy, policyText(policy), 0o644);
  await ensureServiceDetailsDir(paths);
  await writePolicyFile(paths, policy, config);
  await writeCredential(paths, token);
  await writeServiceFiles(
    paths,
    placeholder,
    entries,
    new Map(entries.map((e) => [e.service, secretOf(secrets, e.service)])),
  );

  // Before any container starts.
  await relativeWorktreesAtUp(deps, config, plan, ctx.userMounts, paths);

  await docker.ensureInternalNetwork(names.network, {
    [LABEL_NAME]: name,
  });
  // The proxy listens only on its address in these subnets, so it is not reachable from other
  // containers on the default bridge network it joins for internet access.
  const internalSubnets = await docker.networkSubnets(names.network);
  await docker.ensureVolume(PROXY_CACHE_VOLUME, {});
  let createdVolume = false;
  if (volumeMode) {
    // Kept by `down`; `devc-sbx rm` removes it (by this label).
    const volume = workspaceVolumeName(name);
    createdVolume = !(await docker.volumeExists(volume));
    await docker.ensureVolume(volume, { [LABEL_NAME]: name });
  }
  // herdr-core's state and the Herdr app's layout; kept by `down`, removed by `rm` (by label).
  await docker.ensureVolume(herdrVolumeName(name), { [LABEL_NAME]: name });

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
        proxyImage,
        '-R',
        user,
        PROXY_STATE_DIR,
      ],
      'preparing the proxy state volume',
    );
  }

  const pem = await readProxyCa(docker, proxyImage, userArgs);
  await writeInPlace(paths.caCert, pem, 0o644);
  await writeInPlace(`${paths.devcontainerDir}/ca.crt`, pem, 0o644);

  await docker.must(
    [
      'run',
      '-d',
      ...proxyContainerArgs({
        containerName: names.proxy,
        labels: proxyLabels,
        network: names.network,
        userArgs,
        paths,
        image: proxyImage,
        internalSubnets,
        capture: ctx.capture,
      }),
    ],
    'starting the proxy',
  );
  if (ctx.capture) { for (const l of captureWarningLines(name)) deps.err(l); }
  // The proxy alone reaches the internet: the default bridge network as well as the internal one.
  // It does not listen there (--listen-net above), whichever happens first.
  await docker.must(
    ['network', 'connect', 'bridge', names.proxy],
    'connecting the proxy to the internet',
  );
  const detailsProblem = await writeServiceDetails(
    deps,
    docker,
    name,
    paths,
    policy,
    config,
    names.proxy,
  );
  if (detailsProblem !== null) {
    deps.err(`  service details not updated: ${detailsProblem}`);
  }

  if (plan !== null) await createHooksDirs(plan);
  await createUserMountHooksDirs(ctx.userMounts);

  printWarnings(deps, risks, userFile.path);
  const host = await hostGitIdentity(deps.runner, cacheRoot(deps.home));
  const identity = {
    name: config.git.name ?? host.name,
    email: config.git.email ?? host.email,
  };
  if (identity.name === undefined && identity.email === undefined) {
    deps.err(
      warning(
        `no git user.name/email in ${CONFIG_FILE} or your git config; set "git" in ${CONFIG_FILE} to commit in the sandbox`,
      ),
    );
  }
  await writeInPlace(
    paths.gitconfig,
    gitconfigText(identity, config.workspace.target !== HOST_TARGET),
    0o644,
  );
  // The same environment for login shells: herdr-core's terminals get only what one exports.
  // devc-sbx's own variables until the container runs; the rest is added below.
  await writeInPlace(
    paths.loginEnv,
    loginEnvText([], sandboxEnvFor(sandboxSpec)),
    0o644,
  );
  await writeInPlace(
    paths.agentNote,
    agentNoteFor(
      record.mode,
      workspace.workspaceFolder,
      config,
      ctx.userMounts.length > 0,
    ),
    0o644,
  );
  const state: WorkspaceState = {
    target: workspace.workspaceFolder,
    ...(volumeMode ? { volume: workspaceVolumeName(name) } : {}),
    ...(ctx.userBinds.length > 0 ? { userBinds: ctx.userBinds } : {}),
  };
  await writeInPlace(
    paths.workspace,
    JSON.stringify(state, null, 2) + '\n',
    0o644,
  );

  deps.err('Starting the sandbox…');
  const args = buildUpArgs({
    localFolder,
    worktree: false,
    rebuild: true,
    noCache: false,
    mergedConfigPath: paths.devcontainerJson,
    mode: 'zero-config',
    idLabels: [
      `${LABEL_NAME}=${name}`,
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
      `the sandbox did not start: ${why}. The proxy is still running; "${
        commandFor('down', name, await cwdName(deps))
      }" removes it.`,
    );
  }
  const containerEnv = await docker.containerEnv(String(outcome.containerId));
  const info: ContainerInfo = {
    containerId: String(outcome.containerId),
    remoteUser: String(outcome.remoteUser ?? 'root'),
    remoteWorkspaceFolder: String(
      outcome.remoteWorkspaceFolder ?? workspace.workspaceFolder,
    ),
    // `docker exec` gets these as -e pairs, which nothing else expands: `${containerEnv:PATH}`
    // left as written would be the exec's whole PATH, and not even `sh` would be found.
    remoteEnv: resolveRemoteEnv(
      merged,
      workspace.workspaceFolder,
      localFolder,
      containerEnv,
    ),
  };
  // Before Herdr is updated in the sandbox (`herdrAfterUp`): a core reads this once, when it
  // starts. In place, so the container's bind mount shows it.
  await writeInPlace(
    paths.loginEnv,
    loginEnvText(
      [],
      startedLoginEnv(sandboxSpec, containerEnv, info.remoteEnv),
    ),
    0o644,
  );
  await writeInPlace(
    paths.connection,
    JSON.stringify(info, null, 2) + '\n',
    0o644,
  );
  const jira = entries.find((e) => e.service === 'jira');
  const loginDue = jira !== undefined && (jira.groups ?? []).length > 0;
  const started: Applied = {
    ...appliedAtStart(config, ctx.devc, plan, secrets.claude?.kind ?? null),
    userMountsFrozen: ctx.userMounts.length > 0,
  };
  // Written before the login: the containers are up whatever it does, and a failed login leaves
  // a record the next `up` converges against (it logs in again) rather than damaged state.
  await writeApplied(
    paths.applied,
    loginDue ? { ...started, jiraLoginPending: true } : started,
  );
  if (loginDue) {
    // The proxy has the policy and the token: acli checks the placeholder online at login
    // (GET …/myself, which issue.read allows). With no group, every request would be refused:
    // no login until one is listed.
    await jiraLogin(
      (cmd) => deps.runner.run('docker', dockerExecArgv(info, { cmd })),
      jira.placeholder,
      config.services.jira!,
    );
    await writeApplied(paths.applied, started);
  }

  // `up` removed the old forwarder with the other containers; without ports, its network goes too.
  const hadForwarder = byRole(ctx.existing, 'forward') !== undefined;
  if (ctx.ports.length === 0 && hadForwarder) {
    await docker.removeNetwork(names.hostNetwork);
  }
  const portLines = await ensureForwarder(
    deps,
    docker,
    record,
    ctx.ports,
    undefined,
  );

  const fromCwd = await cwdName(deps);
  const replaced = ctx.rebuild && ctx.existing.length > 0;
  deps.out(`${replaced ? HEADING.rebuilt : HEADING.up} ${name}`);
  for (const l of ctx.headLines) deps.out(`  ${l}`);
  deps.out(`  ${homeMountLine(record.home, deps.home)}`);
  if (volumeMode) {
    deps.out(
      `  volume ${workspaceVolumeName(name)} at ${workspace.workspaceFolder}${
        createdVolume ? ' (empty)' : ''
      }`,
    );
  }
  if (plan !== null) deps.out(`  ${folderSummary(plan, deps.home)}`);
  for (const m of ctx.userMounts) deps.out(`  ${userMountLine(m, deps.home)}`);
  deps.out(`  services: ${servicesSummary(config)}`);
  for (const l of ctx.profileLines) deps.out(`  ${l}`);
  for (const l of portLines) deps.out(`  ${l}`);
  if (ctx.capture) {
    deps.out(
      '  capture: GitHub API, log-only (every API request forwarded with your token)',
    );
  }
  const missing = await missingRepos(
    (cmd) => deps.runner.run('docker', dockerExecArgv(info, { cmd })),
    workspace.workspaceFolder,
    config,
  );
  if (missing !== null) deps.out(missing);
  const exec = commandFor('exec', name, fromCwd);
  const hints: Hint[] = [
    [exec, 'open a shell'],
    ...await herdrAfterUp(deps, name, config.herdr, false),
  ];
  if (missing !== null) {
    hints.push([commandFor('clone', name, fromCwd), 'clone the missing repos']);
  } else if (
    volumeMode && createdVolume &&
    Object.keys(config.workspace.repos).length === 0
  ) {
    const repo = Object.keys(config.services.github.repos).filter((k) =>
      REPO_KEY_RE.test(k)
    ).sort()[0] ?? 'OWNER/REPO';
    hints.push([
      `${exec} -- git clone https://github.com/${repo} ${workspace.workspaceFolder}/${
        repo.slice(repo.indexOf('/') + 1)
      }`,
      'clone a repo into it',
    ]);
  }
  if (!volumeMode) {
    hints.push([
      commandFor('status', name, fromCwd),
      'rules, mounts and services in full',
    ]);
  }
  for (const l of hintLines(hints)) deps.out(l);
  return EXIT.ok;
}

/** `mount ~/sbx/acme/mount at /workspaces · 2 repos, 1 worktree frozen`. */
function folderSummary(plan: FolderPlan, home: string): string {
  const c = checkoutsOf(plan);
  const counts = checkoutCounts(c.repos, c.worktrees);
  return `mount ${tildePath(plan.folder, home)} at ${
    plan.layout.mode === 'host' ? 'its own path' : plan.workspaceFolder
  } · ${counts === 'no repos' ? counts : `${counts} frozen`}`;
}

/**
 * `github (2 repos, 1 pattern, 5 groups), claude, cloudflare (1 worker, 2 kv), gcloud (2 projects,
 * logging.read), jira (issue.read), sentry (2 rules)`;
 * `(no access)` for none. github's repos are its exact keys, its patterns its `owner/<prefix>*`
 * keys (none: left out); its groups count its account-level API groups and each key's (none:
 * left out).
 */
export function servicesSummary(config: SandboxConfig): string {
  const gh = config.services.github;
  const keys = Object.keys(gh.repos);
  const patterns = keys.filter((k) => REPO_PATTERN_RE.test(k)).length;
  const repos = keys.length - patterns;
  // API groups named: account-level ones plus each repo's.
  const groups = gh.allow.length +
    Object.values(gh.repos).reduce((n, r) => n + (r.allow?.length ?? 0), 0);
  const parts = [
    `github (${repos === 0 ? 'no repos' : plural(repos, 'repo')}${
      patterns === 0 ? '' : `, ${plural(patterns, 'pattern')}`
    }${groups === 0 ? '' : `, ${plural(groups, 'group')}`})`,
  ];
  if (config.services.claude !== undefined) parts.push('claude');
  const cloudflare = config.services.cloudflare;
  if (cloudflare !== undefined) {
    parts.push(`cloudflare (${cloudflareAccess(cloudflare)})`);
  }
  const gcloud = config.services.gcloud;
  if (gcloud !== undefined) {
    parts.push(
      gcloud.allow.length === 0 ? 'gcloud (no access)' : `gcloud (${
        [
          ...(gcloud.projects.length === 0
            ? []
            : [plural(gcloud.projects.length, 'project')]),
          ...(gcloud.artifacts.length === 0
            ? []
            : [plural(gcloud.artifacts.length, 'artifact repo')]),
          accessText(gcloud.allow),
        ].join(', ')
      })`,
    );
  }
  const jira = config.services.jira;
  if (jira !== undefined) parts.push(`jira (${accessText(jira.allow)})`);
  for (const [name, c] of Object.entries(config.services.custom)) {
    parts.push(`${name} (${accessText(c.allow)})`);
  }
  return parts.join(', ');
}

/** What {@link up} found, for a running sandbox. */
interface ConvergeContext {
  name: string;
  record: SandboxRecord;
  /** Lines printed under the heading (the home, an unapplied `workspace.mode`). */
  headLines: string[];
  /** `profile "work" redefined by …` lines, printed after the head lines. */
  profileLines: string[];
  config: SandboxConfig;
  devc: DevcFile | null;
  plan: FolderPlan | null;
  /** Why a bind sandbox's folder cannot be walked now (a `needs build:` item). */
  planError: SandboxError | null;
  /** The user file's writable binds that hold repos. */
  userMounts: UserMountPlan[];
  paths: StatePaths;
  docker: Docker;
  proxy: ContainerRow;
  /** The user files' `appPort`, and the forwarder there is for it. */
  ports: AppPort[];
  forwarder: ContainerRow | undefined;
}

/**
 * The agent note for a sandbox in `mode` with its workspace at `target`, built from `config` (the
 * config the sandbox was built with) and whether its user mounts' repos were frozen.
 */
function agentNoteFor(
  mode: SandboxMode,
  target: string,
  config: SandboxConfig,
  userMountsFrozen: boolean,
): string {
  return agentNoteText(mode, target, {
    userMountsFrozen,
    relativeWorktrees: config.workspace.target !== HOST_TARGET,
  });
}

/**
 * `up` on a running sandbox: the agent note brought up to date with this devc-sbx, from what the
 * sandbox was built with, in place (the sandbox binds it). True when it changed.
 */
async function refreshAgentNote(
  paths: StatePaths,
  record: SandboxRecord,
  applied: Applied,
  userMounts: readonly UserMountPlan[],
): Promise<boolean> {
  const ws = await readWorkspaceState(paths);
  if (ws === null) return false;
  let old: string;
  try {
    old = await Deno.readTextFile(paths.agentNote);
  } catch (err) {
    if (isNotFound(err)) return false;
    throw err;
  }
  const note = agentNoteFor(
    record.mode,
    ws.target,
    applied.config,
    applied.userMountsFrozen ?? userMounts.length > 0,
  );
  if (note === old) return false;
  await writeInPlace(paths.agentNote, note, 0o644);
  return true;
}

/** A credential file's value, or null when there is none. */
async function readSecret(path: string): Promise<string | null> {
  try {
    return (await Deno.readTextFile(path)).replace(/\n$/, '');
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

/**
 * `up` on a running sandbox: the config's live keys (service rules, egress, credentials) are
 * applied to the running proxy (policy.json and secrets/ rewritten in place, one SIGHUP), a
 * missing Herdr machine is added, and what needs a new container is listed. Never restarts
 * anything.
 */
async function converge(deps: Deps, ctx: ConvergeContext): Promise<number> {
  const { name, record, config, paths, docker } = ctx;
  const old = await readPolicy(paths.policy);
  const applied = await readApplied(paths.applied);
  if (
    old === null || applied === null ||
    !PLACEHOLDER_RE.test(String(old.placeholder)) ||
    !Array.isArray(old.credentials) ||
    old.credentials.some((c) =>
      !SERVICE_PLACEHOLDER_RE.test(String(c?.placeholder))
    )
  ) {
    throw damagedStateError();
  }
  // Every configured credential, read before anything is written.
  const token = await githubCredential(
    config.services.github.credential.source,
    deps,
  );
  const secrets = await readServiceSecrets(config, deps);
  const build = serviceBuildItems(
    applied,
    config,
    secrets.claude?.kind ?? null,
  );

  // The running placeholders are kept; a service that is a build item keeps its running entry
  // (or has none yet) and its secret file as it is.
  const running = new Map(old.credentials.map((c) => [c.service, c]));
  const entries: PolicyCredential[] = [];
  const values = new Map<string, string | null>();
  for (
    const svc of new Set([...running.keys(), ...serviceNames(config.services)])
  ) {
    const was = running.get(svc);
    if (build.has(svc)) {
      if (was !== undefined) {
        entries.push(was);
        values.set(svc, null);
      }
      continue;
    }
    if (was === undefined) throw damagedStateError();
    entries.push(entryFor(config, secrets, svc, was.placeholder));
    values.set(svc, secretOf(secrets, svc));
  }
  const policy = resolvePolicy(config, old.placeholder, sortEntries(entries));
  assertValidPolicy(policy);
  const lines: string[] = [];
  let written = false;
  if (policyText(policy) !== policyText(old)) {
    await writeInPlace(paths.policy, policyText(policy), 0o644);
    await writePolicyFile(
      paths,
      policy,
      appliedAfterLive(applied, config).config,
    );
    for (const c of policyChanges(old, policy)) {
      lines.push(`  policy updated: ${c}`);
    }
    written = true;
  }
  if ((await readSecret(paths.token)) !== token) {
    await writeCredential(paths, token);
    lines.push('  credential updated: github');
    written = true;
  }
  for (
    const svc of await writeServiceFiles(
      paths,
      policy.placeholder,
      policy.credentials,
      values,
    )
  ) {
    lines.push(`  credential updated: ${svc}`);
    written = true;
  }
  // An out-of-date proxy is replaced (the new one reads the files at start), unless it runs the
  // GitHub API capture pass or the new image's CA is not the sandbox's: those need build.
  let proxyItem: string | null = null;
  let swapped = false;
  const drift = await proxyImageDrift(deps, docker, ctx.proxy.id);
  if (drift !== null) {
    if (
      await docker.containerLabel(ctx.proxy.id, LABEL_CAPTURE) ===
        CAPTURE_GITHUB_API
    ) {
      proxyItem = proxyImageItem(drift);
    } else {
      const res = await swapProxy(deps, ctx, drift, written);
      if ('line' in res) {
        lines.push(res.line);
        swapped = true;
      } else {
        proxyItem = res.item;
      }
    }
  }
  if (written && !swapped) await docker.signal(ctx.proxy.id, 'HUP');
  if (
    policyText(policy) !== policyText(old) ||
    await serviceDetailsEmpty(paths)
  ) {
    const problem = await writeServiceDetails(
      deps,
      docker,
      name,
      paths,
      policy,
      appliedAfterLive(applied, config).config,
    );
    if (problem !== null) {
      lines.push(`  service details not updated: ${problem}`);
    }
  }
  const was = applied.config.services.jira;
  const now = config.services.jira;
  let loggedIn = false;
  if (
    !build.has('jira') && was !== undefined && now !== undefined &&
    now.allow.length > 0 &&
    (applied.jiraLoginPending === true || was.site !== now.site ||
      was.email !== now.email || was.allow.length === 0)
  ) {
    // acli's stored login names the site and email (and none was made without a group, nor
    // by a start whose login failed): log in again, through the updated proxy. A failure
    // leaves applied.json as it was, so the next `up` tries again.
    const entry = policy.credentials.find((c) => c.service === 'jira')!;
    await jiraLogin(
      (cmd) => execCaptured(deps, name, cmd),
      entry.placeholder,
      now,
    );
    loggedIn = true;
  }

  if (await refreshAgentNote(paths, record, applied, ctx.userMounts)) {
    lines.push('  agent note updated (new agent sessions read it)');
  }

  for (
    const l of await ensureForwarder(
      deps,
      docker,
      record,
      ctx.ports,
      ctx.forwarder,
    )
  ) {
    lines.push(`  ${l}`);
  }

  // The running sandbox's gitconfig is the one it was built with.
  await relativeWorktreesAtUp(
    deps,
    applied.config,
    ctx.plan,
    ctx.userMounts,
    paths,
  );
  deps.out(`${HEADING.alreadyUp} ${name}`);
  for (const l of ctx.headLines) deps.out(`  ${l}`);
  for (const l of ctx.profileLines) deps.out(`  ${l}`);
  for (const l of lines) deps.out(l);
  const missing = await missingRepos(
    (cmd) => execCaptured(deps, name, cmd),
    applied.config.workspace.target === HOST_TARGET
      ? record.folder
      : applied.config.workspace.target,
    config,
  );
  if (missing !== null) deps.out(missing);
  const hints = await herdrAfterUp(deps, name, config.herdr, true);
  if (missing !== null) {
    hints.push([
      commandFor('clone', name, await cwdName(deps)),
      'clone the missing repos',
    ]);
  }
  const folderLabel = tildePath(record.folder, deps.home);
  const items = buildItems(applied, {
    config,
    devc: ctx.devc,
    folder: ctx.planError !== null
      ? { error: ctx.planError.message }
      : checkoutsOf(ctx.plan),
    folderLabel,
    claudeKind: secrets.claude?.kind ?? null,
  });
  if (proxyItem !== null) items.push(proxyItem);
  if (items.length > 0) {
    deps.out('  needs build:');
    for (const i of items) deps.out(`    ${i}`);
    hints.push([
      commandFor('build', name, null),
      'rebuild with these changes',
    ]);
  }
  for (const l of hintLines(hints)) deps.out(l);
  const after = appliedAfterLive(applied, config);
  if (loggedIn) delete after.jiraLoginPending;
  // A record from before `appPort` was read takes the settings' hash while the files are the ones
  // it was built with, so a later `appPort` is no build item.
  if (sameDevc(applied.devc, ctx.devc)) after.devc = ctx.devc;
  await writeApplied(paths.applied, after);
  return EXIT.ok;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * What changed between two policies, one line each: a repo's push rules (`acme/api now pushes
 * feature/*`), a repo added or removed, and otherwise the new `status` line for what changed.
 */
export function policyChanges(old: Policy, now: Policy): string[] {
  const out: string[] = [];
  const was = old.github.repos;
  const is = now.github.repos;
  const repos = [...new Set([...Object.keys(was), ...Object.keys(is)])].sort();
  for (const repo of repos) {
    const a = was[repo];
    const b = is[repo];
    if (a === undefined) out.push(`${repo} added (${repoText(b)})`);
    else if (b === undefined) out.push(`${repo} removed`);
    else if (
      !sameJson(a.tags, b.tags) || a.workflows !== b.workflows ||
      !sameJson(a.allow ?? [], b.allow)
    ) {
      out.push(`${repo}: ${repoText(b)}`);
    } else if (!sameJson(a.push, b.push)) {
      out.push(
        b.push.length === 0
          ? `${repo} now pushes nothing`
          : `${repo} now pushes ${b.push.map((p) => p.branch).join(', ')}`,
      );
    }
  }
  const other = (p: Policy) =>
    new Map(
      policyEntries(p).filter(([label]) =>
        label !== 'GitHub repos' && !(label in p.github.repos)
      ),
    );
  const before = other(old);
  const after = other(now);
  for (const [label, text] of after) {
    if (before.get(label) !== text) out.push(`${label}: ${text}`);
  }
  for (const label of before.keys()) {
    if (!after.has(label)) out.push(`${label}: none`);
  }
  const entriesBefore = new Map(old.credentials.map((c) => [c.service, c]));
  for (const c of now.credentials) {
    const w = entriesBefore.get(c.service);
    if (w === undefined) {
      out.push(`services.${c.service} added (${entryAccess(c)})`);
      continue;
    }
    if (!sameJson(w.hosts, c.hosts)) {
      out.push(`services.${c.service} hosts: ${c.hosts.join(', ')}`);
    }
    if (!sameJson(w.auth, c.auth)) {
      out.push(`services.${c.service} auth: ${authText(c.auth)}`);
    }
    if (!sameJson(w.groups, c.groups) || !sameJson(w.rules, c.rules)) {
      out.push(`services.${c.service} now allows ${entryAccess(c)}`);
    }
    if (c.cloudflare !== undefined && w.cloudflare !== undefined) {
      out.push(...cloudflareChanges(w.cloudflare, c.cloudflare));
    }
    for (const [k, v] of Object.entries(c.params ?? {})) {
      if (!sameJson(w.params?.[k], v)) {
        out.push(
          `services.${c.service} ${k}: ${Array.isArray(v) ? v.join(', ') : v}`,
        );
      }
    }
    for (const k of Object.keys(w.params ?? {})) {
      if (c.params?.[k] === undefined) {
        out.push(`services.${c.service} ${k}: none`);
      }
    }
  }
  for (const svc of entriesBefore.keys()) {
    if (!now.credentials.some((c) => c.service === svc)) {
      out.push(`services.${svc} removed`);
    }
  }
  return out;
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
  service: { site: string; email: string },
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
  pathArg: string | undefined,
  opts: UpOptions = {},
): Promise<number> {
  return await up(deps, pathArg, { ...opts, rebuild: true });
}

/**
 * The sandbox `[NAME]` names: `arg`, else the bind sandbox holding the current folder, else
 * `default`. A name that is not a valid one is an unknown sandbox (exit 2), before Docker.
 */
async function sandboxName(
  deps: Deps,
  arg: string | undefined,
): Promise<string> {
  const name = await resolveName(deps.home, deps.cwd, arg);
  if (!isValidName(name)) throw unknownSandbox(name);
  return name;
}

/**
 * The sandbox a bare `up` in the current folder starts: the one named after the home holding it
 * (for {@link commandFor}'s `up` and `build`); null when not in a home.
 */
async function cwdUpName(deps: Deps): Promise<string | null> {
  try {
    const h = await findSandboxHome(deps.cwd);
    return h === null ? null : nameFromFolder(h);
  } catch {
    return null;
  }
}

/** The sandbox the current folder names (for {@link commandFor}); null when it cannot tell. */
async function cwdName(deps: Deps): Promise<string | null> {
  try {
    return await resolveName(deps.home, deps.cwd);
  } catch {
    return null;
  }
}

/**
 * The record of sandbox `name`, or null for one whose record is missing or damaged but whose
 * labelled containers, volumes or network exist. Neither: exit 2 (no such sandbox). An older
 * record ({@link OlderRecordError}) is exit 2, or null with `older: 'allow'` (`rm`).
 */
async function knownSandbox(
  deps: Deps,
  docker: Docker,
  name: string,
  older: 'refuse' | 'allow' = 'refuse',
): Promise<SandboxRecord | null> {
  try {
    const record = await readSandboxRecord(deps.home, name);
    if (record !== null) return record;
  } catch (err) {
    if (err instanceof OlderRecordError && older === 'refuse') throw err;
    if (err instanceof SandboxError) return null; // damaged: it exists
    throw err;
  }
  if (
    (await docker.containers(name)).length > 0 ||
    (await docker.volumes(name)).length > 0 ||
    await docker.networkExists(resourceNames(name).network)
  ) {
    return null;
  }
  throw unknownSandbox(name);
}

/** Stops and removes the containers and the network; volumes and state are kept. */
export async function down(
  deps: Deps,
  nameArg: string | undefined,
): Promise<number> {
  const name = await sandboxName(deps, nameArg);
  const names = resourceNames(name);
  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  await knownSandbox(deps, docker, name);
  const rows = await docker.containers(name);
  await docker.removeContainers(rows.map((r) => r.id));
  await docker.removeNetwork(names.hostNetwork);
  const removedNetwork = await docker.removeNetwork(names.network);
  if (rows.length === 0 && !removedNetwork) {
    deps.out(`${HEADING.notRunning} ${name}`);
    return EXIT.ok;
  }
  deps.out(`${HEADING.down} ${name} (volumes and state kept)`);
  for (
    const l of hintLines([[
      commandFor('up', name, await cwdUpName(deps)),
      'start it again',
    ]])
  ) {
    deps.out(l);
  }
  return EXIT.ok;
}

/**
 * The version of the JSON documents `ls --json` and `connection` print. A consumer refuses one
 * it does not know; adding a field keeps it, removing or changing one bumps it.
 */
export const JSON_SURFACE_VERSION = 1;

/** One sandbox in `ls --json`; an older record is only its name and `older`. */
export type LsJsonEntry =
  | {
    name: string;
    mode: SandboxMode;
    home: string;
    folder: string;
    state: 'running' | 'stopped';
    /** The sandbox-role container's full id, else null. */
    containerId: string | null;
  }
  | { name: string; older: true };

/**
 * Lists every sandbox with a record: name, mode, state and workspace. With `json`, one JSON
 * document on stdout (`{version, sandboxes}`) and nothing else, no hints.
 */
export async function ls(
  deps: Deps,
  opts: { json?: boolean } = {},
): Promise<number> {
  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const records = await listSandboxEntries(deps.home);
  if (opts.json) {
    const sandboxes: LsJsonEntry[] = [];
    for (const r of records) {
      if ('older' in r) {
        sandboxes.push({ name: r.name, older: true });
        continue;
      }
      const containers = await docker.containers(r.name);
      const running = ['proxy', 'sandbox'].every((role) =>
        byRole(containers, role)?.state === 'running'
      );
      sandboxes.push({
        name: r.name,
        mode: r.mode,
        home: r.home,
        folder: r.folder,
        state: running ? 'running' : 'stopped',
        containerId: byRole(containers, 'sandbox')?.id ?? null,
      });
    }
    deps.out(JSON.stringify({ version: JSON_SURFACE_VERSION, sandboxes }));
    return EXIT.ok;
  }
  if (records.length === 0) {
    deps.out('No sandboxes.');
    for (
      const l of hintLines([
        [`${PROG} init --host`, 'make a sandbox home here (or --volume)'],
        [`${PROG} up`, 'then start its sandbox'],
      ])
    ) {
      deps.out(l);
    }
    return EXIT.ok;
  }
  const rows: string[][] = [['NAME', 'MODE', 'STATE', 'HOME']];
  for (const r of records) {
    const containers = await docker.containers(r.name);
    const running = ['proxy', 'sandbox'].every((role) =>
      byRole(containers, role)?.state === 'running'
    );
    rows.push([
      r.name,
      'older' in r ? '?' : r.mode,
      running ? 'running' : 'stopped',
      'older' in r ? '(older devc-sbx; rm it)' : tildePath(r.home, deps.home),
    ]);
  }
  const widths = [10, 8, 10].map((min, i) =>
    Math.max(min, ...rows.map((row) => row[i].length + 2))
  );
  for (const row of rows) {
    deps.out(
      row.map((cell, i) => i < widths.length ? cell.padEnd(widths[i]) : cell)
        .join(''),
    );
  }
  return EXIT.ok;
}

/** `policy`'s usage line (also in `devc-sbx policy --help`). */
export const POLICY_USAGE_LINE =
  `Usage: ${PROG} policy [SERVICE] [--name NAME] [--config] [--json]`;

export interface PolicyOptions {
  /** `--name`: the sandbox. */
  name?: string;
  /** `--config`: the rules config.jsonc would give, without a sandbox. */
  config?: boolean;
  /** `--json`: the ruleset as JSON. */
  json?: boolean;
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** `Dec 8 14:02`, local time. */
export function appliedText(d: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${two(d.getHours())}:${
    two(d.getMinutes())
  }`;
}

/**
 * The policy `up` would write for `config`, read from the config alone: fresh placeholders, no
 * credential read, and no Jira cloud id (the proxy keeps `{cloudId}`, `--allow-missing-params`).
 */
export function configPolicy(config: SandboxConfig): Policy {
  const s = config.services;
  const entries: PolicyCredential[] = [];
  if (s.claude !== undefined) {
    entries.push(claudeEntry(generateClaudePlaceholder('oauth')));
  }
  if (s.jira !== undefined) {
    const { params: _, ...entry } = jiraEntry(
      generatePlaceholder(),
      s.jira,
      '',
    );
    entries.push(entry);
  }
  if (s.gcloud !== undefined) {
    entries.push(gcloudEntry(generatePlaceholder(), s.gcloud));
  }
  if (s.cloudflare !== undefined) {
    entries.push(cloudflareEntry(generatePlaceholder(), s.cloudflare));
  }
  for (const [name, c] of Object.entries(s.custom)) {
    entries.push(customEntry(name, generatePlaceholder(), c));
  }
  return resolvePolicy(config, generatePlaceholder(), sortEntries(entries));
}

/** Runs `devc-sbx-proxy rules` through docker; its JSON, or exit 1 with the proxy's message. */
async function proxyRules(deps: Deps, args: string[]): Promise<Ruleset> {
  const res = await deps.runner.run('docker', args);
  if (res.code !== 0) {
    throw new SandboxError(
      `the proxy could not list its rules: ${
        firstLine(res.stderr) || `exit ${res.code}`
      }`,
    );
  }
  return JSON.parse(res.stdout) as Ruleset;
}

/** The first non-empty line of `s`, trimmed. */
function firstLine(s: string): string {
  return s.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
}

/**
 * `policy [SERVICE]`: the rules the sandbox's proxy enforces, printed by the proxy
 * (`devc-sbx-proxy rules`): a running proxy's own, else the proxy image's on the policy last
 * applied; with `--config`, on the policy config.jsonc would give. Without SERVICE, every
 * configured service with its applied groups; with it, every group it has, the applied ones
 * marked. Reads no credential.
 */
export async function policyCmd(
  deps: Deps,
  serviceArg: string | undefined,
  opts: PolicyOptions = {},
): Promise<number> {
  const docker = new Docker(deps.runner);
  let rs: Ruleset;
  let config: SandboxConfig | null;
  let meta: Pick<Ruleset, 'sandbox' | 'source' | 'applied_at'>;
  let applied: Date | null = null;
  if (opts.config) {
    // The config of the sandbox --name names, else of the sandbox home holding the current
    // folder, else the global one.
    let sandboxHome: string | null = null;
    if (opts.name !== undefined) {
      const r = isValidName(opts.name)
        ? await readSandboxRecord(deps.home, opts.name).catch(() => null)
        : null;
      sandboxHome = r?.home ?? null;
    } else {
      sandboxHome = await findSandboxHome(deps.cwd);
    }
    const loaded = (await sandboxConfig(deps, sandboxHome, 'defaults')).config;
    config = loaded;
    const doc = configPolicy(loaded);
    await docker.assertRunning();
    const proxyImage = (await ensureProxyImage(deps, docker)).ref;
    rs = await proxyRules(deps, [
      'run',
      '--rm',
      proxyImage,
      'rules',
      '--allow-missing-params',
      '--policy-json',
      policyText(doc),
    ]);
    meta = { source: 'config' };
  } else {
    const name = await sandboxName(deps, opts.name);
    await docker.assertRunning();
    const record = await knownSandbox(deps, docker, name);
    const paths = statePaths(deps.home, name);
    let doc: string;
    try {
      doc = await Deno.readTextFile(paths.policy);
      applied = (await Deno.stat(paths.policy)).mtime;
    } catch (err) {
      if (!isNotFound(err)) throw err;
      throw new SandboxError(
        `${name} has no policy yet; run "${
          commandFor('up', name, await cwdUpName(deps))
        }" first, or "${PROG} policy --config"`,
      );
    }
    config = (await readApplied(paths.applied))?.config ??
      (await sandboxConfig(deps, record?.home ?? null, 'defaults').catch(
        () => null,
      ))?.config ?? null;
    const proxy = byRole(await docker.containers(name), 'proxy');
    let fromRunning: Ruleset | null = null;
    if (proxy?.state === 'running') {
      const res = await deps.runner.run('docker', [
        'exec',
        proxy.id,
        'devc-sbx-proxy',
        'rules',
        '--policy',
        PROXY_POLICY_PATH,
      ]);
      if (res.code === 0) fromRunning = JSON.parse(res.stdout) as Ruleset;
      else if (/^usage: devc-sbx-proxy --policy/m.test(res.stderr)) {
        // A proxy started before `rules` existed: the current image's on the same policy.
        deps.err(
          `${PROG}: the running proxy predates "${PROG} policy"; these are the current proxy image's rules for its policy ("${PROG} build ${name}" updates it)`,
        );
      } else {
        throw new SandboxError(
          `the proxy could not list its rules: ${
            firstLine(res.stderr) || `exit ${res.code}`
          }`,
        );
      }
    }
    if (fromRunning !== null) {
      rs = fromRunning;
      meta = { sandbox: name, source: 'running' };
    } else {
      const proxyImage = (await ensureProxyImage(deps, docker)).ref;
      rs = await proxyRules(deps, [
        'run',
        '--rm',
        proxyImage,
        'rules',
        '--policy-json',
        doc,
      ]);
      meta = {
        sandbox: name,
        source: proxy?.state === 'running' ? 'running' : 'applied',
      };
    }
    if (applied !== null) meta.applied_at = applied.toISOString();
  }
  const view = annotate(rs, config, meta);
  if (
    serviceArg !== undefined && !rulesetServiceNames(view).includes(serviceArg)
  ) {
    throw usageError(
      [
        `no service "${serviceArg}" in this policy (services: ${
          rulesetServiceNames(view).join(', ')
        })`,
        POLICY_USAGE_LINE,
        `Run "${PROG} policy --help" for details.`,
      ].join('\n'),
    );
  }
  if (opts.json) {
    deps.out(JSON.stringify(view, null, 2));
    return EXIT.ok;
  }
  const when = applied === null ? null : appliedText(applied);
  const lines = serviceArg === undefined
    ? summaryLines(view, when)
    : serviceLines(view, serviceArg, when)!;
  for (const l of lines) deps.out(l);
  return EXIT.ok;
}

/**
 * `status`'s `services:` block: per credentials entry, its hosts, auth form (never a value), the
 * sandbox env names (from `built`, the config the sandbox was built with) and its groups or rules
 * in full. Nothing when the policy has no entries. `tokenRows`: each entry also gets a `token:`
 * row after `auth:` naming its placeholder file in the sandbox, and Jira's auth is the bearer
 * form the sandbox sends, never the email (`policy.txt` only).
 */
export function serviceStatusLines(
  policy: Policy,
  built: SandboxConfig | null,
  tokenRows = false,
): string[] {
  if (policy.credentials.length === 0) return [];
  const out = ['  services:'];
  for (const c of policy.credentials) {
    let head = c.service;
    if (c.service === 'claude') {
      head += ` (${KIND_NAME[placeholderKind(c.placeholder)]})`;
    } else if (c.service === 'jira' && built?.services.jira !== undefined) {
      head += ` (${built.services.jira.site})`;
    }
    out.push(`    ${head}:`);
    const rows = credentialEntries(c, serviceEnvNames(c, built));
    if (tokenRows) {
      const at = rows.findIndex(([l]) => l === 'auth');
      // The sandbox sends Jira's placeholder as a bearer; the proxy sends Basic with the email.
      if (c.service === 'jira') rows[at] = ['auth', 'Authorization: Bearer'];
      rows.splice(at + 1, 0, ['token', `${SANDBOX_SERVICES_DIR}/${c.service}`]);
    }
    const width = Math.max(...rows.map(([l]) => l.length));
    for (const [label, text] of rows) {
      out.push(
        `      ${
          label === '' ? ' '.repeat(width + 1) : `${label}:`.padEnd(width + 1)
        } ${text}`,
      );
    }
  }
  return out;
}

/** The env names the sandbox sets to a credentials entry's placeholder (from `built`). */
function serviceEnvNames(
  c: PolicyCredential,
  built: SandboxConfig | null,
): string[] {
  if (c.service === 'claude') {
    return Object.keys(
      claudeEnv(placeholderKind(c.placeholder), '', built?.agents ?? []),
    );
  }
  if (c.service === 'jira') return [];
  if (c.service === 'cloudflare') return Object.keys(cloudflareEnv('', ''));
  if (c.service === 'gcloud') {
    return built?.services.gcloud === undefined
      ? []
      : Object.keys(gcloudEnv(built.services.gcloud));
  }
  return built?.services.custom[c.service]?.credential.target.env ?? [];
}

/**
 * The sandbox's `/etc/devc-sbx/policy.txt`: what it may do, from the lines `status` prints under
 * `policy:` and `services:` (`built`: the config the sandbox was built with, for env names), each
 * two spaces less indented, each service with its `token:` row; then the `details` list naming
 * the services whose details file exists (`details`, in order). No credential, placeholder or
 * secret path: only what `status` shows and the sandbox's own paths.
 */
export function policyFileText(
  policy: Policy,
  built: SandboxConfig | null,
  now: Date = new Date(),
  details: string[] = [],
): string {
  const lines = [
    "# What this sandbox may do. Written by devc-sbx on the user's computer from the user's",
    '# rules, and rewritten when they change: read it again rather than remembering it.',
    '# Anything not listed is refused; a refusal\'s message starts with "devc-sbx:".',
    `updated: ${now.toISOString().replace(/\.\d+Z$/, 'Z')}`,
    '',
    'policy:',
    ...indented(policySummary(policy), 2),
  ];
  const services = serviceStatusLines(policy, built, true);
  if (services.length > 0) {
    lines.push('', ...services.map((l) => l.slice(2)));
  }
  if (details.length > 0) {
    const width = Math.max(...details.map((d) => d.length)) + 2;
    lines.push(
      '',
      'details (how to call each service, its exact rules, an example):',
      ...details.map((d) =>
        `  ${d.padEnd(width)}${SANDBOX_SERVICE_DETAILS_DIR}/${
          detailsFileName(d)
        }`
      ),
    );
  }
  return lines.join('\n') + '\n';
}

/**
 * Writes {@link policyFileText} to the state file, in place (the sandbox binds it), listing the
 * details files that exist: GitHub first, then the credentials entries in policy order.
 */
async function writePolicyFile(
  paths: StatePaths,
  policy: Policy,
  built: SandboxConfig | null,
): Promise<void> {
  const present = new Set<string>();
  try {
    for await (const f of Deno.readDir(paths.serviceDetailsDir)) {
      present.add(f.name);
    }
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  const details = ['github', ...policy.credentials.map((c) => c.service)]
    .filter((svc) => present.has(detailsFileName(svc)));
  await writeUnlessSame(
    paths.policyText,
    policyFileText(policy, built, new Date(), details),
  );
}

/**
 * Writes `text` to `path` in place (0644), unless the file already holds the same text but for
 * its `updated:` line: an unchanged file keeps its mtime.
 */
async function writeUnlessSame(path: string, text: string): Promise<void> {
  const body = (t: string) => t.replace(/^updated: .*$/m, '');
  let was: string | null = null;
  try {
    was = await Deno.readTextFile(path);
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  if (was !== null && body(was) === body(text)) return;
  await writeInPlace(path, text, 0o644);
}

/** Makes the details directory (0755), which the sandbox binds; nothing in it is removed. */
async function ensureServiceDetailsDir(paths: StatePaths): Promise<void> {
  await Deno.mkdir(paths.serviceDetailsDir, { recursive: true });
  await Deno.chmod(paths.serviceDetailsDir, 0o755);
}

/** Whether the details directory holds no file (or does not exist). */
async function serviceDetailsEmpty(paths: StatePaths): Promise<boolean> {
  try {
    for await (const _ of Deno.readDir(paths.serviceDetailsDir)) return false;
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  return true;
}

/**
 * Writes each service's details file (`/etc/devc-sbx/services/<name>.txt` in the sandbox) from
 * the running proxy's rules for `policy` (`devc-sbx-proxy rules --policy-json`: the new policy,
 * whether or not the proxy has reloaded it), removes the files of services no longer in it, then
 * rewrites `policy.txt` so its `details` list names them. `built`: the config the sandbox was
 * built with. `proxy`: the proxy container (id or name) when known, else the running one is
 * looked up. When the rules cannot be read, the files are left as they are and the reason is
 * returned (else null); `policy.txt` is rewritten either way.
 */
async function writeServiceDetails(
  deps: Deps,
  docker: Docker,
  name: string,
  paths: StatePaths,
  policy: Policy,
  built: SandboxConfig | null,
  proxy: string | null = null,
): Promise<string | null> {
  await ensureServiceDetailsDir(paths);
  let problem: string | null = null;
  if (proxy === null) {
    const row = byRole(await docker.containers(name), 'proxy');
    proxy = row?.state === 'running' ? row.id : null;
  }
  if (proxy === null) {
    problem = 'proxy not running';
  } else {
    const res = await deps.runner.run('docker', [
      'exec',
      proxy,
      'devc-sbx-proxy',
      'rules',
      '--policy-json',
      policyText(policy),
    ]);
    let rs: Ruleset | null = null;
    if (res.code === 0) {
      try {
        rs = JSON.parse(res.stdout) as Ruleset;
      } catch {
        problem = "the proxy's rules are not JSON";
      }
    } else {
      problem = firstLine(res.stderr) || `exit ${res.code}`;
    }
    if (rs !== null) {
      const now = new Date();
      const inputs: DetailsInput[] = [];
      const githubRules = serviceRuleLines(rs, 'github');
      if (githubRules !== null) {
        inputs.push({
          service: 'github',
          repos: Object.keys(policy.github.repos),
          rules: githubRules,
          now,
        });
      }
      for (const c of policy.credentials) {
        const rules = serviceRuleLines(rs, c.service);
        if (rules === null) continue;
        inputs.push({
          service: c.service,
          credential: c,
          env: serviceEnvNames(c, built),
          ...(c.service === 'jira' && built?.services.jira !== undefined
            ? { site: built.services.jira.site }
            : {}),
          rules,
          now,
        });
      }
      const keep = new Set(inputs.map((i) => detailsFileName(i.service)));
      for (const i of inputs) {
        await writeUnlessSame(
          `${paths.serviceDetailsDir}/${detailsFileName(i.service)}`,
          serviceDetailsText(i),
        );
      }
      for await (const f of Deno.readDir(paths.serviceDetailsDir)) {
        if (!keep.has(f.name)) {
          await removeIfExists(`${paths.serviceDetailsDir}/${f.name}`);
        }
      }
    }
  }
  await writePolicyFile(paths, policy, built);
  return problem;
}

/** `rule`'s lines indented `indent` spaces. */
function indented(lines: string[], indent: number): string[] {
  return lines.map((l) => `${' '.repeat(indent)}${l}`);
}

/**
 * `status [NAME]`: the containers, the workspace, the repos, the services the proxy holds, the
 * Herdr machine and the policy; on a running sandbox, what in the config it does not match yet.
 * Reads no credential, starts nothing, and always exits 0 for a known sandbox.
 */
/**
 * `status` on a running sandbox whose proxy is out of date: a `config changed:` line when `up`
 * would replace it, else the `needs build:` item (a capture proxy; a present new image whose CA
 * differs from the sandbox's). Never pulls: the CA is read only from an image already here.
 */
async function statusProxySwap(
  deps: Deps,
  docker: Docker,
  paths: StatePaths,
  proxy: ContainerRow,
  drift: ProxyImageDrift,
): Promise<
  { item: string; change?: undefined } | { item?: undefined; change: string }
> {
  if (
    await docker.containerLabel(proxy.id, LABEL_CAPTURE) === CAPTURE_GITHUB_API
  ) {
    return { item: proxyImageItem(drift) };
  }
  if (await docker.imageExists(drift.want)) {
    const user = await proxyUser(deps, docker);
    const pem = await readProxyCa(
      docker,
      drift.want,
      user === null ? [] : ['--user', user],
    ).catch(() => null);
    if (pem !== null && pem !== await trustedCa(paths)) {
      return { item: proxyCaItem(drift) };
    }
  }
  return {
    change:
      `proxy image ${drift.want} (the sandbox's proxy runs ${drift.runs})`,
  };
}

export async function status(
  deps: Deps,
  nameArg: string | undefined,
): Promise<number> {
  const name = await sandboxName(deps, nameArg);
  const paths = statePaths(deps.home, name);

  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const record = await knownSandbox(deps, docker, name);
  const rows = await docker.containers(name);
  const proxy = byRole(rows, 'proxy');
  const sandbox = byRole(rows, 'sandbox');
  const sandboxRunning = sandbox?.state === 'running';
  const running = sandboxRunning && proxy?.state === 'running';

  deps.out(`${HEADING.status} ${name}`);
  for (const [role, r] of [['sandbox', sandbox], ['proxy', proxy]] as const) {
    deps.out(
      `  ${role}: ${r === undefined ? 'stopped' : `${r.state} (${r.name})`}`,
    );
  }
  if (
    proxy !== undefined &&
    await docker.containerLabel(proxy.id, LABEL_CAPTURE) === CAPTURE_GITHUB_API
  ) {
    deps.out(
      '  capture: GitHub API, log-only (every API request forwarded with your token)',
    );
    for (const l of captureWarningLines(name)) deps.err(l);
  }

  let config: SandboxConfig | null = null;
  let configError: string | null = null;
  const sandboxHome = record?.home ?? null;
  if (sandboxHome !== null) {
    try {
      const loaded = await sandboxConfig(deps, sandboxHome);
      config = loaded.config;
      deps.out(
        `  ${homeLine(sandboxHome, record!.mode, loaded.files, deps.home)}`,
      );
      for (
        const l of redefinedProfileLines(
          loaded,
          (p) => tildePath(p, deps.home),
        )
      ) deps.out(`  ${l}`);
      deps.out(`  ${homeMountLine(sandboxHome, deps.home)}`);
    } catch (err) {
      configError = err instanceof Error ? err.message : String(err);
      deps.out(`  home: ${tildePath(sandboxHome, deps.home)}`);
    }
  } else {
    configError = damagedStateError().message;
  }
  if (record !== null && config !== null) {
    const drift = modeDrift(record, config);
    if (drift !== null) deps.out(`  ${drift}`);
  }

  const saved = await readWorkspaceState(paths);
  // Printed after the user file is read: its frozen mounts follow the workspace lines.
  const wsOut: string[] = [];
  let plan: FolderPlan | null = null;
  let folderNow: FolderNow | null = null;
  let volumeTarget: string | null = null;
  const planNow = async (
    folder: string,
    mode: WorkspaceMode,
  ): Promise<{ plan: FolderPlan | null; now: FolderNow }> => {
    try {
      const p = config === null
        ? await planFolder(folder, {
          home: deps.home,
          target: mode === 'volume' ? HOST_FOLDER_TARGET : undefined,
        })
        : await planWithConfig(deps, folder, config, mode);
      return { plan: p, now: checkoutsOf(p) };
    } catch (err) {
      return {
        plan: null,
        now: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
  const reposLine = (now: FolderNow) => {
    if ('error' in now) return `  repos: cannot be sandboxed: ${now.error}`;
    const counts = checkoutCounts(now.repos, now.worktrees);
    return counts === 'no repos'
      ? '  repos: none'
      : `  repos: ${counts} (git settings read-only)`;
  };
  if (record === null) {
    wsOut.push(`  workspace: ${damagedStateError().message}`);
  } else if (record.mode === 'volume') {
    const volume = saved?.volume ?? workspaceVolumeName(name);
    volumeTarget = saved?.target ??
      (config === null || config.workspace.target === HOST_TARGET
        ? DEFAULT_TARGET
        : config.workspace.target);
    wsOut.push(
      `  workspace: ${volumeLine(volume, volumeTarget)}${
        (await docker.volumeExists(volume)) ? '' : ' (not created yet)'
      }`,
    );
    if (sandboxRunning) {
      for (const l of await unpushedBlock(deps, name, volumeTarget)) {
        wsOut.push(l);
      }
    } else {
      wsOut.push('    not pushed: unknown (the sandbox is not running)');
    }
    ({ plan, now: folderNow } = await planNow(record.folder, 'volume'));
    wsOut.push(
      `  ${HOST_FOLDER_TARGET}: ${record.folder} (files agents write there land on this machine)`,
    );
    wsOut.push(reposLine(folderNow));
  } else {
    const folder = record.folder;
    ({ plan, now: folderNow } = await planNow(folder, 'host'));
    const target = saved?.target ?? plan?.workspaceFolder;
    wsOut.push(
      `  workspace: ${folder} mounted at ${
        target === undefined || target === folder ? 'its own path' : target
      } (files agents write land on this machine)`,
    );
    wsOut.push(reposLine(folderNow));
  }

  let userRisks: Risk[] = [];
  let userPath: string | null = null;
  let devc: DevcFile | null = null;
  /** What `appPort` asks for; null when the files cannot be read. */
  let ports: AppPort[] | null = null;
  const userLines: string[] = [];
  if (config !== null) {
    try {
      const user = await userDevcontainer(
        deps.home,
        DEFAULT_PROFILE,
        sandboxHome,
        paths.devcontainerDir,
      );
      userPath = user.path;
      devc = await devcFiles(user.files);
      ports = parseAppPorts(user.layer.appPort, user.path ?? 'devc.jsonc');
      userLines.push(`  devc.jsonc: ${user.path ?? 'none'}`);
      if (user.path !== null) {
        const localFolder = sandboxHome!;
        const guarded = await guardUserDevcontainer(user, {
          home: deps.home,
          folder: localFolder,
          containerFolder: volumeTarget ?? plan?.workspaceFolder ??
            localFolder,
          ...ownedTargetsFor(plan, volumeTarget),
          homeConfigDirs: await knownHomeConfigDirs(deps.home, sandboxHome),
          homeDevcontainerDirs: await knownHomeDevcontainerDirs(
            deps.home,
            sandboxHome,
          ),
        });
        userRisks = [
          ...guarded.risks,
          ...(record?.mode === 'host'
            ? initializeCommandRisks(user.layer, localFolder)
            : []),
        ];
        for (
          const m of await planUserMounts(user.path, guarded, {
            home: deps.home,
            maxRepos: config.workspace.maxRepos,
          })
        ) {
          wsOut.push(`  ${userMountLine(m, deps.home)}`);
        }
      }
    } catch (err) {
      userLines.splice(
        0,
        userLines.length,
        `  devc.jsonc: ${err instanceof Error ? err.message : err}`,
      );
    }
  } else {
    userLines.push(`  config: ${configError}`);
  }
  for (const l of [...wsOut, ...userLines]) deps.out(l);
  const forwarder = byRole(rows, 'forward');
  const opened = forwarder === undefined
    ? ''
    : await docker.containerLabel(forwarder.id, LABEL_PORTS) ?? '';
  if (forwarder !== undefined) {
    const open = parseAppPorts(opened.split(',').filter(Boolean), LABEL_PORTS);
    deps.out(`  ports: ${forwarder.state} (${forwarder.name})`);
    for (const p of open) deps.out(`    ${appPortLine(p)}`);
  }
  printWarnings(deps, (await savedRisks(paths)) ?? userRisks, userPath);

  const policy = await readPolicy(paths.policy);
  if (policy !== null && Array.isArray(policy.credentials)) {
    const built = (await readApplied(paths.applied))?.config ?? config;
    for (const l of serviceStatusLines(policy, built)) deps.out(l);
  }
  let herdrMissing = false;
  if (sandboxRunning) {
    const listed = await herdrListed(deps.runner, name);
    if (listed !== null) {
      deps.out(`  herdr: ${listed ? herdrMachineName(name) : 'not added'}`);
      herdrMissing = !listed;
    }
  }
  if (policy !== null) {
    deps.out(
      proxy?.state === 'running' ? '  policy:' : '  policy: (from the last up)',
    );
    for (const l of indented(policySummary(policy), 4)) deps.out(l);
  }

  const hints: Hint[] = [];
  const upFromCwd = await cwdUpName(deps);
  if (!running) {
    hints.push([commandFor('up', name, upFromCwd), 'start it']);
  } else {
    const applied = await readApplied(paths.applied);
    let changes: string[] = [];
    // Applied by `up`, as the policy is, but no policy change.
    const portChanges: string[] = [];
    if (ports !== null) {
      const wanted = appPortsText(ports);
      if (wanted !== opened) {
        portChanges.push(
          `appPort is ${wanted || 'none'}; open now: ${opened || 'none'}`,
        );
      } else if (forwarder !== undefined && forwarder.state !== 'running') {
        portChanges.push('the port forwarder is not running');
      }
    }
    let items: string[] = [];
    if (config !== null && applied !== null) {
      changes = liveChanges(applied, config);
      items = buildItems(applied, {
        config,
        devc,
        folder: folderNow,
        folderLabel: record?.folder,
      });
    }
    const drift = await proxyImageDrift(deps, docker, proxy!.id);
    if (drift !== null) {
      const swap = await statusProxySwap(deps, docker, paths, proxy!, drift);
      if (swap.item !== undefined) items.push(swap.item);
      else changes.push(swap.change);
    }
    if (changes.length + portChanges.length > 0) {
      deps.out('  config changed:');
      for (const c of [...changes, ...portChanges]) deps.out(`    ${c}`);
    }
    if (items.length > 0) {
      deps.out('  needs build:');
      for (const i of items) deps.out(`    ${i}`);
    }
    const notes: string[] = [];
    if (changes.length > 0) {
      notes.push(
        changes.length === 1
          ? 'apply the policy change'
          : 'apply the policy changes',
      );
    }
    if (portChanges.length > 0) notes.push('update the open ports');
    if (herdrMissing && config !== null && config.herdr !== 'off') {
      notes.push('add it to Herdr');
    }
    if (notes.length > 0) {
      hints.push([commandFor('up', name, upFromCwd), notes.join(' and ')]);
    }
    if (items.length > 0) {
      hints.push([
        commandFor('build', name, upFromCwd),
        'rebuild with all changes',
      ]);
    }
  }
  for (const l of hintLines(hints)) deps.out(l);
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
 * one line per repo with something to push or commit; repos with nothing are omitted:
 * `<path>: 2 commits on <b>; <b> has no upstream; <b>'s upstream is gone; 4 uncommitted files`.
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
      if (upstream === '') cur.branches.push(`${branch} has no upstream`);
      else if (track === 'gone') {
        cur.branches.push(`${branch}'s upstream is gone`);
      } else if (ahead !== undefined) {
        cur.branches.push(
          `${plural(Number.parseInt(ahead, 10), 'commit')} on ${branch}`,
        );
      }
    } else if (f[0] === 'dirty' && cur !== undefined) {
      cur.dirty = Number.parseInt(f[1] ?? '', 10) || 0;
    }
  }
  const lines = repos
    .filter((r) => r.branches.length > 0 || r.dirty > 0)
    .map((r) => {
      const parts = [...r.branches];
      if (r.dirty > 0) parts.push(plural(r.dirty, 'uncommitted file'));
      return `${r.path}: ${parts.join('; ')}`;
    });
  if (lines.length > UNPUSHED_MAX_REPOS) {
    const more = lines.length - UNPUSHED_MAX_REPOS;
    return [
      ...lines.slice(0, UNPUSHED_MAX_REPOS),
      `… and ${plural(more, 'more repo')}`,
    ];
  }
  return lines;
}

/**
 * The running sandbox's unpushed work under `target`, as {@link unpushedLines}; an Error when it
 * could not be listed.
 */
async function unpushedWork(
  deps: Deps,
  name: string,
  target: string,
): Promise<string[] | Error> {
  let result: { code: number; stdout: string };
  try {
    result = await execCaptured(deps, name, [
      'sh',
      '-c',
      UNPUSHED_SCRIPT,
      'sh',
      target,
    ]);
  } catch (err) {
    return new Error(err instanceof Error ? err.message : String(err));
  }
  if (result.code !== 0) return new Error(`exit code ${result.code}`);
  return unpushedLines(result.stdout);
}

/**
 * `    not pushed:` and its lines (six spaces) for a running sandbox's volume; nothing when
 * nothing is unpushed.
 */
async function unpushedBlock(
  deps: Deps,
  name: string,
  target: string,
): Promise<string[]> {
  const work = await unpushedWork(deps, name, target);
  if (work instanceof Error) {
    return [`    not pushed: unknown (could not be listed: ${work.message})`];
  }
  return work.length === 0 ? [] : ['    not pushed:', ...indented(work, 6)];
}

/** An `rm` listing row: the kind padded to 9 characters, a space, the thing. */
function rmRow(kind: string, what: string): string {
  return `  ${kind.padEnd(9)} ${what}`;
}

/**
 * Removes the sandbox `name`: its containers and network, the volumes labelled with its name, its
 * Herdr machine and its state dir (the record with it); after listing them (and, for a volume
 * sandbox, the unpushed work) and asking. Never a bind sandbox's folder, the proxy's shared cache
 * or an unlabelled volume. Declined: exit 0, nothing removed.
 */
export async function rm(
  deps: Deps,
  nameArg: string | undefined,
  opts: { yes?: boolean } = {},
): Promise<number> {
  const name = await sandboxName(deps, nameArg);
  const names = resourceNames(name);
  const paths = statePaths(deps.home, name);
  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const record = await knownSandbox(deps, docker, name, 'allow');
  const rows = await docker.containers(name);
  const network = await docker.networkExists(names.network);
  const hostNetwork = await docker.networkExists(names.hostNetwork);
  const volumes = await docker.volumes(name);
  const machine = herdrMachineName(name);
  const herdr = (await herdrListed(deps.runner, name)) === true;
  let stateDir = true;
  try {
    await Deno.lstat(paths.dir);
  } catch {
    stateDir = false;
  }

  if (!opts.yes) {
    const workspaceVolume = workspaceVolumeName(name);
    const sandbox = byRole(rows, 'sandbox');
    deps.out(`This removes the sandbox ${name}:`);
    for (const r of [...rows].sort((a, b) => a.name < b.name ? -1 : 1)) {
      deps.out(rmRow('container', `${r.name} (${r.state})`));
    }
    if (network) deps.out(rmRow('network', names.network));
    if (hostNetwork) deps.out(rmRow('network', names.hostNetwork));
    // The workspace volume first, with what would be lost.
    const ordered = [
      ...volumes.filter((v) => v === workspaceVolume),
      ...volumes.filter((v) => v !== workspaceVolume),
    ];
    for (const v of ordered) {
      deps.out(rmRow('volume', v));
      if (v !== workspaceVolume) continue;
      if (sandbox?.state === 'running') {
        const target = (await readWorkspaceState(paths))?.target ??
          DEFAULT_TARGET;
        for (const l of await unpushedBlock(deps, name, target)) deps.out(l);
      } else {
        deps.out(
          `    not pushed: unknown (the sandbox is not running; "${
            commandFor('up', name, null)
          }" to check first)`,
        );
      }
    }
    if (herdr) deps.out(rmRow('herdr', machine));
    if (stateDir) deps.out(rmRow('state', paths.dir));
    if (record !== null) {
      deps.out(
        `The sandbox home ${record.home} and its ${HOME_MOUNT_DIR}/ are not touched.`,
      );
    }
    if (!deps.isTty) {
      throw usageError('not a terminal; rerun with --yes to remove these');
    }
    const answer = (await deps.ask('Remove these? [y/N] '))?.trim()
      .toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      deps.out('Nothing removed.');
      return EXIT.ok;
    }
  }

  await docker.removeContainers(rows.map((r) => r.id));
  await docker.removeNetwork(names.network);
  if (hostNetwork) await docker.removeNetwork(names.hostNetwork);
  await docker.removeVolumes(volumes);
  if (herdr) {
    const why = await runHc(deps.runner, ['machine', 'rm', machine]);
    if (why !== null) {
      deps.err(warning(`hc machine rm ${machine} failed: ${why}`));
    }
  }
  if (stateDir) await Deno.remove(paths.dir, { recursive: true });
  deps.out(`${HEADING.removed} ${name}`);
  return EXIT.ok;
}

/**
 * How to reach the running sandbox `name`, for devc-core's exec argv builder. `up` saves it only
 * once the container has fully started, so until then (or after a failed start) the saved one is
 * the previous container's, with placeholders the proxy no longer takes: `current` refuses that.
 */
export async function sandboxConnection(
  deps: Deps,
  name: string,
  current = false,
): Promise<ContainerInfo> {
  const paths = statePaths(deps.home, name);
  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  await knownSandbox(deps, docker, name);
  const sandbox = byRole(await docker.containers(name), 'sandbox');
  if (sandbox === undefined || sandbox.state !== 'running') {
    throw new SandboxError(
      `${name} is not running; start it with "${commandFor('up', name, null)}"`,
    );
  }
  let saved: Partial<ContainerInfo> = {};
  try {
    saved = JSON.parse(await Deno.readTextFile(paths.connection));
  } catch { /* fall back to the defaults below */ }
  if (current && saved.containerId !== sandbox.id) {
    throw new SandboxError(
      `${name} is still starting, or its last start failed; if no "up" is running, run "${
        commandFor('up', name, null)
      }"`,
    );
  }
  return {
    containerId: sandbox.id,
    remoteUser: saved.remoteUser ?? 'root',
    remoteWorkspaceFolder: saved.remoteWorkspaceFolder ?? DEFAULT_TARGET,
    remoteEnv: saved.remoteEnv ?? {},
  };
}

/** `devc-sbx connection`'s document: how to exec into the running sandbox, and its repo keys. */
export interface ConnectionJson extends ContainerInfo {
  version: number;
  name: string;
  /** From the sandbox's record; null only when the record is damaged. */
  mode: SandboxMode | null;
  home: string | null;
  folder: string | null;
  /** `services.github.repos`' keys in `applied.json` (patterns as written), sorted. */
  githubRepos: string[];
}

/**
 * `devc-sbx connection [NAME]`: one JSON document on stdout ({@link ConnectionJson}) for programs
 * that exec into the sandbox themselves. The NAME and the failures are `exec`'s, and one more: a
 * container whose `up` has not finished, since a program may keep what it is told here.
 */
export async function connection(
  deps: Deps,
  nameArg: string | undefined,
): Promise<number> {
  const name = await sandboxName(deps, nameArg);
  const info = await sandboxConnection(deps, name, true);
  let record: SandboxRecord | null = null;
  try {
    record = await readSandboxRecord(deps.home, name);
  } catch { /* damaged: running containers without a readable record */ }
  const applied = await readApplied(statePaths(deps.home, name).applied);
  const repos = applied?.config?.services?.github?.repos ?? {};
  const doc: ConnectionJson = {
    version: JSON_SURFACE_VERSION,
    name,
    mode: record?.mode ?? null,
    home: record?.home ?? null,
    folder: record?.folder ?? null,
    containerId: info.containerId,
    remoteUser: info.remoteUser,
    remoteWorkspaceFolder: info.remoteWorkspaceFolder,
    remoteEnv: info.remoteEnv,
    githubRepos: Object.keys(repos).sort(),
  };
  deps.out(JSON.stringify(doc));
  return EXIT.ok;
}

/** A shell (or `cmd`) in the sandbox, through devc-core's `docker exec` argv builder. */
export async function exec(
  deps: Deps,
  nameArg: string | undefined,
  cmd: string[],
): Promise<number> {
  const info = await sandboxConnection(deps, await sandboxName(deps, nameArg));
  const argv = dockerExecArgv(info, {
    interactive: true,
    tty: deps.isTty,
    cmd: cmd.length > 0 ? cmd : loginShellArgv(),
  });
  return await deps.runner.interactive('docker', argv);
}

/**
 * `up`'s `  workspace.repos: 3 of 14 not cloned` for the repos the workspace at `root` lacks; null
 * when it lacks none. Only a hint: a sandbox that does not answer gives none, never a failed `up`.
 */
async function missingRepos(
  run: SandboxRun,
  root: string,
  config: SandboxConfig,
): Promise<string | null> {
  try {
    const repos = await workspaceRepos(run, root, config.workspace.repos);
    const n = repos.filter((r) => r.state.kind === 'missing').length;
    return n === 0
      ? null
      : `  workspace.repos: ${n} of ${repos.length} not cloned`;
  } catch {
    return null;
  }
}

/** git's exit code, through `docker exec`, when Ctrl-C stopped it. */
const EXIT_INTERRUPTED = 130;

/**
 * `clone [NAME]`: clones, in the running sandbox, each `workspace.repos` entry of the config as it
 * is now whose path is missing or empty. Never touches what is there. Exit 1 when one is still
 * not there at the end.
 */
export async function clone(
  deps: Deps,
  nameArg: string | undefined,
): Promise<number> {
  const name = await sandboxName(deps, nameArg);
  const info = await sandboxConnection(deps, name, true);
  const record = await readSandboxRecord(deps.home, name);
  if (record === null) throw damagedStateError();
  const { config } = await sandboxConfig(deps, record.home);
  if (Object.keys(config.workspace.repos).length === 0) {
    throw usageError(
      `no repos to clone: workspace.repos is not set; add "repos": { "OWNER/REPO": "tools/REPO" } to "workspace" in ${
        tildePath(homeConfigPath(record.home), deps.home)
      }`,
    );
  }
  const applied = await readApplied(statePaths(deps.home, name).applied);
  const repos = await workspaceRepos(
    (cmd) => deps.runner.run('docker', dockerExecArgv(info, { cmd })),
    info.remoteWorkspaceFolder,
    config.workspace.repos,
  );

  let present = 0;
  let cloned = 0;
  let interrupted = false;
  const lines: string[] = [];
  const failed: string[] = [];
  for (const r of repos) {
    if (r.state.kind === 'repo') {
      present++;
      if (!isWantedRepo(r)) {
        lines.push(
          `  left as it is: ${r.path} (${
            r.state.origin === ''
              ? 'no origin remote'
              : `origin ${r.state.origin}`
          }), not ${r.repo}`,
        );
      }
      continue;
    }
    const at = `  not cloned: ${r.repo} at ${r.path}`;
    if (r.state.kind === 'other') {
      failed.push(`${at} (something else is there)`);
      continue;
    }
    if (interrupted) {
      failed.push(`${at} (interrupted)`);
      continue;
    }
    deps.err(`Cloning ${r.repo} into ${r.path}…`);
    // With a terminal git shows its progress and Ctrl-C reaches it, so it removes a half clone.
    const cmd = cloneCommand(r);
    const code = deps.isTty
      ? await deps.runner.interactive(
        'docker',
        dockerExecArgv(info, { interactive: true, tty: true, cmd }),
      )
      : (await deps.runner.run('docker', dockerExecArgv(info, { cmd }), {
        inherit: 'stderr',
      })).code;
    if (code === 0) {
      cloned++;
      lines.push(`  cloned ${r.repo} at ${r.path}`);
      continue;
    }
    interrupted = code === EXIT_INTERRUPTED;
    let why = interrupted ? 'interrupted' : `git clone: exit code ${code}`;
    if (!interrupted) {
      if (matchRepo(config.services.github.repos, r.repo) === null) {
        why += '; not in services.github.repos, so it must be public';
      } else if (
        applied !== null &&
        matchRepo(applied.config.services.github.repos, r.repo) === null
      ) {
        why += `; "${
          commandFor('up', name, await cwdUpName(deps))
        }" applies its services.github.repos entry first`;
      }
    }
    failed.push(`${at} (${why})`);
  }

  deps.out(`${HEADING.repos} ${name}`);
  for (const l of [...lines, ...failed]) deps.out(l);
  if (present > 0) deps.out(`  ${plural(present, 'repo')} already there`);
  if (cloned > 0 && record.mode === 'host') {
    // Like any repo made in the sandbox: frozen from the next start.
    for (
      const l of hintLines([[
        commandFor('build', name, await cwdUpName(deps)),
        "make the new repos' git settings read-only in the sandbox",
      ]])
    ) deps.out(l);
  }
  return failed.length === 0 ? EXIT.ok : EXIT.runtime;
}

/** `cmd` in the sandbox with its output captured (no terminal). */
export async function execCaptured(
  deps: Deps,
  name: string,
  cmd: string[],
): Promise<{ code: number; stdout: string; stderr: string }> {
  const info = await sandboxConnection(deps, name);
  return await deps.runner.run('docker', dockerExecArgv(info, { cmd }));
}

/**
 * `init --global`: writes each missing file of `~/.config/devc-sbx/`: `config.jsonc` and the user
 * devcontainer `devc.jsonc` (not when any user devcontainer candidate exists). Never overwrites;
 * exit 2 only when nothing was written.
 */
export async function init(deps: Deps): Promise<number> {
  let wrote = 0;
  const config = await initConfig(deps.home);
  const kept = (path: string) => deps.out(`Kept  ${path} (exists)`);
  if (config.wrote) {
    deps.out(`Wrote ${config.path}`);
    wrote++;
  } else {
    kept(config.path);
  }
  const dir = configDir(deps.home);
  const existing = await userDevcontainerCandidates(dir);
  if (existing.length > 0) {
    for (const p of existing) kept(p);
  } else {
    const path = `${dir}/devc.jsonc`;
    if (await writeNewFile(path, STARTER_USER_DEVCONTAINER)) {
      deps.out(`Wrote ${path}`);
      wrote++;
    } else {
      kept(path);
    }
  }
  if (wrote === 0) {
    throw usageError(`nothing written; edit the files in ${dir}/ instead`);
  }
  const hints: Hint[] = [
    ...(config.wrote
      ? [
        [
          `edit ${CONFIG_FILE}`,
          'list the services every sandbox may use',
        ] as Hint,
      ]
      : []),
    [`${PROG} init --host`, 'make a sandbox home in a folder (or --volume)'],
  ];
  for (const l of hintLines(hints)) deps.out(l);
  return EXIT.ok;
}

/**
 * `init --host|--volume [--path P]`: makes P (default: the current folder; created when missing)
 * a sandbox home: `.devc-sbx/config.jsonc` (the home starter, setting `workspace.mode`),
 * `.devcontainer/devc.jsonc` (unless a user devcontainer file is there, or still in `.devc-sbx/`)
 * and `mount/`. Refuses, before
 * writing anything, a folder that cannot be a home. Never overwrites; exit 2 when nothing was
 * written or made.
 */
export async function initHome(
  deps: Deps,
  mode: WorkspaceMode,
  pathArg: string | undefined,
): Promise<number> {
  const given = resolve(deps.cwd, pathArg ?? '.');
  const refusals = async (h: string) => {
    assertHomeAllowed(h, deps.home);
    await assertHomeTrusted(h, deps.home);
    await assertHomeNotNested(h, deps.home);
  };
  // A missing folder is checked as given before it is made, then again as its real path.
  if (!(await Deno.lstat(given).then(() => true, () => false))) {
    await refusals(given);
    await Deno.mkdir(given, { recursive: true });
  }
  const sandboxHome = await resolveFolder(given, deps.cwd);
  await refusals(sandboxHome);
  const configDirPath = homeConfigDir(sandboxHome);
  const devcDir = homeDevcontainerDir(sandboxHome);
  const mount = homeMountDir(sandboxHome);
  for (const p of [configDirPath, devcDir, mount]) {
    let info: Deno.FileInfo | null = null;
    try {
      info = await Deno.lstat(p);
    } catch { /* absent */ }
    if (info !== null && !info.isDirectory) {
      throw usageError(
        `${p} is ${
          info.isSymlink ? 'a link' : 'not a folder'
        }; a sandbox home needs it to be a folder`,
      );
    }
  }
  const name = nameFromFolder(sandboxHome);
  const show = (p: string) => tildePath(p, deps.home);
  let made = 0;
  const lines: string[] = [];
  const configPath = homeConfigPath(sandboxHome);
  if (await writeNewFile(configPath, homeStarterConfig(mode))) {
    lines.push(`Wrote ${show(configPath)}`);
    made++;
  } else {
    lines.push(`Kept  ${show(configPath)} (exists)`);
    let set: unknown = undefined;
    try {
      const raw = parseConfigText(
        await Deno.readTextFile(configPath),
        configPath,
      ) as { workspace?: { mode?: unknown } } | null;
      set = raw?.workspace?.mode;
    } catch { /* reported by up */ }
    if (set === undefined) {
      lines.push(
        `  ${CONFIG_FILE} does not set workspace.mode; add "workspace": { "mode": "${mode}" }`,
      );
    } else if (set !== mode) {
      lines.push(
        `  ${CONFIG_FILE} sets workspace.mode ${
          JSON.stringify(set)
        }; --${mode} was not applied`,
      );
    }
  }
  const existing = await userDevcontainerCandidates(
    devcDir,
    HOME_DEVCONTAINER_NAMES,
  );
  const old = await userDevcontainerCandidates(configDirPath);
  if (existing.length > 0) {
    for (const p of existing) lines.push(`Kept  ${show(p)} (exists)`);
  } else if (old.length > 0) {
    for (const p of old) {
      lines.push(
        `Kept  ${show(p)} (exists; move it to ${
          show(devcDir)
        }/devc.jsonc, where a home's devcontainer file now lives)`,
      );
    }
  } else {
    await Deno.mkdir(devcDir, { recursive: true });
    const path = `${devcDir}/devc.jsonc`;
    if (await writeNewFile(path, STARTER_HOME_DEVCONTAINER)) {
      lines.push(`Wrote ${show(path)}`);
      made++;
    }
  }
  try {
    await Deno.mkdir(mount);
    lines.push(`Made  ${show(mount)}/`);
    made++;
  } catch (err) {
    if (!(err instanceof Deno.errors.AlreadyExists)) throw err;
    lines.push(`Kept  ${show(mount)}/ (exists)`);
  }
  for (const l of lines) deps.out(l);
  if (made === 0) {
    throw usageError(
      `${sandboxHome} is already a sandbox home; edit ${configDirPath}/ instead`,
    );
  }
  const config = await loadSandboxConfig(deps.home, sandboxHome, {
    missing: 'defaults',
  }).then((c) => c.config).catch(() => null);
  const target = config?.workspace.target ?? DEFAULT_TARGET;
  const effective = config?.workspace.mode ?? mode;
  deps.out(
    `home: ${show(sandboxHome)} · sandbox ${name} · ${
      effective === 'host'
        ? `workspace: ${HOME_MOUNT_DIR}/ at ${
          target === HOST_TARGET ? 'its own path' : target
        }`
        : `workspace: a volume at ${target}; ${HOME_MOUNT_DIR}/ at ${HOST_FOLDER_TARGET}`
    }`,
  );
  const other = await readSandboxRecord(deps.home, name).catch(() => null);
  if (other !== null && other.home !== sandboxHome) {
    deps.out(
      `  a sandbox named ${name} already exists (from ${other.home}); start this one with up --name NAME`,
    );
  }
  const here = sandboxHome === (await Deno.realPath(deps.cwd).catch(() => ''));
  const hints: Hint[] = [
    [
      `clone repos into ${HOME_MOUNT_DIR}/`,
      effective === 'host'
        ? 'the workspace'
        : `handed over at ${HOST_FOLDER_TARGET}`,
    ],
    [
      `edit ${HOME_CONFIG_DIR_NAME}/${CONFIG_FILE}`,
      'settings for this home only',
    ],
    [
      `edit ${HOME_DEVCONTAINER_DIR}/devc.jsonc`,
      'container settings for this home only',
    ],
    [
      here ? `${PROG} up` : `${PROG} up --path ${show(sandboxHome)}`,
      'start its sandbox',
    ],
  ];
  for (const l of hintLines(hints)) deps.out(l);
  return EXIT.ok;
}

/**
 * Makes the proxy image ({@link proxyImageRef}) present and returns its ref and what it took:
 * `already here`, `pulled` or `built`. The checkout's local
 * image is built from the checkout when it is missing, or when its source label differs from
 * the checkout's source hash (or is absent); without a checkout, an existing one is used as is.
 * A released or overridden ref is pulled when missing, never built. Progress, the build log and
 * the pull's progress go to stderr.
 */
async function ensureProxyImage(
  deps: Deps,
  docker: Docker,
): Promise<{ ref: string; state: ProxyImageState }> {
  const ref = proxyImageRef(deps);
  if (!isLocalProxyImage(deps)) {
    if (await docker.imageExists(ref)) return { ref, state: 'already here' };
    deps.err(`Pulling the proxy image ${ref}…`);
    await docker.pull(ref);
    return { ref, state: 'pulled' };
  }
  let haveSource = true;
  try {
    await Deno.stat(`${deps.proxySource}/Dockerfile`);
  } catch {
    haveSource = false;
  }
  const label = await docker.imageLabel(ref, LABEL_SOURCE);
  if (!haveSource) {
    if (label === null) {
      throw new SandboxError(
        `the proxy image ${ref} is missing and there is no proxy source at ${deps.proxySource} to build it from`,
      );
    }
    return { ref, state: 'already here' };
  }
  const source = await proxySourceHash(deps.proxySource);
  if (label === source) return { ref, state: 'already here' };
  deps.err(
    label === null
      ? 'Building the proxy image (first run only)…'
      : 'Rebuilding the proxy image (its source changed)…',
  );
  await docker.build(ref, deps.proxySource, { [LABEL_SOURCE]: source });
  return { ref, state: 'built' };
}

/** What {@link ensureProxyImage} took to make the proxy image present. */
type ProxyImageState = 'already here' | 'pulled' | 'built';

/**
 * `devc-sbx pull`: makes the proxy image this devc-sbx uses present (as `up` does) and prints
 * `proxy image: <ref> (<state>)`. Reads no sandbox, config or credential.
 */
export async function pull(deps: Deps): Promise<number> {
  const docker = new Docker(deps.runner);
  await docker.assertRunning();
  const { ref, state } = await ensureProxyImage(deps, docker);
  deps.out(`proxy image: ${ref} (${state})`);
  return EXIT.ok;
}

/**
 * The source hash the proxy image this devc-sbx uses is built from: the embedded one for a
 * compiled devc-sbx's released image, the checkout's for its local image (when the source is
 * there); null when unknown or when `DEVC_SBX_PROXY_IMAGE` is set.
 */
async function wantedProxyHash(deps: Deps): Promise<string | null> {
  const override = deps.env(PROXY_IMAGE_ENV);
  if (override !== undefined && override !== '') return null;
  if (deps.standalone) return deps.releasedProxyHash;
  try {
    await Deno.stat(`${deps.proxySource}/Dockerfile`);
  } catch {
    return null;
  }
  return await proxySourceHash(deps.proxySource);
}

/** A running proxy that is not the proxy this devc-sbx uses: the ref it wants, the one it runs. */
interface ProxyImageDrift {
  want: string;
  runs: string;
}

/**
 * Whether a running proxy container is not the proxy this devc-sbx uses (after an upgrade, or a
 * checkout's proxy source change). With a known wanted source hash, by the container's source
 * label (its image's), whatever ref it was started from; otherwise by ref. Null when they match
 * or the container's is unknown.
 */
async function proxyImageDrift(
  deps: Deps,
  docker: Docker,
  proxyId: string,
): Promise<ProxyImageDrift | null> {
  const want = proxyImageRef(deps);
  const wantHash = await wantedProxyHash(deps);
  if (wantHash !== null) {
    const label = await docker.containerLabel(proxyId, LABEL_SOURCE);
    if (label === null || label === wantHash) return null;
  }
  const runs = await docker.containerImage(proxyId);
  if (runs === null || (wantHash === null && runs === want)) return null;
  return { want, runs };
}

/** The `needs build:` item for a drifted proxy `up` does not swap (a capture proxy). */
function proxyImageItem(d: ProxyImageDrift): string {
  return `proxy image is ${d.want}; the sandbox's proxy runs ${d.runs}`;
}

/** The `needs build:` item for a new proxy image whose CA the sandbox does not trust. */
function proxyCaItem(d: ProxyImageDrift): string {
  return `proxy image is ${d.want}; its CA differs from the sandbox's`;
}

/** The CA the sandbox trusts (written by `start`), or null when there is none. */
async function trustedCa(paths: StatePaths): Promise<string | null> {
  try {
    return await Deno.readTextFile(paths.caCert);
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * `up` on a running sandbox whose proxy is out of date (`drift`): the new proxy is created as
 * `devc-sbx-<name>-proxy-next` with `start`'s arguments, then swapped in for the old one. The
 * new process reads policy.json and secrets/ at start (no SIGHUP). Returns the
 * `proxy replaced:` line, or a `needs build:` item when the new image's CA differs from the one
 * the sandbox trusts. A failure before the old proxy is removed leaves it running.
 */
async function swapProxy(
  deps: Deps,
  ctx: ConvergeContext,
  drift: ProxyImageDrift,
  written: boolean,
): Promise<{ line: string } | { item: string }> {
  const { name, record, paths, docker } = ctx;
  const names = resourceNames(name);
  const next = `${names.proxy}-next`;
  let created = false;
  let image: string;
  try {
    image = (await ensureProxyImage(deps, docker)).ref;
    const user = await proxyUser(deps, docker);
    const userArgs = user === null ? [] : ['--user', user];
    const pem = await readProxyCa(docker, image, userArgs);
    if (pem !== await trustedCa(paths)) return { item: proxyCaItem(drift) };
    await docker.removeIfExists(next);
    const internalSubnets = await docker.networkSubnets(names.network);
    const labels = containerLabels(
      name,
      'proxy',
      record.mode,
      record.folder,
      DEFAULT_PROFILE,
      record.home,
    );
    await docker.must(
      [
        'create',
        ...proxyContainerArgs({
          containerName: next,
          labels,
          network: names.network,
          userArgs,
          paths,
          image,
          internalSubnets,
          capture: false,
        }),
      ],
      'creating the new proxy',
    );
    created = true;
  } catch (err) {
    if (created) await docker.removeIfExists(next).catch(() => {});
    // The running proxy stays: it takes the files `up` just wrote before this is reported.
    if (written) await docker.signal(ctx.proxy.id, 'HUP').catch(() => {});
    throw new SandboxError(
      `could not prepare the new proxy (${
        reasonOf(err)
      }); the running one is unchanged`,
    );
  }
  try {
    await docker.must(['rm', '-f', ctx.proxy.id], 'removing the old proxy');
    await docker.must(['rename', next, names.proxy], 'renaming the new proxy');
    await docker.must(['start', names.proxy], 'starting the new proxy');
    // As `start` does: the proxy alone reaches the internet.
    await docker.must(
      ['network', 'connect', 'bridge', names.proxy],
      'connecting the proxy to the internet',
    );
  } catch (err) {
    throw new SandboxError(
      `the sandbox has no working proxy (${reasonOf(err)}); run "${
        commandFor('build', name, null)
      }"`,
    );
  }
  return { line: `  proxy replaced: ${drift.runs} → ${image}` };
}
