// devc web's terminals, on herdr-core (`@devc-tools/core/hc.ts`; `.plans/devc-web-hc.md` C6–C9,
// C12). Every environment's terminals live in a herdr-core core session: a container's on its
// machine (`devc-…`, reached through `devc __hc-via`) of the default core, a host project's in
// that project's own core (`devch-…`). One {@link CoreLink} per core session holds the
// connection (calls and attach streams), the `events.subscribe` connection and the terminal
// records; one {@link EnvTerminals} per environment picks its own records out of it (by address
// prefix for a machine) and tells the server in devc's pane shape ({@link DevcPane}), through the
// same hooks the page's messages come from.
//
// Pane ids from the page are herdr-core addresses, and are only ever used after
// {@link EnvTerminals.has} found them among the environment's own records: the socket has no
// auth, so nothing a page sends reaches it unchecked.

import {
  applyHcEvent,
  type HcAttachParams,
  type HcConnection,
  HcError,
  type HcEvent,
  type HcMachine,
  type HcStream,
  type HcStreamHandlers,
  type HcSubscription,
  type HcTerminal,
} from '@devc-tools/core/hc.ts';
import {
  type MachineTarget,
  type MachineTrigger,
  projectMachine,
} from '../hc_machines.ts';
import type { Environment, RunningSession } from './environment.ts';
import { AGENT_COMMANDS, type AgentId } from './agents.ts';

/** The browser-visible state of one environment (C12). */
export type ContainerState =
  | 'connecting'
  | 'connected'
  | 'no-hc'
  | 'incompatible'
  | 'unreachable'
  | 'error';

/** One terminal as devc web's server and page see it (C7). */
export type DevcPane = {
  /** The herdr-core address, as the environment's core sees it. */
  pane_id: string;
  /** The start folder. */
  cwd: string;
  /** The foreground program's folder, else `cwd`. */
  foreground_cwd: string;
  /** The user's title (`devc.title`, from **Rename…**), or ''. */
  label: string;
  /** devc's name for it at start (`devc.start_title`), or ''. */
  start_title: string;
  terminal_title: string;
  terminal_title_stripped: string;
  /** An `agents.ts` id, or ''. */
  agent: string;
  /** The program's own status word (OSC 7501), or ''. */
  agent_status: string;
  state: 'live' | 'finished';
  exit_code: number | null;
  /**
   * The other machine (`sandboxHosts`) it is a shell on, beside the sandbox there rather than in
   * it. Its folders are unknown (`cwd` and `foreground_cwd` are '').
   */
  ssh_host?: string;
};

/** An environment's live panes, as the `snapshot` message carries them (finished ones left out). */
export type DevcSnapshot = { panes: DevcPane[] };

/** A snapshot's panes; none for `null`. */
export function snapshotPanes(snapshot: DevcSnapshot | null): DevcPane[] {
  return snapshot?.panes ?? [];
}

/** The `pane_id` of every pane in a snapshot. */
export function snapshotPaneIds(snapshot: DevcSnapshot | null): string[] {
  return snapshotPanes(snapshot).map((p) => p.pane_id);
}

/** herdr-core `status.app` → agent id: the programs that report their status. */
export const STATUS_APPS: Readonly<Record<string, AgentId>> = {
  'claude-code': 'claude',
  pi: 'pi',
};

/** devc's labels on the terminals it starts. */
export const LABEL_ENV = 'devc.env';
export const LABEL_REPO = 'devc.repo';
/** On a terminal that is a shell on a sandbox's host: the host's name ({@link sshHostOf}). */
export const LABEL_SSH_HOST = 'devc.ssh_host';
/** The title the user gave it (**Rename…**): shown over the terminal's own title. */
export const LABEL_TITLE = 'devc.title';
/**
 * The name devc gave it at start (a task, a resumed session, a file, the orchestrator): shown
 * only until the program sets a title of its own, so an agent's live title wins.
 */
export const LABEL_START_TITLE = 'devc.start_title';

/** A title without the spinner or status glyphs an agent puts in front of it. */
export function stripTitle(title: string): string {
  return title.replace(
    /^(?:[⠀-⣿✠-❏●-◗•·*]\s*)+/u,
    '',
  ).trim();
}

/** The agent running in `t`: its status app, else its foreground program when that is an agent. */
export function paneAgent(t: HcTerminal): string {
  const app = t.status?.app;
  if (typeof app === 'string' && Object.hasOwn(STATUS_APPS, app)) {
    return STATUS_APPS[app];
  }
  const name = t.foreground?.name;
  if (typeof name !== 'string') return '';
  for (const [id, command] of Object.entries(AGENT_COMMANDS)) {
    if (command === name) return id;
  }
  return '';
}

/**
 * The host `t` is a shell on ({@link LABEL_SSH_HOST}), or null. Only for the core's own terminals:
 * an agent can label those on its sandbox's machine.
 */
export function sshHostOf(t: HcTerminal): string | null {
  return inPlace(t.address, null) ? t.labels?.[LABEL_SSH_HOST] || null : null;
}

/** `t` in devc's pane shape. */
export function devcPane(t: HcTerminal): DevcPane {
  const title = typeof t.title === 'string' ? t.title : '';
  const sshHost = sshHostOf(t);
  return {
    pane_id: t.address,
    // Of an ssh here, its folders are this machine's: they say nothing of the shell's there.
    cwd: sshHost !== null ? '' : t.cwd ?? '',
    foreground_cwd: sshHost !== null ? '' : t.foreground?.cwd || t.cwd || '',
    label: t.labels?.[LABEL_TITLE] ?? '',
    start_title: t.labels?.[LABEL_START_TITLE] ?? '',
    terminal_title: title,
    terminal_title_stripped: stripTitle(title),
    agent: t.state === 'live' ? paneAgent(t) : '',
    agent_status: typeof t.status?.state === 'string' ? t.status.state : '',
    state: t.state === 'finished' ? 'finished' : 'live',
    exit_code: typeof t.exit_code === 'number' ? t.exit_code : null,
    ...(sshHost !== null ? { ssh_host: sshHost } : {}),
  };
}

/** Whether `address` is one of the environment's: on `machine`, or (null) the core's own. */
export function inPlace(address: string, machine: string | null): boolean {
  return machine === null
    ? !address.includes('/')
    : address.startsWith(`${machine}/`);
}

/** A path compared as a folder: without its trailing `/` (but `/` stays `/`). */
function folderKey(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, '') || '/' : path;
}

/**
 * The live shell at `dir` among `terminals`, or null: a terminal whose foreground is its own
 * program (a shell, nothing running in it) and whose foreground folder is `dir`. Several: the
 * oldest.
 */
export function shellAtFolder(
  terminals: readonly HcTerminal[],
  dir: string,
): string | null {
  const want = folderKey(dir);
  const base = (p: string | undefined) => (p ?? '').split('/').pop() ?? '';
  const found = terminals.filter((t) =>
    t.state === 'live' && t.foreground !== null &&
    t.foreground !== undefined &&
    t.foreground.pid === t.pid &&
    base(t.argv?.[0]) === t.foreground.name &&
    folderKey(t.foreground.cwd) === want && paneAgent(t) === ''
  ).sort((a, b) => (a.created_ms ?? 0) - (b.created_ms ?? 0));
  return found[0]?.address ?? null;
}

/** What an {@link EnvTerminals} tells the server. */
export interface SessionHooks {
  onState(): void;
  onSnapshot(snapshot: DevcSnapshot): void;
  onPaneUpdated(pane: DevcPane): void;
  onAgentStatus(paneId: string, agent: string, agentStatus: string): void;
  /** A terminal finished or was removed. */
  onPaneClosed(paneId: string, reason: string): void;
  /** The core connection is gone: drop every stream of this environment. */
  onTeardown(reason: string): void;
}

/** How the hub reaches herdr-core; tests replace it. */
export interface HcHubDeps {
  /** `herdr-core`'s path on this machine, or '' when it has none. */
  hcPath(): Promise<string>;
  /** Core `session`'s socket. */
  socketPath(session: string): Promise<string>;
  connect(socketPath: string): Promise<HcConnection>;
  subscribe(
    socketPath: string,
    on: {
      snapshot(seq: number, terminals: HcTerminal[]): void;
      event(ev: HcEvent): void;
    },
  ): Promise<HcSubscription>;
  /** Starts a stopped core (the default one only). */
  start(session: string): Promise<void>;
  /** The default core session: where containers' machines are. */
  defaultSession: string;
  /**
   * Whether pages may have shells on the sandboxes' hosts: not one agents can write (`--live`),
   * which then neither starts nor sees them.
   */
  sshTerminals?: boolean;
  /** Whether this server adds and updates machines (D1: the leader). */
  leading(): boolean;
  /** C4 for machine `target` given the core's `machines`: an error message, or null. */
  ensureMachine(
    target: MachineTarget,
    machines: readonly HcMachine[],
    trigger: MachineTrigger,
  ): Promise<string | null>;
  /** How often machines are listed. */
  pollMs?: number;
  /** How long a machine may be other than connected before it shows `unreachable`. */
  unreachableMs?: number;
  /** How long to wait before reconnecting a lost core. */
  reconnectMs?: number;
}

const POLL_MS = 5000;
const UNREACHABLE_MS = 30_000;
const RECONNECT_MS = 2000;
const SNAPSHOT_COALESCE_MS = 30;

/** A failure as an environment state. */
function problemOf(e: unknown): { state: ContainerState; error: string } {
  const message = e instanceof HcError && e.hint
    ? `${e.message}. ${e.hint}`
    : e instanceof Error
    ? e.message
    : String(e);
  if (e instanceof HcError) {
    if (e.kind === 'incompatible') {
      return { state: 'incompatible', error: message };
    }
    if (e.kind === 'no_hc') return { state: 'no-hc', error: message };
    if (e.kind === 'unavailable') {
      return { state: 'unreachable', error: message };
    }
  }
  return { state: 'error', error: message };
}

/** One core session: its connection, its subscription, its terminals and machines. */
export class CoreLink {
  conn: HcConnection | null = null;
  terminals = new Map<string, HcTerminal>();
  machines: HcMachine[] = [];
  problem: { state: ContainerState; error: string } | null = null;
  readonly members = new Set<EnvTerminals>();
  #sub: HcSubscription | null = null;
  #connecting: Promise<void> | null = null;
  #poll: ReturnType<typeof setInterval> | undefined;
  #reconnect: ReturnType<typeof setTimeout> | undefined;
  #closed = false;
  /** Bumped per connection: a superseded one's late snapshot or events are dropped. */
  #gen = 0;

  constructor(readonly session: string, private hub: HcHub) {}

  /** Connects when not connected; resolves once connected or {@link problem} says why not. */
  ensure(): Promise<void> {
    if (this.conn !== null) return Promise.resolve();
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = null;
    });
    return this.#connecting;
  }

  async #connect(): Promise<void> {
    const deps = this.hub.deps;
    let conn: HcConnection | null = null;
    try {
      const socket = await deps.socketPath(this.session);
      try {
        conn = await deps.connect(socket);
      } catch (e) {
        if (!(e instanceof HcError && e.kind === 'no_core')) throw e;
        if ((await deps.hcPath()) === '') {
          throw new HcError(
            'no_hc',
            'herdr-core is not installed on this machine',
            'Install it: curl -fsSL https://releases.herdr.dev/core/install.sh | sh',
          );
        }
        if (this.session !== deps.defaultSession) throw e;
        await deps.start(this.session);
        conn = await this.#retryConnect(socket);
      }
      const live = conn;
      const gen = ++this.#gen;
      const sub = await deps.subscribe(socket, {
        snapshot: (_seq, terminals) => {
          if (this.#gen !== gen) return;
          this.terminals = new Map(terminals.map((t) => [t.address, t]));
          if (this.conn === live) {
            for (const m of this.members) m.linkSnapshot();
          }
        },
        event: (ev) => {
          if (this.#gen !== gen) return;
          this.#event(ev);
        },
      });
      if (this.#closed) {
        sub.close();
        live.close();
        return;
      }
      this.conn = live;
      this.#sub = sub;
      this.problem = null;
      if (this.members.size > 0) await this.#listMachines();
      for (const m of this.members) m.linkSnapshot();
      void live.ended.then((why) => this.#lost(live, why));
      void sub.ended.then((why) => {
        if (why !== null) this.#lost(live, why);
      });
      this.#startPoll();
    } catch (e) {
      conn?.close();
      this.problem = problemOf(e);
      for (const m of this.members) m.linkProblem();
      this.#scheduleReconnect();
    }
  }

  async #retryConnect(socket: string): Promise<HcConnection> {
    let last: unknown;
    for (let i = 0; i < 25; i++) {
      try {
        return await this.hub.deps.connect(socket);
      } catch (e) {
        last = e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    throw last;
  }

  #event(ev: HcEvent): void {
    const address = ev.terminal;
    if (typeof address !== 'string') return;
    const before = this.terminals.get(address);
    const after = applyHcEvent(this.terminals, ev);
    if (after === undefined) return;
    for (const m of this.members) {
      if (m.owns(address, after ?? before)) {
        m.linkChanged(address, before, after);
      }
    }
  }

  #lost(conn: HcConnection, why: HcError | null): void {
    if (this.conn !== conn) return;
    this.conn = null;
    this.#gen++;
    this.#sub?.close();
    this.#sub = null;
    clearInterval(this.#poll);
    this.#poll = undefined;
    this.terminals = new Map();
    if (this.#closed) return;
    this.problem = {
      state: 'connecting',
      error: why?.message ?? 'herdr-core connection closed',
    };
    for (const m of this.members) m.linkProblem();
    this.#scheduleReconnect();
  }

  #scheduleReconnect(): void {
    if (this.#closed || this.members.size === 0) return;
    if (this.#reconnect !== undefined) return;
    this.#reconnect = setTimeout(() => {
      this.#reconnect = undefined;
      void this.ensure();
    }, this.hub.deps.reconnectMs ?? RECONNECT_MS);
  }

  #startPoll(): void {
    if (this.#poll !== undefined) return;
    this.#poll = setInterval(
      () => void this.#listMachines(),
      this.hub.deps.pollMs ?? POLL_MS,
    );
  }

  /** `machine.list` again; members with a machine hear the result. */
  async #listMachines(): Promise<void> {
    const conn = this.conn;
    if (conn === null) return;
    if (![...this.members].some((m) => m.env.hc.machine !== null)) return;
    try {
      const r = await conn.call<{ machines?: HcMachine[] }>('machine.list', {});
      this.machines = Array.isArray(r?.machines) ? r.machines : [];
    } catch {
      return;
    }
    for (const m of this.members) m.linkMachines();
  }

  /** Lists machines now (a retry, or after C4 changed one). */
  relist(): Promise<void> {
    return this.#listMachines();
  }

  /** The machine's terminals again, by `terminal.list`: a reconnected machine sends no events. */
  async resync(machine: string): Promise<void> {
    const conn = this.conn;
    if (conn === null) return;
    let listed: HcTerminal[];
    try {
      const r = await conn.call<{ terminals?: HcTerminal[] }>(
        'terminal.list',
        { all: true },
      );
      listed = Array.isArray(r?.terminals) ? r.terminals : [];
    } catch {
      return;
    }
    if (this.conn !== conn) return;
    for (const address of [...this.terminals.keys()]) {
      if (inPlace(address, machine)) this.terminals.delete(address);
    }
    for (const t of listed) {
      if (inPlace(t.address, machine)) this.terminals.set(t.address, t);
    }
    for (const m of this.members) {
      if (m.env.hc.machine === machine) m.linkSnapshot();
    }
  }

  leave(m: EnvTerminals): void {
    this.members.delete(m);
    if (this.members.size > 0) return;
    this.close();
  }

  close(): void {
    this.#closed = true;
    this.#gen++;
    clearInterval(this.#poll);
    clearTimeout(this.#reconnect);
    this.#sub?.close();
    this.conn?.close();
    this.#sub = null;
    this.conn = null;
    this.hub.forget(this);
  }
}

/** Every core session devc web uses. */
export class HcHub {
  readonly #links = new Map<string, CoreLink>();
  constructor(readonly deps: HcHubDeps) {}

  link(session: string): CoreLink {
    let link = this.#links.get(session);
    if (!link) {
      link = new CoreLink(session, this);
      this.#links.set(session, link);
    }
    return link;
  }

  forget(link: CoreLink): void {
    if (this.#links.get(link.session) === link) {
      this.#links.delete(link.session);
    }
  }

  /** Machines again on every core (the leader changed hands, say). */
  relistAll(): void {
    for (const link of this.#links.values()) void link.relist();
  }

  closeAll(): void {
    for (const link of [...this.#links.values()]) link.close();
  }
}

/** What starting a terminal takes (C9). */
export interface StartTerminal {
  cwd: string;
  /** A shell line run as the program (`exec …`); none: the machine's shell. */
  line?: string;
  /** devc's name for it (`devc.start_title`), shown until the program sets a title. */
  title?: string;
  /** The repo folder (host path) it belongs to. */
  repo?: string;
  size?: { cols: number; rows: number };
}

/**
 * One environment's terminals: its state (C12), its panes, and the calls the server makes on
 * them. Every call taking a `paneId` refuses one that is not the environment's own.
 */
export class EnvTerminals {
  state: ContainerState = 'connecting';
  error: string | undefined;
  snapshot: DevcSnapshot | null = null;
  readonly #link: CoreLink;
  #panes = new Map<string, DevcPane>();
  #disposed = false;
  #machineState: string | null = null;
  #notConnectedSince: number | null = null;
  #c4: Promise<void> | null = null;
  #c4Error: string | null = null;
  #snapshotTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly env: Environment,
    private hub: HcHub,
    private hooks: SessionHooks,
  ) {
    this.#link = hub.link(env.hc.session);
  }

  /** The environment's id and project folder. */
  get record(): { id: string; localFolder: string } {
    return this.env;
  }

  #setState(state: ContainerState, error?: string): void {
    if (this.#disposed) return;
    const changed = state !== this.state || error !== this.error;
    const wasConnected = this.state === 'connected';
    this.state = state;
    this.error = error;
    if (state !== 'connected') {
      this.snapshot = null;
      this.#panes = new Map();
      if (wasConnected) this.hooks.onTeardown(error ?? state);
    }
    if (changed) this.hooks.onState();
    if (state === 'connected' && !wasConnected) this.#publish();
  }

  /** Joins the core and, on a machine, looks at it (C4). Safe to call again. */
  async run(trigger: MachineTrigger = 'discovered'): Promise<void> {
    if (this.#disposed) return;
    this.#link.members.add(this);
    await this.#link.ensure();
    if (this.#disposed) return;
    if (this.#link.problem !== null) {
      this.linkProblem();
      return;
    }
    if (this.env.hc.machine !== null) {
      await this.#link.relist();
      await this.#runC4(trigger);
    }
    this.#evaluate();
  }

  /** `retry`: the machine listed again, C4 again (leader), and the core reconnected. */
  retry(): Promise<void> {
    this.#c4Error = null;
    this.#notConnectedSince = null;
    if (this.state !== 'connected') this.#setState('connecting');
    return this.run('discovered');
  }

  dispose(): void {
    this.#disposed = true;
    clearTimeout(this.#snapshotTimer);
    this.#link.leave(this);
  }

  async #runC4(trigger: MachineTrigger): Promise<void> {
    const { machine, via } = this.env.hc;
    if (!this.hub.deps.leading() || machine === null) return;
    // A local sandbox's machine (`devc-sbx-<name>`) is devc-sbx's: its `up` adds and updates it.
    if (this.env.kind === 'sandbox' && via === undefined) return;
    const target = via === undefined
      ? projectMachine(this.env.localFolder)
      : { name: machine, tail: via };
    // One in flight: a listing's is enough for another listing, but a listing never adds a
    // missing machine, so a discovery or start waits for it and then runs its own.
    while (this.#c4 !== null) {
      await this.#c4;
      if (trigger === 'listing' || this.#disposed) return;
    }
    this.#c4 = (async () => {
      const err = await this.hub.deps.ensureMachine(
        target,
        this.#link.machines,
        trigger,
      );
      this.#c4Error = err;
      if (err === null) await this.#link.relist();
    })().finally(() => {
      this.#c4 = null;
    });
    await this.#c4;
  }

  /** The state from the link and the machine. */
  #evaluate(): void {
    if (this.#disposed) return;
    const link = this.#link;
    if (link.problem !== null) {
      this.#setState(link.problem.state, link.problem.error);
      return;
    }
    if (link.conn === null) {
      this.#setState('connecting');
      return;
    }
    const machine = this.env.hc.machine;
    if (machine === null) {
      this.#setState('connected');
      return;
    }
    if (this.#c4Error !== null) {
      this.#setState('error', this.#c4Error);
      return;
    }
    const m = link.machines.find((x) => x.name === machine);
    const state = m?.state ?? null;
    const was = this.#machineState;
    this.#machineState = state;
    if (state === 'connected') {
      this.#notConnectedSince = null;
      if (was !== null && was !== 'connected') void link.resync(machine);
      this.#setState('connected');
      return;
    }
    this.#notConnectedSince ??= Date.now();
    const why = typeof m?.why === 'string' && m.why !== '' ? m.why : undefined;
    if (state === 'unreachable') {
      this.#setState('unreachable', why ?? `${machine} is unreachable`);
    } else if (state === 'needs_login' || state === 'blocked') {
      this.#setState('error', why ?? `${machine}: ${state}`);
    } else if (
      Date.now() - this.#notConnectedSince >=
        (this.hub.deps.unreachableMs ?? UNREACHABLE_MS)
    ) {
      this.#setState(
        'unreachable',
        why ??
          (m === undefined
            ? `herdr-core has no machine ${machine} yet`
            : `${machine} is still ${state ?? 'connecting'}`),
      );
    } else {
      this.#setState(
        'connecting',
        m === undefined ? `adding herdr-core machine ${machine}` : why,
      );
    }
  }

  // --- from the link ---------------------------------------------------------------------

  linkProblem(): void {
    this.#evaluate();
  }

  linkMachines(): void {
    const machine = this.env.hc.machine;
    if (machine === null) return;
    // The leader looks at every listing: a machine that needs an update or was replaced.
    const action = this.hub.deps.leading() && this.#c4 === null;
    if (action) {
      void this.#runC4('listing').then(() => this.#evaluate());
    }
    this.#evaluate();
  }

  linkSnapshot(): void {
    if (this.state !== 'connected') {
      this.#evaluate();
      return;
    }
    this.#publish();
  }

  linkChanged(
    address: string,
    before: HcTerminal | undefined,
    after: HcTerminal | null,
  ): void {
    if (this.state !== 'connected') return;
    if (after === null) {
      this.#panes.delete(address);
      this.hooks.onPaneClosed(address, 'removed');
      this.#scheduleSnapshot();
      return;
    }
    const old = this.#panes.get(address);
    if (after.state !== 'live') {
      // Finished: no longer listed (as `hc ls`), like a removal. A finished terminal can't be
      // attached, so a card or tile kept for it could never open; its record stays in the core.
      if (old === undefined) return;
      this.#panes.delete(address);
      if (old.agent !== '' || old.agent_status !== '') {
        this.hooks.onAgentStatus(address, '', '');
      }
      const reason = typeof after.reason === 'string' && after.reason !== ''
        ? after.reason
        : 'finished';
      this.hooks.onPaneClosed(address, reason);
      this.#scheduleSnapshot();
      return;
    }
    const pane = devcPane(after);
    this.#panes.set(address, pane);
    if (before === undefined || old === undefined) {
      this.#scheduleSnapshot();
      return;
    }
    this.#patchSnapshot(pane);
    if (
      pane.agent !== old.agent || pane.agent_status !== old.agent_status
    ) {
      this.hooks.onAgentStatus(address, pane.agent, pane.agent_status);
    }
    this.hooks.onPaneUpdated(pane);
  }

  #patchSnapshot(pane: DevcPane): void {
    const panes = this.snapshot?.panes;
    if (!panes) return;
    const i = panes.findIndex((p) => p.pane_id === pane.pane_id);
    if (i !== -1) panes[i] = pane;
  }

  #scheduleSnapshot(): void {
    if (this.#snapshotTimer !== undefined) return;
    this.#snapshotTimer = setTimeout(() => {
      this.#snapshotTimer = undefined;
      if (this.state === 'connected') this.#publish();
    }, SNAPSHOT_COALESCE_MS);
  }

  /** The environment's records as a snapshot, told to the server. */
  #publish(): void {
    if (this.#disposed) return;
    const records = [...this.#link.terminals.values()]
      .filter((t) => t.state === 'live' && this.owns(t.address, t))
      .sort((a, b) => (a.created_ms ?? 0) - (b.created_ms ?? 0));
    const old = this.#panes;
    this.#panes = new Map(records.map((t) => [t.address, devcPane(t)]));
    const snapshot = { panes: [...this.#panes.values()] };
    this.snapshot = snapshot;
    this.hooks.onSnapshot(snapshot);
    for (const [id, pane] of this.#panes) {
      const was = old.get(id);
      if (
        was !== undefined &&
        (was.agent !== pane.agent || was.agent_status !== pane.agent_status)
      ) this.hooks.onAgentStatus(id, pane.agent, pane.agent_status);
    }
  }

  // --- for the server ----------------------------------------------------------------------

  /**
   * Whether terminal `t` at `address` is this environment's: in its place, or a shell devc web
   * started for it on its host ({@link startOnHost}), which is the core's own.
   */
  owns(address: string, t: HcTerminal | undefined): boolean {
    if (inPlace(address, this.env.hc.machine)) return true;
    return this.hub.deps.sshTerminals === true && t !== undefined &&
      this.env.sandboxHost !== undefined &&
      sshHostOf(t) === this.env.sandboxHost &&
      t.labels?.[LABEL_ENV] === this.env.id;
  }

  /** Whether `paneId` is one of this environment's terminals. */
  has(paneId: unknown): paneId is string {
    if (typeof paneId !== 'string') return false;
    const t = this.#link.terminals.get(paneId);
    return t !== undefined && this.owns(paneId, t);
  }

  /** The record of one of this environment's terminals. */
  terminal(paneId: string): HcTerminal | undefined {
    return this.has(paneId) ? this.#link.terminals.get(paneId) : undefined;
  }

  /** The environment's pane `paneId`, if it has one. */
  pane(paneId: string): DevcPane | undefined {
    return this.#panes.get(paneId);
  }

  /** The live shell already at folder `dir` (C9's reuse), or null. */
  shellAt(dir: string): string | null {
    const machine = this.env.hc.machine;
    return shellAtFolder(
      [...this.#link.terminals.values()].filter((t) =>
        inPlace(t.address, machine)
      ),
      dir,
    );
  }

  /** Where a live agent process runs, as this environment's address; null when elsewhere. */
  addressOf(r: RunningSession): string | null {
    const machine = this.env.hc.machine;
    if (machine !== null) return `${machine}/${r.terminal}`;
    return r.hcSession === this.env.hc.session ? r.terminal : null;
  }

  #conn(): HcConnection {
    const conn = this.#link.conn;
    if (conn === null || this.state !== 'connected') {
      throw new HcError(
        'unavailable',
        this.error ?? `herdr-core is not connected (${this.state})`,
      );
    }
    return conn;
  }

  #check(paneId: string): void {
    if (!this.has(paneId)) {
      throw new HcError('not_found', 'that terminal is gone');
    }
  }

  /** A new terminal (C9); its address. */
  async start(opts: StartTerminal): Promise<string> {
    const labels: Record<string, string> = { [LABEL_ENV]: this.env.id };
    if (opts.repo !== undefined) labels[LABEL_REPO] = opts.repo;
    if (opts.title !== undefined && opts.title !== '') {
      labels[LABEL_START_TITLE] = opts.title;
    }
    const params: Record<string, unknown> = {
      cwd: opts.cwd,
      labels,
      no_parent: true,
    };
    if (this.env.hc.machine !== null) params.on = this.env.hc.machine;
    if (opts.line !== undefined) params.line = opts.line;
    if (opts.size !== undefined) params.size = opts.size;
    return await this.#run(params);
  }

  /**
   * A new terminal of the core's own running `argv` (`sshTerminalArgv`), a shell on the other
   * machine this sandbox is on, listed with the sandbox's; its address. `cwd` is a folder here.
   */
  async startOnHost(argv: string[], cwd: string): Promise<string> {
    const host = this.env.sandboxHost;
    if (this.hub.deps.sshTerminals !== true || host === undefined) {
      throw new HcError('refused', 'no terminals on its host here');
    }
    return await this.#run({
      argv,
      cwd,
      labels: {
        [LABEL_ENV]: this.env.id,
        [LABEL_SSH_HOST]: host,
        [LABEL_START_TITLE]: host,
      },
      no_parent: true,
    });
  }

  /** `terminal.run`; the new terminal's address. */
  async #run(params: Record<string, unknown>): Promise<string> {
    const rec = await this.#conn().call<HcTerminal>('terminal.run', params);
    if (typeof rec?.address !== 'string') {
      throw new HcError('bad_reply', 'terminal.run returned no address');
    }
    // Known now, before its `created` event: the page opens it as soon as this answers.
    if (!this.#link.terminals.has(rec.address)) {
      this.#link.terminals.set(rec.address, rec);
      this.#panes.set(rec.address, devcPane(rec));
      this.#scheduleSnapshot();
    }
    return rec.address;
  }

  /** Types `text` into the terminal (`terminal.send`). */
  async send(paneId: string, text: string): Promise<void> {
    this.#check(paneId);
    await this.#conn().call('terminal.send', { terminal: paneId, text });
  }

  /** Sets devc's title (`devc.title`); '' removes it. */
  async rename(paneId: string, title: string): Promise<DevcPane | null> {
    this.#check(paneId);
    const rec = await this.#conn().call<HcTerminal>('terminal.label', {
      terminal: paneId,
      labels: { [LABEL_TITLE]: title },
    });
    if (typeof rec?.address !== 'string') return null;
    this.#link.terminals.set(rec.address, rec);
    const pane = devcPane(rec);
    this.#panes.set(rec.address, pane);
    this.#patchSnapshot(pane);
    this.hooks.onPaneUpdated(pane);
    return pane;
  }

  /**
   * `terminal.kill`, then `terminal.rm`. Always kills, whatever the cached record says: the core
   * answers a kill of a finished terminal with success and a kill of a live one only once it has
   * finished, so `rm` never meets a running one. A failed kill is the error, not `rm`'s
   * "still running" after it.
   */
  async close(paneId: string): Promise<void> {
    this.#check(paneId);
    const conn = this.#conn();
    await conn.call('terminal.kill', { terminal: paneId });
    await conn.call('terminal.rm', { terminal: paneId });
  }

  /** An attach stream on the terminal. */
  attach(
    paneId: string,
    params: Omit<HcAttachParams, 'terminal'>,
    on: HcStreamHandlers,
  ): Promise<HcStream> {
    this.#check(paneId);
    return this.#conn().attach({ ...params, terminal: paneId }, on);
  }

  /** Whether `command` is on the PATH of a login shell there. */
  async installed(command: string): Promise<boolean> {
    const out = await this.env.run({
      cmd: this.env.loginShell('command -v "$1" >/dev/null', '_', command),
    }).catch(() => null);
    return out !== null && out.code === 0;
  }
}

/** An error's code for the page: herdr-core's kind, else `fallback`. */
export function hcErrorCode(e: unknown, fallback = 'hc_error'): string {
  return e instanceof HcError ? e.kind : fallback;
}

/** A folder without its trailing `/`s (`/` stays `/`). */
function trimSlash(folder: string): string {
  return folder.replace(/\/+$/, '') || '/';
}

/**
 * The repo a terminal at `cwd` belongs to (its `devc.repo` label): the repo with the deepest
 * `containerFolder` holding `cwd`, else the primary repo (`folder === localFolder`), else null
 * (the primary isn't mounted, or the repos aren't read yet). Repos with no `containerFolder`
 * never count.
 */
export function repoAt<
  R extends { folder: string; containerFolder: string | null },
>(
  cwd: string | undefined,
  repos: readonly R[],
  localFolder: string,
): R | null {
  const mounted = repos.filter((r) => r.containerFolder !== null);
  if (cwd !== undefined) {
    let best: R | null = null;
    let bestLen = -1;
    for (const r of mounted) {
      const dir = trimSlash(r.containerFolder as string);
      const inside = cwd === dir ||
        cwd.startsWith(dir === '/' ? '/' : `${dir}/`);
      if (inside && dir.length > bestLen) {
        best = r;
        bestLen = dir.length;
      }
    }
    if (best !== null) return best;
  }
  return mounted.find((r) => r.folder === localFolder) ?? null;
}
