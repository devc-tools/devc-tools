// The host terminals' shells: terminals of one herdr-core session of the app's own
// (`hcDesktopSession`, `devca-<hex10>`), reached only from the main process over devc-core's
// herdr-core client (`devc-core/hc.ts`, the one devc web speaks too). devc web never connects to
// this session. Every process the app runs for it is an argv spawn (the core's start goes through
// the user's login shell, so the core and every terminal it spawns get the user's profile).
// See `.plans/archived/devc-web-hc.md` (C11).

import {
  type ChildProcessWithoutNullStreams,
  spawn as nodeSpawn,
} from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import {
  connectHc,
  type HcConnection,
  HcError,
  type HcStream,
  type HcTerminal,
} from 'devc-core/hc.ts';

export { HcError };

/** What the app spawns processes with: tests pass a fake. */
export type Spawn = (
  cmd: string,
  args: string[],
  opts: { env: Record<string, string>; cwd?: string },
) => ChildProcessWithoutNullStreams;

const defaultSpawn: Spawn = (cmd, args, opts) =>
  nodeSpawn(cmd, args, { ...opts, stdio: ['pipe', 'pipe', 'pipe'] });

/** The login shells whose `-lc` takes POSIX syntax; anything else (fish) gets `/bin/sh`. */
export function loginShellFor(shell: string): string {
  return ['bash', 'zsh', 'sh', 'dash', 'ksh'].includes(basename(shell))
    ? shell
    : '/bin/sh';
}

/**
 * The login-shell script the core is started in: `SHELL` is exported because herdr-core gives a
 * terminal `$SHELL`. The command rides along as `$0`/`$@`.
 */
export const CORE_SCRIPT = 'export SHELL; exec "$0" "$@"';

function runCmd(
  spawn: Spawn,
  cmd: string,
  args: string[],
  env: Record<string, string>,
  cwd?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let p: ChildProcessWithoutNullStreams;
    try {
      p = spawn(cmd, args, { env, ...(cwd !== undefined ? { cwd } : {}) });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: String(e) });
      return;
    }
    p.stdout.on('data', (d) => stdout += d);
    p.stderr.on('data', (d) => stderr += d);
    p.on('error', (e) => resolve({ code: -1, stdout, stderr: String(e) }));
    p.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
    p.stdin.end();
  });
}

/**
 * `herdr-core` on the user's login-shell PATH (devc-desktop started from Finder has a bare one),
 * else `~/.local/bin/herdr-core` (where its installer puts it), as an absolute path; or null.
 */
export async function findHc(
  shell: string,
  env: Record<string, string>,
  home: string,
  spawn: Spawn = defaultSpawn,
  exists: (path: string) => boolean = existsSync,
): Promise<string | null> {
  const out = await runCmd(
    spawn,
    loginShellFor(shell),
    ['-lc', 'command -v herdr-core'],
    env,
  );
  const path = out.stdout.trim().split('\n').pop() ?? '';
  if (out.code === 0 && path.startsWith('/')) return path;
  const local = `${home}/.local/bin/herdr-core`;
  return exists(local) ? local : null;
}

/** With {@link START_WAIT_MS}, about 15 s: a core's first start can be slow. */
export const START_TRIES = 50;
export const START_WAIT_MS = 300;

/** The app's core session, and how to reach and start it. */
export interface HostCoreTarget {
  hcPath: string;
  session: string;
  socketPath: string;
  env: Record<string, string>;
  /** The user's login shell, the core is started in. */
  shell: string;
  /** The folder the core is started in (home). */
  cwd: string;
  spawn?: Spawn;
  connect?: (socketPath: string) => Promise<HcConnection>;
  wait?: (ms: number) => Promise<void>;
}

/** A terminal as the app uses it: devc web's pane fields. */
export interface PaneInfo {
  pane_id: string;
  cwd: string;
  foreground_cwd: string;
  title: string;
  /** The agent the terminal's status names (`claude`, say), or `''`. */
  agent: string;
  /** That agent's status (`idle`, `working`, …), or `''`. */
  agent_status: string;
}

/** OSC 7501 `app` → devc's agent id (devc web's `STATUS_APPS`). */
const STATUS_APPS: Readonly<Record<string, string>> = {
  'claude-code': 'claude',
  pi: 'pi',
};

/** A herdr-core record in the app's pane shape. */
export function paneInfo(t: HcTerminal): PaneInfo {
  const app = t.status?.app;
  const title = typeof t.title === 'string' ? t.title : '';
  return {
    pane_id: t.address,
    cwd: t.cwd ?? '',
    foreground_cwd: t.foreground?.cwd || t.cwd || '',
    title: title.replace(/^(?:[⠀-⣿✠-❏●-◗•·*]\s*)+/u, '').trim(),
    agent: typeof app === 'string' && Object.hasOwn(STATUS_APPS, app)
      ? STATUS_APPS[app]
      : '',
    agent_status: typeof t.status?.state === 'string' ? t.status.state : '',
  };
}

/**
 * Whether the terminal's shell is at its prompt: `null` when it is (or the core cannot say),
 * else the foreground program's name (another process than the shell is in the foreground).
 */
export function busyFrom(t: HcTerminal | undefined): string | null {
  const fg = t?.foreground;
  const pid = t?.pid;
  if (!fg || typeof pid !== 'number' || fg.pid === pid) return null;
  return typeof fg.name === 'string' && fg.name !== '' ? fg.name : 'a program';
}

/** Why a stream ended, as the page shows it (devc web's `closedText`). */
export function closedText(
  why: { reason: string; exit_code?: number | null; signal?: number | null },
): string {
  if (typeof why.exit_code === 'number') {
    return `${why.reason || 'exited'} (exit ${why.exit_code})`;
  }
  if (typeof why.signal === 'number') {
    return `${why.reason || 'killed'} (signal ${why.signal})`;
  }
  return why.reason || 'closed';
}

/** A command for an attached terminal (`policy.ts`'s `terminalCommand`). */
export type TerminalCommand =
  | { type: 'input' | 'input_auto'; bytes: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'focus'; focused: boolean };

/** An attached terminal. */
export interface PaneControl {
  send(cmd: TerminalCommand): void;
  /** Lets go of the terminal; it keeps running. */
  release(): void;
}

/** How much scrollback an attach replays (devc web's `ATTACH_HISTORY`). */
export const ATTACH_HISTORY = 1000;

/**
 * The app's core session: one framed connection, made (and the core started) on demand and
 * again after it is lost.
 */
export class HostCore {
  readonly #t: HostCoreTarget;
  #conn: Promise<HcConnection> | null = null;

  constructor(t: HostCoreTarget) {
    this.#t = t;
  }

  get session(): string {
    return this.#t.session;
  }

  /** The connection, starting the core first when nothing listens. */
  connection(): Promise<HcConnection> {
    if (this.#conn !== null) return this.#conn;
    const p = this.#open();
    this.#conn = p;
    p.then(
      (c) =>
        void c.ended.then(() => {
          if (this.#conn === p) this.#conn = null;
        }),
      () => {
        if (this.#conn === p) this.#conn = null;
      },
    );
    return p;
  }

  async #open(): Promise<HcConnection> {
    const t = this.#t;
    const connect = t.connect ?? connectHc;
    try {
      return await connect(t.socketPath);
    } catch (e) {
      if (!(e instanceof HcError && e.kind === 'no_core')) throw e;
    }
    // Any herdr-core command starts its session's core; `server status` is a cheap one. Run in
    // the login shell, so the core has the user's profile.
    await runCmd(
      t.spawn ?? defaultSpawn,
      loginShellFor(t.shell),
      ['-lc', CORE_SCRIPT, t.hcPath, 'server', 'status'],
      { ...t.env, SHELL: t.shell, HC_SESSION: t.session },
      t.cwd,
    );
    const wait = t.wait ??
      ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let last: unknown = null;
    for (let i = 0; i < START_TRIES; i++) {
      try {
        return await connect(t.socketPath);
      } catch (e) {
        if (!(e instanceof HcError && e.kind === 'no_core')) throw e;
        last = e;
      }
      await wait(START_WAIT_MS);
    }
    throw last instanceof HcError ? last : new HcError(
      'no_core',
      `herdr-core session ${t.session} did not start`,
    );
  }

  async #call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    return await (await this.connection()).call<T>(method, params);
  }

  /** A new shell in `cwd`: its address. */
  async createShell(cwd: string, cols = 80, rows = 24): Promise<string> {
    const t = await this.#call<HcTerminal>('terminal.run', {
      cwd,
      no_parent: true,
      size: { cols, rows },
    });
    if (typeof t?.address !== 'string') {
      throw new HcError('bad_reply', 'herdr-core made no terminal');
    }
    return t.address;
  }

  /** The session's live terminals, as the core lists them. */
  async records(): Promise<HcTerminal[]> {
    const r = await this.#call<{ terminals?: unknown }>('terminal.list', {});
    return Array.isArray(r?.terminals)
      ? (r.terminals as HcTerminal[]).filter((t) =>
        typeof t?.address === 'string' && t.state !== 'finished'
      )
      : [];
  }

  /** The session's live terminals in the app's pane shape. */
  async listPanes(): Promise<PaneInfo[]> {
    return (await this.records()).map(paneInfo);
  }

  /** Ends a terminal (its process too) and removes its record. */
  async closePane(id: string): Promise<void> {
    try {
      await this.#call('terminal.kill', { terminal: id });
    } catch { /* finished already */ }
    await this.#call('terminal.rm', { terminal: id });
  }

  /** The terminal's foreground program, as {@link busyFrom}; `null` too when the core cannot say. */
  async busyWith(id: string): Promise<string | null> {
    try {
      return busyFrom((await this.records()).find((t) => t.address === id));
    } catch {
      return null;
    }
  }

  /**
   * Attaches terminal `id` at `cols`×`rows`: its output (scrollback first) goes to `output`
   * as base64; `closed` hears why it ended, unless the app let go of it itself.
   */
  async controlPane(
    id: string,
    cols: number,
    rows: number,
    on: { output(bytes: string): void; closed(reason: string): void },
  ): Promise<PaneControl> {
    let released = false;
    const stream: HcStream = await (await this.connection()).attach(
      { terminal: id, cols, rows, history: ATTACH_HISTORY },
      {
        data: (bytes) => {
          if (!released) on.output(Buffer.from(bytes).toString('base64'));
        },
        closed: (why) => {
          if (!released) on.closed(closedText(why));
        },
      },
    );
    const b64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
    return {
      send: (cmd) => {
        if (released) return;
        switch (cmd.type) {
          case 'input':
            stream.input(b64(cmd.bytes));
            break;
          case 'input_auto':
            stream.automaticInput(b64(cmd.bytes));
            break;
          case 'resize':
            stream.resize(cmd.cols, cmd.rows);
            break;
          case 'focus':
            stream.focus(cmd.focused);
            break;
        }
      },
      release: () => {
        if (released) return;
        released = true;
        stream.close();
      },
    };
  }
}
