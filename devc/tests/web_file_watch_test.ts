import { assertEquals } from 'jsr:@std/assert';
import {
  FILE_DEBOUNCE_MS,
  type FileChanged,
  type FileStamp,
  FileWatch,
  type FileWatchClock,
  type FileWatchOps,
  hostFileOps,
} from '../web/file_watch.ts';
import { contentHash } from '../web/files.ts';

/** A disk of files by host path, with folder watchers whose events the test fires. */
function fakeDisk() {
  const files = new Map<string, { text: string; mtimeMs: number }>();
  const watchers = new Map<string, Set<(v: unknown) => void>>();
  let reads = 0;
  const ops: FileWatchOps = {
    resolve: (root, path) => Promise.resolve(`${root}/${path}`),
    stat: (real): Promise<FileStamp | null> => {
      const f = files.get(real);
      return Promise.resolve(
        f ? { mtimeMs: f.mtimeMs, size: f.text.length } : null,
      );
    },
    hash: (root, path) => {
      reads++;
      const f = files.get(`${root}/${path}`);
      return Promise.resolve(f ? `h:${f.text}` : null);
    },
    watch(dir) {
      const set = watchers.get(dir) ?? new Set();
      watchers.set(dir, set);
      let push: ((v: unknown) => void) | null = null;
      let closed = false;
      const fire = (v: unknown) => push?.(v);
      set.add(fire);
      return {
        close() {
          closed = true;
          set.delete(fire);
          push?.(null);
        },
        async *[Symbol.asyncIterator]() {
          while (!closed) {
            const v = await new Promise((res) => push = res);
            if (closed) return;
            yield v;
          }
        },
      };
    },
  };
  return {
    ops,
    watchers,
    get reads() {
      return reads;
    },
    write(path: string, text: string, mtimeMs: number) {
      files.set(path, { text, mtimeMs });
    },
    remove(path: string) {
      files.delete(path);
    },
    fire(dir: string) {
      for (const f of watchers.get(dir) ?? []) f({ paths: [dir] });
    },
  };
}

/** Timers run only when the test says. */
function fakeClock() {
  let next = 0;
  const timers = new Map<number, () => void>();
  const clock: FileWatchClock = {
    setTimeout: (fn) => {
      timers.set(++next, fn);
      return next as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout: (h) => void timers.delete(h as unknown as number),
    setInterval: () => 0 as unknown as ReturnType<typeof setTimeout>,
    clearInterval: () => {},
  };
  return {
    clock,
    runTimers() {
      const fns = [...timers.values()];
      timers.clear();
      for (const fn of fns) fn();
    },
  };
}

const settle = () => new Promise((res) => setTimeout(res, 0));

function setup() {
  const disk = fakeDisk();
  const { clock, runTimers } = fakeClock();
  const sent: [string, FileChanged][] = [];
  const watch = new FileWatch<string>({
    ops: disk.ops,
    send: (c, msg) => sent.push([c, msg]),
    clock,
    log: () => {},
  });
  return { disk, watch, sent, runTimers };
}

const ref = (hash: string | null, path = 'a.ts') => ({
  localFolder: '/p',
  root: '/p/r',
  path,
  hash,
});

Deno.test('FileWatch: a page whose hash is current is told nothing on joining', async () => {
  const { disk, watch, sent } = setup();
  disk.write('/p/r/a.ts', 'one', 1);
  await watch.set('page', [ref('h:one')]);
  assertEquals(sent, []);
  assertEquals(watch.watchedDirs, 1);
});

Deno.test('FileWatch: a page with an old hash is told the current one on joining', async () => {
  const { disk, watch, sent } = setup();
  disk.write('/p/r/a.ts', 'two', 2);
  await watch.set('page', [ref('h:one')]);
  assertEquals(sent, [['page', {
    type: 'file_changed',
    localFolder: '/p',
    root: '/p/r',
    path: 'a.ts',
    hash: 'h:two',
  }]]);
});

Deno.test('FileWatch: a folder event reads the file again and tells each page once', async () => {
  const { disk, watch, sent, runTimers } = setup();
  disk.write('/p/r/a.ts', 'one', 1);
  await watch.set('page', [ref('h:one')]);
  await watch.set('other', [ref('h:one')]);
  disk.write('/p/r/a.ts', 'two', 2);
  disk.fire('/p/r');
  await settle();
  // Debounced: nothing until the timer runs.
  assertEquals(sent.length, 0);
  runTimers();
  await settle();
  await settle();
  assertEquals(sent.map(([c, m]) => [c, m.hash]), [
    ['page', 'h:two'],
    ['other', 'h:two'],
  ]);
  // Another event with nothing changed reads nothing and tells nobody.
  const reads = disk.reads;
  disk.fire('/p/r');
  await settle();
  runTimers();
  await settle();
  assertEquals(disk.reads, reads);
  assertEquals(sent.length, 2);
  assertEquals(FILE_DEBOUNCE_MS > 0, true);
});

Deno.test('FileWatch: the sweep finds a change no event reported', async () => {
  const { disk, watch, sent } = setup();
  disk.write('/p/r/a.ts', 'one', 1);
  await watch.set('page', [ref('h:one')]);
  disk.write('/p/r/a.ts', 'two!', 2);
  await watch.sweep();
  assertEquals(sent.map(([, m]) => m.hash), ['h:two!']);
});

Deno.test('FileWatch: a rendering (no hash) is told only when the file changes', async () => {
  const { disk, watch, sent } = setup();
  disk.write('/p/r/a.ts', 'one', 1);
  await watch.set('page', [ref(null)]);
  assertEquals(sent, []);
  disk.write('/p/r/a.ts', 'two', 2);
  await watch.sweep();
  assertEquals(sent.map(([, m]) => m.hash), ['h:two']);
});

Deno.test('FileWatch: a page reporting its new hash after a save is told nothing', async () => {
  const { disk, watch, sent } = setup();
  disk.write('/p/r/a.ts', 'one', 1);
  await watch.set('page', [ref('h:one')]);
  disk.write('/p/r/a.ts', 'saved', 2);
  await watch.set('page', [ref('h:saved')]);
  await watch.sweep();
  assertEquals(sent, []);
});

Deno.test('FileWatch: a deleted file is told as null, and its return as its hash', async () => {
  const { disk, watch, sent } = setup();
  disk.write('/p/r/a.ts', 'one', 1);
  await watch.set('page', [ref('h:one')]);
  disk.remove('/p/r/a.ts');
  await watch.sweep();
  disk.write('/p/r/a.ts', 'back', 3);
  await watch.sweep();
  assertEquals(sent.map(([, m]) => m.hash), [null, 'h:back']);
});

Deno.test('FileWatch: a folder stops being watched once no page shows its files', async () => {
  const { disk, watch } = setup();
  disk.write('/p/r/a.ts', 'one', 1);
  disk.write('/p/r/b.ts', 'one', 1);
  await watch.set('page', [ref('h:one'), ref('h:one', 'b.ts')]);
  await watch.set('other', [ref('h:one')]);
  assertEquals(watch.watchedDirs, 1);
  await watch.set('page', []);
  assertEquals(watch.watchedDirs, 1);
  watch.drop('other');
  assertEquals(watch.watchedDirs, 0);
  assertEquals(disk.watchers.get('/p/r')?.size, 0);
});

Deno.test('FileWatch on the host: a save by rename is reported by the folder watcher', async () => {
  const root = await Deno.realPath(await Deno.makeTempDir());
  try {
    await Deno.writeTextFile(`${root}/a.ts`, 'one');
    const changed = Promise.withResolvers<FileChanged>();
    const watch = new FileWatch<string>({
      ops: hostFileOps,
      send: (_, msg) => changed.resolve(msg),
      log: () => {},
    });
    try {
      await watch.set('page', [{
        localFolder: root,
        root,
        path: 'a.ts',
        hash: null,
      }]);
      // An editor's save: a new file renamed over the old one.
      await Deno.writeTextFile(`${root}/.a.ts.tmp`, 'two');
      await Deno.rename(`${root}/.a.ts.tmp`, `${root}/a.ts`);
      const timeout = new Promise<null>((res) => {
        const t = setTimeout(() => res(null), 3_000);
        changed.promise.then(() => clearTimeout(t));
      });
      const msg = await Promise.race([changed.promise, timeout]);
      assertEquals(
        msg?.hash,
        await contentHash(new TextEncoder().encode('two')),
      );
    } finally {
      watch.stop();
    }
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});
