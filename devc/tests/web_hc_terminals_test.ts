import { assert, assertEquals, assertRejects } from 'jsr:@std/assert';
import {
  type HcConnection,
  HcError,
  type HcEvent,
  type HcMachine,
  type HcStream,
  type HcStreamHandlers,
  type HcTerminal,
} from '@devc-tools/core/hc.ts';
import {
  type DevcPane,
  devcPane,
  EnvTerminals,
  HcHub,
  type HcHubDeps,
  inPlace,
  paneAgent,
  repoAt,
  type SessionHooks,
  shellAtFolder,
  stripTitle,
} from '../web/hc_terminals.ts';
import type { MachineTarget } from '../hc_machines.ts';
import type { Environment } from '../web/environment.ts';
import { StreamManager } from '../web/streams.ts';

function term(address: string, extra: Partial<HcTerminal> = {}): HcTerminal {
  return {
    address,
    name: null,
    argv: ['/bin/bash'],
    cwd: '/w',
    state: 'live',
    labels: {},
    title: '',
    foreground: { pid: 10, name: 'bash', argv: ['/bin/bash'], cwd: '/w' },
    status: null,
    status_ms: null,
    turn: 0,
    exit_code: null,
    reason: null,
    cols: 80,
    rows: 24,
    created_ms: 1,
    pid: 10,
    ...extra,
  };
}

Deno.test('paneAgent: the status app first, else a known foreground program', () => {
  assertEquals(
    paneAgent(term('t1', { status: { app: 'claude-code', state: 'idle' } })),
    'claude',
  );
  assertEquals(
    paneAgent(term('t1', { status: { app: 'pi', state: 'working' } })),
    'pi',
  );
  assertEquals(
    paneAgent(term('t1', {
      foreground: { pid: 3, name: 'copilot', argv: ['copilot'], cwd: '/w' },
    })),
    'copilot',
  );
  assertEquals(paneAgent(term('t1')), '');
  assertEquals(
    paneAgent(term('t1', { status: { app: 'other', state: 'idle' } })),
    '',
  );
});

Deno.test('devcPane: the C7 shape', () => {
  const pane = devcPane(term('m/t3', {
    labels: { 'devc.title': 'Fix it', 'devc.start_title': 'Task' },
    title: '✳ Claude Code',
    status: { app: 'claude-code', state: 'working' },
    foreground: { pid: 11, name: 'claude', argv: ['claude'], cwd: '/w/sub' },
  }));
  assertEquals(pane, {
    pane_id: 'm/t3',
    cwd: '/w',
    foreground_cwd: '/w/sub',
    label: 'Fix it',
    start_title: 'Task',
    terminal_title: '✳ Claude Code',
    terminal_title_stripped: 'Claude Code',
    agent: 'claude',
    agent_status: 'working',
    state: 'live',
    exit_code: null,
  });
  const done = devcPane(term('t4', {
    state: 'finished',
    exit_code: 2,
    foreground: null,
  }));
  assertEquals([done.state, done.exit_code, done.foreground_cwd, done.agent], [
    'finished',
    2,
    '/w',
    '',
  ]);
  assertEquals(stripTitle('⠋ π - tmp'), 'π - tmp');
  assertEquals(stripTitle('~/src'), '~/src');
});

Deno.test('inPlace: a machine by prefix, the core itself by no prefix', () => {
  assert(inPlace('devc-a-1/t1', 'devc-a-1'));
  assert(!inPlace('devc-a-12/t1', 'devc-a-1'));
  assert(!inPlace('t1', 'devc-a-1'));
  assert(inPlace('t1', null));
  assert(!inPlace('m/t1', null));
});

Deno.test('shellAtFolder: an idle shell at the folder, the oldest first', () => {
  const busy = term('t1', {
    foreground: { pid: 20, name: 'vim', argv: ['vim'], cwd: '/w' },
  });
  const other = term('t2', {
    foreground: { pid: 10, name: 'bash', argv: ['/bin/bash'], cwd: '/x' },
  });
  const newer = term('t3', { created_ms: 5 });
  const older = term('t4', { created_ms: 2 });
  const finished = term('t5', { state: 'finished', created_ms: 0 });
  assertEquals(
    shellAtFolder([busy, other, newer, older, finished], '/w/'),
    't4',
  );
  assertEquals(shellAtFolder([busy, other], '/w'), null);
});

Deno.test('repoAt: the deepest repo holding the folder, else the primary', () => {
  const repos = [
    { folder: '/h/app', containerFolder: '/workspaces/app' },
    { folder: '/h/lib', containerFolder: '/workspaces/app/lib' },
    { folder: '/h/gone', containerFolder: null },
  ];
  assertEquals(
    repoAt('/workspaces/app/lib/x', repos, '/h/app')?.folder,
    '/h/lib',
  );
  assertEquals(repoAt('/workspaces/app', repos, '/h/app')?.folder, '/h/app');
  assertEquals(repoAt('/tmp', repos, '/h/app')?.folder, '/h/app');
  assertEquals(repoAt('/tmp', repos, '/h/none'), null);
});

// ---------------------------------------------------------------------------------------------
// EnvTerminals over a fake core
// ---------------------------------------------------------------------------------------------

interface FakeCore {
  terminals: HcTerminal[];
  machines: HcMachine[];
  calls: { method: string; params: Record<string, unknown> }[];
  emit(ev: Omit<HcEvent, 'seq'>): void;
  attached: { params: Record<string, unknown>; on: HcStreamHandlers }[];
  answer: (method: string, params: Record<string, unknown>) => unknown;
}

function fakeCore(): { core: FakeCore; deps: HcHubDeps & { added: string[] } } {
  let onEvent: ((ev: HcEvent) => void) | null = null;
  let seq = 0;
  const core: FakeCore = {
    terminals: [],
    machines: [],
    calls: [],
    attached: [],
    emit: (ev) => onEvent?.({ ...ev, seq: ++seq }),
    answer: () => ({}),
  };
  const added: string[] = [];
  const conn: HcConnection = {
    version: '0.1.23',
    features: [],
    call: <T>(method: string, params: Record<string, unknown>) => {
      core.calls.push({ method, params });
      if (method === 'machine.list') {
        return Promise.resolve({ machines: core.machines } as T);
      }
      if (method === 'terminal.list') {
        return Promise.resolve({ terminals: core.terminals } as T);
      }
      return Promise.resolve(core.answer(method, params) as T);
    },
    attach: (params, on) => {
      core.attached.push({ params: { ...params }, on });
      const stream: HcStream = {
        input: () => {},
        automaticInput: () => {},
        resize: () => {},
        focus: () => {},
        close: () => {},
      };
      return Promise.resolve(stream);
    },
    close: () => {},
    ended: new Promise(() => {}),
  };
  const deps = {
    added,
    hcPath: () => Promise.resolve('/hc'),
    socketPath: (s: string) => Promise.resolve(`/sock/${s}`),
    connect: () => Promise.resolve(conn),
    subscribe: (
      _path: string,
      on: {
        snapshot(seq: number, t: HcTerminal[]): void;
        event(ev: HcEvent): void;
      },
    ) => {
      on.snapshot(0, core.terminals);
      onEvent = on.event;
      return Promise.resolve({ close: () => {}, ended: new Promise(() => {}) });
    },
    start: () => Promise.resolve(),
    defaultSession: 'default',
    leading: () => true,
    // As `machineAction`: a listing never adds a missing machine.
    ensureMachine: (
      target: MachineTarget,
      machines: readonly HcMachine[],
      trigger: string,
    ) => {
      if (
        trigger !== 'listing' && !machines.some((m) => m.name === 'devc-app-1')
      ) {
        added.push(target.tail);
        core.machines.push({
          name: 'devc-app-1',
          target: 'x',
          via: true,
          state: 'connected',
        });
      }
      return Promise.resolve(null);
    },
    pollMs: 1e9,
    reconnectMs: 1e9,
  } as HcHubDeps & { added: string[] };
  return { core, deps };
}

function fakeEnv(
  machine: string | null,
  session = machine === null ? 'devch-1' : 'default',
): Environment {
  return {
    id: 'env1',
    kind: machine === null ? 'host' : 'container',
    localFolder: '/src/app',
    hc: { session, machine },
  } as unknown as Environment;
}

function recorder() {
  const log: unknown[][] = [];
  const hooks: SessionHooks = {
    onState: () => log.push(['state']),
    onSnapshot: (s) => log.push(['snapshot', s.panes.map((p) => p.pane_id)]),
    onPaneUpdated: (p: DevcPane) => log.push(['updated', p.pane_id]),
    onAgentStatus: (id, agent, status) =>
      log.push(['status', id, agent, status]),
    onPaneClosed: (id, reason) => log.push(['closed', id, reason]),
    onTeardown: (reason) => log.push(['teardown', reason]),
  };
  return { log, hooks };
}

const tick = () => new Promise((r) => setTimeout(r, 50));

Deno.test('a host project: connected, its own terminals only, events translated', async () => {
  const { core, deps } = fakeCore();
  core.terminals = [
    term('t1'),
    term('m/t2'),
    term('t3', { state: 'finished', exit_code: 0 }),
  ];
  const hub = new HcHub(deps);
  const { log, hooks } = recorder();
  const env = new EnvTerminals(fakeEnv(null), hub, hooks);
  await env.run();
  assertEquals(env.state, 'connected');
  // A finished terminal (killed elsewhere, its record not removed) isn't listed, but can still
  // be closed.
  assertEquals(env.snapshot?.panes.map((p) => p.pane_id), ['t1']);
  assert(env.has('t1'));
  assert(env.has('t3'));
  assertEquals(env.pane('t3'), undefined);
  assert(!env.has('m/t2'));
  assert(!env.has('t9'));

  log.length = 0;
  core.emit({
    type: 'status',
    terminal: 't1',
    data: { status: { app: 'pi', state: 'working' } },
  });
  assertEquals(log, [['status', 't1', 'pi', 'working'], ['updated', 't1']]);

  // Finishing drops it from the panes like a removal; later events about it change nothing.
  log.length = 0;
  core.emit({
    type: 'finished',
    terminal: 't1',
    data: { exit_code: 0, reason: 'exited' },
  });
  assertEquals(log, [
    ['status', 't1', '', ''],
    ['closed', 't1', 'exited'],
  ]);
  assertEquals(env.pane('t1'), undefined);
  core.emit({ type: 'labels', terminal: 't1', data: { labels: {} } });
  await tick();
  assertEquals(log.slice(2), [['snapshot', []]]);

  log.length = 0;
  core.emit({
    type: 'created',
    terminal: 't5',
    data: term('t5', { created_ms: 9 }),
  });
  core.emit({ type: 'removed', terminal: 't1', data: {} });
  await tick();
  assertEquals(log, [['closed', 't1', 'removed'], ['snapshot', ['t5']]]);

  // A finished terminal that restarts is listed again.
  log.length = 0;
  core.emit({ type: 'restarted', terminal: 't3', data: term('t3') });
  await tick();
  assertEquals(log, [['snapshot', ['t3', 't5']]]);
  env.dispose();
});

Deno.test('a container: the leader adds its machine, terminals start on it', async () => {
  const { core, deps } = fakeCore();
  core.terminals = [term('devc-app-1/t1'), term('t9')];
  const hub = new HcHub(deps);
  const { hooks } = recorder();
  const env = new EnvTerminals(fakeEnv('devc-app-1'), hub, hooks);
  await env.run();
  assertEquals(deps.added, [" __hc-via '/src/app'"]);
  assertEquals(env.state, 'connected');
  assertEquals(env.snapshot?.panes.map((p) => p.pane_id), ['devc-app-1/t1']);

  core.answer = (method, params) =>
    method === 'terminal.run'
      ? term('devc-app-1/t2', {
        labels: params.labels as Record<string, string>,
      })
      : {};
  const id = await env.start({
    cwd: '/workspaces/app',
    line: 'exec claude',
    title: 'Task',
    repo: '/src/app',
  });
  assertEquals(id, 'devc-app-1/t2');
  const run = core.calls.find((c) => c.method === 'terminal.run')!;
  assertEquals(run.params, {
    cwd: '/workspaces/app',
    labels: {
      'devc.env': 'env1',
      'devc.repo': '/src/app',
      'devc.start_title': 'Task',
    },
    no_parent: true,
    on: 'devc-app-1',
    line: 'exec claude',
  });
  assert(env.has('devc-app-1/t2'));

  // Another environment's terminal is refused before any call is made.
  const before = core.calls.length;
  await assertRejects(() => env.send('t9', 'x'), HcError, 'gone');
  await assertRejects(() => env.close('other/t1'), HcError, 'gone');
  assertEquals(core.calls.length, before);

  await env.rename('devc-app-1/t1', 'Hi').catch(() => {});
  assertEquals(core.calls.at(-1), {
    method: 'terminal.label',
    params: { terminal: 'devc-app-1/t1', labels: { 'devc.title': 'Hi' } },
  });
  assertEquals(
    env.addressOf({ session: 's', hcSession: 'whatever', terminal: 't4' }),
    'devc-app-1/t4',
  );

  // Close always kills first, even when the cached record says finished, then removes.
  core.calls.length = 0;
  core.answer = () => ({});
  await env.close('devc-app-1/t1');
  assertEquals(core.calls.map((c) => c.method), [
    'terminal.kill',
    'terminal.rm',
  ]);

  // A failed kill is the error, and nothing is removed.
  core.calls.length = 0;
  core.answer = (method) => {
    if (method === 'terminal.kill') throw new HcError('refused', 'cannot kill');
    return {};
  };
  await assertRejects(() => env.close('devc-app-1/t1'), HcError, 'cannot kill');
  assertEquals(core.calls.map((c) => c.method), ['terminal.kill']);
  env.dispose();
});

Deno.test('a container whose machine is unreachable says why', async () => {
  const { core, deps } = fakeCore();
  core.machines = [{
    name: 'devc-app-1',
    target: 'x',
    via: true,
    state: 'unreachable',
    why: 'cannot reach it: down',
  }];
  const env = new EnvTerminals(
    fakeEnv('devc-app-1'),
    new HcHub(deps),
    recorder().hooks,
  );
  await env.run();
  assertEquals(env.state, 'unreachable');
  assertEquals(env.error, 'cannot reach it: down');
  env.dispose();
});

Deno.test('no herdr-core, or an incompatible one: no-hc and incompatible', async () => {
  const { deps } = fakeCore();
  const none = new HcHub({
    ...deps,
    hcPath: () => Promise.resolve(''),
    connect: () => Promise.reject(new HcError('no_core', 'nothing there')),
  });
  const a = new EnvTerminals(fakeEnv(null), none, recorder().hooks);
  await a.run();
  assertEquals(a.state, 'no-hc');
  a.dispose();

  const old = new HcHub({
    ...deps,
    connect: () =>
      Promise.reject(new HcError('incompatible', 'too old: 0.0.1')),
  });
  const b = new EnvTerminals(fakeEnv(null), old, recorder().hooks);
  await b.run();
  assertEquals(b.state, 'incompatible');
  assertEquals(b.error, 'too old: 0.0.1');
  b.dispose();
});

Deno.test('StreamManager: output as base64, closes reported, focus and input passed on', async () => {
  const { core, deps } = fakeCore();
  core.terminals = [term('t1')];
  const env = new EnvTerminals(
    fakeEnv(null),
    new HcHub(deps),
    recorder().hooks,
  );
  await env.run();
  const streams = new StreamManager();
  const sent: Record<string, unknown>[] = [];
  const sub = { send: (t: string) => sent.push(JSON.parse(t)) };
  await streams.open(sub, env, 't1', 100, 30);
  assertEquals(core.attached[0].params, {
    cols: 100,
    rows: 30,
    history: 1000,
    terminal: 't1',
  });
  core.attached[0].on.data(new TextEncoder().encode('hi'));
  assertEquals(sent.at(-1), {
    type: 'output',
    container: 'env1',
    pane_id: 't1',
    bytes: 'aGk=',
  });
  assert(streams.isOpen(sub, 'env1', 't1'));
  core.attached[0].on.closed({ reason: 'exited', exit_code: 3 });
  assertEquals(sent.at(-1), {
    type: 'pane_closed',
    container: 'env1',
    pane_id: 't1',
    reason: 'exited (exit 3)',
  });
  assert(!streams.isOpen(sub, 'env1', 't1'));
  await assertRejects(() => streams.open(sub, env, 'm/t1', 80, 24), HcError);
  env.dispose();
});

Deno.test('a remote sandbox: shells on its host are its own, by the labels of a core terminal', async () => {
  const onHost = (address: string, env = 'env1', host = 'm16') =>
    term(address, { labels: { 'devc.env': env, 'devc.ssh_host': host } });
  const setup = async (sshTerminals: boolean) => {
    const { core, deps } = fakeCore();
    core.terminals = [
      term('devc-app-1/t1'),
      // An agent can label its own terminals: still one in the sandbox.
      onHost('devc-app-1/t2'),
      onHost('t3'),
      onHost('t4', 'env2'),
      onHost('t5', 'env1', 'other'),
      term('t6', { labels: { 'devc.env': 'env1' } }),
    ];
    const { log, hooks } = recorder();
    const env = new EnvTerminals(
      { ...fakeEnv('devc-app-1'), sandboxHost: 'm16' } as Environment,
      new HcHub({ ...deps, sshTerminals }),
      hooks,
    );
    await env.run();
    return { core, env, log };
  };

  const { core, env, log } = await setup(true);
  assertEquals(
    env.snapshot?.panes.map((p) => [p.pane_id, p.ssh_host, p.cwd]),
    [
      ['devc-app-1/t1', undefined, '/w'],
      ['devc-app-1/t2', undefined, '/w'],
      ['t3', 'm16', ''],
    ],
  );
  for (const id of ['t4', 't5', 't6']) assert(!env.has(id));

  core.answer = (_method, params) =>
    term('t7', { labels: params.labels as Record<string, string> });
  assertEquals(await env.startOnHost(['ssh', 'm16'], '/home/me'), 't7');
  assertEquals(core.calls.at(-1), {
    method: 'terminal.run',
    params: {
      argv: ['ssh', 'm16'],
      cwd: '/home/me',
      labels: {
        'devc.env': 'env1',
        'devc.ssh_host': 'm16',
        'devc.start_title': 'm16',
      },
      no_parent: true,
    },
  });
  assert(env.has('t7'));
  await tick();
  log.length = 0;
  core.emit({ type: 'removed', terminal: 't7', data: {} });
  core.emit({ type: 'removed', terminal: 't4', data: {} });
  assertEquals(log, [['closed', 't7', 'removed']]);
  env.dispose();

  // Under `--live` they are neither seen nor started.
  const live = await setup(false);
  assertEquals(live.env.snapshot?.panes.length, 2);
  assert(!live.env.has('t3'));
  const calls = live.core.calls.length;
  await assertRejects(() => live.env.startOnHost(['ssh'], '/'), HcError);
  assertEquals(live.core.calls.length, calls);
  live.env.dispose();
});
