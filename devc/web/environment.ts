// `devc web`'s environments: one project's place to run commands, and the sources that find them
// and start and stop them. A devcontainer (`containers.ts`) is one kind, a devc-sbx sandbox
// (`env_sbx.ts`) another, a folder on this machine (`env_host.ts`) the third; everything that runs
// a command for a project — the Files node, Past sessions, language servers, the page's PR review
// — goes through an {@link Environment}, so nothing outside those modules knows which kind it has.
// See `.plans/devc-web-host-environments.md` and `.plans/archived/devc-web-sandboxes.md`.

import { createHash } from 'node:crypto';
import type { ContainerMount } from '@devc-tools/core/container.ts';
import type { BridgeCapability } from '@devc-tools/core/bridge.ts';
import type { ByteProc, LineProc } from './proc.ts';
import type { DirEntry } from './files.ts';
import type { MountedRepo } from './git_repo.ts';

export type EnvironmentKind = 'container' | 'sandbox' | 'host';

/** The kinds in the order the `projects` message lists them. */
export const ENVIRONMENT_KINDS: readonly EnvironmentKind[] = [
  'container',
  'sandbox',
  'host',
];

/** One finished command, stdout as bytes. */
export interface ExecOutput {
  code: number;
  stdout: Uint8Array;
  stderr: string;
}

/** A command to run in an environment. */
export interface EnvExec {
  /** argv, exec'd directly (no shell). */
  cmd: string[];
  /** Default: a container's `remoteWorkspaceFolder`, a host project's folder. */
  cwd?: string;
  /** On top of the environment's own. */
  env?: Record<string, string>;
  /** stdin piped (Herdr's JSON lines). */
  interactive?: boolean;
}

/** A one-shot run's limits (the PR review's bridge commands). */
export interface RunLimits {
  timeoutMs: number;
  maxOutput: number;
}

/** A bridge command's end: its exit, or why it was killed. */
export type BridgeRun =
  | { kind: 'exit'; code: number; stdout: string; stderr: string }
  | { kind: 'timeout' }
  | { kind: 'too_large' };

/** A live Claude process's session: which herdr-core terminal runs it. */
export interface RunningSession {
  session: string;
  /** Its `HC_SESSION`: the core its terminal belongs to, as the process sees it. */
  hcSession: string;
  /** Its `HC_TERMINAL_ID`: local to that core (`t7`). */
  terminal: string;
}

/**
 * Where an environment's terminals live: the herdr-core session devc web connects to, and the
 * machine on it (null: the session's own terminals).
 */
export interface HcPlace {
  session: string;
  machine: string | null;
  /**
   * The tail of the `--via` devc web adds the machine with, for one that is not a container's: a
   * sandbox's on another machine (`sbx_via.ts`). Absent on a local sandbox: devc-sbx adds it.
   */
  via?: string;
}

/**
 * An environment's own filesystem, for the Files node and the writes made as its user: paths are
 * absolute in the environment. Every method throws `FilesError` (`not_found`, `not_file` as
 * `bad_request`, `forbidden`, `exists`, `conflict`, `too_large`, `not_running`), or an `Error`.
 */
export interface EnvFiles {
  list(path: string): Promise<{ entries: DirEntry[]; truncated: boolean }>;
  read(path: string): Promise<{ text: string; size: number; hash: string }>;
  /** Up to one byte past `max`, which the caller refuses. */
  readBytes(path: string, max: number): Promise<Uint8Array>;
  create(path: string, kind: 'file' | 'dir'): Promise<{ path: string }>;
  /** `to` is in `from`'s folder. */
  rename(from: string, to: string): Promise<{ path: string }>;
  delete(path: string): Promise<Record<string, never>>;
  /** Writes `text` to `file`, making folder `dir` first. */
  write(dir: string, file: string, text: string): Promise<void>;
  /**
   * Writes an attached image's `bytes` to new file `file` in `dir` (`0600`; `dir` made `0700`),
   * then removes the images in `dir` older than `IMAGE_TTL_DAYS` (`images.ts`).
   */
  writeImage(dir: string, file: string, bytes: Uint8Array): Promise<void>;
  /** Saves in place; with `base`, the current bytes must still hash to it. */
  writeText(
    path: string,
    text: string,
    base: string | undefined,
  ): Promise<{ hash: string; size: number }>;
}

/** The page's PR review for one environment's repos. */
export interface PrBackend {
  /** The repo at host folder `root` as a pinned line (`target`, `grants`), or why there is none. */
  pin(
    root: string,
  ): Promise<
    { target: string; grants: BridgeCapability[] } | { problem: string }
  >;
  /** `<command> --repo <target> …args`, the built-in recipe, under `limits`. */
  run(
    command: string,
    target: string,
    args: string[],
    limits: RunLimits,
  ): Promise<BridgeRun>;
}

export interface Environment {
  /** The wire's `container`: a container's full Docker id, a host project's {@link hostEnvironmentId}. */
  readonly id: string;
  readonly kind: EnvironmentKind;
  readonly localFolder: string;
  /** The name of the other machine a sandbox is on (`sandboxHosts`); absent: this one. */
  readonly sandboxHost?: string;
  /** Where its terminals live. */
  readonly hc: HcPlace;
  /** Resolves how to reach it; again on Retry and before a server start. */
  prepare(): Promise<void>;
  /** Long-lived, lines on stdout. */
  spawn(x: EnvExec): LineProc;
  /** Long-lived, raw bytes (a language server). */
  spawnBytes(x: EnvExec): ByteProc;
  /** One-shot, bytes out; with `input`, piped to stdin. */
  run(x: EnvExec, input?: Uint8Array): Promise<ExecOutput>;
  /** One-shot, stdout kept up to `limits` (the PR review's bridge commands). */
  runLimited(x: EnvExec, limits: RunLimits): Promise<BridgeRun>;
  /** argv running `script` in a login shell, `args` as `$0`/`$@`. */
  loginShell(script: string, ...args: string[]): string[];
  /** The user's `$HOME` there, or null. */
  home(): Promise<string | null>;
  /** A sandbox's workspace folder in it (`/workspaces`), which holds its repos. Absent: none. */
  workspaceFolder?(): Promise<string>;
  /** The path map: a container's mount table; a host project's identity bind. */
  mounts(): Promise<ContainerMount[]>;
  /** Host folders `mountedRepos` looks for repos in, besides `localFolder`. */
  repoSources(): Promise<string[]>;
  /**
   * The repos as found **in the environment** (a sandbox's), `localFolder` first, each `folder`
   * the host path {@link mounts} maps to its path there: used instead of `mountedRepos`' host
   * reads, and every git read of these repos runs in the environment too. Absent: the host's.
   */
  envRepos?(): Promise<MountedRepo[]>;
  files: EnvFiles;
  /** Live Claude processes: which session id runs in which terminal. */
  runningAgents(): Promise<RunningSession[]>;
  /** Whether it still runs (a language server's crash told from its container stopping). */
  running(): Promise<boolean>;
  pr: PrBackend;
  caps: { stop: boolean; down: boolean; containerPaths: boolean };
}

/** What an {@link EnvironmentSource} tells the server. */
export interface DiscoveryHooks {
  /** An environment runs. */
  onAdd(env: Environment): void;
  /** A running one stopped or went away. */
  onRemove(id: string): void;
  /** The set of stopped ones changed: see {@link EnvironmentSource.stopped}. */
  onStoppedChange(): void;
  onError(message: string): void;
  /** A listing finished, or failed: the running and stopped sets reflect it. */
  onListed?(): void;
  /** A sandbox host's state changed (`SandboxSource.status`). */
  onHostStatus?(): void;
}

export interface EnvironmentSource {
  readonly kind: EnvironmentKind;
  start(hooks: DiscoveryHooks): void;
  stop(): void;
  /** Lists again; throws when listing fails. */
  refresh(): Promise<void>;
  stopped(): ReadonlyMap<string, { id: string; localFolder: string }>;
  /** A stopped one's environment, for its mounts and repos (nothing is run in it). */
  environment(record: { id: string; localFolder: string }): Environment;
  startProject(
    localFolder: string,
    onLine: (line: string) => void,
  ): Promise<void>;
  /** `false` when it was not running. */
  stopProject(localFolder: string): Promise<boolean>;
  /** `false` when there was nothing to remove. */
  downProject?(localFolder: string): Promise<boolean>;
}

/** SHA-256 of the folder's UTF-8, lowercase hex. */
function folderHash(localFolder: string): string {
  return createHash('sha256').update(localFolder, 'utf8').digest('hex');
}

/** This machine's own terminals' environment id: those of the default herdr-core session. */
export const THIS_MACHINE_ID = 'this-machine';

/** A host project's environment id: `host-` and 16 hex chars of its folder's hash. */
export function hostEnvironmentId(localFolder: string): string {
  return `host-${folderHash(localFolder).slice(0, 16)}`;
}
