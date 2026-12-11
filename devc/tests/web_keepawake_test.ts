import { assertEquals } from 'jsr:@std/assert';
import {
  HostKeepawake,
  KEEPAWAKE_GRACE_MS,
  readKeepawakeFile,
  writeKeepawakeFile,
} from '../web/keepawake.ts';

/** A HostKeepawake with a fake clock and spawn: `tick(ms)` advances time. */
function rig(platform = 'darwin', opts: { failSpawn?: boolean } = {}) {
  let now = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let nextId = 1;
  const children: { killed: boolean; exit: () => void }[] = [];
  const states: string[] = [];
  const errors: string[] = [];
  const ka = new HostKeepawake({
    platform,
    spawn: () => {
      if (opts.failSpawn) throw new Error('not found');
      let exit = () => {};
      const status = new Promise<void>((r) => exit = r);
      const c = {
        killed: false,
        exit,
        kill() {
          c.killed = true;
          exit();
        },
        status,
      };
      children.push(c);
      return c;
    },
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer: (id) => timers.delete(id as number),
    onError: (m) => errors.push(m),
  });
  ka.onChange((s) => states.push(s));
  const tick = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) {
      if (t.at <= now) {
        timers.delete(id);
        t.fn();
      }
    }
  };
  const running = () => children.filter((c) => !c.killed).length;
  return { ka, tick, children, running, states, errors };
}

Deno.test('keepawake: a working pane starts caffeinate while leading', () => {
  const { ka, running, states } = rig();
  ka.setLeading(true);
  assertEquals(ka.state(), 'off');
  ka.status('env1', 'p1', 'working');
  assertEquals(running(), 1);
  assertEquals(ka.state(), 'on');
  ka.status('env1', 'p2', 'working');
  assertEquals(running(), 1);
  assertEquals(states, ['on']);
});

Deno.test('keepawake: idle after working stops it only after the grace period', () => {
  const { ka, tick, running, states } = rig();
  ka.setLeading(true);
  ka.status('env1', 'p1', 'working');
  ka.status('env1', 'p1', 'idle');
  tick(KEEPAWAKE_GRACE_MS - 1);
  assertEquals(running(), 1);
  assertEquals(ka.state(), 'on');
  tick(1);
  assertEquals(running(), 0);
  assertEquals(ka.state(), 'off');
  assertEquals(states, ['on', 'off']);
});

Deno.test('keepawake: blocked and done do not keep it awake', () => {
  const { ka, tick, running } = rig();
  ka.setLeading(true);
  ka.status('env1', 'p1', 'blocked');
  ka.status('env1', 'p2', 'done');
  assertEquals(running(), 0);
  ka.status('env1', 'p1', 'working');
  ka.status('env1', 'p1', 'blocked');
  tick(KEEPAWAKE_GRACE_MS);
  assertEquals(running(), 0);
});

Deno.test('keepawake: a new working pane during the grace period cancels the stop', () => {
  const { ka, tick, running, children } = rig();
  ka.setLeading(true);
  ka.status('env1', 'p1', 'working');
  ka.status('env1', 'p1', 'idle');
  tick(KEEPAWAKE_GRACE_MS / 2);
  ka.status('env2', 'p9', 'working');
  tick(KEEPAWAKE_GRACE_MS);
  assertEquals(running(), 1);
  assertEquals(children.length, 1);
  // The grace period starts again from the last stop.
  ka.status('env2', 'p9', 'idle');
  tick(KEEPAWAKE_GRACE_MS - 1);
  assertEquals(running(), 1);
  tick(1);
  assertEquals(running(), 0);
});

Deno.test('keepawake: a removed environment counts as not working', () => {
  const { ka, tick, running } = rig();
  ka.setLeading(true);
  ka.status('env1', 'p1', 'working');
  ka.removeEnvironment('env1');
  assertEquals(ka.working(), false);
  tick(KEEPAWAKE_GRACE_MS);
  assertEquals(running(), 0);
});

Deno.test('keepawake: a snapshot without the pane ends its working state', () => {
  const { ka } = rig();
  ka.status('env1', 'p1', 'working');
  ka.syncEnvironment('env1', [{ paneId: 'p2', agentStatus: 'idle' }]);
  assertEquals(ka.working(), false);
  ka.syncEnvironment('env1', [{ paneId: 'p3', agentStatus: 'working' }]);
  assertEquals(ka.working(), true);
});

Deno.test('keepawake: not leading never spawns; gaining leadership does, losing it stops', () => {
  const { ka, running } = rig();
  ka.status('env1', 'p1', 'working');
  assertEquals(running(), 0);
  ka.setLeading(true);
  assertEquals(running(), 1);
  ka.setLeading(false);
  assertEquals(running(), 0);
  assertEquals(ka.state(), 'off');
});

Deno.test('keepawake: stop releases caffeinate', () => {
  const { ka, running } = rig();
  ka.setLeading(true);
  ka.status('env1', 'p1', 'working');
  ka.stop();
  assertEquals(running(), 0);
  ka.status('env1', 'p2', 'working');
  assertEquals(running(), 0);
});

Deno.test('keepawake: non-darwin never spawns and is unavailable', () => {
  const { ka, tick, children } = rig('linux');
  ka.setLeading(true);
  ka.status('env1', 'p1', 'working');
  tick(KEEPAWAKE_GRACE_MS);
  assertEquals(children.length, 0);
  assertEquals(ka.state(), 'unavailable');
});

Deno.test('keepawake: a failed spawn is unavailable and logged once', () => {
  const { ka, errors } = rig('darwin', { failSpawn: true });
  ka.setLeading(true);
  ka.status('env1', 'p1', 'working');
  ka.status('env1', 'p2', 'working');
  assertEquals(ka.state(), 'unavailable');
  assertEquals(errors.length, 1);
});

Deno.test('keepawake: caffeinate exiting on its own is off', async () => {
  const { ka, children } = rig();
  ka.setLeading(true);
  ka.status('env1', 'p1', 'working');
  children[0].exit();
  await Promise.resolve();
  await Promise.resolve();
  assertEquals(ka.state(), 'off');
});

Deno.test('keepawake file: round trip; missing or malformed is off', async () => {
  const dir = await Deno.makeTempDir();
  try {
    const path = `${dir}/sub/keepawake.json`;
    assertEquals(await readKeepawakeFile(path), 'off');
    await writeKeepawakeFile('on', path, 42);
    assertEquals(JSON.parse(await Deno.readTextFile(path)), {
      state: 'on',
      since: 42,
    });
    assertEquals(await readKeepawakeFile(path), 'on');
    await writeKeepawakeFile('unavailable', path);
    assertEquals(await readKeepawakeFile(path), 'unavailable');
    await Deno.writeTextFile(path, '{nope');
    assertEquals(await readKeepawakeFile(path), 'off');
    assertEquals(
      [...Deno.readDirSync(`${dir}/sub`)].map((e) => e.name),
      ['keepawake.json'],
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
