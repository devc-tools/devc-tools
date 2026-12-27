// Projects on this machine, the `host` kind of environment (`environment.ts`): a project folder
// with its own herdr-core session (`hcHostSession`), every command run directly, with no Docker.
//
// The PATH every command gets is a login shell's (see {@link HostShell}): devc-desktop started
// from Finder has a bare environment, and a terminal's PATH is where `herdr-core`, `gh` and the
// agents are. A project's files are read and written with Deno's FS calls rather than shell argv, since
// `find -printf` and `mv -T` are GNU-only. {@link HostSource} finds the running projects by
// polling their cores' sockets. See `.plans/devc-web-host-environments.md` § D3, D4 and
// `.plans/devc-web-hc.md` C6.

import { existsSync } from 'node:fs';
import { basename, join } from 'jsr:@std/path';
import { connectHc, hcSocketPath } from '@devc-tools/core/hc.ts';
import { hcHostSession } from '@devc-tools/core/hc_names.ts';
import type { ContainerMount } from '@devc-tools/core/container.ts';
import {
  type ByteProc,
  type LineProc,
  runCapped,
  spawnBytes,
  spawnLines,
} from './proc.ts';
import {
  type BridgeRun,
  type DiscoveryHooks,
  type EnvExec,
  type EnvFiles,
  type Environment,
  type EnvironmentSource,
  type ExecOutput,
  type HcPlace,
  hostEnvironmentId,
  type PrBackend,
  type RunLimits,
  type RunningSession,
} from './environment.ts';
import { IMAGE_NAME, IMAGE_TTL_DAYS } from './images.ts';
import {
  contentHash,
  type DirEntry,
  FilesError,
  fileText,
  MAX_ENTRIES,
  MAX_READ_BYTES,
  readUpTo,
  sortEntries,
} from './files.ts';
import { parseRunningOutput, RUNNING_PROBE } from './sessions.ts';
import { hostBuiltins, hostPrBackend } from './pr_host.ts';

/** How often {@link HostSource} looks for the projects' cores. */
export const HOST_POLL_MS = 5000;

/** How long one one-shot command may take before it is killed. */
const EXEC_TIMEOUT_MS = 15_000;

/** The login shells whose `-lc` takes POSIX syntax; anything else (fish) gets `/bin/sh`. */
const POSIX_SHELLS = ['sh', 'bash', 'zsh', 'dash', 'ksh'];

/** The shell to probe and run login scripts with: `$SHELL` when POSIX, else `/bin/sh`. */
export function loginShellFor(shell: string | undefined): string {
  return shell !== undefined && shell.startsWith('/') &&
      POSIX_SHELLS.includes(basename(shell))
    ? shell
    : '/bin/sh';
}

/** The variables that say where herdr-core's sockets are, read from the login shell. */
export const HC_ENV_VARS = [
  'HC_SESSION',
  'HC_SOCKET',
  'XDG_RUNTIME_DIR',
  'XDG_STATE_HOME',
] as const;

/**
 * The probe: prints the login shell's PATH, then `E NAME=value` per set {@link HC_ENV_VARS},
 * then where `herdr-core` is (if anywhere).
 */
export const PROBE_SCRIPT = 'printf "%s\\n" "$PATH"; for v in ' +
  HC_ENV_VARS.join(' ') +
  '; do eval "x=\\${$v-}"; [ -n "$x" ] && printf "E %s=%s\\n" "$v" "$x"; done; ' +
  'command -v herdr-core || true';

/** What the login-shell probe found. */
export interface ShellProbe {
  shell: string;
  path: string;
  /** Absolute, or `''` when there is none. */
  hcPath: string;
  /** {@link HC_ENV_VARS} as the login shell has them. */
  hcEnv: Record<string, string>;
}

/**
 * {@link PROBE_SCRIPT}'s output: line 1 the PATH, `E` lines the herdr-core variables, the last
 * line `herdr-core` when absolute; else `fallbackHc` when that exists (`~/.local/bin/herdr-core`).
 */
export function parseProbe(
  stdout: string,
  fallbackPath: string,
  fallbackHc = '',
): { path: string; hcPath: string; hcEnv: Record<string, string> } {
  const lines = stdout.split('\n').map((l) => l.trim()).filter((l) => l);
  const path = lines[0] ?? '';
  const last = lines.length > 1 ? lines[lines.length - 1] : '';
  const hcEnv: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const m = /^E ([A-Z_]+)=(.*)$/.exec(line);
    if (m && (HC_ENV_VARS as readonly string[]).includes(m[1])) {
      hcEnv[m[1]] = m[2];
    }
  }
  return {
    path: path.includes('/') ? path : fallbackPath,
    hcPath: last.startsWith('/') ? last : fallbackHc,
    hcEnv,
  };
}

/**
 * This machine's login shell, probed once and again on each {@link refresh}: the PATH every host
 * command runs with, and the `herdr-core` on it. Shared by {@link HostSource} and its environments.
 */
export class HostShell {
  readonly shell: string;
  #probe: Promise<ShellProbe> | null = null;
  #last: ShellProbe | null = null;

  constructor(shell = Deno.env.get('SHELL')) {
    this.shell = loginShellFor(shell);
  }

  /** The last probe, or a first one. */
  current(): Promise<ShellProbe> {
    return this.#probe ?? this.refresh();
  }

  /** The last finished probe, for the long-lived spawns; null before one. */
  now(): ShellProbe | null {
    return this.#last;
  }

  refresh(): Promise<ShellProbe> {
    const fallback = Deno.env.get('PATH') ?? '/usr/bin:/bin';
    const probe = (async () => {
      let stdout = '';
      try {
        const out = await new Deno.Command(this.shell, {
          args: ['-lc', PROBE_SCRIPT],
          stdin: 'null',
          stdout: 'piped',
          stderr: 'null',
          signal: AbortSignal.timeout(EXEC_TIMEOUT_MS),
        }).output();
        stdout = new TextDecoder().decode(out.stdout);
      } catch { /* no shell, or a slow profile: devc web's own PATH */ }
      const home = Deno.env.get('HOME');
      const local = home ? `${home}/.local/bin/herdr-core` : '';
      const found = {
        shell: this.shell,
        ...parseProbe(
          stdout,
          fallback,
          local && existsSync(local) ? local : '',
        ),
      };
      this.#last = found;
      return found;
    })();
    this.#probe = probe;
    return probe;
  }

  /**
   * The environment herdr-core commands and socket lookups go by: devc web's own, then the login
   * shell's herdr-core variables and PATH.
   */
  hcEnv(p: ShellProbe): Record<string, string> {
    return { ...Deno.env.toObject(), ...p.hcEnv, PATH: p.path };
  }

  /** Where core `session`'s socket is, by {@link hcEnv}. */
  socketPath(p: ShellProbe, session: string): string {
    return hcSocketPath(session, this.hcEnv(p), {
      platform: Deno.build.os,
      uid: Deno.uid() ?? 0,
      home: Deno.env.get('HOME') ?? '/',
    });
  }

  /** `[shell, '-lc', script, ...args]`. */
  argv(script: string, ...args: string[]): string[] {
    return [this.shell, '-lc', script, ...args];
  }
}

/** The environment a host command gets: devc web's own, the probed PATH, then `x.env`. */
function execEnv(path: string | undefined, x: EnvExec): Record<string, string> {
  return { ...(path ? { PATH: path } : {}), ...x.env };
}

/** Runs `x` directly, to completion (killed after 15 s); a missing command exits 127. */
export async function hostRun(
  x: EnvExec,
  cwd: string,
  path: string | undefined,
  input?: Uint8Array,
): Promise<ExecOutput> {
  try {
    const child = new Deno.Command(x.cmd[0], {
      args: x.cmd.slice(1),
      cwd: x.cwd ?? cwd,
      env: execEnv(path, x),
      stdin: input === undefined ? 'null' : 'piped',
      stdout: 'piped',
      stderr: 'piped',
      signal: AbortSignal.timeout(EXEC_TIMEOUT_MS),
    }).spawn();
    if (input !== undefined) {
      const writer = child.stdin.getWriter();
      try {
        await writer.write(input);
        await writer.close();
      } catch { /* the child exited first: its status says why */ }
    }
    const out = await child.output();
    return {
      code: out.code,
      stdout: out.stdout,
      stderr: new TextDecoder().decode(out.stderr),
    };
  } catch (e) {
    return {
      code: 127,
      stdout: new Uint8Array(),
      stderr: e instanceof Error ? e.message : String(e),
    };
  }
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

/** A Deno FS error as a {@link FilesError}, else itself. */
function fsError(
  e: unknown,
  path: string,
  what: string,
  create = false,
): unknown {
  if (e instanceof FilesError) return e;
  if (e instanceof Deno.errors.NotFound) {
    return new FilesError(
      'not_found',
      create ? `${path}'s folder does not exist` : `${path} does not exist`,
    );
  }
  if (e instanceof Deno.errors.PermissionDenied) {
    return new FilesError('forbidden', `${path} can't be ${what} here`);
  }
  if (e instanceof Deno.errors.AlreadyExists) {
    return new FilesError('exists', `${path} already exists`);
  }
  if (e instanceof Deno.errors.NotADirectory) {
    return new FilesError(
      'not_found',
      create ? `${path}'s folder does not exist` : `${path} is not a directory`,
    );
  }
  return e;
}

/** Removes the attached images in `dir` ({@link IMAGE_NAME}) older than {@link IMAGE_TTL_DAYS}. */
async function pruneImages(dir: string): Promise<void> {
  const before = Date.now() - IMAGE_TTL_DAYS * 24 * 60 * 60 * 1000;
  for await (const e of Deno.readDir(dir)) {
    if (!e.isFile || !IMAGE_NAME.test(e.name)) continue;
    const path = join(dir, e.name);
    try {
      const { mtime } = await Deno.stat(path);
      if (mtime && mtime.getTime() < before) await Deno.remove(path);
    } catch {
      // Gone already, or not ours to remove: the next attach tries again.
    }
  }
}

/** A host project's {@link EnvFiles}: Deno FS calls, the same contract as the exec-backed ones. */
export function hostFiles(): EnvFiles {
  const readBytes = async (path: string, max: number) => {
    let info: Deno.FileInfo;
    try {
      info = await Deno.stat(path);
    } catch (e) {
      throw fsError(e, path, 'read');
    }
    // Checked before opening: opening a FIFO for reading would wait for a writer.
    if (!info.isFile) {
      throw new FilesError('bad_request', `${path} is not a file`);
    }
    let file: Deno.FsFile;
    try {
      file = await Deno.open(path, { read: true });
    } catch (e) {
      if (e instanceof Deno.errors.PermissionDenied) {
        throw new FilesError('forbidden', `${path} is not readable`);
      }
      throw fsError(e, path, 'read');
    }
    try {
      return await readUpTo(file, max + 1);
    } finally {
      file.close();
    }
  };
  const write = async (path: string, bytes: Uint8Array) => {
    let file: Deno.FsFile;
    try {
      // In place: truncated, so its inode and mode are kept.
      file = await Deno.open(path, { write: true, truncate: true });
    } catch (e) {
      throw fsError(e, path, 'saved');
    }
    try {
      let n = 0;
      while (n < bytes.length) n += await file.write(bytes.subarray(n));
    } finally {
      file.close();
    }
  };
  return {
    async list(path) {
      const entries: DirEntry[] = [];
      try {
        for await (const e of Deno.readDir(path)) {
          const full = join(path, e.name);
          const own = await Deno.lstat(full).catch(() => null);
          if (own?.isSymlink) {
            const to = await Deno.stat(full).catch(() => null);
            entries.push({
              name: e.name,
              kind: 'symlink',
              ...(to?.isDirectory
                ? { to: 'dir' }
                : to?.isFile
                ? { to: 'file' }
                : {}),
            });
          } else if (own?.isDirectory) {
            entries.push({ name: e.name, kind: 'dir' });
          } else if (own?.isFile) {
            entries.push({ name: e.name, kind: 'file', size: own.size });
          } // Sockets, FIFOs and devices are listed as files that don't open.
          else entries.push({ name: e.name, kind: 'file' });
        }
      } catch (e) {
        if (e instanceof Deno.errors.PermissionDenied) {
          throw new FilesError('forbidden', `${path} is not readable`);
        }
        throw fsError(e, path, 'listed');
      }
      const sorted = sortEntries(entries);
      return {
        entries: sorted.slice(0, MAX_ENTRIES),
        truncated: sorted.length > MAX_ENTRIES,
      };
    },
    async read(path) {
      const bytes = await readBytes(path, MAX_READ_BYTES);
      return { ...fileText(bytes, path), hash: await contentHash(bytes) };
    },
    readBytes,
    async create(path, kind) {
      try {
        if (kind === 'file') {
          (await Deno.open(path, { createNew: true, write: true })).close();
        } else await Deno.mkdir(path);
      } catch (e) {
        throw fsError(e, path, 'created', true);
      }
      return { path };
    },
    async rename(from, to) {
      if (await Deno.lstat(to).then(() => true, () => false)) {
        throw new FilesError('exists', `${to} already exists`);
      }
      try {
        await Deno.rename(from, to);
      } catch (e) {
        throw fsError(e, from, 'renamed');
      }
      return { path: to };
    },
    async delete(path) {
      try {
        // A link is removed itself, never what it points to.
        await Deno.remove(path, { recursive: true });
      } catch (e) {
        throw fsError(e, path, 'deleted');
      }
      return {};
    },
    async write(dir, file, text) {
      try {
        await Deno.mkdir(dir, { recursive: true });
        await Deno.writeTextFile(file, text);
      } catch (e) {
        throw fsError(e, file, 'written');
      }
    },
    async writeImage(dir, file, bytes) {
      try {
        await Deno.mkdir(dir, { recursive: true, mode: 0o700 });
        if (Deno.build.os !== 'windows') await Deno.chmod(dir, 0o700);
        await Deno.writeFile(file, bytes, { mode: 0o600, createNew: true });
      } catch (e) {
        throw fsError(e, file, 'written');
      }
      await pruneImages(dir).catch(() => {});
    },
    async writeText(path, text, base) {
      const bytes = new TextEncoder().encode(text);
      if (bytes.length > MAX_READ_BYTES) {
        throw new FilesError(
          'too_large',
          `${path} would be ${bytes.length} bytes; files up to ${MAX_READ_BYTES} bytes can be saved`,
        );
      }
      if (base !== undefined) {
        let current: string | null;
        try {
          current = await contentHash(await readBytes(path, MAX_READ_BYTES));
        } catch (e) {
          if (!(e instanceof FilesError && e.code === 'not_found')) throw e;
          current = null;
        }
        if (current !== base) {
          throw new FilesError(
            'conflict',
            `${path} changed since it was opened`,
          );
        }
      }
      await write(path, bytes);
      return { hash: await contentHash(bytes), size: bytes.length };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The environment
// ---------------------------------------------------------------------------------------------

/**
 * The linked worktrees of the repo at `folder`, from `git worktree list --porcelain`: every
 * `worktree <path>` after the first (the main one) that is an existing directory. `[]` when it
 * is no repo or git is missing.
 */
export function parseWorktreeList(text: string): string[] {
  return text.split('\n').filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length)).slice(1);
}

/** A project folder on this machine: see the module header. */
export class HostEnvironment implements Environment {
  readonly kind = 'host' as const;
  readonly id: string;
  readonly hc: HcPlace;
  readonly caps = { stop: true, down: false, containerPaths: false };
  readonly files = hostFiles();
  readonly pr: PrBackend;

  constructor(
    readonly localFolder: string,
    private shell: HostShell,
    opts: {
      home?: string;
      builtins?: () => Promise<string>;
      /** Its id and terminals when it is no project: this machine's own (`THIS_MACHINE_ID`). */
      place?: { id: string; hc: HcPlace };
    } = {},
  ) {
    this.id = opts.place?.id ?? hostEnvironmentId(localFolder);
    this.hc = opts.place?.hc ??
      { session: hcHostSession(localFolder), machine: null };
    const home = opts.home ?? Deno.env.get('HOME') ?? '.';
    this.pr = hostPrBackend({
      env: this,
      home,
      builtins: opts.builtins ?? hostBuiltins(home),
    });
  }

  async prepare(): Promise<void> {
    await this.shell.refresh();
  }

  #path(): string | undefined {
    return this.shell.now()?.path;
  }

  #opts(x: EnvExec) {
    return { cwd: x.cwd ?? this.localFolder, env: execEnv(this.#path(), x) };
  }

  spawn(x: EnvExec): LineProc {
    return spawnLines(x.cmd[0], x.cmd.slice(1), this.#opts(x));
  }

  spawnBytes(x: EnvExec): ByteProc {
    return spawnBytes(x.cmd[0], x.cmd.slice(1), this.#opts(x));
  }

  async run(x: EnvExec, input?: Uint8Array): Promise<ExecOutput> {
    await this.shell.current();
    return hostRun(x, this.localFolder, this.#path(), input);
  }

  async runLimited(x: EnvExec, limits: RunLimits): Promise<BridgeRun> {
    await this.shell.current();
    return runCapped(x.cmd[0], x.cmd.slice(1), limits, this.#opts(x));
  }

  loginShell(script: string, ...args: string[]): string[] {
    return this.shell.argv(script, ...args);
  }

  home(): Promise<string | null> {
    const home = Deno.env.get('HOME');
    return Promise.resolve(home?.startsWith('/') ? home : null);
  }

  /** The identity bind: a host path is its own path. */
  mounts(): Promise<ContainerMount[]> {
    return Promise.resolve([
      { type: 'bind', source: '/', destination: '/', rw: true },
    ]);
  }

  async repoSources(): Promise<string[]> {
    const out = await this.run({
      cmd: ['git', '-C', this.localFolder, 'worktree', 'list', '--porcelain'],
    });
    if (out.code !== 0) return [];
    const dirs: string[] = [];
    for (
      const path of parseWorktreeList(new TextDecoder().decode(out.stdout))
    ) {
      if ((await Deno.stat(path).catch(() => null))?.isDirectory) {
        dirs.push(path);
      }
    }
    return dirs;
  }

  async runningAgents(): Promise<RunningSession[]> {
    const out = await this.run({ cwd: '/', cmd: ['sh', '-c', RUNNING_PROBE] });
    if (out.code !== 0) return [];
    return parseRunningOutput(new TextDecoder().decode(out.stdout));
  }

  running(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

// ---------------------------------------------------------------------------------------------
// The source
// ---------------------------------------------------------------------------------------------

/** How long a host project's core may take to answer after `server start`. */
export const CORE_START_MS = 15_000;

/** How a {@link HostSource} looks at a project's core; tests replace it. */
export interface HostCoreDeps {
  /** Whether core `session`'s socket answers. */
  answers(probe: ShellProbe, session: string): Promise<boolean>;
  /** Whether core `session` has state on this machine (it ran here before). */
  exists(probe: ShellProbe, session: string): boolean;
  /** `herdr-core server start|stop` for `session`, in `cwd`; its exit and stderr. */
  server(
    probe: ShellProbe,
    session: string,
    verb: 'start' | 'stop',
    cwd: string,
  ): Promise<{ code: number; stderr: string }>;
}

/** The real {@link HostCoreDeps}, through `shell`. */
export function hostCoreDeps(shell: HostShell): HostCoreDeps {
  return {
    answers: async (probe, session) => {
      try {
        const conn = await connectHc(shell.socketPath(probe, session));
        conn.close();
        return true;
      } catch {
        return false;
      }
    },
    exists: (probe, session) => {
      const env = shell.hcEnv(probe);
      const state = env.XDG_STATE_HOME ||
        `${Deno.env.get('HOME') ?? '/'}/.local/state`;
      return existsSync(`${state}/herdr-core/${session}`);
    },
    server: async (probe, session, verb, cwd) => {
      if (probe.hcPath === '') return { code: 127, stderr: 'no herdr-core' };
      const out = await hostRun(
        { cmd: [probe.hcPath, 'server', verb], env: { HC_SESSION: session } },
        cwd,
        probe.path,
      );
      return { code: out.code, stderr: out.stderr };
    },
  };
}

/** The message for a machine without `herdr-core` (D5's install line). */
export const NO_HC_MESSAGE =
  "herdr-core is not installed on this machine (not on your login shell's PATH or in " +
  '~/.local/bin). Install it: curl -fsSL https://releases.herdr.dev/core/install.sh | sh';

/**
 * The projects on this machine as an {@link EnvironmentSource}. `candidates` are the folders
 * whose effective environment is `host`; each whose core (`hcHostSession`) answers is an
 * environment, one with state but no answer is stopped. Polled every {@link HOST_POLL_MS}, and on {@link refresh}.
 */
export class HostSource implements EnvironmentSource {
  readonly kind = 'host' as const;
  readonly shell: HostShell;
  #hooks: DiscoveryHooks | null = null;
  #known = new Map<string, HostEnvironment>();
  #stopped = new Map<string, { id: string; localFolder: string }>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #queue: Promise<void> = Promise.resolve();
  readonly #core: HostCoreDeps;
  readonly #opts: {
    candidates: () => string[];
    pollMs: number;
    home?: string;
  };

  constructor(opts: {
    candidates: () => string[];
    shell?: HostShell;
    pollMs?: number;
    home?: string;
    core?: HostCoreDeps;
  }) {
    this.shell = opts.shell ?? new HostShell();
    this.#core = opts.core ?? hostCoreDeps(this.shell);
    this.#opts = { pollMs: HOST_POLL_MS, ...opts };
  }

  start(hooks: DiscoveryHooks): void {
    this.#hooks = hooks;
    const tick = () =>
      this.refresh().catch((e) =>
        hooks.onError(e instanceof Error ? e.message : String(e))
      ).finally(() => hooks.onListed?.());
    void tick();
    this.#timer = setInterval(tick, this.#opts.pollMs);
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#hooks = null;
  }

  stopped(): ReadonlyMap<string, { id: string; localFolder: string }> {
    return this.#stopped;
  }

  environment(record: { localFolder: string }): HostEnvironment {
    return new HostEnvironment(
      record.localFolder,
      this.shell,
      this.#opts.home !== undefined ? { home: this.#opts.home } : {},
    );
  }

  /** Looks again, one look at a time. */
  refresh(): Promise<void> {
    const next = this.#queue.then(() => this.#refreshOnce());
    this.#queue = next.catch(() => {});
    return next;
  }

  async #refreshOnce(): Promise<void> {
    const probe = await this.shell.current();
    const hooks = this.#hooks;
    if (hooks === null) return;
    const running = new Map<string, string>();
    const stopped = new Map<string, { id: string; localFolder: string }>();
    for (const folder of new Set(this.#opts.candidates())) {
      const session = hcHostSession(folder);
      const id = hostEnvironmentId(folder);
      if (await this.#core.answers(probe, session)) running.set(id, folder);
      else if (this.#core.exists(probe, session)) {
        stopped.set(id, { id, localFolder: folder });
      }
    }
    if (this.#hooks !== hooks) return;
    for (const id of [...this.#known.keys()]) {
      if (running.has(id)) continue;
      this.#known.delete(id);
      hooks.onRemove(id);
    }
    const stoppedKey = (m: Map<string, unknown>) => [...m.keys()].sort().join();
    if (stoppedKey(stopped) !== stoppedKey(this.#stopped)) {
      this.#stopped = stopped;
      hooks.onStoppedChange();
    }
    for (const [id, folder] of running) {
      if (this.#known.has(id)) continue;
      const env = this.environment({ localFolder: folder });
      this.#known.set(id, env);
      hooks.onAdd(env);
    }
  }

  /**
   * `herdr-core server start` for the project's core, in the folder, then waits for it to answer.
   * Throws when there is no `herdr-core`, or when it doesn't come up.
   */
  async startProject(
    localFolder: string,
    onLine: (line: string) => void,
  ): Promise<void> {
    const probe = await this.shell.refresh();
    if (probe.hcPath === '') throw new Error(NO_HC_MESSAGE);
    const session = hcHostSession(localFolder);
    onLine(`HC_SESSION=${session} herdr-core server start`);
    const out = await this.#core.server(probe, session, 'start', localFolder);
    if (out.code !== 0) {
      throw new Error(out.stderr.trim() || 'starting herdr-core failed');
    }
    const until = Date.now() + CORE_START_MS;
    while (Date.now() < until) {
      if (await this.#core.answers(probe, session)) {
        await this.refresh();
        return;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    await this.refresh();
    throw new Error(
      `herdr-core didn't answer in ${Math.round(CORE_START_MS / 1000)}s.`,
    );
  }

  /** `herdr-core server stop` for the project's core; `false` when it was not running. */
  async stopProject(localFolder: string): Promise<boolean> {
    const session = hcHostSession(localFolder);
    const probe = await this.shell.current();
    if (!(await this.#core.answers(probe, session))) return false;
    const out = await this.#core.server(probe, session, 'stop', '/');
    await this.refresh();
    if (out.code !== 0) {
      throw new Error(out.stderr.trim() || `stopping ${session} failed`);
    }
    return true;
  }
}
