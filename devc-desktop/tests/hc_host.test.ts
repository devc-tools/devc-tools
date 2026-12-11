import { test } from 'node:test';
import { deepStrictEqual as assertEquals, rejects } from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type {
  HcAttachParams,
  HcConnection,
  HcStreamHandlers,
  HcTerminal,
} from 'devc-core/hc.ts';
import {
  busyFrom,
  closedText,
  findHc,
  HcError,
  HostCore,
  type HostCoreTarget,
  loginShellFor,
  paneInfo,
  type Spawn,
} from '../src/main/hc_host.ts';

/** A fake child process that prints `stdout` and exits with `code`. */
function fakeSpawn(
  out: { stdout?: string; code?: number },
  calls: { cmd: string; args: string[]; env: Record<string, string> }[] = [],
): Spawn {
  return (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts.env });
    const e = new EventEmitter() as EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
    };
    e.stdin = new PassThrough();
    e.stdout = new PassThrough();
    e.stderr = new PassThrough();
    setImmediate(() => {
      if (out.stdout) e.stdout.write(out.stdout);
      e.stdout.end();
      e.stderr.end();
      setImmediate(() => e.emit('close', out.code ?? 0));
    });
    return e as unknown as ChildProcessWithoutNullStreams;
  };
}

function record(o: Partial<HcTerminal> & { address: string }): HcTerminal {
  return {
    name: null,
    argv: ['/bin/zsh'],
    cwd: '/Users/a',
    state: 'live',
    labels: {},
    title: '',
    foreground: null,
    status: null,
    status_ms: null,
    turn: 0,
    exit_code: null,
    reason: null,
    cols: 80,
    rows: 24,
    created_ms: 0,
    ...o,
  };
}

/** A fake framed connection: answers calls from `answer`, records attaches and stream sends. */
function fakeConn(
  answer: (method: string, params: Record<string, unknown>) => unknown,
) {
  const calls: [string, Record<string, unknown>][] = [];
  const sent: unknown[] = [];
  const attaches: { params: HcAttachParams; on: HcStreamHandlers }[] = [];
  let end: (e: HcError | null) => void = () => {};
  const conn: HcConnection = {
    version: '0.1.23',
    features: [],
    call: <T>(method: string, params: Record<string, unknown>) => {
      calls.push([method, params]);
      try {
        return Promise.resolve(answer(method, params) as T);
      } catch (e) {
        return Promise.reject(e);
      }
    },
    attach: (params, on) => {
      attaches.push({ params, on });
      return Promise.resolve({
        input: (b) => sent.push(['input', Buffer.from(b).toString()]),
        automaticInput: (b) => sent.push(['auto', Buffer.from(b).toString()]),
        resize: (c, r) => sent.push(['resize', c, r]),
        focus: (f) => sent.push(['focus', f]),
        close: () => sent.push(['close']),
      });
    },
    close: () => end(null),
    ended: new Promise((r) => end = r),
  };
  return {
    conn,
    calls,
    sent,
    attaches,
    lose: () => end(new HcError('lost', 'x')),
  };
}

function target(o: Partial<HostCoreTarget>): HostCoreTarget {
  return {
    hcPath: '/Users/a/.local/bin/herdr-core',
    session: 'devca-0123456789',
    socketPath: '/s.sock',
    env: { PATH: '/usr/bin' },
    shell: '/bin/zsh',
    cwd: '/Users/a',
    wait: () => Promise.resolve(),
    ...o,
  };
}

test('loginShellFor: POSIX login shells as they are, anything else /bin/sh', () => {
  assertEquals(loginShellFor('/bin/zsh'), '/bin/zsh');
  assertEquals(loginShellFor('/opt/homebrew/bin/fish'), '/bin/sh');
});

test('findHc: the login PATH first, else ~/.local/bin, else null', async () => {
  const calls: { cmd: string; args: string[] }[] = [];
  assertEquals(
    await findHc(
      '/bin/zsh',
      {},
      '/Users/a',
      fakeSpawn({ stdout: 'motd\n/opt/bin/herdr-core\n' }, calls as never),
      () => false,
    ),
    '/opt/bin/herdr-core',
  );
  assertEquals(calls[0].args, ['-lc', 'command -v herdr-core']);
  assertEquals(
    await findHc(
      '/bin/zsh',
      {},
      '/Users/a',
      fakeSpawn({ code: 1 }),
      (p) => p === '/Users/a/.local/bin/herdr-core',
    ),
    '/Users/a/.local/bin/herdr-core',
  );
  assertEquals(
    await findHc(
      '/bin/zsh',
      {},
      '/Users/a',
      fakeSpawn({ code: 1 }),
      () => false,
    ),
    null,
  );
});

test('paneInfo: devc web pane fields from a record', () => {
  assertEquals(
    paneInfo(record({
      address: 't3',
      title: '✳ Fix the bug',
      foreground: { pid: 9, name: 'claude', argv: [], cwd: '/Users/a/src' },
      status: { state: 'working', app: 'claude-code' },
    })),
    {
      pane_id: 't3',
      cwd: '/Users/a',
      foreground_cwd: '/Users/a/src',
      title: 'Fix the bug',
      agent: 'claude',
      agent_status: 'working',
    },
  );
  assertEquals(paneInfo(record({ address: 't4' })), {
    pane_id: 't4',
    cwd: '/Users/a',
    foreground_cwd: '/Users/a',
    title: '',
    agent: '',
    agent_status: '',
  });
});

test('busyFrom: the foreground program unless it is the shell', () => {
  const fg = (pid: number, name: string) => ({ pid, name, argv: [], cwd: '/' });
  assertEquals(
    busyFrom(record({ address: 't1', pid: 5, foreground: fg(5, 'zsh') })),
    null,
  );
  assertEquals(
    busyFrom(record({ address: 't1', pid: 5, foreground: fg(7, 'vim') })),
    'vim',
  );
  assertEquals(
    busyFrom(record({ address: 't1', pid: 5, foreground: fg(7, '') })),
    'a program',
  );
  assertEquals(
    busyFrom(record({ address: 't1', foreground: fg(7, 'vim') })),
    null,
  );
  assertEquals(busyFrom(undefined), null);
});

test('closedText: the reason with its exit code or signal', () => {
  assertEquals(
    closedText({ reason: 'exited', exit_code: 3 }),
    'exited (exit 3)',
  );
  assertEquals(
    closedText({ reason: 'killed', signal: 1 }),
    'killed (signal 1)',
  );
  assertEquals(closedText({ reason: '' }), 'closed');
});

test('HostCore: starts the core in the login shell when nothing listens, then connects', async () => {
  const { conn } = fakeConn(() => null);
  let tries = 0;
  const spawned: {
    cmd: string;
    args: string[];
    env: Record<string, string>;
  }[] = [];
  const core = new HostCore(target({
    spawn: fakeSpawn({}, spawned),
    connect: () => {
      tries++;
      return tries < 3
        ? Promise.reject(new HcError('no_core', 'nothing there'))
        : Promise.resolve(conn);
    },
  }));
  assertEquals(await core.connection(), conn);
  assertEquals(tries, 3);
  assertEquals(spawned.length, 1);
  assertEquals(spawned[0].cmd, '/bin/zsh');
  assertEquals(spawned[0].args, [
    '-lc',
    'export SHELL; exec "$0" "$@"',
    '/Users/a/.local/bin/herdr-core',
    'server',
    'status',
  ]);
  assertEquals(spawned[0].env.HC_SESSION, 'devca-0123456789');
  assertEquals(spawned[0].env.SHELL, '/bin/zsh');
  // Kept: no second connect.
  assertEquals(await core.connection(), conn);
  assertEquals(tries, 3);
});

test('HostCore: another failure is not retried; a lost connection is made again', async () => {
  await rejects(
    new HostCore(target({
      connect: () => Promise.reject(new HcError('incompatible', 'old core')),
    })).connection(),
    (e) => e instanceof HcError && e.kind === 'incompatible',
  );
  const a = fakeConn(() => null);
  const b = fakeConn(() => null);
  const conns = [a.conn, b.conn];
  const core = new HostCore(
    target({ connect: () => Promise.resolve(conns.shift()!) }),
  );
  assertEquals(await core.connection(), a.conn);
  a.lose();
  await new Promise((r) => setImmediate(r));
  assertEquals(await core.connection(), b.conn);
});

test('HostCore: shells, listing, busy, close', async () => {
  const fake = fakeConn((method, params) => {
    if (method === 'terminal.run') {
      return record({ address: 't9', cwd: params.cwd as string });
    }
    if (method === 'terminal.list') {
      return {
        terminals: [
          record({
            address: 't9',
            pid: 5,
            foreground: { pid: 8, name: 'top', argv: [], cwd: '/' },
          }),
          record({ address: 't2', state: 'finished' }),
        ],
      };
    }
    if (method === 'terminal.kill') throw new HcError('not_found', 'finished');
    return {};
  });
  const core = new HostCore(
    target({ connect: () => Promise.resolve(fake.conn) }),
  );
  assertEquals(await core.createShell('/Users/a/src', 100, 30), 't9');
  assertEquals(fake.calls[0], [
    'terminal.run',
    { cwd: '/Users/a/src', no_parent: true, size: { cols: 100, rows: 30 } },
  ]);
  assertEquals((await core.listPanes()).map((p) => p.pane_id), ['t9']);
  assertEquals(await core.busyWith('t9'), 'top');
  assertEquals(await core.busyWith('t7'), null);
  await core.closePane('t9');
  assertEquals(fake.calls.slice(-2).map(([m]) => m), [
    'terminal.kill',
    'terminal.rm',
  ]);
});

test('HostCore.controlPane: output as base64, commands as frames, release closes quietly', async () => {
  const fake = fakeConn(() => null);
  const core = new HostCore(
    target({ connect: () => Promise.resolve(fake.conn) }),
  );
  const out: string[] = [];
  const closed: string[] = [];
  const ctl = await core.controlPane('t9', 90, 20, {
    output: (b) => out.push(b),
    closed: (r) => closed.push(r),
  });
  assertEquals(fake.attaches[0].params, {
    terminal: 't9',
    cols: 90,
    rows: 20,
    history: 1000,
  });
  const on = fake.attaches[0].on;
  on.data(new TextEncoder().encode('hi'));
  assertEquals(out, ['aGk=']);
  ctl.send({ type: 'input', bytes: 'bHM=' });
  ctl.send({ type: 'input_auto', bytes: 'eA==' });
  ctl.send({ type: 'resize', cols: 100, rows: 30 });
  ctl.send({ type: 'focus', focused: false });
  on.closed({ reason: 'exited', exit_code: 0 });
  assertEquals(closed, ['exited (exit 0)']);
  ctl.release();
  ctl.send({ type: 'input', bytes: 'bHM=' });
  on.data(new TextEncoder().encode('late'));
  on.closed({ reason: 'closed' });
  assertEquals(fake.sent, [
    ['input', 'ls'],
    ['auto', 'x'],
    ['resize', 100, 30],
    ['focus', false],
    ['close'],
  ]);
  assertEquals(out, ['aGk=']);
  assertEquals(closed, ['exited (exit 0)']);
});
