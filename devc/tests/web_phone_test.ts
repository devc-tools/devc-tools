import { assert, assertEquals, assertRejects } from 'jsr:@std/assert';
import {
  changedFiles,
  count,
  holdOrder,
  keyInput,
  KEYS,
  phoneCards,
} from '../web/static/lib/phone.js';
import {
  authorize,
  authorizeLan,
  listenLan,
  routeStatic,
  STATIC_ROOT,
} from '../web/server.ts';
import {
  phoneUrl,
  type RemoteAccess,
  remoteToken,
  tokenWellFormed,
} from '../web/token.ts';

// The phone page: what `webHost` and `webLan` let in, a lasting token, and `lib/phone.js`.

const PORT = 48228;
const LOCAL = 'a'.repeat(64);
const DESKTOP = 'd'.repeat(64);
const remote: RemoteAccess = {
  scheme: 'https',
  host: 'box.tail1.ts.net',
  token: 'b'.repeat(64),
};
const lan: RemoteAccess = {
  scheme: 'http',
  host: `192.168.1.10:${PORT}`,
  token: 'c'.repeat(64),
};

function ask(
  path: string,
  headers: Record<string, string>,
  access: RemoteAccess | null = remote,
) {
  return authorize(
    new Headers(headers),
    new URL(`http://127.0.0.1:${PORT}${path}`),
    PORT,
    LOCAL,
    DESKTOP,
    access,
  );
}

const page = { host: remote.host, origin: `https://${remote.host}` };

Deno.test('webHost is refused unless configured, then serves the page', () => {
  assertEquals(ask('/phone', { host: remote.host }, null), 403);
  assertEquals(ask('/phone', { host: remote.host }), null);
  assertEquals(ask('/phone', { host: 'other.tail1.ts.net' }), 403);
  assertEquals(ask('/phone', { host: `${remote.host}:${PORT}` }), 403);
});

Deno.test('webHost takes its own token only, and localhost never takes it', () => {
  assertEquals(ask(`/ws?token=${remote.token}`, page), null);
  assertEquals(ask(`/ws?token=${LOCAL}`, page), 401);
  assertEquals(ask('/ws', page), 401);
  const local = { host: `127.0.0.1:${PORT}` };
  assertEquals(ask(`/ws?token=${remote.token}`, local), 401);
  assertEquals(ask(`/ws?token=${LOCAL}`, local), null);
});

Deno.test('webHost’s /ws needs its own https Origin', () => {
  const path = `/ws?token=${remote.token}`;
  assertEquals(ask(path, { host: remote.host }), 403);
  for (
    const origin of [
      `http://${remote.host}`,
      'https://evil.example',
      `http://127.0.0.1:${PORT}`,
      'null',
    ]
  ) assertEquals(ask(path, { host: remote.host, origin }), 403, origin);
  // Nor may its page connect to localhost.
  assertEquals(
    ask(`/ws?token=${LOCAL}`, {
      host: `127.0.0.1:${PORT}`,
      origin: page.origin,
    }),
    403,
  );
});

Deno.test('webHost never reaches devc-desktop’s routes or role', () => {
  assertEquals(
    ask('/desktop/requests', {
      host: remote.host,
      authorization: `Bearer ${DESKTOP}`,
    }),
    403,
  );
  assertEquals(ask(`/ws?desktop_token=${DESKTOP}`, page), 403);
});

Deno.test('webLan’s listener answers to its own address, Origin and token only', () => {
  const askLan = (path: string, headers: Record<string, string>) =>
    authorizeLan(
      new Headers(headers),
      new URL(`http://${lan.host}${path}`),
      lan,
    );
  const own = { host: lan.host, origin: `http://${lan.host}` };
  assertEquals(askLan('/phone', { host: lan.host }), null);
  assertEquals(askLan(`/ws?token=${lan.token}`, own), null);
  for (const token of [LOCAL, remote.token, DESKTOP]) {
    assertEquals(askLan(`/ws?token=${token}`, own), 401);
  }
  assertEquals(askLan('/ws', own), 401);
  // No other name, however it is spelled in the header.
  for (
    const host of [
      `127.0.0.1:${PORT}`,
      `localhost:${PORT}`,
      remote.host,
      'evil.example',
      '192.168.1.10',
    ]
  ) {
    assertEquals(askLan('/phone', { host }), 403, host);
    assertEquals(askLan(`/ws?token=${LOCAL}`, { host }), 403, host);
  }
  for (const origin of [`https://${lan.host}`, 'http://evil.example', 'null']) {
    assertEquals(
      askLan(`/ws?token=${lan.token}`, { host: lan.host, origin }),
      403,
      origin,
    );
  }
  assertEquals(askLan(`/ws?token=${lan.token}`, { host: lan.host }), 403);
  assertEquals(askLan(`/ws?desktop_token=${DESKTOP}`, own), 403);
  assertEquals(
    askLan('/desktop/requests', {
      host: lan.host,
      authorization: `Bearer ${DESKTOP}`,
    }),
    403,
  );
  // The other listener doesn't answer to it.
  assertEquals(ask('/phone', { host: lan.host }), 403);
});

Deno.test('listenLan keeps trying an address it cannot have yet', async () => {
  const said: string[] = [];
  const error = console.error;
  console.error = (m) => said.push(String(m));
  let tries = 0;
  let shut = 0;
  const serve = () => {
    if (++tries < 3) throw new Deno.errors.AddrNotAvailable('no such address');
    return { shutdown: () => Promise.resolve(void shut++) };
  };
  const listen = () =>
    listenLan('192.168.1.10', PORT, () => new Response(), 1, serve);
  try {
    const server = listen();
    while (said.length < 2) await new Promise((r) => setTimeout(r, 1));
    // Said once however often it is tried, and once more when it works.
    assertEquals(tries, 3);
    assert(said[0].includes('webLan'));
    assert(said[1].includes('now listening'));
    await server.stop();
    assertEquals(shut, 1);
    // Stopped while waiting, it never listens.
    tries = 0;
    await listen().stop();
    await new Promise((r) => setTimeout(r, 10));
    assertEquals([tries, shut], [1, 1]);
  } finally {
    console.error = error;
  }
});

Deno.test('/phone is served, its policy naming the remote host only when there is one', async () => {
  const csp = async (access?: RemoteAccess) => {
    const r = await routeStatic('/phone', PORT, STATIC_ROOT, null, access);
    assertEquals(r.status, 200);
    assert((await r.text()).includes('./phone.js'));
    return r.headers.get('content-security-policy') ?? '';
  };
  assert((await csp(remote)).includes(` wss://${remote.host};`));
  assert((await csp(lan)).includes(` ws://${lan.host};`));
  assert(!(await csp()).includes('wss:'));
});

Deno.test('the remote token is kept across runs, private, and replaced when malformed', async () => {
  const dir = await Deno.makeTempDir();
  try {
    const path = `${dir}/token`;
    let n = 0;
    const mint = () => String(++n).repeat(64).slice(0, 64);
    const first = await remoteToken(mint, path);
    assert(tokenWellFormed(first));
    assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600);
    await Deno.chmod(path, 0o644);
    assertEquals(await remoteToken(mint, path), first);
    assertEquals((await Deno.stat(path)).mode! & 0o777, 0o600);
    await Deno.writeTextFile(path, 'cut sho');
    assertEquals(await remoteToken(mint, path), '2'.repeat(64));
    assertEquals([...Deno.readDirSync(dir)].map((e) => e.name), ['token']);
    // Unreadable is an error, not a new token.
    await Deno.remove(path);
    await Deno.mkdir(path);
    await assertRejects(() => remoteToken(mint, path));
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test('phoneUrl is the link with the token in the hash', () => {
  assertEquals(
    phoneUrl(remote),
    `https://box.tail1.ts.net/phone#token=${remote.token}`,
  );
  assertEquals(
    phoneUrl(lan),
    `http://192.168.1.10:${PORT}/phone#token=${lan.token}`,
  );
});

const repo = (name: string, more = {}) => ({
  name,
  folder: `/h/${name}`,
  containerFolder: `/w/${name}`,
  git: { branch: 'main', ahead: 0, behind: 0 },
  ...more,
});
const pane = (pane_id: string, cwd: string, agent_status?: string) => ({
  pane_id,
  cwd,
  ...(agent_status ? { agent: 'claude', agent_status } : {}),
});
const box = { id: 'c1', localFolder: '/h/box', state: 'connected' };

// deno-lint-ignore no-explicit-any
function cardsOf(panes: any[], repos: any[], containers: any[] = [box]) {
  return phoneCards(containers, () => panes, () => repos).map((c) => [
    c.repo?.name ?? null,
    c.panes.map((p) => p.pane_id),
  ]);
}

Deno.test('phoneCards sorts cards and rows by urgency, shells last', () => {
  assertEquals(
    cardsOf([
      pane('t1', '/w/idle', 'idle'),
      pane('t2', '/w/busy/src'),
      pane('t3', '/w/busy', 'working'),
      pane('t4', '/w/busy', 'blocked'),
      pane('t5', '/w/shell'),
      pane('t6', '/w/fin', 'done'),
    ], [
      repo('quiet'),
      repo('dirty', {
        changes: { staged: 0, unstaged: 1, untracked: 0, conflicted: 0 },
      }),
      repo('shell'),
      repo('idle'),
      repo('fin'),
      repo('busy'),
    ]),
    [
      ['busy', ['t4', 't3', 't2']],
      ['fin', ['t6']],
      ['idle', ['t1']],
      ['shell', ['t5']],
      ['dirty', []],
      ['quiet', []],
    ],
  );
});

Deno.test('phoneCards: terminals outside repos, folders that are none, the orchestrator', () => {
  const panes = [
    pane('t1', '/tmp'),
    pane('t2', '/home/me/.local/share/devc-orchestrator', 'blocked'),
  ];
  const plain = repo('plain', { git: null });
  assertEquals(cardsOf(panes, [plain, repo('a')]), [[null, ['t1']], ['a', []]]);
  assertEquals(cardsOf([pane('t3', '/w/plain')], [plain]), [['plain', ['t3']]]);
  assertEquals(
    cardsOf(panes, [repo('a')], [{ ...box, state: 'connecting' }]),
    [],
  );
});

Deno.test('phoneCards: this machine has a card with no terminals too', () => {
  const machine = { ...box, localFolder: '', thisMachine: true };
  assertEquals(cardsOf([], [], [machine]), [[null, []]]);
  assertEquals(cardsOf([pane('t1', '/home/me')], [], [machine]), [
    [null, ['t1']],
  ]);
});

Deno.test("phoneCards: a sandbox's workspace folder has a card, first of the idle ones", () => {
  const sandbox = { ...box, workspaceFolder: '/w' };
  const dirty = repo('dirty', { git: { branch: 'main', ahead: 1, behind: 0 } });
  assertEquals(cardsOf([], [], [sandbox]), [[null, []]]);
  assertEquals(
    cardsOf([pane('t1', '/w/busy')], [dirty, repo('busy')], [
      sandbox,
    ]),
    [['busy', ['t1']], [null, []], ['dirty', []]],
  );
  assertEquals(cardsOf([pane('t1', '/w')], [repo('a')], [sandbox]), [
    [null, ['t1']],
    ['a', []],
  ]);
  const opens = (repos: unknown[]) =>
    phoneCards([sandbox], () => [], () => repos).map((c) => c.opens);
  assertEquals(opens([repo('a')]), ['/w', undefined]);
  // The folder is itself a repo: that repo's card opens terminals there.
  assertEquals(opens([repo('all', { containerFolder: '/w/' })]), [undefined]);
  assertEquals(opens([repo('all', { containerFolder: '/w', git: null })]), [
    '/w',
  ]);
});

Deno.test('holdOrder keeps the shown order, new cards after it', () => {
  // deno-lint-ignore no-explicit-any
  const c = (key: string) => ({ key }) as any;
  assertEquals(
    holdOrder([c('new'), c('b'), c('a')], ['a', 'gone', 'b']).map((x) => x.key),
    ['a', 'b', 'new'],
  );
});

Deno.test('changedFiles is one row per file, ticked by what is staged', () => {
  const f = (path: string, additions: number, more = {}) => ({
    path,
    status: 'modified',
    additions,
    deletions: 0,
    ...more,
  });
  const rows = changedFiles(
    [f('b', 1), f('both', 2)],
    [f('both', 3), f('a', 0, { status: 'added', untracked: true })],
  );
  assertEquals(rows.map((r) => [r.path, r.ticked, r.additions]), [
    ['a', 'false', 0],
    ['b', 'true', 1],
    ['both', 'mixed', 5],
  ]);
  assertEquals(rows[0].untracked, true);
});

Deno.test('keyInput: every key sends something, arrows in the program’s mode', () => {
  for (const [, , key] of KEYS) assert(keyInput(key, false), key);
  assertEquals(keyInput('up', false), '\x1b[A');
  assertEquals(keyInput('up', true), '\x1bOA');
  assertEquals(keyInput('esc', true), '\x1b');
});

Deno.test('count', () => {
  assertEquals([count(1, 'file'), count(0, 'file')], ['1 file', '0 files']);
});
