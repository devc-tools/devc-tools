// Another machine whose devc-sbx sandboxes devc web drives (`sandboxHosts` in the global config),
// reached with the user's own `ssh`: nothing runs or listens there for devc web. See
// `.plans/archived/devc-web-remote-sandboxes.md` (its Step 0 has the measurements behind this).
//
// ssh joins its arguments with spaces and the remote shell splits them again, so every command goes
// as ONE string with each word quoted ({@link sshArgv}). Commands share one connection
// (`ControlMaster`), kept for a minute after the last. ssh's own failure is exit 255 with its own
// message on stderr, or none when an open connection was lost: {@link sshFailure} tells it from a
// remote command that failed, and it is reported as {@link HostUnreachable}, never as the
// command's result.

import { shellQuote } from '@devc-tools/core/mount_check.ts';
import type { SandboxHost } from '@devc-tools/core/config.ts';
import type { BridgeRun, ExecOutput, RunLimits } from './environment.ts';
import {
  type ByteProc,
  type LineProc,
  runBytes,
  runCapped,
  spawnBytes,
  spawnLines,
} from './proc.ts';

export type { SandboxHost };

/** The longest unix socket path macOS allows (`sun_path`, less its NUL). */
const MAX_SOCKET_PATH = 103;
/** `%C` is 40 hex characters, and ssh binds the socket under a name 17 longer first. */
const CONTROL_NAME = 40 + 17;

/** `~/.cache/devc/ssh`: the shared connections' sockets; null without a `$HOME`. */
export function sshControlDir(
  home = Deno.env.get('HOME'),
): string | null {
  return home ? `${home.replace(/\/+$/, '')}/.cache/devc/ssh` : null;
}

/** Makes {@link sshControlDir}, only this user's. */
export async function ensureSshControlDir(): Promise<void> {
  const dir = sshControlDir();
  if (dir === null) return;
  await Deno.mkdir(dir, { recursive: true, mode: 0o700 });
  await Deno.chmod(dir, 0o700);
}

/**
 * The options that share a connection, or none when the socket's path would be too long or has
 * characters ssh reads in an option: a path that does not fit is a fatal error to ssh.
 */
function controlOptions(dir: string | null): string[] {
  if (
    dir === null || /[\s%"'\\]/.test(dir) ||
    new TextEncoder().encode(dir).length + 1 + CONTROL_NAME > MAX_SOCKET_PATH
  ) return [];
  return [
    '-o',
    'ControlMaster=auto',
    '-o',
    'ControlPersist=60',
    '-o',
    `ControlPath=${dir}/%C`,
  ];
}

/** The local argv that runs `argv` on `host`: every word shell-quoted into ONE remote command. */
export function sshArgv(host: SandboxHost, argv: readonly string[]): string[] {
  return sshScriptArgv(host, argv.map(shellQuote).join(' '));
}

/** {@link sshArgv} for `script`, a line for the remote shell as it is. */
function sshScriptArgv(host: SandboxHost, script: string): string[] {
  return [
    'ssh',
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    ...controlOptions(sshControlDir()),
    '--',
    host.ssh,
    script,
  ];
}

/** Runs its arguments (ssh); its failure to connect, or a lost connection, stays readable. */
const SSH_TERMINAL_SCRIPT =
  '"$@"; code=$?; [ "$code" -eq 255 ] || exit "$code"; ' +
  `printf '\\nssh exited 255. Press Enter to close. '; read -r _; exit 255`;

/**
 * The local argv of a terminal on `host`: the user's login shell there, in `dir` when it exists.
 * Its own connection, not the shared one: it may ask for a passphrase, takes none of the
 * connection's sessions, and nothing else ends with it.
 */
export function sshTerminalArgv(host: SandboxHost, dir: string): string[] {
  // In `sh`: the login shell may be any.
  const there = `cd ${shellQuote(dir)} 2>/dev/null; ` +
    'exec "${SHELL:-/bin/sh}" -l';
  return [
    '/bin/sh',
    '-c',
    SSH_TERMINAL_SCRIPT,
    'sh',
    'ssh',
    '-t',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3',
    '--',
    host.ssh,
    `exec sh -c ${shellQuote(there)}`,
  ];
}

/** What ssh prints when a shared connection is full or not up yet, before using its own. */
const SHARING_NOISE =
  /^(mux_client_request_session: session request failed|ControlSocket .* already exists, disabling multiplexing)/;

/** `stderr` without what ssh says of sharing connections: the command ran all the same. */
export function withoutSshNoise(stderr: string): string {
  return stderr.split('\n').filter((l) => !SHARING_NOISE.test(l)).join('\n');
}

/** Lines ssh itself writes when it can't connect, authenticate or stay connected. */
const SSH_ERROR = new RegExp(
  [
    '^ssh: ',
    '^ssh_',
    '^kex_exchange_identification',
    '^banner exchange',
    '^Connection (closed|reset|to|timed out)',
    '^client_loop: ',
    '^Timeout, server ',
    '^mux_client_',
    '^unix_listener',
    '^Received disconnect from ',
    '^Disconnected from ',
    '^Host key verification failed',
    '^No .* host key is known for ',
    '^Unable to negotiate with ',
    '^Too many authentication failures',
    '^[^ ]+: Permission denied \\(',
    '^Bad (owner|configuration|port)',
    'terminating, \\d+ bad configuration options',
  ].join('|'),
);

/** Why ssh itself failed, for a command that ended with `code` and `stderr`; null when it didn't. */
export function sshFailure(code: number | null, stderr: string): string | null {
  if (code !== 255) return null;
  const lines = withoutSshNoise(stderr).split('\n').map((l) => l.trim())
    .filter((l) => l !== '');
  // An open connection that is lost says nothing.
  if (lines.length === 0) return 'the connection was lost';
  return lines.findLast((l) => SSH_ERROR.test(l)) ?? null;
}

/** ssh could not reach the host, or lost it: the command may not have run, or not to its end. */
export class HostUnreachable extends Error {
  constructor(readonly host: string, readonly why: string) {
    super(`cannot reach ${host}: ${why}`);
  }
}

/**
 * How many one-shot commands may run on a host at once. sshd's default is 10 sessions per
 * connection, which the `docker events` stream and the sandboxes' terminals use too; past it ssh
 * opens a slower connection of its own.
 */
export const MAX_COMMANDS = 6;

/** How long the check that a host answers may take. ssh gives up on a dead connection before. */
const PROBE_TIMEOUT_MS = 75_000;

/**
 * Kills the remote command when stdin closes, which ssh's end does: `docker events` reads no
 * stdin, so it would otherwise stay on the host after every lost or restarted stream.
 */
function untilStdinCloses(argv: readonly string[]): string {
  const cmd = argv.map(shellQuote).join(' ');
  // In `sh`: the login shell may be any.
  return `exec sh -c ${
    shellQuote(
      `exec 3<&0; ${cmd} </dev/null 3<&- & p=$!; ` +
        '{ cat >/dev/null; kill $p 2>/dev/null; } <&3 >/dev/null 2>&1 & ' +
        'exec 3<&-; wait $p',
    )
  }`;
}

/** Runs commands on one {@link SandboxHost}, each as `proc.ts` runs them here. */
export class SshHost {
  /** Why it is unreachable, or null: commands then fail at once instead of each waiting. */
  down: string | null = null;
  /** Called when a command could not reach the host, for whoever watches it to check. */
  onTrouble: () => void = () => {};
  #free = MAX_COMMANDS;
  #waiting: (() => void)[] = [];

  constructor(
    readonly config: SandboxHost,
    /** Replaces `ssh` (tests). */
    private readonly ssh: string = 'ssh',
  ) {}

  get name(): string {
    return this.config.name;
  }

  /** The local argv that runs `argv` there. */
  argv(argv: readonly string[]): string[] {
    return [this.ssh, ...sshArgv(this.config, argv).slice(1)];
  }

  #unreachable(why: string): HostUnreachable {
    this.onTrouble();
    return new HostUnreachable(this.name, why);
  }

  /** Runs `f` when one of the {@link MAX_COMMANDS} is free. */
  async #limited<T>(f: () => Promise<T>): Promise<T> {
    if (this.#free > 0) this.#free--;
    else await new Promise<void>((resolve) => this.#waiting.push(resolve));
    try {
      if (this.down !== null) throw new HostUnreachable(this.name, this.down);
      return await f();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#free++;
    }
  }

  /** `argv` to completion, `input` piped to its stdin. Throws {@link HostUnreachable}. */
  run(
    argv: readonly string[],
    timeoutMs: number,
    input?: Uint8Array,
  ): Promise<ExecOutput> {
    return this.#limited(async () => {
      const [cmd, ...args] = this.argv(argv);
      const out = await runBytes(cmd, args, timeoutMs, input);
      const why = sshFailure(out.code, out.stderr);
      if (why !== null) throw this.#unreachable(why);
      return { ...out, stderr: withoutSshNoise(out.stderr) };
    });
  }

  /** {@link run} with stdout as text. */
  async text(
    argv: readonly string[],
    timeoutMs: number,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const out = await this.run(argv, timeoutMs);
    return { ...out, stdout: new TextDecoder().decode(out.stdout) };
  }

  /** `argv` under `limits`, as `runCapped`. Throws {@link HostUnreachable}. */
  capped(argv: readonly string[], limits: RunLimits): Promise<BridgeRun> {
    return this.#limited(async () => {
      const [cmd, ...args] = this.argv(argv);
      const r = await runCapped(cmd, args, limits);
      if (r.kind !== 'exit') return r;
      const why = sshFailure(r.code, r.stderr);
      if (why !== null) throw this.#unreachable(why);
      return { ...r, stderr: withoutSshNoise(r.stderr) };
    });
  }

  /** Long-lived, lines on stdout. */
  spawn(argv: readonly string[]): LineProc {
    const [cmd, ...args] = this.argv(argv);
    return spawnLines(cmd, args);
  }

  /** Long-lived, raw bytes. */
  spawnBytes(argv: readonly string[]): ByteProc {
    const [cmd, ...args] = this.argv(argv);
    return spawnBytes(cmd, args);
  }

  /** A long-lived `argv` that reads no stdin, ended on the host too when this one is killed. */
  stream(argv: readonly string[]): LineProc {
    const args = sshScriptArgv(this.config, untilStdinCloses(argv)).slice(1);
    return spawnLines(this.ssh, args);
  }

  /**
   * Whether the host answers: null, or why not. Asks even while it is {@link down}, and opens the
   * shared connection the commands after it use.
   */
  async probe(): Promise<string | null> {
    try {
      await ensureSshControlDir().catch(() => {});
      const [cmd, ...args] = this.argv(['true']);
      const out = await runBytes(cmd, args, PROBE_TIMEOUT_MS);
      if (out.code === 0) return null;
      return sshFailure(out.code, out.stderr) ??
        (withoutSshNoise(out.stderr).trim().split('\n').at(-1) ||
          `ssh exited ${out.code}`);
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }
}

/** A host's state on the wire (`projects`' `sandboxHosts`). */
export type HostState = 'connecting' | 'connected' | 'unreachable';

export interface HostStatus {
  name: string;
  state: HostState;
  error?: string;
}

/** A failure that trying again will not mend by itself: only {@link HostWatch.retry} does. */
export class HostRefused extends Error {}

/**
 * Follows one host for a server's lifetime: a check that it answers, then a `docker events` stream
 * there with a listing as it starts, as `containers.ts`'s `DockerEvents` does here. When the host
 * can't be reached, or the listing fails, it is `unreachable` and tried again after 2 s, doubling
 * to 60 s, or at once on {@link retry}.
 */
export class HostWatch {
  #status: HostStatus;
  #stopped = false;
  #events: LineProc | null = null;
  #wake: (() => void) | null = null;
  #delay: number;
  #checking: Promise<void> | null = null;

  constructor(
    private readonly opts: {
      host: SshHost;
      /** The stream's argv on the host. */
      events: readonly string[];
      onLine: (line: string) => void;
      /** The listing; throws when it fails. */
      list: () => Promise<void>;
      onStatus: (status: HostStatus) => void;
      /** A try has finished, whatever came of it. */
      onTried?: () => void;
      minDelayMs?: number;
      maxDelayMs?: number;
    },
  ) {
    this.#status = { name: opts.host.name, state: 'connecting' };
    this.#delay = this.#minDelay;
    opts.host.onTrouble = () => void this.check();
  }

  get status(): HostStatus {
    return this.#status;
  }

  get #minDelay(): number {
    return this.opts.minDelayMs ?? 2_000;
  }

  start(): void {
    void this.#run();
  }

  stop(): void {
    this.#stopped = true;
    this.#events?.kill();
    this.#wake?.();
  }

  /** Tries now rather than at the next retry; when connected, checks that it still is. */
  retry(): void {
    this.#delay = this.#minDelay;
    if (this.#wake === null) {
      void this.check();
      return;
    }
    if (this.#status.state === 'unreachable') this.#set('connecting');
    this.#wake();
  }

  /** While the stream runs: asks the host, and ends the stream when it does not answer. */
  check(): Promise<void> {
    if (this.#stopped || this.#events === null) return Promise.resolve();
    this.#checking ??= (async () => {
      const events = this.#events;
      const why = await this.opts.host.probe();
      if (why === null || this.#events !== events || this.#stopped) return;
      this.#down(why);
      events?.kill();
    })().finally(() => this.#checking = null);
    return this.#checking;
  }

  #set(state: HostState, error?: string): void {
    const old = this.#status;
    if (this.#stopped || (old.state === state && old.error === error)) return;
    this.#status = {
      name: this.opts.host.name,
      state,
      ...(error !== undefined ? { error } : {}),
    };
    this.opts.onStatus(this.#status);
  }

  #down(why: string): void {
    this.opts.host.down = why;
    this.#set('unreachable', why);
  }

  async #run(): Promise<void> {
    const { host } = this.opts;
    while (!this.#stopped) {
      let refused = false;
      const why = await host.probe();
      if (this.#stopped) return;
      if (why !== null) {
        this.#down(why);
        this.opts.onTried?.();
      } else {
        host.down = null;
        refused = await this.#follow();
      }
      if (this.#stopped) return;
      await this.#sleep(refused ? null : this.#delay);
    }
  }

  /** The stream and the listing, until the stream ends; true when only a retry can help. */
  async #follow(): Promise<boolean> {
    const { host } = this.opts;
    // The stream before the listing, so nothing between the two is missed.
    const events = host.stream(this.opts.events);
    this.#events = events;
    const lines = (async () => {
      for await (const line of events.lines) this.opts.onLine(line);
    })();
    try {
      await this.opts.list();
      this.#delay = this.#minDelay;
      this.#set('connected');
    } catch (e) {
      if (e instanceof HostUnreachable) this.#down(e.why);
      else this.#set('unreachable', e instanceof Error ? e.message : String(e));
      this.#events = null;
      events.kill();
      this.opts.onTried?.();
      return e instanceof HostRefused;
    }
    this.opts.onTried?.();
    await lines;
    const [{ code }, stderr] = await Promise.all([
      events.status,
      events.stderr,
    ]);
    this.#events = null;
    // Ended by Docker there (a restart, say): listed again, which says whether it is back.
    const lost = sshFailure(code, stderr);
    if (lost !== null) this.#down(lost);
    return false;
  }

  /** Waits `ms` (null: for ever) or until {@link retry}; the next wait is twice as long. */
  async #sleep(ms: number | null): Promise<void> {
    if (ms !== null) {
      this.#delay = Math.min(ms * 2, this.opts.maxDelayMs ?? 60_000);
    }
    await new Promise<void>((resolve) => {
      const timer = ms === null ? undefined : setTimeout(resolve, ms);
      this.#wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    this.#wake = null;
  }
}
