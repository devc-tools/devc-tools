// Live reload for file tiles: which host files the connected pages show (`watch_files`), and a
// `file_changed` to each page when one's content hash moves. A file is watched through its
// folder (`Deno.watchFs`, not recursive: an editor's save by rename replaces the file itself),
// and every {@link FILE_SWEEP_MS} each file's size and mtime are compared too, in case an event
// was missed or the watcher failed. Edits made in a container reach the host's folder through its
// bind mount, so they are seen here too. A hint only: the page reads the file again itself.

import { dirname } from 'jsr:@std/path';
import {
  confine,
  contentHash,
  MAX_READ_BYTES,
  readProjectBytes,
} from './files.ts';

/** One file a page shows: `path` under the repo at host `root`, and the hash it last read. */
export interface WatchedFileRef {
  localFolder: string;
  root: string;
  path: string;
  /** The content hash the page has (`read_file`'s `hash`); `null` when it has none to compare. */
  hash: string | null;
}

/** What {@link FileWatch} learns of a file: `null` when it can't be read (gone, too large…). */
export interface FileStamp {
  mtimeMs: number;
  size: number;
}

export interface FileWatchOps {
  /** The host path `path` under `root` names, confined to it; `null` when outside or invalid. */
  resolve(root: string, path: string): Promise<string | null>;
  /** The file's size and mtime; `null` when it is not a readable file. */
  stat(real: string): Promise<FileStamp | null>;
  /** The file's content hash (`contentHash`); `null` when it can't be read. */
  hash(root: string, path: string): Promise<string | null>;
  /** Watches folder `dir`, not recursively; throws when it can't. */
  watch(dir: string): AsyncIterable<unknown> & { close(): void };
}

/** The `file_changed` a page is sent. */
export interface FileChanged {
  type: 'file_changed';
  localFolder: string;
  root: string;
  path: string;
  hash: string | null;
}

/** How often every watched file's size and mtime are compared, for events that never came. */
export const FILE_SWEEP_MS = 5_000;
/** How long after a folder's last event its files are checked. */
export const FILE_DEBOUNCE_MS = 100;

type Timer = ReturnType<typeof setTimeout>;

export interface FileWatchClock {
  setTimeout(fn: () => void, ms: number): Timer;
  clearTimeout(h: Timer): void;
  setInterval(fn: () => void, ms: number): Timer;
  clearInterval(h: Timer): void;
}

const realClock: FileWatchClock = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h),
};

interface FileState<K> {
  localFolder: string;
  root: string;
  path: string;
  /** The host path; `null` until resolved, or when it can't be (its folder is gone). */
  real: string | null;
  dir: string | null;
  stamp: FileStamp | null;
  /** The last hash read; `undefined` before the first read. */
  hash: string | null | undefined;
  /** Each watching page and the hash it has: `null` when it has none to compare with. */
  clients: Map<K, string | null>;
  checking: Promise<void> | null;
  /** Another check was asked for while one ran: it runs again after, forced. */
  again: boolean;
}

interface DirState {
  keys: Set<string>;
  watcher: { close(): void } | null;
  timer: Timer | null;
}

const fileKey = (root: string, path: string) => `${root}\0${path}`;

/**
 * The files every page shows, each page's set replaced by its latest `watch_files` ({@link set})
 * and dropped when it goes ({@link drop}). A page is sent `file_changed` for a file when its hash
 * differs from the one the page said it has, or, when it said none, when the hash moves.
 */
export class FileWatch<K> {
  #files = new Map<string, FileState<K>>();
  #dirs = new Map<string, DirState>();
  #byClient = new Map<K, Set<string>>();
  #sweep: Timer | null = null;
  #clock: FileWatchClock;
  #watchFailed = false;

  constructor(
    private readonly opts: {
      ops: FileWatchOps;
      send: (client: K, msg: FileChanged) => void;
      clock?: FileWatchClock;
      log?: (message: string) => void;
    },
  ) {
    this.#clock = opts.clock ?? realClock;
  }

  /**
   * Replaces what `client` watches with `files`. A file new to it, or whose hash it reports
   * anew, is read now and compared with what it has.
   */
  async set(client: K, files: WatchedFileRef[]): Promise<void> {
    const keys = new Set<string>();
    const fresh: string[] = [];
    for (const f of files) {
      const key = fileKey(f.root, f.path);
      if (keys.has(key)) continue;
      keys.add(key);
      let state = this.#files.get(key);
      if (!state) {
        state = {
          localFolder: f.localFolder,
          root: f.root,
          path: f.path,
          real: null,
          dir: null,
          stamp: null,
          hash: undefined,
          clients: new Map(),
          checking: null,
          again: false,
        };
        this.#files.set(key, state);
      }
      if (!state.clients.has(client) || state.clients.get(client) !== f.hash) {
        fresh.push(key);
      }
      state.clients.set(client, f.hash);
    }
    for (const key of this.#byClient.get(client) ?? []) {
      if (!keys.has(key)) this.#leave(client, key);
    }
    if (keys.size) this.#byClient.set(client, keys);
    else this.#byClient.delete(client);
    this.#arm();
    await Promise.all(fresh.map((key) => this.#check(key, true)));
  }

  /** Forgets `client`'s files (it went). */
  drop(client: K) {
    for (const key of this.#byClient.get(client) ?? []) {
      this.#leave(client, key);
    }
    this.#byClient.delete(client);
    this.#arm();
  }

  /** Stops every watcher and the sweep. */
  stop() {
    for (const client of [...this.#byClient.keys()]) this.drop(client);
  }

  /** Checks every watched file's size and mtime, as the sweep does; for tests. */
  sweep(): Promise<void> {
    return Promise.all(
      [...this.#files.keys()].map((k) => this.#check(k, false)),
    )
      .then(() => {});
  }

  /** How many folders are watched; for tests. */
  get watchedDirs(): number {
    let n = 0;
    for (const d of this.#dirs.values()) if (d.watcher) n++;
    return n;
  }

  #leave(client: K, key: string) {
    const state = this.#files.get(key);
    if (!state) return;
    state.clients.delete(client);
    if (state.clients.size) return;
    this.#files.delete(key);
    if (state.dir === null) return;
    const dir = this.#dirs.get(state.dir);
    if (!dir) return;
    dir.keys.delete(key);
    if (dir.keys.size) return;
    dir.watcher?.close();
    if (dir.timer !== null) this.#clock.clearTimeout(dir.timer);
    this.#dirs.delete(state.dir);
  }

  /** The sweep runs while any file is watched. */
  #arm() {
    if (this.#files.size && this.#sweep === null) {
      this.#sweep = this.#clock.setInterval(
        () => void this.sweep(),
        FILE_SWEEP_MS,
      );
    } else if (!this.#files.size && this.#sweep !== null) {
      this.#clock.clearInterval(this.#sweep);
      this.#sweep = null;
    }
  }

  /**
   * Reads file `key` again when `force` or its size or mtime moved, and tells each page whose
   * hash differs. One check per file at a time; one asked for meanwhile runs after it.
   */
  #check(key: string, force: boolean): Promise<void> {
    const state = this.#files.get(key);
    if (!state) return Promise.resolve();
    if (state.checking) {
      state.again ||= force;
      return state.checking;
    }
    state.checking = this.#read(key, state, force).catch((e) =>
      (this.opts.log ?? console.error)(
        `devc web: checking ${state.path} failed: ${
          e instanceof Error ? e.message : e
        }`,
      )
    ).finally(() => {
      state.checking = null;
      if (state.again && this.#files.get(key) === state) {
        state.again = false;
        void this.#check(key, true);
      }
    });
    return state.checking;
  }

  async #read(key: string, state: FileState<K>, force: boolean) {
    const { ops } = this.opts;
    if (state.real === null) {
      state.real = await ops.resolve(state.root, state.path);
      if (this.#files.get(key) !== state) return;
      if (state.real !== null) this.#watchDir(key, state, dirname(state.real));
    }
    const stamp = state.real === null ? null : await ops.stat(state.real);
    if (this.#files.get(key) !== state) return;
    const moved = stamp?.mtimeMs !== state.stamp?.mtimeMs ||
      stamp?.size !== state.stamp?.size;
    if (!force && !moved && state.hash !== undefined) return;
    state.stamp = stamp;
    const hash = stamp === null ? null : await ops.hash(state.root, state.path);
    if (this.#files.get(key) !== state) return;
    const first = state.hash === undefined;
    const changed = !first && hash !== state.hash;
    state.hash = hash;
    // A gone file is resolved again next time: its folder may come back.
    if (hash === null) state.real = null;
    for (const [client, has] of state.clients) {
      if (has !== null ? has === hash : !changed) continue;
      state.clients.set(client, hash);
      this.opts.send(client, {
        type: 'file_changed',
        localFolder: state.localFolder,
        root: state.root,
        path: state.path,
        hash,
      });
    }
  }

  #watchDir(key: string, state: FileState<K>, dir: string) {
    if (state.dir === dir) return;
    state.dir = dir;
    let d = this.#dirs.get(dir);
    if (!d) {
      d = { keys: new Set(), watcher: null, timer: null };
      this.#dirs.set(dir, d);
      try {
        const watcher = this.opts.ops.watch(dir);
        d.watcher = watcher;
        void this.#follow(dir, d, watcher);
      } catch (e) {
        this.#failed(e);
      }
    }
    d.keys.add(key);
  }

  async #follow(dir: string, d: DirState, watcher: AsyncIterable<unknown>) {
    try {
      for await (const _ of watcher) {
        if (this.#dirs.get(dir) !== d) return;
        if (d.timer !== null) this.#clock.clearTimeout(d.timer);
        d.timer = this.#clock.setTimeout(() => {
          d.timer = null;
          for (const key of d.keys) void this.#check(key, false);
        }, FILE_DEBOUNCE_MS);
      }
    } catch (e) {
      // Closed on purpose, or failed: the sweep still finds its files' changes.
      if (this.#dirs.get(dir) === d) this.#failed(e);
    }
  }

  #failed(e: unknown) {
    if (this.#watchFailed) return;
    this.#watchFailed = true;
    (this.opts.log ?? console.error)(
      `devc web: watching an open file's folder failed (${
        e instanceof Error ? e.message : String(e)
      }): open files are checked every ${FILE_SWEEP_MS / 1000} s instead`,
    );
  }
}

/**
 * {@link FileWatchOps} on the host: a file resolved through `confine` to its real path (a
 * symlink's target's folder is the one watched), read as `read_file` reads it.
 */
export const hostFileOps: FileWatchOps = {
  async resolve(root, path) {
    try {
      const p = await confine(root, path);
      return p === null ? null : await Deno.realPath(p);
    } catch {
      return null;
    }
  },
  async stat(real) {
    try {
      const info = await Deno.stat(real);
      return info.isFile
        ? { mtimeMs: info.mtime?.getTime() ?? 0, size: info.size }
        : null;
    } catch {
      return null;
    }
  },
  async hash(root, path) {
    try {
      return await contentHash(
        (await readProjectBytes(root, path, MAX_READ_BYTES)).bytes,
      );
    } catch {
      return null;
    }
  },
  watch: (dir) => Deno.watchFs(dir, { recursive: false }),
};
