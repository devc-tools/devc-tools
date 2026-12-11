// devc web's own keep-awake: `caffeinate` on the Mac while any agent in any environment devc web
// is connected to is `working`, and for a grace period after the last one stops (so the gaps
// between turns do not toggle it). Every kind of environment counts the same: sandboxes and host
// projects have no devc-bridge, and a second `caffeinate` beside the bridge's changes nothing
// (design/devc-web-sandboxes.md, decision 6; .plans/archived/devc-web-host-keepawake.md).
//
// Only the leader server (`leader.ts`) holds `caffeinate`; every server tracks which panes are
// working, so one that takes over knows at once. The leader writes its state to
// `keepawake.json`, which every server watches and reports to its pages.
//
// Not `activity.ts` (the time log) nor `usage.ts` (rate limits): it reads the same agent status
// events and writes nothing else. Not `bridge_status.ts`, which keeps reporting devc-bridge's own
// keep-awake. The flags follow devc-bridge's (`devc-bridge/host/keepawake.ts` and its README).

import { dirname } from 'jsr:@std/path';
import { CONFIG_DIR } from '@devc-tools/core/default_config.ts';

/** How long after the last pane stops working the host is kept awake. */
export const KEEPAWAKE_GRACE_MS = 300_000;
/** The leader's state, for every server on the host. */
export const KEEPAWAKE_PATH = `${CONFIG_DIR}/keepawake.json`;

/** `unavailable`: not macOS, or `caffeinate` could not be started. */
export type KeepawakeState = 'on' | 'off' | 'unavailable';

/** The agent status word that keeps the host awake. */
const WORKING = 'working';

/** A running `caffeinate`. */
export interface KeepawakeChild {
  kill(): void;
  /** Settles when it exits. */
  status: Promise<unknown>;
}

export interface HostKeepawakeOptions {
  /** `Deno.build.os` by default. Anything but `darwin` never spawns. */
  platform?: string;
  /** Starts `caffeinate`; throws when it can't. */
  spawn?: () => KeepawakeChild;
  graceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onError?: (message: string) => void;
}

/**
 * `caffeinate -dims` (display, idle, disk and system sleep: devc-bridge's reasoning), tied to this
 * process with `-w` so a server that dies without stopping it does not leave the Mac awake.
 */
export function spawnCaffeinate(): KeepawakeChild {
  const child = new Deno.Command('caffeinate', {
    args: ['-dims', '-w', String(Deno.pid)],
    stdin: 'null',
    stdout: 'null',
    stderr: 'null',
  }).spawn();
  return {
    kill: () => {
      try {
        child.kill('SIGTERM');
      } catch { /* already gone */ }
    },
    status: child.status,
  };
}

/** Which panes are working, the grace period, and the `caffeinate` child while leading. */
export class HostKeepawake {
  #available: boolean;
  #spawn: () => KeepawakeChild;
  #graceMs: number;
  #setTimer: (fn: () => void, ms: number) => unknown;
  #clearTimer: (handle: unknown) => void;
  #onError: (message: string) => void;

  /** Working panes by environment. */
  #working = new Map<string, Set<string>>();
  #leading = false;
  #stopped = false;
  #failed = false;
  #child: KeepawakeChild | null = null;
  #grace: unknown = undefined;
  #listeners: ((s: KeepawakeState) => void)[] = [];
  #last: KeepawakeState;

  constructor(opts: HostKeepawakeOptions = {}) {
    this.#available = (opts.platform ?? Deno.build.os) === 'darwin';
    this.#spawn = opts.spawn ?? spawnCaffeinate;
    this.#graceMs = opts.graceMs ?? KEEPAWAKE_GRACE_MS;
    this.#setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clearTimer = opts.clearTimer ??
      ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.#onError = opts.onError ?? (() => {});
    this.#last = this.state();
  }

  /** A pane's agent status changed (or the pane closed: any status but `working`). */
  status(envId: string, paneId: string, agentStatus: unknown): void {
    let panes = this.#working.get(envId);
    if (agentStatus === WORKING) {
      if (!panes) this.#working.set(envId, panes = new Set());
      panes.add(paneId);
    } else if (panes) {
      panes.delete(paneId);
      if (panes.size === 0) this.#working.delete(envId);
    }
    this.#update();
  }

  /** An environment's whole pane list (a snapshot): panes not in it are no longer working. */
  syncEnvironment(
    envId: string,
    panes: Iterable<{ paneId: string; agentStatus: unknown }>,
  ): void {
    const working = new Set<string>();
    for (const p of panes) if (p.agentStatus === WORKING) working.add(p.paneId);
    if (working.size === 0) this.#working.delete(envId);
    else this.#working.set(envId, working);
    this.#update();
  }

  /** The environment went away: none of its panes is working. */
  removeEnvironment(envId: string): void {
    this.#working.delete(envId);
    this.#update();
  }

  /** Leading holds `caffeinate` as needed; not leading releases it. */
  setLeading(leading: boolean): void {
    if (leading && !this.#leading) this.#failed = false;
    this.#leading = leading;
    this.#update();
  }

  state(): KeepawakeState {
    if (!this.#available || this.#failed) return 'unavailable';
    return this.#child ? 'on' : 'off';
  }

  /** Whether any pane is working now. */
  working(): boolean {
    return this.#working.size > 0;
  }

  onChange(cb: (s: KeepawakeState) => void): void {
    this.#listeners.push(cb);
  }

  /** Releases `caffeinate` and stops reacting. Idempotent. */
  stop(): void {
    this.#leading = false;
    this.#update();
    this.#stopped = true;
  }

  #update(): void {
    if (this.#stopped) return;
    if (!this.#leading || !this.#available) {
      this.#cancelGrace();
      this.#release();
    } else if (this.working()) {
      this.#cancelGrace();
      this.#hold();
    } else if (this.#child && this.#grace === undefined) {
      this.#grace = this.#setTimer(() => {
        this.#grace = undefined;
        this.#release();
        this.#emit();
      }, this.#graceMs);
    }
    this.#emit();
  }

  #hold(): void {
    if (this.#child || this.#failed) return;
    let child: KeepawakeChild;
    try {
      child = this.#spawn();
    } catch (e) {
      this.#failed = true;
      this.#onError(
        `keep-awake: starting caffeinate failed: ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      return;
    }
    this.#child = child;
    // Exited on its own (killed from outside): no longer holding. The next working pane starts
    // another.
    child.status.then(
      () => this.#exited(child),
      () => this.#exited(child),
    );
  }

  #exited(child: KeepawakeChild): void {
    if (this.#child !== child) return;
    this.#child = null;
    this.#cancelGrace();
    this.#emit();
  }

  #release(): void {
    const child = this.#child;
    this.#child = null;
    child?.kill();
  }

  #cancelGrace(): void {
    if (this.#grace === undefined) return;
    this.#clearTimer(this.#grace);
    this.#grace = undefined;
  }

  #emit(): void {
    const s = this.state();
    if (s === this.#last) return;
    this.#last = s;
    for (const cb of this.#listeners) {
      try {
        cb(s);
      } catch { /* the listener's problem */ }
    }
  }
}

/** What `keepawake.json` holds. */
export interface KeepawakeFile {
  state: KeepawakeState;
  /** Epoch ms of the change. */
  since: number;
}

/** Writes the leader's state atomically (a temp file renamed over the old one). */
export async function writeKeepawakeFile(
  state: KeepawakeState,
  path = KEEPAWAKE_PATH,
  now = Date.now(),
): Promise<void> {
  const dir = dirname(path);
  await Deno.mkdir(dir, { recursive: true });
  const tmp = await Deno.makeTempFile({ dir, prefix: '.keepawake-' });
  try {
    const file: KeepawakeFile = { state, since: now };
    await Deno.writeTextFile(tmp, JSON.stringify(file) + '\n');
    await Deno.rename(tmp, path);
  } catch (e) {
    await Deno.remove(tmp).catch(() => {});
    throw e;
  }
}

/** The leader's state: `off` when there is no file or it can't be read. Never throws. */
export async function readKeepawakeFile(
  path = KEEPAWAKE_PATH,
): Promise<KeepawakeState> {
  try {
    const state = JSON.parse(await Deno.readTextFile(path))?.state;
    return state === 'on' || state === 'unavailable' ? state : 'off';
  } catch {
    return 'off';
  }
}
