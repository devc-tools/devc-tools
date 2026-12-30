// devc-sbx sandboxes for `devc web`, the `sandbox` kind of environment (`environment.ts`). See
// `.plans/archived/devc-web-sandboxes.md` and `.plans/design/devc-web-sandboxes.md`.
//
// devc web uses devc-sbx **as a program**, never as a library: `devc-sbx ls --json` lists the
// sandboxes, `devc-sbx connection NAME` says how to reach a running one (and which GitHub repos
// its proxy has rules for), `devc-sbx up --path HOME` starts one and `devc-sbx down NAME` stops
// it. Nothing here imports from `devc-sbx/`. A document whose `version` this module does not know
// turns the kind off, with one error line; no devc-sbx at all, and there is no sandbox kind.
//
// Discovery is `docker events` on the sandbox containers' label (`containers.ts`'s
// {@link DockerEvents}, shared with the devcontainers'): each event lists the sandboxes again.
// The sandboxes of another machine (`sandboxHosts`) are a {@link SandboxSource} of their own, every
// command of theirs through `ssh` (`ssh_host.ts`); their folders are {@link remoteFolder}s.
//
// The proxy container is never an environment. Every command runs through `docker exec`, its argv
// from devc-core's `dockerExecArgv` over `devc-sbx connection`'s fields: the same path
// `devc-sbx exec` takes. Terminals are on the default herdr-core's machine `devc-sbx-<name>`,
// which devc-sbx adds and updates itself.
//
// A sandbox project's folder is the sandbox's **home**. Its repos are found **in the sandbox**
// ({@link SandboxEnvironment.envRepos}) and every git read of them runs there (`git_env.ts`), in
// both modes: the host never runs git in a sandbox's `mount/`. A repo's folder is the host path
// the mount table maps it to: in host mode the workspace is the home's `mount/`; in volume mode
// the workspace is a Docker volume with no host path, so it is given a synthetic one
// ({@link sandboxVolumeFolder}) that exists nowhere on the host, and the home's `mount/` is at
// `/host` as it is.
//
// GitHub only through the sandbox's proxy: PR review runs the `gh-pr-*` recipes in the sandbox
// with its own `gh` ({@link sandboxPrBackend}), and Push is the sandbox's own `git push`
// (`git_env.ts`'s `pushInEnv`). The proxy's rules decide; devc web adds no gate.

import {
  type BridgeCapability,
  enablesWorktreeConfig,
  gitHubRepoOf,
  parseHead,
  parseOriginUrl,
  parsePrHead,
  type PolicyLine,
  serializePolicy,
  WORKTREE_CONFIG_REASON,
} from '@devc-tools/core/bridge.ts';
import {
  type ContainerInfo,
  type ContainerMount,
  loginShellArgv,
} from '@devc-tools/core/container.ts';
import {
  containerToHostPath,
  hostToContainerPath,
} from '@devc-tools/core/mount_paths.ts';
import { createHash } from 'node:crypto';
import { join } from 'jsr:@std/path';
import { sbxViaTail } from '../sbx_via.ts';
import {
  containerExecArgv,
  DockerEvents,
  dockerEventsArgs,
  type DockerRun,
  type DockerRunInput,
  EXEC_TIMEOUT_MS,
  inspectMounts,
  runDocker,
  runDockerInput,
} from './containers.ts';
import { containerHome, execFiles } from './container_files.ts';
import type {
  BridgeRun,
  DiscoveryHooks,
  EnvExec,
  EnvFiles,
  Environment,
  EnvironmentSource,
  ExecOutput,
  HcPlace,
  PrBackend,
  RunLimits,
  RunningSession,
} from './environment.ts';
import type { FileStamp, FileWatchOps } from './file_watch.ts';
import { FilesError } from './files.ts';
import type { MountedRepo } from './git_repo.ts';
import type { HostShell } from './env_host.ts';
import { HOST_PR_GRANTS, hostBuiltins, hostPrKey } from './pr_host.ts';
import {
  type ByteProc,
  type LineProc,
  runCapped,
  runText,
  spawnBytes,
  spawnLines,
} from './proc.ts';
import { parseRunningOutput, RUNNING_SCRIPT } from './sessions.ts';
import { CommandFailed, runCommandLines, startInDevcd } from './host_starts.ts';
import {
  HostRefused,
  type HostStatus,
  HostUnreachable,
  HostWatch,
  sshFailure,
  type SshHost,
} from './ssh_host.ts';

/** The JSON contract version this module reads (devc-sbx README, "For programs"). */
export const SBX_JSON_VERSION = 1;

/** The label every sandbox-role container carries (not the proxy's). */
export const SANDBOX_LABEL = 'devc-sbx.role=sandbox';

/** Where a volume-mode sandbox's mount/ is in it (devc-sbx's `HOST_FOLDER_TARGET`). */
export const SANDBOX_HOST_TARGET = '/host';

/** A sandbox as `devc-sbx ls --json` lists it (an older record is left out). */
export interface SbxListed {
  name: string;
  mode: 'host' | 'volume';
  /** The sandbox's home: its project's folder. */
  home: string;
  /** The home's `mount/`. */
  folder: string;
  state: 'running' | 'stopped';
  containerId: string | null;
}

/** `devc-sbx connection NAME`'s document. */
export interface SbxConnection extends ContainerInfo {
  name: string;
  mode: 'host' | 'volume' | null;
  home: string | null;
  folder: string | null;
}

/** A problem with a devc-sbx document, or with running devc-sbx. */
export class SbxError extends Error {
  constructor(message: string, readonly version = false) {
    super(message);
  }
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isAbs = (v: unknown): v is string => isStr(v) && v.startsWith('/');

/** The JSON object in `text`, its `version` checked; throws {@link SbxError}. */
function document(text: string, what: string): Record<string, unknown> {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new SbxError(`devc-sbx ${what}: not JSON`);
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    throw new SbxError(`devc-sbx ${what}: not a JSON object`);
  }
  const version = (doc as { version?: unknown }).version;
  if (version !== SBX_JSON_VERSION) {
    throw new SbxError(
      `devc-sbx ${what} speaks version ${
        JSON.stringify(version)
      }; this devc web reads version ${SBX_JSON_VERSION} (update devc or devc-sbx)`,
      true,
    );
  }
  return doc as Record<string, unknown>;
}

/** `devc-sbx ls --json`'s sandboxes; an older record or a malformed entry is left out. */
export function parseSbxList(text: string): SbxListed[] {
  const doc = document(text, 'ls --json');
  if (!Array.isArray(doc.sandboxes)) {
    throw new SbxError('devc-sbx ls --json: no "sandboxes" list');
  }
  const out: SbxListed[] = [];
  for (const s of doc.sandboxes as unknown[]) {
    if (typeof s !== 'object' || s === null) continue;
    const r = s as Record<string, unknown>;
    if (r.older === true || !isStr(r.name) || !validName(r.name)) continue;
    if (r.mode !== 'host' && r.mode !== 'volume') continue;
    if (!isAbs(r.home) || !isAbs(r.folder)) continue;
    if (r.state !== 'running' && r.state !== 'stopped') continue;
    out.push({
      name: r.name,
      mode: r.mode,
      home: r.home,
      folder: r.folder,
      state: r.state,
      containerId: isStr(r.containerId) && r.containerId !== ''
        ? r.containerId
        : null,
    });
  }
  return out;
}

/** `devc-sbx connection NAME`'s document; throws {@link SbxError} when it is not one. */
export function parseSbxConnection(text: string): SbxConnection {
  const doc = document(text, 'connection');
  const bad = (field: string) =>
    new SbxError(`devc-sbx connection: bad or missing "${field}"`);
  if (!isStr(doc.name)) throw bad('name');
  if (!isStr(doc.containerId) || doc.containerId === '') {
    throw bad('containerId');
  }
  if (!isStr(doc.remoteUser) || doc.remoteUser === '') throw bad('remoteUser');
  if (!isAbs(doc.remoteWorkspaceFolder)) throw bad('remoteWorkspaceFolder');
  const env = doc.remoteEnv ?? {};
  if (typeof env !== 'object' || env === null || Array.isArray(env)) {
    throw bad('remoteEnv');
  }
  const remoteEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) {
    if (isStr(v)) remoteEnv[k] = v;
  }
  return {
    name: doc.name,
    mode: doc.mode === 'host' || doc.mode === 'volume' ? doc.mode : null,
    home: isAbs(doc.home) ? doc.home : null,
    folder: isAbs(doc.folder) ? doc.folder : null,
    containerId: doc.containerId,
    remoteUser: doc.remoteUser,
    remoteWorkspaceFolder: doc.remoteWorkspaceFolder,
    remoteEnv,
  };
}

/** devc-sbx's sandbox names: lowercase letters, digits, `.`, `_` and `-`. */
function validName(name: string): boolean {
  return /^[a-z0-9][a-z0-9._-]*$/.test(name) && name.length <= 23;
}

/** A sandbox's environment id: `sbx-<name>`, the same across its rebuilds. */
export function sandboxEnvironmentId(name: string): string {
  return `sbx-${name}`;
}

/** A sandbox's herdr-core machine: devc-sbx's `devc-sbx-<name>`. */
export function sandboxMachineName(name: string): string {
  return `devc-sbx-${name}`;
}

/**
 * The host path a volume-mode sandbox's workspace stands for: a path that exists nowhere on the
 * host (devc web never reads it there), unique per sandbox.
 */
export function sandboxVolumeFolder(name: string): string {
  return `${SANDBOX_VOLUME_ROOT}${name}/workspace`;
}

/** What every {@link sandboxVolumeFolder} starts with. */
export const SANDBOX_VOLUME_ROOT = '/.devc-sbx/';

/**
 * The folder that stands here for `path` on sandbox host `host`: `/.devc-sbx/@<host><path>`, which
 * exists nowhere on this machine. No sandbox is named `@…`, so it is never another's volume folder.
 */
export function remoteFolder(host: string, path: string): string {
  return `${SANDBOX_VOLUME_ROOT}@${host}${path}`;
}

/**
 * The host and the path there that a {@link remoteFolder} stands for; null for any other folder.
 * What is sent to a host goes through this: the folder itself means nothing there.
 */
export function parseRemoteFolder(
  folder: string,
): { host: string; path: string } | null {
  const m = /^\/\.devc-sbx\/@([a-z0-9-]+)(\/.*)$/s.exec(folder);
  return m ? { host: m[1], path: m[2] } : null;
}

/** A remote sandbox's environment id: `sbx-<name>@<host>`. */
export function remoteEnvironmentId(host: string, name: string): string {
  return `${sandboxEnvironmentId(name)}@${host}`;
}

/**
 * A remote sandbox's machine on this machine's herdr-core: at most 32 characters, its limit. The
 * hash tells apart the same name on two hosts, and names cut to the same 20 characters.
 */
export function remoteMachineName(host: string, name: string): string {
  const hex = createHash('sha256').update(`${host}\0${name}`, 'utf8')
    .digest('hex').slice(0, 6);
  return `sbxr-${name.slice(0, 20)}-${hex}`;
}

/** Whether host folder `folder` is one only a sandbox has (in a volume, or on another machine). */
export function onlyInSandbox(folder: string): boolean {
  return folder.startsWith(SANDBOX_VOLUME_ROOT);
}

/**
 * The sandbox's path map: its bind mounts as `docker inspect` gives them, and in volume mode the
 * volume holding the workspace as a bind of {@link sandboxVolumeFolder}.
 */
export function sandboxMounts(
  mounts: readonly ContainerMount[],
  name: string,
  mode: 'host' | 'volume',
  workspace: string,
): ContainerMount[] {
  const out: ContainerMount[] = [];
  for (const m of mounts) {
    if (m.type === 'bind') out.push(m);
    else if (
      mode === 'volume' &&
      (workspace === m.destination ||
        workspace.startsWith(`${m.destination.replace(/\/+$/, '')}/`))
    ) {
      out.push({
        type: 'bind',
        source: sandboxVolumeFolder(name),
        destination: m.destination,
        rw: m.rw,
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Running devc-sbx
// ---------------------------------------------------------------------------------------------

/** How long one `devc-sbx ls --json` or `connection` may take. */
const SBX_TIMEOUT_MS = 30_000;

/** Runs devc-sbx; tests replace it with a fake. */
export interface SbxCli {
  /** The argv prefix that runs devc-sbx (`[/path/devc-sbx]`, or `$DEVC_SBX`'s words). */
  readonly argv: readonly string[];
  /** The PATH devc-sbx runs with (the login shell's), when known. */
  path?(): string | undefined;
  /** The local argv that runs devc-sbx with `args`, when it is not `argv` and then `args`. */
  command?(args: readonly string[]): string[];
  run(
    args: string[],
  ): Promise<{ code: number; stdout: string; stderr: string }>;
}

/** An {@link SbxCli} for `argv`, its environment devc web's own with `path()` as its PATH. */
export function sbxCli(
  argv: readonly string[],
  path: () => string | undefined = () => undefined,
): SbxCli {
  return {
    argv,
    path,
    async run(args) {
      const p = path();
      try {
        const out = await new Deno.Command(argv[0], {
          args: [...argv.slice(1), ...args],
          ...(p ? { env: { PATH: p } } : {}),
          stdin: 'null',
          stdout: 'piped',
          stderr: 'piped',
          signal: AbortSignal.timeout(SBX_TIMEOUT_MS),
        }).output();
        const dec = new TextDecoder();
        return {
          code: out.code,
          stdout: dec.decode(out.stdout),
          stderr: dec.decode(out.stderr),
        };
      } catch (e) {
        return {
          code: 127,
          stdout: '',
          stderr: e instanceof Error ? e.message : String(e),
        };
      }
    },
  };
}

/** An {@link SbxCli} for the devc-sbx on `host`. Its `run` throws {@link HostUnreachable}. */
export function remoteSbxCli(host: SshHost): SbxCli {
  const argv = host.config.devcSbx;
  return {
    argv,
    command: (args) => host.argv([...argv, ...args]),
    run: (args) => host.text([...argv, ...args], SBX_TIMEOUT_MS),
  };
}

/** `devc-sbx args…`'s failure as a message: its last stderr line, else its exit. */
function failure(args: string[], out: { code: number; stderr: string }) {
  const line = out.stderr.trim().split('\n').at(-1)?.trim();
  return `devc-sbx ${args.join(' ')}: ${line || `exit ${out.code}`}`;
}

/** The sandboxes, by `devc-sbx ls --json`. Throws {@link SbxError}. */
export async function listSandboxes(cli: SbxCli): Promise<SbxListed[]> {
  const args = ['ls', '--json'];
  const out = await cli.run(args);
  if (out.code !== 0) throw new SbxError(failure(args, out));
  return parseSbxList(out.stdout);
}

/** How to reach running sandbox `name`, by `devc-sbx connection`. Throws {@link SbxError}. */
export async function sandboxConnection(
  cli: SbxCli,
  name: string,
): Promise<SbxConnection> {
  const args = ['connection', name];
  const out = await cli.run(args);
  if (out.code !== 0) throw new SbxError(failure(args, out));
  return parseSbxConnection(out.stdout);
}

/** Whether `path` is an executable file. */
async function executable(path: string): Promise<boolean> {
  try {
    const info = await Deno.stat(path);
    return info.isFile && (info.mode === null || (info.mode & 0o111) !== 0);
  } catch {
    return false;
  }
}

/**
 * The argv that runs devc-sbx, or null when there is none: `$DEVC_SBX`'s words when set (an argv
 * prefix, e.g. `deno run -A /path/devc-sbx/cli/main.ts`), else `devc-sbx` on devc web's PATH, else
 * on the login shell's (`loginPath`, as devc-desktop finds `devc`).
 */
export async function findDevcSbx(opts: {
  override?: string;
  path?: string;
  loginPath?: string;
}): Promise<string[] | null> {
  const words = opts.override?.trim().split(/\s+/).filter((w) => w) ?? [];
  if (words.length > 0) return words;
  for (const list of [opts.path, opts.loginPath]) {
    for (const dir of (list ?? '').split(':')) {
      if (!dir.startsWith('/')) continue;
      const candidate = join(dir, 'devc-sbx');
      if (await executable(candidate)) return [candidate];
    }
  }
  return null;
}

/**
 * Whether this server has the sandbox kind: devc-sbx found, and its `ls --json` in a version this
 * module reads. Not found: null, silently. Any other failure: null, and why (one line for the log).
 */
export async function probeSandboxes(
  cli: SbxCli | null,
): Promise<{ cli: SbxCli | null; error?: string }> {
  if (cli === null) return { cli: null };
  try {
    await listSandboxes(cli);
    return { cli };
  } catch (e) {
    return { cli: null, error: e instanceof Error ? e.message : String(e) };
  }
}

// ---------------------------------------------------------------------------------------------
// A sandbox as an Environment
// ---------------------------------------------------------------------------------------------

/** What a {@link SandboxEnvironment} runs commands with; tests replace them. */
export interface SandboxEnvDeps {
  cli: SbxCli;
  run: DockerRun;
  runInput: DockerRunInput;
  runText: typeof runText;
  spawn: (args: string[]) => LineProc;
  spawnBytes: (args: string[]) => ByteProc;
  /** `docker args…` under limits. */
  runLimited: (args: string[], limits: RunLimits) => Promise<BridgeRun>;
  /** Whether container `id` runs. */
  running: (id: string) => Promise<boolean>;
  /** The host folder holding the `gh-pr-*` recipes (`pr_host.ts`'s `hostBuiltins`). */
  builtins: () => Promise<string>;
}

/** Whether container `id` is running. */
async function dockerRunning(
  id: string,
  run: typeof runText = runText,
): Promise<boolean> {
  const out = await run('docker', [
    'inspect',
    '-f',
    '{{.State.Running}}',
    id,
  ]).catch(() => null);
  return out !== null && out.code === 0 && out.stdout.trim() === 'true';
}

/** {@link SandboxEnvDeps} that run `docker` on `host`. */
export function remoteDeps(host: SshHost): Partial<SandboxEnvDeps> {
  const text: typeof runText = (cmd, args) =>
    host.text([cmd, ...args], EXEC_TIMEOUT_MS);
  return {
    run: (args) => host.run(['docker', ...args], EXEC_TIMEOUT_MS),
    runInput: (args, input) =>
      host.run(['docker', ...args], EXEC_TIMEOUT_MS, input),
    runText: text,
    spawn: (args) => host.spawn(['docker', ...args]),
    spawnBytes: (args) => host.spawnBytes(['docker', ...args]),
    runLimited: (args, limits) => host.capped(['docker', ...args], limits),
    running: (id) => dockerRunning(id, text),
  };
}

/** Run in the sandbox as `sh -c FIND_REPOS_SCRIPT repos <root>…`: one `<dir>\t<common dir>` per repo. */
export const FIND_REPOS_SCRIPT = [
  'for root in "$@"; do',
  '  [ -d "$root" ] || continue',
  '  find "$root" -maxdepth 4 \\( -name node_modules -o -name .devc-sbx \\) -prune -o -name .git -print -prune 2>/dev/null',
  'done | while IFS= read -r g; do',
  '  d=${g%/.git}',
  '  c=$(git -C "$d" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || continue',
  `  printf '%s\\t%s\\n' "$d" "$c"`,
  'done',
].join('\n');

/**
 * {@link FIND_REPOS_SCRIPT}'s output as the sandbox's repos, `home` first: every repo the mount
 * table maps to a host folder, each primary followed by its worktrees, by name.
 */
export function parseSandboxRepos(
  out: string,
  home: string,
  mounts: ContainerMount[],
): MountedRepo[] {
  type Found = { path: string; folder: string; primary: string | null };
  const found: Found[] = [];
  for (const line of out.split('\n')) {
    const [path, common] = line.split('\t');
    if (!path?.startsWith('/') || !common?.startsWith('/')) continue;
    const folder = containerToHostPath(path, mounts);
    if (folder === null) continue;
    const primary = common.replace(/\/+$/, '').endsWith('/.git')
      ? common.replace(/\/+$/, '').slice(0, -'/.git'.length)
      : null;
    found.push({ path, folder, primary });
  }
  const byPath = new Map(found.map((f) => [f.path, f]));
  const parentOf = (f: Found) =>
    f.primary !== null && f.primary !== f.path && byPath.has(f.primary)
      ? byPath.get(f.primary)!
      : null;
  const name = (f: Found) => f.path.split('/').pop() ?? f.path;
  const order = (a: Found, b: Found) =>
    name(a).localeCompare(name(b)) || a.path.localeCompare(b.path);
  const hostOf = (p: string | null) =>
    p === null ? null : containerToHostPath(p, mounts);
  const out2: MountedRepo[] = [{
    folder: home,
    worktreeOf: null,
    containerFolder: null,
    primaryFolder: null,
  }];
  for (const top of found.filter((f) => parentOf(f) === null).sort(order)) {
    if (top.folder === home) continue;
    out2.push({
      folder: top.folder,
      worktreeOf: null,
      containerFolder: top.path,
      primaryFolder: hostOf(top.primary),
      ...sandboxWorktreesState(top, mounts),
    });
    for (const wt of found.filter((f) => parentOf(f) === top).sort(order)) {
      out2.push({
        folder: wt.folder,
        worktreeOf: top.folder,
        containerFolder: wt.path,
        primaryFolder: top.folder,
        worktreesFolder: null,
        worktreesProblem: null,
      });
    }
  }
  return out2;
}

/**
 * Whether a sandbox's primary repo at `path` offers **New worktree…**: its worktrees go to
 * `<path>.worktrees` in the sandbox (made on the first one), which must be on the sandbox's
 * workspace mount so they outlive a rebuild and, in host mode, show on the host.
 */
export function sandboxWorktreesState(
  repo: { path: string; primary: string | null },
  mounts: ContainerMount[],
): { worktreesFolder: string | null; worktreesProblem: string | null } {
  if (repo.primary !== repo.path) {
    return { worktreesFolder: null, worktreesProblem: null };
  }
  const folder = containerToHostPath(`${repo.path}.worktrees`, mounts);
  const name = repo.path.split('/').pop() ?? repo.path;
  return folder === null
    ? {
      worktreesFolder: null,
      worktreesProblem:
        `${name}.worktrees would be outside the sandbox's workspace: move ${name} into a folder`,
    }
    : { worktreesFolder: folder, worktreesProblem: null };
}

/**
 * A devc-sbx sandbox: every command a `docker exec` built from `devc-sbx connection`, fetched on
 * first use and again on {@link prepare}. Made for a stopped one too (`running` false): it then
 * runs nothing, and has only its home for repos.
 */
export class SandboxEnvironment implements Environment {
  readonly kind = 'sandbox' as const;
  readonly id: string;
  readonly localFolder: string;
  readonly name: string;
  readonly mode: 'host' | 'volume';
  /** The host it is on; absent: this machine. */
  readonly sandboxHost?: string;
  /** Its home as devc-sbx names it: a path on its host, where `localFolder` stands for it here. */
  readonly sbxHome: string;
  readonly containerId: string | null;
  readonly hc: HcPlace;
  /** `down` is `devc-sbx rm`, which asks and lists unpushed work: it stays in a terminal. */
  readonly caps = { stop: true, down: false, containerPaths: true };
  readonly files: EnvFiles;
  readonly pr: PrBackend;
  readonly #deps: SandboxEnvDeps;
  readonly #listedRunning: boolean;
  #conn: Promise<SbxConnection> | null = null;
  #resolved: SbxConnection | null = null;
  #mounts: ContainerMount[] | null = null;
  #home: Promise<string | null> | null = null;

  constructor(
    listed: SbxListed,
    hcSession: string,
    deps: Partial<SandboxEnvDeps> & { cli: SbxCli },
    host?: string,
  ) {
    this.id = host === undefined
      ? sandboxEnvironmentId(listed.name)
      : remoteEnvironmentId(host, listed.name);
    this.name = listed.name;
    this.mode = listed.mode;
    this.sandboxHost = host;
    this.sbxHome = listed.home;
    this.localFolder = host === undefined
      ? listed.home
      : remoteFolder(host, listed.home);
    this.containerId = listed.containerId;
    this.#listedRunning = listed.state === 'running' &&
      listed.containerId !== null;
    this.hc = host === undefined
      ? { session: hcSession, machine: sandboxMachineName(listed.name) }
      : {
        session: hcSession,
        machine: remoteMachineName(host, listed.name),
        via: sbxViaTail(host, listed.name),
      };
    this.#deps = {
      run: runDocker,
      runInput: runDockerInput,
      runText,
      spawn: (args) => spawnLines('docker', args),
      spawnBytes: (args) => spawnBytes('docker', args),
      runLimited: (args, limits) => runCapped('docker', args, limits),
      running: dockerRunning,
      builtins: hostBuiltins(Deno.env.get('HOME') ?? '.'),
      ...deps,
    };
    this.files = execFiles(this);
    this.pr = sandboxPrBackend({ env: this, builtins: this.#deps.builtins });
    // Resolved at once, so the long-lived spawns (a language server) have it.
    if (this.#listedRunning) this.connection().catch(() => {});
  }

  /** How to reach it: the cached `devc-sbx connection`, else a new one. */
  connection(): Promise<SbxConnection> {
    if (this.#conn === null) this.#resolve();
    return this.#conn!;
  }

  #resolve(): Promise<SbxConnection> {
    const conn = sandboxConnection(this.#deps.cli, this.name);
    this.#conn = conn;
    conn.then((c) => {
      if (this.#conn === conn) this.#resolved = c;
    }, () => {
      if (this.#conn === conn) this.#conn = null;
    });
    return conn;
  }

  async prepare(): Promise<void> {
    this.#resolved = await this.#resolve();
    this.#mounts = null;
  }

  #now(): SbxConnection {
    if (this.#resolved === null) {
      throw new Error('the sandbox connection has not been resolved');
    }
    return this.#resolved;
  }

  spawn(x: EnvExec): LineProc {
    return this.#deps.spawn(containerExecArgv(this.#now(), x));
  }

  spawnBytes(x: EnvExec): ByteProc {
    return this.#deps.spawnBytes(containerExecArgv(this.#now(), x));
  }

  async run(x: EnvExec, input?: Uint8Array): Promise<ExecOutput> {
    const info = await this.connection();
    return input === undefined
      ? await this.#deps.run(containerExecArgv(info, x))
      : await this.#deps.runInput(
        containerExecArgv(info, { ...x, interactive: true }),
        input,
      );
  }

  async runLimited(x: EnvExec, limits: RunLimits): Promise<BridgeRun> {
    return this.#deps.runLimited(
      containerExecArgv(await this.connection(), x),
      limits,
    );
  }

  loginShell(script: string, ...args: string[]): string[] {
    return loginShellArgv(script, ...args);
  }

  home(): Promise<string | null> {
    this.#home ??= containerHome(this);
    return this.#home;
  }

  async workspaceFolder(): Promise<string> {
    return (await this.connection()).remoteWorkspaceFolder;
  }

  /** See {@link sandboxMounts}. Read once per connection; a failed read is not kept. */
  async mounts(): Promise<ContainerMount[]> {
    if (this.#mounts !== null) return this.#mounts;
    if (!this.#listedRunning) return [];
    const conn = await this.connection();
    const raw = await inspectMounts(conn.containerId, this.#deps.runText);
    if (raw.length === 0) return [];
    const mounts = sandboxMounts(
      raw,
      this.name,
      this.mode,
      conn.remoteWorkspaceFolder,
    );
    const host = this.sandboxHost;
    this.#mounts = host === undefined ? mounts : mounts.map((m) => ({
      ...m,
      source: remoteFolder(host, m.source),
    }));
    return this.#mounts;
  }

  /** None: its repos are found in it ({@link envRepos}). */
  repoSources(): Promise<string[]> {
    return Promise.resolve([]);
  }

  /** The repos under its workspace (and `/host` in volume mode), found by its own git. */
  async envRepos(): Promise<MountedRepo[]> {
    const homeOnly: MountedRepo[] = [{
      folder: this.localFolder,
      worktreeOf: null,
      containerFolder: null,
      primaryFolder: null,
    }];
    if (!this.#listedRunning) return homeOnly;
    const conn = await this.connection();
    const mounts = await this.mounts();
    const roots = [
      conn.remoteWorkspaceFolder,
      ...(this.mode === 'volume' ? [SANDBOX_HOST_TARGET] : []),
    ];
    const r = await this.runLimited({
      cmd: ['sh', '-c', FIND_REPOS_SCRIPT, 'repos', ...roots],
      cwd: '/',
      env: { GIT_OPTIONAL_LOCKS: '0' },
    }, { timeoutMs: 30_000, maxOutput: 1024 * 1024 });
    if (r.kind !== 'exit' || r.code !== 0) {
      throw new Error(
        r.kind === 'exit'
          ? `finding the sandbox's repos failed (exit ${r.code}): ${
            (r.stderr.trim() || r.stdout.trim()).slice(-500) || 'no output'
          }`
          : "finding the sandbox's repos took too long",
      );
    }
    return parseSandboxRepos(r.stdout, this.localFolder, mounts);
  }

  async runningAgents(): Promise<RunningSession[]> {
    try {
      const out = await this.run({
        cwd: '/',
        cmd: ['sh', '-c', RUNNING_SCRIPT],
      });
      if (out.code !== 0) return [];
      return parseRunningOutput(new TextDecoder().decode(out.stdout));
    } catch {
      return [];
    }
  }

  async running(): Promise<boolean> {
    const id = this.#resolved?.containerId ?? this.containerId;
    return id !== null && await this.#deps.running(id);
  }

  /** The repo at host folder `folder`'s path in the sandbox, or null. */
  async pathOf(folder: string): Promise<string | null> {
    return hostToContainerPath(folder, await this.mounts());
  }
}

// ---------------------------------------------------------------------------------------------
// A sandbox repo's files, read in the sandbox
// ---------------------------------------------------------------------------------------------

/**
 * `rel` (a '/'-separated path relative to the repo; '' is the repo itself) under the repo's path
 * `root` in the environment, or null when it is absolute or has a `..` segment. Lexical only: the
 * sandbox's own filesystem is all the environment's user could read there anyway.
 */
export function envPathUnder(root: string, rel: string): string | null {
  if (rel.startsWith('/')) return null;
  const segments = rel.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.includes('..')) return null;
  return segments.length
    ? `${root.replace(/\/+$/, '')}/${segments.join('/')}`
    : root;
}

/**
 * Folder `rel` of the repo at host folder `root`, as a path in the sandbox: `rel` joined on by
 * {@link envPathUnder}, then through the sandbox's `mounts` (a home's `mount/` is not where the
 * home is). null when it is not mounted,
 * `'outside'` when `rel` is absolute or climbs out with `..`. The host is never read: in volume
 * mode the repo exists only in the sandbox.
 */
export function sandboxFolderPath(
  root: string,
  rel: string,
  mounts: ContainerMount[],
): string | null | 'outside' {
  const path = envPathUnder(root, rel);
  return path === null ? 'outside' : hostToContainerPath(path, mounts);
}

/** A file tile's file in a sandbox, as {@link FileWatchOps}' `real`: no host path starts with it. */
const SANDBOX_FILE = 'sandbox:';

/**
 * Run as `sh -c STAT_SCRIPT stat <path>`: `<mtime seconds, fractional when stat can> <size>` of a
 * regular file (following a symlink), exit 3 for anything else.
 */
export const STAT_SCRIPT = [
  '[ -f "$1" ] || exit 3',
  'stat -L -c "%.9Y %s" -- "$1" 2>/dev/null || stat -L -c "%Y %s" -- "$1"',
].join('\n');

/** {@link STAT_SCRIPT}'s output as a stamp, or null. */
export function parseStat(out: string): FileStamp | null {
  const m = /^(\d+(?:\.\d+)?) (\d+)\s*$/.exec(out);
  return m ? { mtimeMs: Number(m[1]) * 1000, size: Number(m[2]) } : null;
}

/**
 * The stamp of the regular file at `path` in the sandbox (a symlink followed), or null when there
 * is none. Throws when the sandbox can't be asked.
 */
export async function statInSandbox(
  env: Pick<Environment, 'runLimited'>,
  path: string,
): Promise<FileStamp | null> {
  const r = await env.runLimited({
    cmd: ['sh', '-c', STAT_SCRIPT, 'stat', path],
    cwd: '/',
  }, { timeoutMs: 15_000, maxOutput: 1024 });
  if (r.kind === 'exit' && r.code === 0) return parseStat(r.stdout);
  if (r.kind === 'exit' && r.code === 3) return null;
  throw new Error(`could not check ${path} in the sandbox`);
}

/**
 * {@link FileWatchOps} for file tiles: the files of a sandbox repo the host can't read (in a
 * volume; `inSandbox(root)` gives its environment and path there) are stat'ed and read **in the
 * sandbox**, as `read_file` reads them, and checked every sweep (there is no folder watch through
 * `docker exec`); every other root goes to `host` (a host-mode sandbox's repo is a host folder, so
 * the host's folder watch sees its changes at once).
 */
export function sandboxFileOps(
  host: FileWatchOps,
  inSandbox: (
    root: string,
  ) => {
    env: Pick<Environment, 'runLimited' | 'files' | 'sandboxHost'>;
    path: string;
  } | null,
): FileWatchOps {
  /** The sandbox and path a `real` names, while its sandbox still has `root`. */
  const parse = (real: string) => {
    const rest = real.slice(SANDBOX_FILE.length);
    const nul = rest.indexOf('\0');
    const at = inSandbox(rest.slice(0, nul));
    return at === null ? null : { env: at.env, path: rest.slice(nul + 1) };
  };
  /**
   * Each file's last stamp. One on another machine keeps it when it can't be asked for: that is a
   * lost connection (a command times out well before ssh gives up), not a file gone.
   */
  const last = new Map<string, FileStamp | null>();
  return {
    resolve(root, path) {
      const at = inSandbox(root);
      if (at === null) return host.resolve(root, path);
      const p = envPathUnder(at.path, path);
      return Promise.resolve(
        p === null ? null : `${SANDBOX_FILE}${root}\0${p}`,
      );
    },
    async stat(real) {
      if (!real.startsWith(SANDBOX_FILE)) return await host.stat(real);
      const at = parse(real);
      if (at === null) return null;
      try {
        const stamp = await statInSandbox(at.env, at.path);
        if (at.env.sandboxHost !== undefined) last.set(real, stamp);
        return stamp;
      } catch {
        return at.env.sandboxHost !== undefined ? last.get(real) ?? null : null;
      }
    },
    async hash(root, path) {
      const at = inSandbox(root);
      if (at === null) return await host.hash(root, path);
      const p = envPathUnder(at.path, path);
      if (p === null) return null;
      try {
        return (await at.env.files.read(p)).hash;
      } catch (e) {
        // As `stat`: only the file's own refusal says it can't be read.
        if (at.env.sandboxHost !== undefined && !(e instanceof FilesError)) {
          throw e;
        }
        return null;
      }
    },
    watch(dir) {
      if (!dir.startsWith(SANDBOX_FILE)) return host.watch(dir);
      // Nothing to watch from here: the sweep compares each file's stamp. Ends when closed.
      let close = () => {};
      const closed = new Promise<IteratorResult<unknown>>((resolve) =>
        close = () => resolve({ done: true, value: undefined })
      );
      return {
        close: () => close(),
        [Symbol.asyncIterator]: () => ({ next: () => closed }),
      };
    },
  };
}

/** The most bytes `git ls-files` may print for a sandbox repo's file list. */
const LS_FILES_MAX_OUTPUT = 16 * 1024 * 1024;

/**
 * Every file in the repo at `path` in `env` that git does not ignore (tracked, and untracked
 * but not ignored), sorted, capped at `maxFiles`: a sandbox repo's Go to file list. Throws when
 * git fails.
 */
export async function listEnvRepoFiles(
  env: Pick<Environment, 'runLimited'>,
  path: string,
  maxFiles: number,
): Promise<{ files: string[]; truncated: boolean }> {
  const r = await env.runLimited({
    cmd: [
      'git',
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--deduplicate',
    ],
    cwd: path,
    env: { GIT_OPTIONAL_LOCKS: '0' },
  }, { timeoutMs: 30_000, maxOutput: LS_FILES_MAX_OUTPUT });
  if (r.kind === 'timeout') throw new Error('git ls-files: timed out');
  if (r.kind === 'too_large') throw new Error('too many files to list');
  if (r.code !== 0) {
    throw new Error(`git ls-files: ${r.stderr.trim() || `exit ${r.code}`}`);
  }
  const files = [...new Set(r.stdout.split('\0').filter((f) => f !== ''))]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    files: files.slice(0, maxFiles),
    truncated: files.length > maxFiles,
  };
}

// ---------------------------------------------------------------------------------------------
// PR review in the sandbox
// ---------------------------------------------------------------------------------------------

/** Where the recipes and their policy go in the sandbox. */
export const SANDBOX_PR_DIR = '/tmp/devc-web-pr';

/**
 * Run in the repo as `sh -c PIN_SCRIPT pin`: its `HEAD` file, a NUL, then its common dir's
 * `config`, as files (git as data, as `resolvePin` reads them on the host).
 */
export const PIN_SCRIPT = [
  'gd=$(git rev-parse --absolute-git-dir 2>/dev/null) || exit 3',
  'cd_=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 3',
  'cat "$gd/HEAD" || exit 4',
  `printf '\\0'`,
  'cat "$cd_/config" || exit 4',
].join('\n');

/** {@link PIN_SCRIPT}'s output for the repo at sandbox path `path`: its pinned line, or why none. */
export function parsePin(
  out: string,
  path: string,
): { line: PolicyLine } | { problem: string } {
  const nul = out.indexOf('\0');
  if (nul < 0) return { problem: 'could not read the repo' };
  const head = parseHead(out.slice(0, nul));
  const config = out.slice(nul + 1);
  if (head.kind === 'detached') {
    return { problem: `HEAD is detached in ${path}` };
  }
  if (head.kind === 'invalid') {
    return { problem: `HEAD in ${path} does not name a branch` };
  }
  const origin = parseOriginUrl(config);
  if (!origin.ok) return { problem: origin.reason };
  if (enablesWorktreeConfig(config)) return { problem: WORKTREE_CONFIG_REASON };
  const repo = gitHubRepoOf(origin.url);
  if (repo === null) return { problem: `${origin.url} is not a GitHub remote` };
  const tracking = parsePrHead(config, head.name, origin.url);
  if (!tracking.ok) return { problem: tracking.reason };
  return {
    line: {
      repo: path,
      remote: origin.url,
      branch: head.name,
      ...(tracking.prHead === null ? {} : { prHead: tracking.prHead }),
      target: path,
      grants: SANDBOX_PR_GRANTS,
    },
  };
}

/**
 * Every PR capability. devc web gates nothing in a sandbox: its `gh` goes through the proxy, whose
 * rules alone decide what GitHub accepts; a refusal comes back as the recipe's error.
 */
export const SANDBOX_PR_GRANTS: BridgeCapability[] = HOST_PR_GRANTS;

/**
 * A sandbox's {@link PrBackend}: any repo with a GitHub `origin` is offered, with every PR
 * capability, and the `gh-pr-*` recipes (`gh api` calls) run **in the sandbox** with its own `gh`,
 * so through its proxy, which alone decides. The recipes never read the repo: they take its
 * remote and branch from a pin file written to {@link SANDBOX_PR_DIR} before each run (the
 * bridge's policy format, as `pr_host.ts` writes on the host); it grants nothing. `pin` takes the
 * repo's host folder; its target is the repo's path in the sandbox.
 */
export function sandboxPrBackend(opts: {
  env: Pick<
    SandboxEnvironment,
    'run' | 'runLimited' | 'pathOf'
  >;
  builtins: () => Promise<string>;
}): PrBackend {
  const { env } = opts;
  const pinAt = async (
    path: string,
  ): Promise<{ line: PolicyLine } | { problem: string }> => {
    const r = await env.runLimited({
      cmd: ['sh', '-c', PIN_SCRIPT, 'pin'],
      cwd: path,
      env: { GIT_OPTIONAL_LOCKS: '0' },
    }, { timeoutMs: 15_000, maxOutput: 256 * 1024 });
    if (r.kind !== 'exit') return { problem: 'reading the repo timed out' };
    if (r.code === 3) return { problem: `${path} is not a git repository` };
    if (r.code !== 0) return { problem: 'could not read the repo' };
    return parsePin(r.stdout, path);
  };
  /** Writes `bytes` to `<SANDBOX_PR_DIR>/<name>` in the sandbox (`0700`). */
  const put = async (name: string, bytes: Uint8Array) => {
    const out = await env.run({
      cwd: '/',
      cmd: [
        'sh',
        '-c',
        'umask 077 && mkdir -p "$1" && cat > "$1/.$2.tmp" && chmod 700 "$1/.$2.tmp" && mv -f "$1/.$2.tmp" "$1/$2"',
        'put',
        SANDBOX_PR_DIR,
        name,
      ],
    }, bytes);
    if (out.code !== 0) {
      throw new Error(
        `writing ${name} in the sandbox failed: ${out.stderr.trim()}`,
      );
    }
  };
  return {
    async pin(root) {
      let path: string | null;
      try {
        path = await env.pathOf(root);
      } catch (e) {
        return { problem: e instanceof Error ? e.message : String(e) };
      }
      if (path === null) return { problem: 'the repo is not in this sandbox' };
      const pin = await pinAt(path).catch((e) => ({
        problem: e instanceof Error ? e.message : String(e),
      }));
      return 'problem' in pin
        ? pin
        : { target: path, grants: SANDBOX_PR_GRANTS };
    },
    async run(command, target, args, limits) {
      if (!/^gh-pr-[a-z-]+$/.test(command)) {
        return {
          kind: 'exit',
          code: 2,
          stdout: '',
          stderr: `${command} is not a PR recipe`,
        };
      }
      const pin = await pinAt(target);
      if ('problem' in pin) {
        return { kind: 'exit', code: 2, stdout: '', stderr: pin.problem };
      }
      const key = hostPrKey(target);
      const enc = new TextEncoder();
      await put(
        `${key}.conf`,
        enc.encode(serializePolicy({ repos: [pin.line] })),
      );
      await put(
        command,
        await Deno.readFile(join(await opts.builtins(), command)),
      );
      return await env.runLimited({
        cmd: [`${SANDBOX_PR_DIR}/${command}`, '--repo', target, ...args],
        cwd: '/',
        env: { DEVC_BRIDGE_KEY: key, DEVC_BRIDGE_POLICY_DIR: SANDBOX_PR_DIR },
      }, limits);
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The source
// ---------------------------------------------------------------------------------------------

/**
 * The sandboxes as an {@link EnvironmentSource}: `devc-sbx ls --json`'s running ones as
 * {@link SandboxEnvironment}s (on herdr-core session `session`), its stopped ones, listed again on
 * every sandbox container's start, die or destroy ({@link DockerEvents}); `up` and `down` through
 * devc-sbx.
 */
export class SandboxSource implements EnvironmentSource {
  readonly kind = 'sandbox' as const;
  #hooks: DiscoveryHooks | null = null;
  #events: { start(): void; stop(): void } | null = null;
  #watch: HostWatch | null = null;
  #known = new Map<string, SandboxEnvironment>();
  #stopped = new Map<string, SbxListed>();
  #listed: SbxListed[] = [];
  #queue: Promise<void> = Promise.resolve();
  #pending = false;
  /** Running containers `devc-sbx connection` does not answer for yet, by id: the tries so far. */
  #starting = new Map<string, number>();
  #retry: ReturnType<typeof setTimeout> | undefined;
  /** A version this module does not read: the kind is off, said once. */
  #off = false;

  constructor(
    readonly session: string,
    private opts: {
      cli: SbxCli;
      deps?: Partial<SandboxEnvDeps>;
      /** The other machine these sandboxes are on; `cli` and `deps` reach it. */
      host?: SshHost;
      /** This machine's login shell: with it, a start runs in herdr-core session `devcd`. */
      hostShell?: HostShell | null;
      /** Replaces the `docker events` stream (tests). */
      events?: (
        onLine: (line: string) => void,
        reconcile: () => Promise<void>,
      ) => { start(): void; stop(): void };
      /** The first wait before a host is tried again (tests). */
      hostRetryMs?: number;
      /** The first wait before listing again for a sandbox still starting (tests). */
      retryMs?: number;
    },
  ) {}

  start(hooks: DiscoveryHooks): void {
    this.#hooks = hooks;
    const reconcile = async () => {
      try {
        await this.refresh();
      } catch (e) {
        hooks.onError(e instanceof Error ? e.message : String(e));
      } finally {
        hooks.onListed?.();
      }
    };
    const onLine = () => {
      // Events come in bursts (a proxy and its sandbox, die then destroy): one listing after them.
      if (this.#pending) return;
      this.#pending = true;
      setTimeout(() => {
        this.#pending = false;
        void reconcile();
      }, 300);
    };
    const host = this.opts.host;
    if (host !== undefined) {
      this.#watch = new HostWatch({
        host,
        events: ['docker', ...dockerEventsArgs(SANDBOX_LABEL)],
        onLine,
        list: async () => {
          try {
            await this.refresh();
          } catch (e) {
            // A version this module does not read: only an update there mends it.
            throw e instanceof SbxError && e.version
              ? new HostRefused(e.message)
              : e;
          }
        },
        onStatus: (s) => {
          if (s.state === 'unreachable') {
            hooks.onError(`${s.name}: ${s.error}`);
          }
          hooks.onHostStatus?.();
        },
        onTried: () => hooks.onListed?.(),
        minDelayMs: this.opts.hostRetryMs,
      });
    }
    this.#events = this.#watch ?? this.opts.events?.(onLine, reconcile) ??
      new DockerEvents({ label: SANDBOX_LABEL, onLine, reconcile });
    this.#events.start();
  }

  stop(): void {
    this.#events?.stop();
    this.#hooks = null;
    clearTimeout(this.#retry);
    this.#retry = undefined;
  }

  /** The other machine these sandboxes are on; null: this one. */
  get host(): string | null {
    return this.opts.host?.name ?? null;
  }

  /** Runs commands on the other machine; null for this one. */
  get sshHost(): SshHost | null {
    return this.opts.host ?? null;
  }

  /** The other machine's state; null for this one's sandboxes. */
  get status(): HostStatus | null {
    const host = this.host;
    if (host === null) return null;
    return this.#watch?.status ?? { name: host, state: 'connecting' };
  }

  /** Tries the other machine again now, and lists its sandboxes. */
  retryHost(): void {
    this.#off = false;
    this.#watch?.retry();
    if (this.status?.state === 'connected') this.refresh().catch(() => {});
  }

  #id(name: string): string {
    const host = this.host;
    return host === null
      ? sandboxEnvironmentId(name)
      : remoteEnvironmentId(host, name);
  }

  /** The folder here for `path`, where the sandboxes are. */
  #folder(path: string): string {
    const host = this.host;
    return host === null ? path : remoteFolder(host, path);
  }

  /** Every sandbox's home, running or stopped: their projects are sandbox projects. */
  /** Runs commands on the other machine; undefined for this one's. */
  get ssh(): SshHost | undefined {
    return this.opts.host;
  }

  homes(): Set<string> {
    return new Set(this.#listed.map((s) => this.#folder(s.home)));
  }

  stopped(): ReadonlyMap<string, { id: string; localFolder: string }> {
    const out = new Map<string, { id: string; localFolder: string }>();
    for (const [id, s] of this.#stopped) {
      out.set(id, { id, localFolder: this.#folder(s.home) });
    }
    return out;
  }

  environment(record: { id: string; localFolder: string }): SandboxEnvironment {
    const listed = this.#stopped.get(record.id) ??
      this.#known.get(record.id) ??
      this.#listed.find((s) => this.#id(s.name) === record.id);
    const s: SbxListed = listed instanceof SandboxEnvironment
      ? {
        name: listed.name,
        mode: listed.mode,
        home: listed.sbxHome,
        folder: listed.sbxHome,
        state: 'stopped',
        containerId: null,
      }
      : listed ?? {
        name: record.id.replace(/^sbx-/, '').replace(/@.*$/, ''),
        mode: 'host',
        home: this.#pathThere(record.localFolder),
        folder: this.#pathThere(record.localFolder),
        state: 'stopped',
        containerId: null,
      };
    return new SandboxEnvironment(
      { ...s, state: 'stopped' },
      this.session,
      { ...this.opts.deps, cli: this.opts.cli },
      this.opts.host?.name,
    );
  }

  /** The path project folder `localFolder` has where its sandbox is. */
  #pathThere(localFolder: string): string {
    if (this.host === null) return localFolder;
    const at = parseRemoteFolder(localFolder);
    if (at === null || at.host !== this.host) {
      throw new SbxError(`${localFolder} is not on ${this.host}`);
    }
    return at.path;
  }

  /** Lists again, one listing at a time. Throws when devc-sbx fails. */
  refresh(): Promise<void> {
    const next = this.#queue.then(() => this.#refreshOnce());
    this.#queue = next.catch(() => {});
    return next;
  }

  async #refreshOnce(): Promise<void> {
    if (this.#off) return;
    let listed: SbxListed[];
    try {
      listed = await listSandboxes(this.opts.cli);
    } catch (e) {
      if (e instanceof SbxError && e.version) {
        this.#off = true;
        this.#starting.clear();
        this.#apply([], new Map());
      }
      throw e;
    }
    this.#apply(listed, await this.#reachable(listed));
  }

  /**
   * The environments of the running sandboxes not known yet, by id, each with its connection
   * read. devc-sbx has none until the container's `up` has finished, and no Docker event says
   * when: a sandbox without one counts as stopped, and is listed again shortly.
   */
  async #reachable(
    listed: SbxListed[],
  ): Promise<Map<string, SandboxEnvironment>> {
    const out = new Map<string, SandboxEnvironment>();
    const starting = new Map<string, number>();
    await Promise.all(listed.map(async (s) => {
      const id = this.#id(s.name);
      if (s.state !== 'running' || s.containerId === null) return;
      if (this.#known.get(id)?.containerId === s.containerId) return;
      const env = new SandboxEnvironment(s, this.session, {
        ...this.opts.deps,
        cli: this.opts.cli,
      }, this.opts.host?.name);
      try {
        await env.connection();
        out.set(id, env);
      } catch (e) {
        const tries = this.#starting.get(s.containerId) ?? 0;
        if (tries === 0) {
          this.#hooks?.onError(e instanceof Error ? e.message : String(e));
        }
        starting.set(s.containerId, tries + 1);
      }
    }));
    this.#starting = starting;
    this.#retryLater();
    return out;
  }

  /** Lists again shortly while a sandbox is starting, also after a listing that failed. */
  #retryLater(): void {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    if (this.#starting.size === 0 || this.#hooks === null) return;
    const tries = Math.min(...this.#starting.values());
    this.#retry = setTimeout(
      () => void this.refresh().catch(() => this.#retryLater()),
      Math.min((this.opts.retryMs ?? 2_000) * 2 ** (tries - 1), 30_000),
    );
  }

  #apply(
    listed: SbxListed[],
    reachable: Map<string, SandboxEnvironment>,
  ): void {
    const hooks = this.#hooks;
    this.#listed = listed;
    const running = new Map<string, SbxListed>();
    const stopped = new Map<string, SbxListed>();
    for (const s of listed) {
      const id = this.#id(s.name);
      const known = this.#known.get(id)?.containerId === s.containerId;
      if (
        s.state === 'running' && s.containerId !== null &&
        (known || reachable.has(id))
      ) running.set(id, s);
      else stopped.set(id, s);
    }
    for (const [id, env] of [...this.#known]) {
      const now = running.get(id);
      // Gone, or rebuilt (a new container): removed, and added again below.
      if (now === undefined || now.containerId !== env.containerId) {
        this.#known.delete(id);
        hooks?.onRemove(id);
      }
    }
    const key = (m: Map<string, SbxListed>) =>
      JSON.stringify([...m].map(([id, s]) => [id, s.home]).sort());
    const changed = key(stopped) !== key(this.#stopped);
    this.#stopped = stopped;
    if (changed) hooks?.onStoppedChange();
    // In the listing's order, not the one their connections came in.
    for (const id of running.keys()) {
      const env = reachable.get(id);
      if (env === undefined) continue;
      this.#known.set(id, env);
      hooks?.onAdd(env);
    }
  }

  /**
   * `devc-sbx up --path HOME`: in a terminal of herdr-core session `devcd` when it can be (so it
   * outlives devc web, as a container's start does), else run here.
   */
  async startProject(
    localFolder: string,
    onLine: (line: string) => void,
  ): Promise<void> {
    const { cli, host } = this.opts;
    if (host !== undefined && host.down !== null) {
      throw new HostUnreachable(host.name, host.down);
    }
    const path = this.#pathThere(localFolder);
    const args = ['up', '--path', path];
    const command = cli.command?.(args) ?? [...cli.argv, ...args];
    const home = Deno.env.get('HOME');
    const shell = this.opts.hostShell ?? null;
    try {
      if (
        shell === null || home === undefined ||
        !await startInDevcd({
          shell,
          home,
          localFolder,
          onLine,
          command,
          ...(host !== undefined ? { cwd: home } : {}),
        })
      ) {
        onLine(`devc-sbx up --path ${path}`);
        const PATH = cli.path?.();
        await runCommandLines(command, onLine, PATH ? { PATH } : undefined);
      }
    } catch (e) {
      // ssh's own failure, not the `up`'s: its last line would read as why the start failed.
      const lost = host !== undefined && e instanceof CommandFailed &&
        e.code === 255;
      if (!lost) throw e;
      host.onTrouble();
      const why = sshFailure(e.code, e.stderr);
      throw new SbxError(
        `lost the connection to ${host.name}${
          why === null ? '' : ` (${why})`
        }: the start there may not have finished`,
      );
    }
    await this.refresh().catch(() => {});
  }

  /** `devc-sbx down NAME` for each running sandbox of home `localFolder`; false when none ran. */
  async stopProject(localFolder: string): Promise<boolean> {
    const names = [...this.#known.values()]
      .filter((e) => e.localFolder === localFolder).map((e) => e.name);
    for (const name of names) {
      const args = ['down', name];
      const out = await this.opts.cli.run(args);
      if (out.code !== 0) {
        await this.refresh().catch(() => {});
        throw new SbxError(failure(args, out));
      }
    }
    await this.refresh().catch(() => {});
    return names.length > 0;
  }
}
