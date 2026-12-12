// The herdr-core client (`hc.ts`): frame codec, socket path rules, the event reducer, and the
// framed and plain connection logic over an in-memory transport (no socket).

import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@^1';
import {
  applyHcEvent,
  connectHcWith,
  decodeFrames,
  encodeFrame,
  FRAME,
  HcError,
  type HcEvent,
  type HcSink,
  hcSocketPath,
  type HcTerminal,
  helloProblem,
  subscribeHcWith,
} from '../hc.ts';
import { hcDesktopSession, hcHostSession, hcMachineName } from '../hc_names.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();

Deno.test('encodeFrame / decodeFrames round-trip, keeping a partial frame', () => {
  const a = encodeFrame(0, 0, enc.encode('{"x":1}'));
  const b = encodeFrame(7, FRAME.RESIZE, new Uint8Array([80, 0, 24, 0]));
  assertEquals([...a.subarray(0, 9)], [0, 0, 0, 0, 0, 7, 0, 0, 0]);
  const both = new Uint8Array([...a, ...b]);
  const { frames, rest } = decodeFrames(both.subarray(0, both.length - 2));
  assertEquals(frames.length, 1);
  assertEquals(dec.decode(frames[0].payload), '{"x":1}');
  assertEquals(rest.length, b.length - 2);
  const again = decodeFrames(new Uint8Array([...rest, ...b.subarray(-2)]));
  assertEquals(again.frames, [{
    channel: 7,
    kind: FRAME.RESIZE,
    payload: new Uint8Array([80, 0, 24, 0]),
  }]);
  assertEquals(again.rest.length, 0);
});

Deno.test('hcSocketPath follows herdr-core order', () => {
  const host = { platform: 'darwin', uid: 501, home: '/Users/me' };
  const none = () => false;
  assertEquals(
    hcSocketPath('default', {}, host, none),
    '/Users/me/.local/state/herdr-core/default/default.sock',
  );
  assertEquals(
    hcSocketPath('devcd', { XDG_STATE_HOME: '/s' }, host, none),
    '/s/herdr-core/devcd/devcd.sock',
  );
  assertEquals(
    hcSocketPath('default', { XDG_RUNTIME_DIR: '/r' }, host, none),
    '/r/herdr-core/default.sock',
  );
  // HC_SOCKET names the default core's socket only.
  assertEquals(
    hcSocketPath('default', { HC_SOCKET: '/x.sock' }, host, none),
    '/x.sock',
  );
  assertEquals(
    hcSocketPath('devcd', { HC_SOCKET: '/x.sock' }, host, none),
    '/Users/me/.local/state/herdr-core/devcd/devcd.sock',
  );
  assertEquals(
    hcSocketPath('w', { HC_SOCKET: '/x.sock', HC_SESSION: 'w' }, host, none),
    '/x.sock',
  );
  const linux = { platform: 'linux', uid: 1000, home: '/home/me' };
  assertEquals(
    hcSocketPath('default', {}, linux, (p) => p === '/run/user/1000'),
    '/run/user/1000/herdr-core/default.sock',
  );
  // /run/user is Linux's only.
  assertEquals(
    hcSocketPath('default', {}, host, () => true),
    '/Users/me/.local/state/herdr-core/default/default.sock',
  );
});

Deno.test('helloProblem: generation 1 with the required features', () => {
  const ok = {
    generation: 1,
    version: '0.1.23',
    features: ['framed', 'attach', 'events', 'status', 'shell'],
  };
  assertEquals(helloProblem(ok), null);
  assert(helloProblem({ ...ok, generation: 2 })!.includes('0.1.23'));
  assert(
    helloProblem({ ...ok, features: ['framed'] })!.includes(
      'attach, events, status',
    ),
  );
});

function rec(address: string, extra: Partial<HcTerminal> = {}): HcTerminal {
  return {
    address,
    name: null,
    argv: ['sh'],
    cwd: '/w',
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
    created_ms: 1,
    ...extra,
  };
}

function ev(
  type: string,
  terminal: string,
  data: Record<string, unknown> | null,
  seq = 1,
): HcEvent {
  return { type, terminal, data, seq };
}

Deno.test('applyHcEvent: created, merges, finished, removed', () => {
  const map = new Map<string, HcTerminal>();
  const created = applyHcEvent(
    map,
    ev('created', 'm/t1', { ...rec('m/t1'), address: 't1' }),
  );
  assertEquals(created?.address, 'm/t1');
  assertEquals(
    applyHcEvent(map, ev('labels', 'm/t1', { labels: { a: '1' } }))?.labels,
    { a: '1' },
  );
  assertEquals(
    applyHcEvent(map, ev('title', 'm/t1', { title: 'T' }))?.title,
    'T',
  );
  const fg = { pid: 4, name: 'claude', argv: ['claude'], cwd: '/w/x' };
  assertEquals(
    applyHcEvent(map, ev('foreground', 'm/t1', fg))?.foreground,
    fg,
  );
  assertEquals(
    applyHcEvent(
      map,
      ev('status', 'm/t1', {
        status: { app: 'claude-code', state: 'working' },
        status_ms: 9,
      }),
    )?.status?.state,
    'working',
  );
  // A turn event's `state` is the status word it ended on (as herdr-core 0.1.23 sends it); the
  // terminal stays live.
  const turned = applyHcEvent(
    map,
    ev('turn', 'm/t1', { state: 'done', turn: 2 }),
  );
  assertEquals([turned?.turn, turned?.state], [2, 'live']);
  const fin = applyHcEvent(
    map,
    ev('finished', 'm/t1', { exit_code: 3, reason: 'exited' }),
  );
  assertEquals(
    [fin?.state, fin?.exit_code, fin?.reason, fin?.status, fin?.foreground],
    ['finished', 3, 'exited', null, null],
  );
  assertEquals(applyHcEvent(map, ev('doc', 'm/t1', {})), undefined);
  assertEquals(
    applyHcEvent(map, ev('title', 'm/t9', { title: 'x' })),
    undefined,
  );
  assertEquals(applyHcEvent(map, ev('removed', 'm/t1', {})), null);
  assertEquals(map.size, 0);
});

/** An in-memory core: records what the client writes; `push` delivers bytes to it. */
function fakeCore() {
  let sink: HcSink | null = null;
  const written: Uint8Array[] = [];
  let closed = false;
  return {
    written,
    get closed() {
      return closed;
    },
    open: (s: HcSink) => {
      sink = s;
      return Promise.resolve({
        write: (b: Uint8Array) => written.push(b),
        close: () => {
          closed = true;
        },
      });
    },
    push: (b: Uint8Array) => sink!.data(b),
    end: (e?: Error) => sink!.end(e),
    line: (o: unknown) => sink!.data(enc.encode(JSON.stringify(o) + '\n')),
    frame: (ch: number, kind: number, payload: Uint8Array | string) =>
      sink!.data(
        encodeFrame(
          ch,
          kind,
          typeof payload === 'string' ? enc.encode(payload) : payload,
        ),
      ),
    /** The JSON-RPC requests written as frames on channel 0 (after the hello line). */
    requests(): { id: number; method: string; params: unknown }[] {
      const all = new Uint8Array(
        written.slice(1).flatMap((b) => [...b]),
      );
      return decodeFrames(all).frames.filter((f) => f.channel === 0).map((
        f,
      ) => JSON.parse(dec.decode(f.payload)));
    },
    framesOn(ch: number) {
      const all = new Uint8Array(written.slice(1).flatMap((b) => [...b]));
      return decodeFrames(all).frames.filter((f) => f.channel === ch);
    },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

const HELLO = {
  generation: 1,
  version: '0.1.23',
  framed: true,
  methods: [],
  features: ['framed', 'attach', 'events', 'status', 'automatic_input'],
};

Deno.test('connectHcWith: hello, calls, errors', async () => {
  const core = fakeCore();
  const connecting = connectHcWith(core.open);
  await tick();
  const hello = JSON.parse(dec.decode(core.written[0]));
  assertEquals(hello.method, 'hello');
  assertEquals(hello.params, { generation: 1, framed: true });
  core.line({ jsonrpc: '2.0', id: 0, result: HELLO });
  const conn = await connecting;
  assertEquals(conn.version, '0.1.23');

  const listed = conn.call('terminal.list', {});
  const failed = conn.call('terminal.get', { terminal: 't9' });
  await tick();
  const [a, b] = core.requests();
  assertEquals([a.method, b.method], ['terminal.list', 'terminal.get']);
  core.frame(
    0,
    FRAME.DATA,
    JSON.stringify({
      jsonrpc: '2.0',
      id: b.id,
      error: {
        code: -32000,
        message: 'no t9',
        data: { kind: 'not_found', hint: 'hc ls' },
      },
    }),
  );
  core.frame(
    0,
    FRAME.DATA,
    JSON.stringify({
      jsonrpc: '2.0',
      id: a.id,
      result: { terminals: [] },
    }),
  );
  assertEquals(await listed, { terminals: [] });
  const err = await failed.catch((e) => e);
  assert(err instanceof HcError);
  assertEquals([err.kind, err.message, err.hint], [
    'not_found',
    'no t9',
    'hc ls',
  ]);

  conn.close();
  assertEquals(await conn.ended, null);
  await assertRejects(() => conn.call('x', {}), HcError);
});

Deno.test('connectHcWith refuses an incompatible core', async () => {
  const core = fakeCore();
  const connecting = connectHcWith(core.open);
  await tick();
  core.line({
    jsonrpc: '2.0',
    id: 0,
    result: { ...HELLO, features: ['framed'] },
  });
  const err = await connecting.catch((e) => e);
  assertEquals(err.kind, 'incompatible');
  assert(core.closed);
});

Deno.test('connectHcWith: an attach stream, credit, controls, close', async () => {
  const core = fakeCore();
  const connecting = connectHcWith(core.open);
  await tick();
  core.line({ jsonrpc: '2.0', id: 0, result: HELLO });
  const conn = await connecting;

  const got: string[] = [];
  const closed: unknown[] = [];
  const attaching = conn.attach({ terminal: 't1', cols: 80, rows: 24 }, {
    data: (b) => got.push(dec.decode(b)),
    closed: (r) => closed.push(r),
  });
  await tick();
  const [req] = core.requests();
  assertEquals(req.method, 'terminal.attach');
  // The reply and the first paint in one read: the paint must not be lost.
  core.push(
    new Uint8Array([
      ...encodeFrame(
        0,
        FRAME.DATA,
        enc.encode(JSON.stringify({
          jsonrpc: '2.0',
          id: req.id,
          result: { channel: 3, automatic_input: true, terminal: {} },
        })),
      ),
      ...encodeFrame(3, FRAME.DATA, enc.encode('paint')),
    ]),
  );
  const stream = await attaching;
  assertEquals(got, ['paint']);
  const credit = core.framesOn(3).find((f) => f.kind === FRAME.CREDIT)!;
  assertEquals(new DataView(credit.payload.buffer).getUint32(0, true), 5);

  stream.input(enc.encode('ls\r'));
  stream.automaticInput(enc.encode('\x1b[?1;2c'));
  stream.resize(100, 30);
  stream.focus(true);
  const kinds = core.framesOn(3).map((f) => f.kind);
  assertEquals(kinds, [
    FRAME.CREDIT,
    FRAME.DATA,
    FRAME.AUTOMATIC_INPUT,
    FRAME.RESIZE,
    FRAME.FOCUS,
  ]);
  const resize = core.framesOn(3)[3].payload;
  assertEquals([...resize], [100, 0, 30, 0]);

  core.frame(
    3,
    FRAME.CLOSE,
    JSON.stringify({ reason: 'exited', exit_code: 0 }),
  );
  assertEquals(closed, [{ reason: 'exited', exit_code: 0 }]);
  // A closed stream sends nothing more.
  const before = core.framesOn(3).length;
  stream.input(enc.encode('x'));
  assertEquals(core.framesOn(3).length, before);
});

Deno.test('connectHcWith: losing the socket fails calls and closes streams', async () => {
  const core = fakeCore();
  const connecting = connectHcWith(core.open);
  await tick();
  core.line({ jsonrpc: '2.0', id: 0, result: HELLO });
  const conn = await connecting;
  const closed: unknown[] = [];
  const attaching = conn.attach({ terminal: 't1', cols: 1, rows: 1 }, {
    data: () => {},
    closed: (r) => closed.push(r),
  });
  await tick();
  core.frame(
    0,
    FRAME.DATA,
    JSON.stringify({ jsonrpc: '2.0', id: 1, result: { channel: 1 } }),
  );
  const stream = await attaching;
  const pending = conn.call('terminal.list', {});
  core.end(new Error('reset'));
  const err = await pending.then(() => null, (e: HcError) => e);
  assertEquals(err?.kind, 'lost');
  assertEquals(closed, [{ reason: 'lost' }]);
  assertEquals((await conn.ended)?.kind, 'lost');
  // automaticInput without negotiation would be DATA; the stream is gone anyway.
  stream.automaticInput(enc.encode('x'));
});

Deno.test('subscribeHcWith: snapshot, events, heartbeat, missed, seq floor', async () => {
  const cores: ReturnType<typeof fakeCore>[] = [];
  const snapshots: [number, string[]][] = [];
  const events: string[] = [];
  const subscribing = subscribeHcWith(
    () => {
      const c = fakeCore();
      cores.push(c);
      return c.open;
    },
    { labels: { 'devc.env': 'x' } },
    {
      snapshot: (seq, ts) => snapshots.push([seq, ts.map((t) => t.address)]),
      event: (e) => events.push(`${e.type}:${e.seq}`),
    },
  );
  await tick();
  const req = JSON.parse(dec.decode(cores[0].written[0]));
  assertEquals(req.method, 'events.subscribe');
  assertEquals(req.params, { labels: { 'devc.env': 'x' } });
  cores[0].line({
    jsonrpc: '2.0',
    id: 1,
    result: { seq: 5, terminals: [rec('t1')] },
  });
  const sub = await subscribing;
  cores[0].line({
    jsonrpc: '2.0',
    method: 'event',
    params: { seq: 6, type: 'title', terminal: 't1', data: { title: 'a' } },
  });
  cores[0].line({ jsonrpc: '2.0', method: 'heartbeat', params: {} });
  cores[0].line({
    jsonrpc: '2.0',
    method: 'event',
    params: { seq: 7, type: 'heartbeat', data: null },
  });
  // A missed with no snapshot: subscribe again.
  cores[0].line({
    jsonrpc: '2.0',
    method: 'event',
    params: { seq: 8, type: 'missed', data: null },
  });
  await tick();
  assert(cores[0].closed);
  cores[1].line({ jsonrpc: '2.0', id: 1, result: { seq: 20, terminals: [] } });
  await tick();
  cores[1].line({
    jsonrpc: '2.0',
    method: 'event',
    params: { seq: 19, type: 'title', terminal: 't1', data: {} },
  });
  cores[1].line({
    jsonrpc: '2.0',
    method: 'event',
    params: { seq: 21, type: 'removed', terminal: 't1', data: {} },
  });
  assertEquals(snapshots, [[5, ['t1']], [20, []]]);
  assertEquals(events, ['title:6', 'removed:21']);

  cores[1].end();
  assertEquals((await sub.ended)?.kind, 'lost');
});

Deno.test('names: machine, host session, desktop session', () => {
  const m = hcMachineName('/Users/me/code/My Project!');
  assert(/^devc-my-project-[0-9a-f]{6}$/.test(m), m);
  assertEquals(hcMachineName('/Users/me/code/My Project!/'), m);
  const long = hcMachineName('/x/' + 'a'.repeat(60));
  assert(long.length <= 30, long);
  assert(/^devc-a{18}-[0-9a-f]{6}$/.test(long), long);
  assert(/^devc-[0-9a-f]{6}$/.test(hcMachineName('/')));
  assert(!hcMachineName('/x/sbx').startsWith('devc-sbx-'));
  assert(!hcMachineName('/x/sbx-tools').startsWith('devc-sbx-'));
  assert(/^devc-sbxy-/.test(hcMachineName('/x/sbxy')));
  assert(hcMachineName('/a/p') !== hcMachineName('/b/p'));

  const h = hcHostSession('/Users/me/code/p');
  assert(/^devch-[0-9a-f]{10}$/.test(h), h);
  assert(h.length <= 16);
  const d = hcDesktopSession('/Users/me/Library/Application Support/devc');
  assert(/^devca-[0-9a-f]{10}$/.test(d), d);
});
