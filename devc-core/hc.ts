// herdr-core (`hc`) client: the socket API devc web (Deno, from source) and devc-desktop (Node,
// bundled) both speak. Runtime-neutral, `node:` builtins only. The wire facts are herdr-core's
// (generation 1); what devc relies on is recorded in `.plans/design/herdr-core-api.md` § 2 and § 4,
// and the frame kinds below were measured against herdr-core 0.1.23.
//
// Two kinds of connection:
//
// - **Framed** ({@link connectHc}): `hello {generation: 1, framed: true}`, then JSON-RPC on
//   channel 0 and one channel per `terminal.attach` stream.
// - **Plain** ({@link subscribeHc}): `events.subscribe`, after which the connection carries only
//   notifications (one JSON message per line).
//
// The pure parts (frame codec, event reducer, socket path) are exported for tests; the connection
// logic runs over an {@link HcTransport} so tests drive it without a socket.

import { createConnection } from 'node:net';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';

/** herdr-core's Terminal record, as far as devc reads it; other fields are kept as received. */
export interface HcTerminal {
  /** `t7` or `machine/t7`, as the connected core sees it. */
  address: string;
  name: string | null;
  argv: string[];
  /** The start folder. */
  cwd: string;
  state: 'live' | 'finished';
  labels: Record<string, string>;
  title: string;
  foreground: { pid: number; name: string; argv: string[]; cwd: string } | null;
  status: HcStatus | null;
  status_ms: number | null;
  turn: number;
  exit_code: number | null;
  reason: string | null;
  cols: number;
  rows: number;
  created_ms: number;
  [other: string]: unknown;
}

/** One OSC 7501 record. Words are the program's own. */
export interface HcStatus {
  /** idle | working | done | blocked | error | … */
  state: string;
  app?: string;
  kind?: string | null;
  msg?: string;
}

/** One `event` notification's params. */
export interface HcEvent {
  seq: number;
  type: string;
  terminal?: string;
  machine?: string;
  data: Record<string, unknown> | null;
}

/** One machine as `machine.list` (and `hc machine ls --json`) reports it. */
export interface HcMachine {
  name: string;
  target: string;
  via?: boolean;
  /** connecting | connected | needs_login | needs_update | unreachable | blocked | … */
  state?: string;
  why?: string | null;
  version?: string;
  [other: string]: unknown;
}

/**
 * A failed call: herdr-core's `data.kind` (`not_found`, `unavailable`, `usage`, …), or devc's
 * own `incompatible` (the hello check), `no_core` (socket missing / refused) and `lost` (the
 * connection ended under a call).
 */
export class HcError extends Error {
  readonly kind: string;
  readonly hint?: string;
  constructor(kind: string, message: string, hint?: string) {
    super(message);
    this.name = 'HcError';
    this.kind = kind;
    if (hint !== undefined) this.hint = hint;
  }
}

/** Frame kinds (measured against herdr-core 0.1.23). */
export const FRAME = {
  /** Output from the core; keys to it. */
  DATA: 0,
  /** u32 LE: bytes the viewer has consumed (flow control). */
  CREDIT: 1,
  /** Ends a stream; from the core, a JSON payload says why. */
  CLOSE: 2,
  /** u16 LE cols, u16 LE rows. */
  RESIZE: 3,
  /** One byte: 1 focused, 0 not. */
  FOCUS: 4,
  /** JSON: the viewer's display facts. */
  FACTS: 5,
  /** Input the terminal generated itself (query replies), not typing. */
  AUTOMATIC_INPUT: 6,
} as const;

/** The protocol generation devc speaks, and the `hello` features it needs (G14). */
export const HC_GENERATION = 1;
export const HC_REQUIRED_FEATURES: readonly string[] = [
  'framed',
  'attach',
  'events',
  'status',
];

const HEADER = 9;

/** Frame codec: `[channel u32 LE][kind u8][len u32 LE][payload]`. Pure. */
export function encodeFrame(
  channel: number,
  kind: number,
  payload: Uint8Array,
): Uint8Array {
  const out = new Uint8Array(HEADER + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, channel, true);
  out[4] = kind;
  view.setUint32(5, payload.length, true);
  out.set(payload, HEADER);
  return out;
}

/** Every whole frame in `buf`, and the bytes left over (a frame still arriving). Pure. */
export function decodeFrames(
  buf: Uint8Array,
): {
  frames: { channel: number; kind: number; payload: Uint8Array }[];
  rest: Uint8Array;
} {
  const frames: { channel: number; kind: number; payload: Uint8Array }[] = [];
  let at = 0;
  while (buf.length - at >= HEADER) {
    const view = new DataView(buf.buffer, buf.byteOffset + at, HEADER);
    const len = view.getUint32(5, true);
    if (buf.length - at < HEADER + len) break;
    frames.push({
      channel: view.getUint32(0, true),
      kind: buf[at + 4],
      payload: buf.slice(at + HEADER, at + HEADER + len),
    });
    at += HEADER + len;
  }
  return { frames, rest: buf.slice(at) };
}

/**
 * The client socket for `session` by herdr-core's rules: `HC_SOCKET` (for the default session
 * only, `HC_SESSION` or `default`: it names that one core's socket), else
 * `$XDG_RUNTIME_DIR/herdr-core/<s>.sock`, else `/run/user/<uid>/herdr-core/<s>.sock` when
 * `/run/user/<uid>` exists (Linux), else `${XDG_STATE_HOME:-$HOME/.local/state}/herdr-core/<s>/<s>.sock`.
 * Pure apart from the one directory check (`dirExists`, replaceable in tests).
 */
export function hcSocketPath(
  session: string,
  env: Record<string, string | undefined>,
  host: { platform: string; uid: number; home: string },
  dirExists: (path: string) => boolean = existsSync,
): string {
  if (env.HC_SOCKET && session === defaultHcSession(env)) {
    return env.HC_SOCKET;
  }
  if (env.XDG_RUNTIME_DIR) {
    return `${env.XDG_RUNTIME_DIR}/herdr-core/${session}.sock`;
  }
  const run = `/run/user/${host.uid}`;
  if (host.platform === 'linux' && dirExists(run)) {
    return `${run}/herdr-core/${session}.sock`;
  }
  const state = env.XDG_STATE_HOME || `${host.home}/.local/state`;
  return `${state}/herdr-core/${session}/${session}.sock`;
}

/** The default core session: `HC_SESSION`, else `default`. */
export function defaultHcSession(
  env: Record<string, string | undefined>,
): string {
  return env.HC_SESSION || 'default';
}

/**
 * Starts `session`'s core if it is stopped: any `herdr-core` command does, and
 * `server status` is a cheap one. Resolves either way; a failure shows when connecting.
 */
export function startHcCore(
  hcPath: string,
  session: string,
  env: Record<string, string | undefined>,
): Promise<void> {
  return new Promise((resolve) => {
    try {
      execFile(
        hcPath,
        ['server', 'status'],
        { env: { ...env, HC_SESSION: session } as Record<string, string> },
        () => resolve(),
      );
    } catch {
      resolve();
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------------------------

/** A byte stream to the core. {@link openUnixTransport} is the real one; tests pass their own. */
export interface HcTransport {
  write(bytes: Uint8Array): void;
  close(): void;
}

/** What a transport tells its user. */
export interface HcSink {
  data(bytes: Uint8Array): void;
  /** The stream ended; with an error when it failed. Called once. */
  end(error?: Error): void;
}

/** Opens a transport given a sink for what arrives. */
export type HcOpen = (sink: HcSink) => Promise<HcTransport>;

/** A Unix socket transport. Rejects with `no_core` when nothing listens there. */
export function openUnixTransport(socketPath: string): HcOpen {
  return (sink) =>
    new Promise((resolve, reject) => {
      const socket = createConnection({ path: socketPath });
      let open = false;
      let ended = false;
      const end = (error?: Error) => {
        if (ended) return;
        ended = true;
        sink.end(error);
      };
      socket.on('connect', () => {
        open = true;
        resolve({
          write: (bytes) => {
            if (!socket.destroyed) socket.write(bytes);
          },
          close: () => socket.destroy(),
        });
      });
      socket.on(
        'data',
        (chunk: Uint8Array) => sink.data(new Uint8Array(chunk)),
      );
      socket.on('error', (e: Error) => {
        if (!open) {
          reject(
            new HcError(
              'no_core',
              `herdr-core is not running at ${socketPath} (${e.message})`,
            ),
          );
          return;
        }
        end(e);
      });
      socket.on('close', () => {
        if (open) end();
      });
    });
}

// ---------------------------------------------------------------------------------------------
// Framed connection
// ---------------------------------------------------------------------------------------------

export interface HcAttachParams {
  terminal: string;
  cols: number;
  rows: number;
  history?: number;
  observe?: boolean;
  resumed?: boolean;
  display?: {
    fg?: string;
    bg?: string;
    cursor?: string;
    cell?: [number, number];
  };
}

export interface HcStreamHandlers {
  data(bytes: Uint8Array): void;
  closed(
    reason: {
      reason: string;
      exit_code?: number | null;
      signal?: number | null;
    },
  ): void;
}

export interface HcConnection {
  readonly version: string;
  readonly features: readonly string[];
  call<T = unknown>(
    method: string,
    params: Record<string, unknown>,
  ): Promise<T>;
  attach(params: HcAttachParams, on: HcStreamHandlers): Promise<HcStream>;
  close(): void;
  /** Settles when the socket ends: null on close(), else why. */
  readonly ended: Promise<HcError | null>;
}

export interface HcStream {
  /** Keys: DATA. */
  input(bytes: Uint8Array): void;
  /** The emulator's own replies: AUTOMATIC_INPUT when negotiated, else DATA. */
  automaticInput(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  focus(focused: boolean): void;
  /** CLOSE; no `closed` callback follows. */
  close(): void;
}

/** Framed connection to the core at `socketPath`. See {@link connectHcWith}. */
export function connectHc(socketPath: string): Promise<HcConnection> {
  return connectHcWith(openUnixTransport(socketPath));
}

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  /** For an attach: registered on the reply, before any of its frames is read. */
  stream?: HcStreamHandlers;
};

function rpcError(error: unknown): HcError {
  const e = error as {
    message?: unknown;
    data?: { kind?: unknown; hint?: unknown };
  } | null;
  const kind = typeof e?.data?.kind === 'string' ? e.data.kind : 'error';
  const message = typeof e?.message === 'string' ? e.message : String(error);
  const hint = typeof e?.data?.hint === 'string' ? e.data.hint : undefined;
  return new HcError(kind, message, hint);
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The hello check (G14): null when `result` is usable, else why. Pure. */
export function helloProblem(result: unknown): string | null {
  const r = result as {
    generation?: unknown;
    features?: unknown;
    version?: unknown;
  } | null;
  const version = typeof r?.version === 'string' ? r.version : 'unknown';
  if (r?.generation !== HC_GENERATION) {
    return `herdr-core ${version} speaks protocol generation ${
      String(r?.generation)
    }; devc needs generation ${HC_GENERATION}`;
  }
  const features = Array.isArray(r.features) ? r.features : [];
  const missing = HC_REQUIRED_FEATURES.filter((f) => !features.includes(f));
  if (missing.length > 0) {
    return `herdr-core ${version} lacks ${missing.join(', ')}; update it`;
  }
  return null;
}

/**
 * A framed connection over `open`: `hello`, then calls and attach streams. Rejects with
 * `incompatible` unless the core speaks generation 1 with every feature in
 * {@link HC_REQUIRED_FEATURES}.
 *
 * Flow control: CREDIT for each DATA frame's bytes is returned as the frame is handed to `data`
 * (the viewer behind a WebSocket is not back-pressured; the core repaints a viewer far behind).
 */
export async function connectHcWith(open: HcOpen): Promise<HcConnection> {
  let framed = false;
  let buf: Uint8Array = new Uint8Array(0);
  let nextId = 1;
  let closedByUs = false;
  let finished = false;
  const pending = new Map<number, Pending>();
  const channels = new Map<
    number,
    { on: HcStreamHandlers; auto: boolean }
  >();
  let helloDone: (result: unknown, error?: Error) => void = () => {};
  const helloReply = new Promise<unknown>((resolve, reject) => {
    helloDone = (result, error) => error ? reject(error) : resolve(result);
  });
  let resolveEnded: (e: HcError | null) => void = () => {};
  const ended = new Promise<HcError | null>((r) => resolveEnded = r);

  // deno-lint-ignore prefer-const
  let transport: HcTransport;
  const send = (channel: number, kind: number, payload: Uint8Array) => {
    if (!finished) transport.write(encodeFrame(channel, kind, payload));
  };

  const finish = (why: HcError | null) => {
    if (finished) return;
    finished = true;
    for (const p of pending.values()) {
      p.reject(why ?? new HcError('lost', 'connection closed'));
    }
    pending.clear();
    const streams = [...channels.values()];
    channels.clear();
    if (why !== null) {
      for (const s of streams) s.on.closed({ reason: 'lost' });
    }
    helloDone(null, why ?? new HcError('lost', 'connection closed'));
    resolveEnded(why);
  };

  const onRpc = (text: string) => {
    let msg: { id?: unknown; result?: unknown; error?: unknown };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (typeof msg.id !== 'number') return;
    const p = pending.get(msg.id);
    if (p === undefined) return;
    pending.delete(msg.id);
    if (msg.error !== undefined) {
      p.reject(rpcError(msg.error));
      return;
    }
    if (p.stream !== undefined) {
      const r = msg.result as { channel?: unknown; automatic_input?: unknown };
      if (typeof r?.channel === 'number') {
        channels.set(r.channel, {
          on: p.stream,
          auto: r.automatic_input === true &&
            features.includes('automatic_input'),
        });
      }
    }
    p.resolve(msg.result);
  };

  const onFrame = (
    f: { channel: number; kind: number; payload: Uint8Array },
  ) => {
    if (f.channel === 0) {
      if (f.kind === FRAME.DATA) onRpc(decoder.decode(f.payload));
      return;
    }
    const stream = channels.get(f.channel);
    if (stream === undefined) return;
    if (f.kind === FRAME.DATA) {
      stream.on.data(f.payload);
      const credit = new Uint8Array(4);
      new DataView(credit.buffer).setUint32(0, f.payload.length, true);
      send(f.channel, FRAME.CREDIT, credit);
    } else if (f.kind === FRAME.CLOSE) {
      channels.delete(f.channel);
      let reason: {
        reason: string;
        exit_code?: number | null;
        signal?: number | null;
      } = {
        reason: 'closed',
      };
      try {
        const parsed = JSON.parse(decoder.decode(f.payload));
        if (parsed && typeof parsed.reason === 'string') reason = parsed;
      } catch { /* empty: closed */ }
      stream.on.closed(reason);
    }
  };

  const sink: HcSink = {
    data(bytes) {
      buf = concat(buf, bytes);
      if (!framed) {
        const nl = buf.indexOf(10);
        if (nl < 0) return;
        const line = decoder.decode(buf.subarray(0, nl));
        buf = buf.slice(nl + 1);
        framed = true;
        try {
          const msg = JSON.parse(line);
          if (msg.error !== undefined) {
            helloDone(null, rpcError(msg.error));
          } else helloDone(msg.result);
        } catch {
          helloDone(
            null,
            new HcError('incompatible', 'herdr-core sent no hello reply'),
          );
        }
      }
      const { frames, rest } = decodeFrames(buf);
      buf = rest;
      for (const f of frames) onFrame(f);
    },
    end(error) {
      finish(
        closedByUs ? null : new HcError(
          'lost',
          `connection to herdr-core lost${error ? ` (${error.message})` : ''}`,
        ),
      );
    },
  };

  transport = await open(sink);
  transport.write(encoder.encode(
    JSON.stringify({
      jsonrpc: '2.0',
      id: 0,
      method: 'hello',
      params: { generation: HC_GENERATION, framed: true },
    }) + '\n',
  ));

  let hello: unknown;
  try {
    hello = await helloReply;
  } catch (e) {
    closedByUs = true;
    transport.close();
    if (e instanceof HcError && e.kind === 'unsupported_generation') {
      throw new HcError('incompatible', `herdr-core: ${e.message}`);
    }
    throw e;
  }
  const problem = helloProblem(hello);
  if (problem !== null) {
    closedByUs = true;
    transport.close();
    finish(null);
    throw new HcError('incompatible', problem);
  }
  const h = hello as { version: string; features: string[] };
  const features: readonly string[] = h.features;

  const request = (
    method: string,
    params: Record<string, unknown>,
    stream?: HcStreamHandlers,
  ) =>
    new Promise<unknown>((resolve, reject) => {
      if (finished) {
        reject(new HcError('lost', 'connection to herdr-core closed'));
        return;
      }
      const id = nextId++;
      pending.set(id, { resolve, reject, stream });
      send(
        0,
        FRAME.DATA,
        encoder.encode(JSON.stringify({ jsonrpc: '2.0', id, method, params })),
      );
    });

  return {
    version: h.version,
    features,
    call: <T>(method: string, params: Record<string, unknown>) =>
      request(method, params) as Promise<T>,
    async attach(params, on) {
      const result = await request(
        'terminal.attach',
        params as unknown as Record<string, unknown>,
        on,
      ) as { channel?: unknown };
      const channel = result?.channel;
      if (typeof channel !== 'number') {
        throw new HcError('error', 'terminal.attach returned no channel');
      }
      const auto = channels.get(channel)?.auto ?? false;
      return {
        input: (bytes) => {
          if (channels.has(channel)) send(channel, FRAME.DATA, bytes);
        },
        automaticInput: (bytes) => {
          if (channels.has(channel)) {
            send(channel, auto ? FRAME.AUTOMATIC_INPUT : FRAME.DATA, bytes);
          }
        },
        resize: (cols, rows) => {
          if (!channels.has(channel)) return;
          const p = new Uint8Array(4);
          const v = new DataView(p.buffer);
          v.setUint16(0, cols, true);
          v.setUint16(2, rows, true);
          send(channel, FRAME.RESIZE, p);
        },
        focus: (focused) => {
          if (channels.has(channel)) {
            send(channel, FRAME.FOCUS, new Uint8Array([focused ? 1 : 0]));
          }
        },
        close: () => {
          if (!channels.delete(channel)) return;
          send(channel, FRAME.CLOSE, new Uint8Array(0));
        },
      };
    },
    close() {
      if (finished) return;
      closedByUs = true;
      transport.close();
      finish(null);
    },
    ended,
  };
}

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

export interface HcSubscribeHandlers {
  snapshot(seq: number, terminals: HcTerminal[]): void;
  event(ev: HcEvent): void;
}

export interface HcSubscription {
  close(): void;
  ended: Promise<HcError | null>;
}

/**
 * A plain connection carrying `events.subscribe`. `snapshot` runs first and after every
 * `missed` (a `missed` without a snapshot of its own re-subscribes); heartbeats are swallowed,
 * and so are events not above the latest snapshot's `seq`.
 */
export function subscribeHc(
  socketPath: string,
  filter: { labels?: Record<string, string>; terminal?: string },
  on: HcSubscribeHandlers,
): Promise<HcSubscription> {
  return subscribeHcWith(() => openUnixTransport(socketPath), filter, on);
}

/** {@link subscribeHc} over `open` (a fresh transport each time it subscribes). */
export async function subscribeHcWith(
  open: () => HcOpen,
  filter: { labels?: Record<string, string>; terminal?: string },
  on: HcSubscribeHandlers,
): Promise<HcSubscription> {
  let resolveEnded: (e: HcError | null) => void = () => {};
  const ended = new Promise<HcError | null>((r) => resolveEnded = r);
  let closed = false;
  let current: HcTransport | null = null;

  const once = () =>
    new Promise<void>((resolveFirst, rejectFirst) => {
      let text = '';
      let answered = false;
      let floor = -1;
      let replaced = false;
      const onLine = (line: string) => {
        if (line.trim() === '') return;
        let msg: {
          id?: unknown;
          result?: { seq?: unknown; terminals?: unknown };
          error?: unknown;
          method?: unknown;
          params?: unknown;
        };
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (msg.id === 1) {
          if (msg.error !== undefined) {
            answered = true;
            rejectFirst(rpcError(msg.error));
            return;
          }
          const seq = typeof msg.result?.seq === 'number' ? msg.result.seq : 0;
          floor = seq;
          answered = true;
          on.snapshot(
            seq,
            Array.isArray(msg.result?.terminals)
              ? msg.result.terminals as HcTerminal[]
              : [],
          );
          resolveFirst();
          return;
        }
        if (msg.method !== 'event') return;
        const ev = msg.params as HcEvent;
        if (typeof ev?.type !== 'string') return;
        if (ev.type === 'heartbeat') return;
        if (ev.type === 'missed') {
          const data = ev.data as { seq?: unknown; terminals?: unknown } | null;
          if (Array.isArray(data?.terminals)) {
            floor = typeof data.seq === 'number' ? data.seq : ev.seq;
            on.snapshot(floor, data.terminals as HcTerminal[]);
          } else {
            // No snapshot with it: subscribe again for one.
            replaced = true;
            current?.close();
            void once().catch((e) => finishAll(e));
          }
          return;
        }
        if (typeof ev.seq === 'number' && ev.seq <= floor) return;
        on.event({ ...ev, data: ev.data ?? null });
      };
      open()({
        data(bytes) {
          text += decoder.decode(bytes, { stream: true });
          let nl;
          while ((nl = text.indexOf('\n')) >= 0) {
            const line = text.slice(0, nl);
            text = text.slice(nl + 1);
            onLine(line);
          }
        },
        end(error) {
          if (replaced) return;
          const why = closed ? null : new HcError(
            'lost',
            `herdr-core event stream ended${
              error ? ` (${error.message})` : ''
            }`,
          );
          if (!answered) {
            rejectFirst(why ?? new HcError('lost', 'closed'));
            return;
          }
          finishAll(why);
        },
      }).then((t) => {
        current = t;
        if (closed) {
          t.close();
          return;
        }
        t.write(encoder.encode(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'events.subscribe',
            params: {
              ...(filter.labels ? { labels: filter.labels } : {}),
              ...(filter.terminal ? { terminal: filter.terminal } : {}),
            },
          }) + '\n',
        ));
      }, rejectFirst);
    });

  let done = false;
  const finishAll = (why: HcError | null) => {
    if (done) return;
    done = true;
    resolveEnded(why);
  };

  await once();
  return {
    close() {
      if (closed) return;
      closed = true;
      current?.close();
      finishAll(null);
    },
    ended,
  };
}

/**
 * Applies one event to `terminals` (keyed by address), as herdr-core's events describe a change:
 * `created`/`restarted` carry the whole record; `removed` deletes it; `finished` ends it (status
 * and foreground cleared); `foreground` replaces the foreground; `turn` takes only its count
 * (its `state` is a status word, not the terminal's); `status`, `title`,
 * `labels` (the whole map), `size`, `keep`, `lost` and anything else merge their fields; `doc`
 * is ignored. Pure apart from the map.
 *
 * Returns the changed record, null for a removal, undefined when nothing changed (a `doc`, or
 * an event about a terminal it doesn't hold).
 */
export function applyHcEvent(
  terminals: Map<string, HcTerminal>,
  ev: HcEvent,
): HcTerminal | null | undefined {
  const address = ev.terminal;
  if (typeof address !== 'string' || ev.type === 'doc') return undefined;
  const data = ev.data ?? {};
  if (ev.type === 'removed') {
    return terminals.delete(address) ? null : undefined;
  }
  if (
    (ev.type === 'created' || ev.type === 'restarted') &&
    typeof data.address === 'string'
  ) {
    const rec = { ...data, address } as HcTerminal;
    terminals.set(address, rec);
    return rec;
  }
  const old = terminals.get(address);
  if (old === undefined) return undefined;
  let rec: HcTerminal;
  if (ev.type === 'finished') {
    rec = {
      ...old,
      ...data,
      state: 'finished',
      foreground: null,
      status: null,
    } as HcTerminal;
  } else if (ev.type === 'foreground') {
    rec = {
      ...old,
      foreground: typeof data.pid === 'number'
        ? data as HcTerminal['foreground']
        : null,
    };
  } else if (ev.type === 'restarted') {
    rec = { ...old, ...data, state: 'live' } as HcTerminal;
  } else if (ev.type === 'turn') {
    // `{state, turn}`: that `state` is the status word the turn ended on, not the terminal's
    // live/finished, so only the count is taken.
    rec = typeof data.turn === 'number' ? { ...old, turn: data.turn } : old;
  } else {
    rec = { ...old, ...data } as HcTerminal;
  }
  terminals.set(address, rec);
  return rec;
}
