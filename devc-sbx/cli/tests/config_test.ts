import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from '@std/assert';
import {
  DEFAULT_IMAGE,
  homeStarterConfig,
  initConfig,
  loadConfig,
  loadConfigOrDefaults,
  loadSandboxConfig,
  parseConfig,
  parseConfigText,
  reservedRootOf,
  STARTER_CONFIG,
  validateConfig,
} from '../config.ts';
import { SandboxError } from '../errors.ts';
import { configPathForProfile } from '../paths.ts';
import {
  catalogGroups,
  CATALOGS,
  GITHUB_CATALOG,
  groupDescription,
} from '../services.ts';
import { withTemp } from './helpers.ts';

function refuses(raw: unknown, key: string) {
  const err = assertThrows(() => validateConfig(raw), SandboxError);
  assertEquals(err.code, 2);
  assertEquals(
    err.message.includes(key),
    true,
    `"${err.message}" should name ${key}`,
  );
}

Deno.test('an empty config takes every default', () => {
  assertEquals(validateConfig({}), {
    agents: ['claude'],
    egress: { public: ['*'], private: [], deny: [] },
    git: {},
    herdr: 'prompt',
    image: DEFAULT_IMAGE,
    workspace: { target: '/workspaces', maxRepos: 500, mode: null, repos: {} },
    services: {
      github: {
        credential: { source: { command: ['gh', 'auth', 'token'] } },
        allow: [],
        profiles: {},
        repos: {},
      },
      custom: {},
    },
  });
});

Deno.test('the starter config validates, equals the defaults and names no reload', () => {
  assertEquals(parseConfig(STARTER_CONFIG, 'starter'), validateConfig({}));
  assertEquals(STARTER_CONFIG.includes('reload'), false);
  assertStringIncludes(STARTER_CONFIG, '// "herdr": "prompt",');
});

Deno.test('the starter config lists the sandbox settings, then services', () => {
  const keys = [...STARTER_CONFIG.matchAll(/^ {2}(?:\/\/ )?"([a-z]+)":/gm)]
    .map((m) => m[1]);
  assertEquals(keys, [
    'agents',
    'egress',
    'git',
    'herdr',
    'image',
    'workspace',
    'services',
  ]);
  const services = STARTER_CONFIG.indexOf('"services"');
  assertEquals(
    STARTER_CONFIG.lastIndexOf('// ---- Sandbox', services) > 0,
    true,
  );
  assertEquals(
    STARTER_CONFIG.lastIndexOf('// ---- Services', services) > 0,
    true,
  );
});

Deno.test('keys of earlier layouts are plain unknown keys', () => {
  const msg = (raw: unknown) => {
    const err = assertThrows(() => validateConfig(raw), SandboxError);
    assertEquals(err.code, 2);
    return err.message;
  };
  for (const key of ['github', 'paths', 'clones', 'unsafe']) {
    assertEquals(msg({ [key]: {} }), `config.jsonc: ${key}: unknown key`);
  }
  assertEquals(
    msg({ egress: { mode: 'open' } }),
    'config.jsonc: egress.mode: unknown key',
  );
  assertEquals(
    msg({ egress: { private: 'deny' } }),
    'config.jsonc: egress.private: must be a list',
  );
  assertEquals(
    msg({ egress: { allow: ['*'] } }),
    'config.jsonc: egress.allow: renamed; use "public", and "private" for hosts on your VPN or local network',
  );
  assertEquals(
    msg({ services: { github: { repos: { 'o/r': { read: true } } } } }),
    'config.jsonc: services.github.repos."o/r".read: unknown key',
  );
  assertEquals(
    msg({ services: { github: { unlisted: 'refuse' } } }),
    'config.jsonc: services.github.unlisted: unknown key',
  );
  refuses({ services: { jira: {} } }, 'services.jira');
  refuses({ services: [] }, 'services');
});

Deno.test('a full config is kept as written', () => {
  const c = parseConfig(
    `{
      // comments and trailing commas are fine
      "agents": ["claude", "pi"],
      "egress": { "public": ["Registry.npmjs.org", "*.pypi.org"], "private": ["*.Corp.example"] },
      "git": { "name": "A B", "email": "a@b.c" },
      "image": "ubuntu:24.04",
      "workspace": { "target": "host", "maxRepos": 20 },
      "services": {
        "github": {
          "credential": { "source": { "env": "GH_SBX_TOKEN" } },
          "repos": {
            "o/r": { "push": [{ "branch": "*", "force": true }],
                     "pushDefaultBranch": { "branch": "main", "force": true },
                     "tags": [{ "tag": "v*", "delete": true }], "workflows": true },
            "o/other": {},
          },
        },
      },
    }`,
    'x',
  );
  assertEquals(c.services.github.repos['o/r'].push, [
    { branch: '*', force: true },
  ]);
  assertEquals(c.services.github.repos['o/r'].pushDefaultBranch, {
    branch: 'main',
    force: true,
  });
  assertEquals(c.services.github.repos['o/r'].workflows, true);
  assertEquals(c.services.github.repos['o/other'], {});
  assertEquals(c.services.github.credential, {
    source: { env: 'GH_SBX_TOKEN' },
  });
  assertEquals(c.egress, {
    public: ['registry.npmjs.org', '*.pypi.org'],
    private: ['*.corp.example'],
    deny: [],
  });
  assertEquals(c.agents, ['claude', 'pi']);
  assertEquals(c.git, { name: 'A B', email: 'a@b.c' });
  assertEquals(c.image, 'ubuntu:24.04');
  assertEquals(c.workspace, {
    target: 'host',
    maxRepos: 20,
    mode: null,
    repos: {},
  });
});

Deno.test('each config error names its key', () => {
  refuses({ extra: 1 }, 'extra');
  // Profiles are not read yet: extends is an unknown key.
  refuses({ extends: 'base' }, 'extends');
  refuses(
    { services: { github: { repos: { 'not-a-repo': {} } } } },
    'not-a-repo',
  );
  refuses({ services: { github: { repos: { 'o/r/x': {} } } } }, 'o/r/x');
  refuses({ services: { github: { repos: { 'o/r': {}, 'O/R': {} } } } }, 'O/R');
  refuses({ services: { github: { repos: { 'o/r': { pull: [] } } } } }, 'pull');
  refuses(
    {
      services: {
        github: {
          repos: { 'o/r': { pushDefaultBranch: { branch: 'm*' } } },
        },
      },
    },
    'pushDefaultBranch.branch',
  );
  refuses(
    {
      services: { github: { repos: { 'o/r': { push: [{ branch: 'a b' }] } } } },
    },
    'push[0].branch',
  );
  refuses(
    {
      services: {
        github: { repos: { 'o/r': { push: [{ branch: 'x', force: 'yes' }] } } },
      },
    },
    'push[0].force',
  );
  refuses(
    { services: { github: { repos: { 'o/r': { tags: [{ tag: 'v~1' }] } } } } },
    'tags[0].tag',
  );
  refuses(
    { services: { github: { repos: { 'o/r': { tags: [{ branch: 'x' }] } } } } },
    'tags[0]',
  );
  refuses(
    { services: { github: { repos: { 'o/r': { workflows: 'yes' } } } } },
    'services.github.repos."o/r".workflows',
  );
  refuses({ egress: { public: ['a b'] } }, 'egress.public[0]');
  refuses({ egress: { private: ['a b'] } }, 'egress.private[0]');
  refuses({ agents: ['claude', 'claude'] }, 'agents');
  refuses({ agents: ['gpt'] }, 'agents[0]');
  refuses({ git: { name: 'a\nb' } }, 'git.name');
  refuses({ git: { user: 'x' } }, 'git.user');
  refuses({ image: 'a b' }, 'image');
});

Deno.test('a JSONC syntax error names the file, the line and what was unexpected', () => {
  const err = assertThrows(
    () => parseConfig('{\n  "image": "x",,\n}', '/c/config.jsonc'),
    SandboxError,
  );
  assertEquals(err.code, 2);
  assertEquals(err.message, 'config.jsonc line 2: unexpected ","');
  const brace = assertThrows(
    () => parseConfig('{\n  "image": "x"\n}\n}\n', '/c/config.jsonc'),
    SandboxError,
  );
  assertEquals(brace.message, 'config.jsonc line 4: unexpected "}"');
  const end = assertThrows(
    () => parseConfig('{\n  "image": "x"', '/c/config.jsonc'),
    SandboxError,
  );
  assertEquals(end.message, 'config.jsonc line 2: unexpected end of file');
});

Deno.test('a missing config suggests devc-sbx init --global; init writes once', async () => {
  await withTemp(async (home) => {
    const err = await assertRejects(() => loadConfig(home), SandboxError);
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      `no config at ${home}/.config/devc-sbx/config.jsonc; run "devc-sbx init --global"`,
    );

    const first = await initConfig(home);
    assertEquals(first, {
      path: `${home}/.config/devc-sbx/config.jsonc`,
      wrote: true,
    });
    assertEquals((await loadConfig(home)).config, validateConfig({}));
    await Deno.writeTextFile(first.path, '{ "agents": [] }');
    assertEquals((await initConfig(home)).wrote, false);
    assertEquals(await Deno.readTextFile(first.path), '{ "agents": [] }');
  });
});

Deno.test('only the default profile resolves to a config path', () => {
  assertEquals(
    configPathForProfile('default', '/h'),
    '/h/.config/devc-sbx/config.jsonc',
  );
  assertThrows(() => configPathForProfile('work', '/h'), SandboxError);
});

Deno.test('egress: "*", deny and host:port entries', () => {
  const c = validateConfig({
    egress: {
      public: ['*', '*.example.com:8443', 'a.b'],
      private: [
        'Host.Docker.Internal:5432',
        '*.Corp.example',
        '10.0.0.5:8080',
        '[FD00:0::5]:8080',
        '[::ffff:10.0.0.1]',
        'nas.example.org',
      ],
      deny: [
        '*.example.net',
        'metrics.example.org:443',
        '*.github.com',
        'gist.github.com',
      ],
    },
  });
  assertEquals(c.egress, {
    public: ['*', '*.example.com:8443', 'a.b'],
    private: [
      'host.docker.internal:5432',
      '*.corp.example',
      '10.0.0.5:8080',
      '[fd00::5]:8080',
      '[::ffff:a00:1]',
      'nas.example.org',
    ],
    deny: [
      '*.example.net',
      'metrics.example.org:443',
      '*.github.com',
      'gist.github.com',
    ],
  });
  assertEquals(validateConfig({ egress: { public: [] } }).egress.public, []);
  assertEquals(validateConfig({}).egress.private, []);
  refuses({ egress: { public: ['*', '*'] } }, 'egress.public');
  refuses({ egress: { private: ['a.com', '*'] } }, 'egress.private[1]');
  assertStringIncludes(
    (assertThrows(() =>
      validateConfig({ egress: { private: ['*'] } })
    ) as Error)
      .message,
    '"*" is not allowed; list the hosts on your VPN or local network',
  );
  refuses({ egress: { private: 'a.com' } }, 'egress.private');
  refuses({ egress: { allow: [] } }, 'egress.allow');
  refuses({ egress: { deny: ['*'] } }, 'egress.deny[0]');
  refuses({ egress: { public: ['a.com', 'a.com:0'] } }, 'egress.public[1]');
  refuses({ egress: { public: ['a.com:65536'] } }, 'egress.public[0]');
  refuses({ egress: { public: ['a.com:080'] } }, 'egress.public[0]');
  refuses({ egress: { public: ['*:443'] } }, 'egress.public[0]');
  assertStringIncludes(
    (assertThrows(() =>
      validateConfig({ egress: { public: ['*:443'] } })
    ) as Error)
      .message,
    'takes no port',
  );
  refuses({ egress: { public: ['10.0.0.0/8'] } }, 'egress.public[0]');
  refuses({ egress: { public: ['[fd00::zz]'] } }, 'egress.public[0]');
  refuses({ egress: { public: ['[1.2.3.4]'] } }, 'egress.public[0]');
  refuses({ egress: { deny: ['a.com', 'fd00::5'] } }, 'egress.deny[1]');
  refuses({ egress: { deny: ['GitHub.com'] } }, 'egress.deny[0]');
  refuses({ egress: { deny: ['api.github.com:443'] } }, 'egress.deny[0]');
  refuses({ egress: { deny: ['uploads.github.com'] } }, 'egress.deny[0]');
  refuses({ egress: { deny: 'a.com' } }, 'egress.deny');
  refuses({ egress: { block: [] } }, 'egress.block');
  const err = assertThrows(() =>
    validateConfig({ egress: { public: ['fd00::5:80'] } })
  ) as Error;
  assertStringIncludes(err.message, 'in brackets');
});

Deno.test('herdr: "prompt" by default, "auto" or "off"; anything else is refused', () => {
  assertEquals(validateConfig({}).herdr, 'prompt');
  for (const v of ['prompt', 'auto', 'off'] as const) {
    assertEquals(validateConfig({ herdr: v }).herdr, v);
  }
  for (const v of [true, false, 'yes', '', null]) {
    const err = assertThrows(
      () => validateConfig({ herdr: v }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'config.jsonc: herdr: must be "prompt", "auto" or "off"',
    );
  }
});

Deno.test('workspace.target: /workspaces by default; "host" or a plain absolute path off the reserved roots', () => {
  assertEquals(validateConfig({ workspace: {} }).workspace, {
    target: '/workspaces',
    maxRepos: 500,
    mode: null,
    repos: {},
  });
  assertEquals(
    validateConfig({ workspace: { target: 'host' } }).workspace.target,
    'host',
  );
  assertEquals(
    validateConfig({ workspace: { target: '/workspaces' } }).workspace.target,
    '/workspaces',
  );
  assertEquals(
    validateConfig({ workspace: { target: '/srv/code/' } }).workspace.target,
    '/srv/code',
  );
  refuses({ workspace: { name: 'x' } }, 'workspace.name');
  refuses({ workspace: 'host' }, 'workspace');
  const relative = assertThrows(
    () => validateConfig({ workspace: { target: 'workspaces' } }),
    SandboxError,
  );
  assertStringIncludes(relative.message, 'must be an absolute path or "host"');
  for (
    const bad of [
      'workspaces',
      '~/code',
      '/',
      '/a//b',
      '/a/./b',
      '/a/../b',
      '/a,b',
      '/a"b',
      '/a\nb',
      '',
      7,
    ]
  ) {
    refuses({ workspace: { target: bad } }, 'workspace.target');
  }
  for (
    const reserved of [
      '/etc',
      '/etc/devc-sbx',
      '/usr/local/src',
      '/bin',
      '/sbin',
      '/lib',
      '/lib64',
      '/proc',
      '/sys',
      '/dev',
      '/run',
      '/tmp',
      '/var/x',
      '/root',
      '/boot',
      '/home',
      '/home/vscode',
      '/home/vscode/code',
      '/opt',
      '/host',
      '/host/x',
    ]
  ) {
    refuses({ workspace: { target: reserved } }, 'workspace.target');
  }
  assertStringIncludes(
    assertThrows(
      () => validateConfig({ workspace: { target: '/host/x' } }),
      SandboxError,
    ).message,
    "overlaps /host, where a volume sandbox mounts its home's mount/",
  );
  assertEquals(
    validateConfig({ workspace: { target: '/hostile' } }).workspace.target,
    '/hostile',
  );
  assertEquals(reservedRootOf('/lib32/x'), '/lib*');
  assertEquals(reservedRootOf('/workspaces'), null);
  assertEquals(reservedRootOf('/srv/etc'), null);
});

Deno.test('workspace.mode: only in a home config, host or volume; source is unknown; maxRepos is a whole number, 1 or more', () => {
  for (const mode of ['host', 'volume']) {
    const err = assertThrows(
      () => validateConfig({ workspace: { mode } }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      "config.jsonc: workspace.mode: only a sandbox home's .devc-sbx/config.jsonc may set it",
    );
    assertEquals(
      validateConfig({ workspace: { mode } }, { homeConfig: true }).workspace
        .mode,
      mode,
    );
  }
  for (const bad of ['bind', 'Host', '', 7]) {
    assertThrows(
      () => validateConfig({ workspace: { mode: bad } }, { homeConfig: true }),
      SandboxError,
      'workspace.mode',
    );
  }
  for (const homeConfig of [false, true]) {
    assertEquals(
      assertThrows(
        () =>
          validateConfig({ workspace: { source: 'mount' } }, { homeConfig }),
        SandboxError,
      ).message,
      'config.jsonc: workspace.source: unknown key',
    );
  }
  // The home starter validates as a home config and sets only the mode.
  for (const mode of ['host', 'volume'] as const) {
    const raw = parseConfigText(homeStarterConfig(mode), 'h');
    assertEquals(raw, { workspace: { mode } });
    assertEquals(
      validateConfig(raw, { homeConfig: true }).workspace.mode,
      mode,
    );
  }
  assertEquals(validateConfig({}).workspace.maxRepos, 500);
  assertEquals(
    validateConfig({ workspace: { maxRepos: 1 } }).workspace.maxRepos,
    1,
  );
  assertEquals(
    validateConfig({ workspace: { maxRepos: 2000 } }).workspace.maxRepos,
    2000,
  );
  for (const bad of [0, -1, 1.5, '10', null, true]) {
    const err = assertThrows(
      () => validateConfig({ workspace: { maxRepos: bad } }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'config.jsonc: workspace.maxRepos: must be a whole number, 1 or more',
    );
  }
  // "host" validates: it is refused at up, for a volume sandbox only.
  assertEquals(
    validateConfig({ workspace: { target: 'host' } }).workspace.target,
    'host',
  );
});

Deno.test('services.github.credential.source: one of env, file or command', () => {
  const cred = (source: unknown) =>
    validateConfig({ services: { github: { credential: { source } } } })
      .services.github.credential.source;
  assertEquals(cred({ env: 'GH_SBX_TOKEN' }), { env: 'GH_SBX_TOKEN' });
  assertEquals(cred({ file: '~/.config/devc-sbx/gh-token' }), {
    file: '~/.config/devc-sbx/gh-token',
  });
  assertEquals(cred({ file: '/etc/t' }), { file: '/etc/t' });
  assertEquals(cred({ command: ['gh', 'auth', 'token', '--user', 'work'] }), {
    command: ['gh', 'auth', 'token', '--user', 'work'],
  });
  const g = (credential: unknown) => ({
    services: { github: { credential } },
  });
  const k = 'services.github.credential';
  refuses(g('gh auth token'), k);
  // GitHub's source has a default: {} is the default.
  assertEquals(
    validateConfig(g({})).services.github.credential,
    validateConfig({}).services.github.credential,
  );
  // The old shape: the source keys directly under credential.
  refuses(g({ env: 'A' }), `${k}.env: unknown key`);
  refuses(
    g({ source: { env: 'A' }, target: { env: 'GH_TOKEN' } }),
    'devc-sbx sets how the github credential is sent; remove target',
  );
  const s = `${k}.source`;
  refuses(g({ source: {} }), `${s}: exactly one of env, file, command`);
  refuses(
    g({ source: { env: 'A', file: '/x' } }),
    `${s}: exactly one of env, file, command`,
  );
  refuses(g({ source: { token: 'ghp_x' } }), `${s}.token: unknown key`);
  refuses(g({ source: { env: 'A-B' } }), `${s}.env`);
  refuses(g({ source: { env: '' } }), `${s}.env`);
  refuses(g({ source: { file: 'rel/t' } }), `${s}.file`);
  refuses(g({ source: { file: '' } }), `${s}.file`);
  refuses(g({ source: { command: [] } }), `${s}.command`);
  refuses(g({ source: { command: 'gh auth token' } }), `${s}.command`);
  refuses(g({ source: { command: ['gh', ''] } }), `${s}.command`);
});

Deno.test('services.claude: one credential, a Claude-using agent, none of its hosts denied', () => {
  const claude = (raw: Record<string, unknown>) =>
    validateConfig(raw).services.claude;
  const C = { credential: { source: { env: 'K' } } };
  assertEquals(claude({}), undefined);
  assertEquals(
    claude({
      services: {
        claude: { credential: { source: { file: '~/.config/devc-sbx/t' } } },
      },
    }),
    { credential: { source: { file: '~/.config/devc-sbx/t' } } },
  );
  // pi or opencode alone is enough.
  assertEquals(
    claude({ agents: ['opencode'], services: { claude: C } }),
    C,
  );
  const k = 'services.claude';
  refuses({ services: { claude: {} } }, `${k}.credential`);
  refuses({ services: { claude: { credential: {} } } }, `${k}.credential`);
  refuses(
    {
      services: {
        claude: {
          credential: { source: { env: 'K' }, target: { auth: 'bearer' } },
        },
      },
    },
    'devc-sbx sets how the claude credential is sent; remove target',
  );
  refuses({ services: { claude: { ...C, type: 'oauth' } } }, `${k}.type`);
  refuses({ services: { claude: { ...C, hosts: ['x.y'] } } }, `${k}.hosts`);
  refuses({ services: { claude: { ...C, allow: [] } } }, `${k}.allow`);
  refuses({ services: { claude: 'x' } }, k);
  refuses({ agents: ['copilot'], services: { claude: C } }, k);
  // Its host is never refused by egress; without services.claude it may be.
  for (
    const d of ['api.anthropic.com', '*.anthropic.com', 'api.anthropic.com:443']
  ) {
    refuses(
      { egress: { deny: [d] }, services: { claude: C } },
      'egress.deny[0]',
    );
    validateConfig({ egress: { deny: [d] } });
  }
  validateConfig({
    egress: { deny: ['api.anthropic.com:8443'] },
    services: { claude: C },
  });
  // A top-level "claude" is an unknown key, as any other.
  refuses({ claude: C }, 'claude');
});

Deno.test('services.jira: credential, site and email required; allow is catalog groups, none by default; its hosts never denied', () => {
  const jira = (raw: Record<string, unknown>) =>
    validateConfig({ services: { jira: raw } }).services.jira;
  const ok = {
    credential: { source: { file: '~/.config/devc-sbx/jira-token' } },
    site: 'yourcompany.atlassian.net',
    email: 'you@example.com',
  };
  assertEquals(validateConfig({}).services.jira, undefined);
  assertEquals(jira(ok), { ...ok, allow: [] });
  assertEquals(jira({ ...ok, allow: ['issue.read'] }), {
    ...ok,
    allow: ['issue.read'],
  });
  // Every group of the catalog (devc-sbx-jira-groups' capture pass) is accepted.
  const all = [
    'attachment.add',
    'attachment.delete',
    'comment.add',
    'comment.delete',
    'comment.edit',
    'issue.archive',
    'issue.create',
    'issue.delete',
    'issue.edit',
    'issue.read',
    'issue.transition',
    'link.add',
    'link.delete',
    'watcher.delete',
    'worklog.add',
    'worklog.delete',
    'worklog.edit',
  ];
  assertEquals(jira({ ...ok, allow: all }), { ...ok, allow: all });
  assertEquals(
    parseConfig(
      `{ "services": { "jira": {
        "credential": { "source": { "file": "~/.config/devc-sbx/jira-token" } },
        "site": "yourcompany.atlassian.net",
        "email": "you@example.com",
        "allow": ["issue.read"]
      } } }`,
      'contract',
    ).services.jira,
    { ...ok, allow: ['issue.read'] },
  );
  // Any agent list: acli is not an agent.
  assertEquals(
    validateConfig({ agents: [], services: { jira: ok } }).services.jira?.site,
    ok.site,
  );

  const k = 'services.jira';
  const without = (key: string) =>
    Object.fromEntries(Object.entries(ok).filter(([x]) => x !== key));
  refuses({ services: { jira: without('credential') } }, `${k}.credential`);
  refuses({ services: { jira: without('site') } }, `${k}.site`);
  refuses({ services: { jira: without('email') } }, `${k}.email`);
  refuses({ services: { jira: { ...ok, credential: {} } } }, `${k}.credential`);
  for (
    const site of [
      'https://yourcompany.atlassian.net',
      'yourcompany.atlassian.net/',
      'yourcompany.atlassian.net:443',
      'YourCompany.atlassian.net',
      'yourcompany.jira.com',
      'atlassian.net',
      '-x.atlassian.net',
      'a.b.atlassian.net',
      '',
    ]
  ) {
    refuses({ services: { jira: { ...ok, site } } }, `${k}.site`);
  }
  for (const email of ['', 'a b@example.com', 'a:b@example.com', 3]) {
    refuses({ services: { jira: { ...ok, email } } }, `${k}.email`);
  }
  refuses(
    { services: { jira: { ...ok, allow: ['issue.write'] } } },
    `unknown group issue.write (groups: ${all.join(', ')})`,
  );
  for (const allow of ['issue.read', [3], [{ methods: ['GET'] }]]) {
    refuses({ services: { jira: { ...ok, allow } } }, `${k}.allow`);
  }
  refuses({ services: { jira: { ...ok, write: true } } }, `${k}.write`);
  refuses({ services: { jira: { ...ok, hosts: ['x.y'] } } }, `${k}.hosts`);
  refuses({ services: { jira: { ...ok, token: 'x' } } }, `${k}.token`);
  refuses({ services: { jira: 'x' } }, k);

  // Neither api.atlassian.com nor the site is ever refused by egress; without services.jira
  // either may be.
  for (
    const d of [
      'api.atlassian.com',
      '*.atlassian.com',
      'api.atlassian.com:443',
      'yourcompany.atlassian.net',
      '*.atlassian.net',
    ]
  ) {
    const err = assertThrows(
      () => validateConfig({ egress: { deny: [d] }, services: { jira: ok } }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(err.message, 'egress.deny[0]');
    assertStringIncludes(
      err.message,
      'which carries the Jira credential (services.jira); remove it, or remove "jira" from services',
    );
    validateConfig({ egress: { deny: [d] } });
  }
  validateConfig({
    egress: { deny: ['as.atlassian.com', 'other.atlassian.net'] },
    services: { jira: ok },
  });
});

Deno.test('a custom service: target (env, auth), hosts and allow rules, as written', () => {
  const c = validateConfig({
    services: {
      sentry: {
        credential: {
          source: { env: 'SENTRY_AUTH_TOKEN' },
          target: { env: 'SENTRY_AUTH_TOKEN' },
        },
        hosts: ['sentry.io', 'us.sentry.io'],
        allow: [
          { methods: ['GET'], paths: ['/api/0/**'] },
          { methods: ['POST'], paths: ['/api/0/projects/*/events/'] },
        ],
      },
      registry: {
        credential: {
          source: { file: '/etc/t' },
          target: { auth: { header: 'X-Registry-Token' } },
        },
        hosts: ['registry.example.com'],
      },
      wiki: {
        credential: {
          source: { command: ['pass', 'wiki'] },
          target: { env: [], auth: { basic: 'me@example.com' } },
        },
        hosts: ['wiki.example.com'],
        allow: [{ methods: ['*'], paths: ['/**'] }],
      },
    },
  }).services.custom;
  assertEquals(c.sentry, {
    credential: {
      source: { env: 'SENTRY_AUTH_TOKEN' },
      target: { env: ['SENTRY_AUTH_TOKEN'], auth: 'bearer' },
    },
    hosts: ['sentry.io', 'us.sentry.io'],
    allow: [
      { methods: ['GET'], paths: ['/api/0/**'] },
      { methods: ['POST'], paths: ['/api/0/projects/*/events/'] },
    ],
  });
  assertEquals(c.registry, {
    credential: {
      source: { file: '/etc/t' },
      target: { env: [], auth: { header: 'X-Registry-Token' } },
    },
    hosts: ['registry.example.com'],
    allow: [],
  });
  assertEquals(c.wiki.credential.target.auth, { basic: 'me@example.com' });
});

Deno.test('a custom service: the refusals name the key', () => {
  const svc = (over: Record<string, unknown>) => ({
    services: {
      sentry: {
        credential: { source: { env: 'S' }, target: {} },
        hosts: ['sentry.io'],
        ...over,
      },
    },
  });
  const k = 'services.sentry';
  refuses(
    svc({ credential: { source: { env: 'S' } } }),
    'a custom service needs target',
  );
  refuses(svc({ hosts: undefined }), 'a custom service needs hosts');
  refuses(svc({ hosts: [] }), k);
  for (
    const h of [
      '10.0.0.1',
      'localhost',
      'https://sentry.io',
      'sentry.io:443',
      '*.sentry.io',
    ]
  ) {
    refuses(svc({ hosts: [h] }), `${k}.hosts[0]`);
  }
  refuses(svc({ hosts: ['sentry.io', 'sentry.io'] }), 'lists a host twice');
  refuses(svc({ hosts: ['Sentry.io'] }), `${k}.hosts[0]`);
  // GitHub's hosts and another service's are not this one's.
  refuses(svc({ hosts: ['api.github.com'] }), `${k}.hosts[0]`);
  refuses(
    {
      ...svc({ hosts: ['api.anthropic.com'] }),
      services: {
        claude: { credential: { source: { env: 'K' } } },
        ...svc({ hosts: ['api.anthropic.com'] }).services,
      },
    },
    `${k}.hosts[0]`,
  );
  // Auth: only the three forms; no header that already carries a credential elsewhere.
  refuses(
    svc({ credential: { source: { env: 'S' }, target: { auth: 'basic' } } }),
    'auth is "bearer", { "header" } or { "basic" }',
  );
  for (const header of ['Cookie', 'Proxy-Authorization', 'Host']) {
    refuses(
      svc({
        credential: { source: { env: 'S' }, target: { auth: { header } } },
      }),
      `${k}.credential.target.auth`,
    );
  }
  // Env names devc-sbx sets, or that change how processes run.
  for (
    const env of ['GH_TOKEN', 'HTTPS_PROXY', 'LD_PRELOAD', 'PATH', 'bad-name']
  ) {
    refuses(
      svc({ credential: { source: { env: 'S' }, target: { env } } }),
      `${k}.credential.target.env`,
    );
  }
  // Allow rules: methods and paths, each checked.
  for (
    const rule of [
      {},
      { methods: ['GET'] },
      { paths: ['/x'] },
      { methods: [], paths: ['/x'] },
      { methods: ['G T'], paths: ['/x'] },
      { methods: ['post'], paths: ['/x'] },
      { methods: ['GET'], paths: ['x'] },
      { methods: ['GET'], paths: ['/a/../b'] },
      { methods: ['GET'], paths: ['/a/**/b'] },
      { methods: ['GET'], paths: ['/a*'] },
      { methods: ['GET'], paths: ['/a'], hosts: ['x'] },
    ]
  ) {
    refuses(svc({ allow: [rule] }), `${k}.allow[0]`);
  }
  // A group name is a built-in's; a custom service lists rules.
  refuses(svc({ allow: ['issue.read'] }), `${k}.allow[0]`);
  refuses(svc({ write: true }), `${k}.write`);
  // A name is lower case, digits and dashes.
  refuses(
    {
      services: {
        Sentry: {
          credential: { source: { env: 'S' }, target: {} },
          hosts: ['sentry.io'],
        },
      },
    },
    'service names are lower-case letters, digits and -',
  );
  // Its hosts are never refused by egress.
  const err = assertThrows(
    () =>
      validateConfig({
        ...svc({ hosts: ['us.sentry.io'] }),
        egress: { deny: ['*.sentry.io'] },
      }),
    SandboxError,
  );
  assertStringIncludes(
    err.message,
    '"*.sentry.io" covers us.sentry.io, which carries the sentry credential (services.sentry); remove it, or remove "sentry" from services',
  );
});

Deno.test('GitHub API groups: account-level in services.github.allow, the rest in a repo', () => {
  const c = validateConfig({
    services: {
      github: {
        allow: ['user.read', 'search.read'],
        repos: { 'o/r': { allow: ['repo.read', 'pr.merge'] }, 'o/s': {} },
      },
    },
  });
  assertEquals(c.services.github.allow, ['user.read', 'search.read']);
  assertEquals(c.services.github.repos['o/r'].allow, ['repo.read', 'pr.merge']);
  assertEquals(c.services.github.repos['o/s'].allow, undefined);
  const k = 'services.github';
  refuses(
    { services: { github: { allow: ['repo.read'] } } },
    `${k}.allow[0]: repo.read is a repo group: name it in a repo's "allow"`,
  );
  refuses(
    { services: { github: { repos: { 'o/r': { allow: ['user.read'] } } } } },
    `${k}.repos."o/r".allow[0]: user.read is an account-level group: name it in services.github.allow`,
  );
  refuses(
    { services: { github: { repos: { 'o/r': { allow: ['pr.fly'] } } } } },
    'unknown group pr.fly (groups: actions.cancel, actions.delete',
  );
  refuses(
    { services: { github: { allow: ['user.write'] } } },
    'unknown group user.write (groups: search.read, user.read)',
  );
  refuses(
    {
      services: {
        github: { repos: { 'o/r': { allow: ['repo.read', 'repo.read'] } } },
      },
    },
    `${k}.repos."o/r".allow: lists a group twice`,
  );
  refuses({ services: { github: { allow: 'user.read' } } }, `${k}.allow`);
});

Deno.test('an unknown group ends with where the groups are explained', () => {
  const jira = {
    credential: { source: { env: 'J' } },
    site: 'a.atlassian.net',
    email: 'e@example.com',
  };
  const cases: [unknown, string][] = [
    [{ services: { jira: { ...jira, allow: ['issue.write'] } } }, 'jira'],
    [{ services: { github: { allow: ['user.write'] } } }, 'github'],
    [
      { services: { github: { repos: { 'o/r': { allow: ['pr.fly'] } } } } },
      'github',
    ],
  ];
  for (const [raw, service] of cases) {
    const err = assertThrows(() => validateConfig(raw), SandboxError);
    assertEquals(err.code, 2);
    const lines = err.message.split('\n');
    assertEquals(lines.length, 2);
    assertStringIncludes(lines[0], 'unknown group');
    assertEquals(
      lines[1],
      `Run "devc-sbx policy ${service}" for each group's meaning and rules.`,
    );
  }
  // A group of the other GitHub level says where it goes, with no pointer.
  const err = assertThrows(
    () => validateConfig({ services: { github: { allow: ['repo.read'] } } }),
    SandboxError,
  );
  assertEquals(err.message.includes('\n'), false);
});

Deno.test('every group of both catalogs has a description, and only they do', () => {
  for (
    const [name, c] of [['jira', CATALOGS.jira], [
      'github',
      GITHUB_CATALOG,
    ]] as const
  ) {
    assertEquals(
      Object.keys(c.descriptions).sort(),
      Object.keys(c.groups).sort(),
      name,
    );
    for (const g of catalogGroups(name)) {
      const d = groupDescription(name, g);
      assertEquals(
        d !== '' && d.length <= 70 && !d.includes('\n') &&
          /^[a-z]/.test(d) && !d.endsWith('.'),
        true,
        `${name} ${g}: "${d}"`,
      );
    }
  }
  // Catalog order (the file's), GitHub's by level.
  assertEquals(catalogGroups('jira')[0], 'issue.read');
  assertEquals(catalogGroups('github', 'account'), [
    'user.read',
    'search.read',
  ]);
  assertEquals(catalogGroups('github', 'repo')[0], 'repo.read');
  assertEquals(
    catalogGroups('github').length,
    Object.keys(GITHUB_CATALOG.groups).length,
  );
});

Deno.test('pushDefaultBranch: false or { branch, force? }; the old "default" push rule is refused with its rewrite', () => {
  const repo = (entry: unknown) =>
    validateConfig({ services: { github: { repos: { 'o/r': entry } } } })
      .services.github.repos['o/r'];
  assertEquals(repo({ pushDefaultBranch: false }), {
    pushDefaultBranch: false,
  });
  assertEquals(repo({ pushDefaultBranch: { branch: 'main' } }), {
    pushDefaultBranch: { branch: 'main' },
  });
  assertEquals(
    repo({ pushDefaultBranch: { branch: 'trunk', force: false } }),
    { pushDefaultBranch: { branch: 'trunk', force: false } },
  );
  const message = (entry: unknown) => {
    const err = assertThrows(
      () =>
        validateConfig({ services: { github: { repos: { 'o/r': entry } } } }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    return err.message;
  };
  // Neither true nor a bare name: the branch is named in an object.
  for (const v of [true, 'main', [], { force: true }]) {
    assertStringIncludes(
      message({ pushDefaultBranch: v }),
      'pushDefaultBranch',
    );
  }
  assertStringIncludes(
    message({ pushDefaultBranch: { branch: 'main', delete: true } }),
    'pushDefaultBranch.delete: unknown key',
  );
  assertStringIncludes(
    message({ pushDefaultBranch: { branch: 'main', force: 'yes' } }),
    'pushDefaultBranch.force',
  );
  // The old form: no silent migration, the message gives the replacement.
  assertStringIncludes(
    message({ push: [{ branch: '*' }, { branch: 'main', default: true }] }),
    'push[1].default: "default" is no longer a push rule setting; the default branch has its own key: replace this rule with "pushDefaultBranch": {"branch":"main"}',
  );
  assertStringIncludes(
    message({ push: [{ branch: 'main', default: true, force: true }] }),
    '"pushDefaultBranch": {"branch":"main","force":true}',
  );
  assertStringIncludes(
    message({ push: [{ branch: '*', default: false }] }),
    'push[0].default: "default" is no longer a push rule setting; remove it',
  );
});

// ---- ${localEnv:NAME} in services.github.repos keys and services values ----

/** Writes the global config `raw` and the global `.env` (`env`, and `.env.local` when given). */
async function globalWithEnv(
  home: string,
  raw: unknown,
  env: string | null,
  local?: string,
): Promise<void> {
  const dir = `${home}/.config/devc-sbx`;
  await Deno.mkdir(dir, { recursive: true });
  await Deno.writeTextFile(`${dir}/config.jsonc`, JSON.stringify(raw));
  if (env !== null) await Deno.writeTextFile(`${dir}/.env`, env);
  if (local !== undefined) await Deno.writeTextFile(`${dir}/.env.local`, local);
}

function githubRepos(repos: unknown, profiles?: unknown): unknown {
  return {
    services: {
      github: profiles === undefined ? { repos } : { profiles, repos },
    },
  };
}

async function loadMessage(home: string): Promise<string> {
  const err = await assertRejects(() => loadConfig(home), SandboxError);
  assertEquals(err.code, 2, err.message);
  return err.message;
}

const GLOBAL_ENV_FILES =
  '~/.config/devc-sbx/.env, ~/.config/devc-sbx/.env.local';

const JIRA_OK = {
  credential: { source: { file: '~/.config/devc-sbx/jira-token' } },
  site: 'yourcompany.atlassian.net',
  email: 'you@example.com',
  allow: ['issue.read'],
};

/** A config with `services.jira`, `over` replacing keys of a valid block. */
function jiraWith(over: Record<string, unknown>): unknown {
  return { services: { jira: { ...JIRA_OK, ...over } } };
}

Deno.test('${localEnv:NAME} in a repo key: one and two variables, a profile, use, a wildcard', async () => {
  await withTemp(async (home) => {
    const profiles = {
      work: { allow: ['repo.read'], push: [{ branch: '*' }] },
    };
    await globalWithEnv(
      home,
      githubRepos({
        'deephaven/deephaven-core': {},
        '${localEnv:GITHUB_USER}/deephaven-core': 'work',
        '${localEnv:ORG}/${localEnv:PREFIX}-api': {
          use: 'work',
          workflows: true,
        },
        '${localEnv:ORG}/*': { allow: ['repo.read'] },
      }, profiles),
      'GITHUB_USER=bmingles\nORG=acme\nPREFIX=svc\nUNUSED=a b/*\n',
    );
    const { config } = await loadConfig(home);
    assertEquals(
      config,
      validateConfig(githubRepos({
        'deephaven/deephaven-core': {},
        'bmingles/deephaven-core': 'work',
        'acme/svc-api': { use: 'work', workflows: true },
        'acme/*': { allow: ['repo.read'] },
      }, profiles)),
    );
    // loadConfigOrDefaults and loadSandboxConfig without a home substitute too.
    assertEquals(
      Object.keys(
        (await loadSandboxConfig(home, null)).config.services.github.repos,
      ),
      Object.keys(config.services.github.repos),
    );
    assertEquals(
      Object.keys((await loadConfigOrDefaults(home)).services.github.repos),
      Object.keys(config.services.github.repos),
    );
  });
});

Deno.test('${localEnv:NAME}: two keys resolving to one repo are "listed twice", naming both as written', async () => {
  await withTemp(async (home) => {
    await globalWithEnv(
      home,
      githubRepos({ '${localEnv:U}/x': {}, 'bmingles/X': {} }),
      'U=bmingles\n',
    );
    assertEquals(
      await loadMessage(home),
      'config.jsonc: services.github.repos."bmingles/X": listed twice (also as "${localEnv:U}/x"); repo names ignore case',
    );
    // A later error in a substituted entry names the key as written.
    await globalWithEnv(home, githubRepos({ '${localEnv:U}': {} }), 'U=me\n');
    assertEquals(
      await loadMessage(home),
      'config.jsonc: services.github.repos."${localEnv:U}": not owner/repo or owner/<prefix>*',
    );
    await globalWithEnv(
      home,
      githubRepos({ '${localEnv:U}/x': { push: 'no' } }),
      'U=me\n',
    );
    assertStringIncludes(
      await loadMessage(home),
      'config.jsonc: services.github.repos."${localEnv:U}/x".push:',
    );
  });
});

Deno.test('${localEnv:NAME}: every error row, exact', async () => {
  await withTemp(async (home) => {
    const k = (key: string) => `config.jsonc: services.github.repos."${key}": `;
    // undefined
    await globalWithEnv(home, githubRepos({ '${localEnv:U}/x': {} }), null);
    assertEquals(
      await loadMessage(home),
      `${
        k('${localEnv:U}/x')
      }\${localEnv:U} is not defined; set U in one of ${GLOBAL_ENV_FILES}`,
    );
    // empty, named by the file that set it last
    await globalWithEnv(
      home,
      githubRepos({ '${localEnv:U}/x': {} }),
      'U=me\n',
      'U=\n',
    );
    assertEquals(
      await loadMessage(home),
      `${
        k('${localEnv:U}/x')
      }\${localEnv:U} is empty in ~/.config/devc-sbx/.env.local`,
    );
    await Deno.remove(`${home}/.config/devc-sbx/.env.local`);
    // bad value
    await globalWithEnv(
      home,
      githubRepos({ '${localEnv:U}/x': {} }),
      'U=a b\n',
    );
    assertEquals(
      await loadMessage(home),
      `${
        k('${localEnv:U}/x')
      }\${localEnv:U} is "a b" (from ~/.config/devc-sbx/.env); a value here may only hold letters, digits, ".", "_" and "-"`,
    );
    // bad form
    for (
      const [key, text] of [
        ['${localEnv:U:me}/x', '${localEnv:U:me}'],
        ['${env:U}/x', '${env:U}'],
        ['${localEnv:}/x', '${localEnv:}'],
        ['${localEnv:a.b}/x', '${localEnv:a.b}'],
        ['${localEnv:1U}/x', '${localEnv:1U}'],
        ['${localEnv:U/x', '${localEnv:U/x'],
        ['o/${x}', '${x}'],
      ]
    ) {
      await globalWithEnv(home, githubRepos({ [key]: {} }), 'U=me\n');
      assertEquals(
        await loadMessage(home),
        `${
          k(key)
        }"${text}" is not a variable devc-sbx substitutes here; write \${localEnv:NAME} (NAME: letters, digits and _), set in ${GLOBAL_ENV_FILES}`,
      );
    }
    // empty in a value, at the value's key path
    await globalWithEnv(home, jiraWith({ site: '${localEnv:S}' }), 'S=\n');
    assertEquals(
      await loadMessage(home),
      'config.jsonc: services.jira.site: ${localEnv:S} is empty in ~/.config/devc-sbx/.env',
    );
    // bad form in a value that also holds ${localEnv:…}
    for (const text of ['${env:U}', '${localEnv:U:d}']) {
      await globalWithEnv(
        home,
        jiraWith({ email: `\${localEnv:U}${text}` }),
        'U=me\n',
      );
      assertEquals(
        await loadMessage(home),
        `config.jsonc: services.jira.email: "${text}" is not a variable devc-sbx substitutes here; write \${localEnv:NAME} (NAME: letters, digits and _), set in ${GLOBAL_ENV_FILES}`,
      );
    }
    // outside services values and repo keys
    const outside: [unknown, string][] = [
      [{ image: '${localEnv:U}' }, 'image'],
      [{ workspace: { mode: '${localEnv:U}' } }, 'workspace.mode'],
      [{ egress: { public: ['a', '${localEnv:U}.com'] } }, 'egress.public[1]'],
      [
        githubRepos({}, { '${localEnv:U}': {} }),
        'services.github.profiles."${localEnv:U}"',
      ],
      [{ services: { '${localEnv:U}': {} } }, 'services."${localEnv:U}"'],
    ];
    for (const [raw, path] of outside) {
      await globalWithEnv(home, raw, 'U=me\n');
      assertEquals(
        await loadMessage(home),
        `config.jsonc: ${path}: \${localEnv:…} is substituted only in services values and services.github.repos keys`,
      );
    }
  });
});

Deno.test('${localEnv:NAME}: several undefined names in one error, a line each, before any other check', async () => {
  await withTemp(async (home) => {
    await globalWithEnv(
      home,
      {
        herdr: 'never',
        ...(githubRepos({
          '${localEnv:A}/x': {},
          '${localEnv:A}/y': {},
          '${localEnv:B}/${localEnv:C}': {},
          '${localEnv:D}/z': {},
        }) as object),
      },
      'D=ok\n',
    );
    const k = (key: string) => `config.jsonc: services.github.repos."${key}": `;
    assertEquals(
      await loadMessage(home),
      [
        `${
          k('${localEnv:A}/x')
        }\${localEnv:A} is not defined; set A in one of ${GLOBAL_ENV_FILES}`,
        `${
          k('${localEnv:B}/${localEnv:C}')
        }\${localEnv:B} is not defined; set B in one of ${GLOBAL_ENV_FILES}`,
        `${
          k('${localEnv:B}/${localEnv:C}')
        }\${localEnv:C} is not defined; set C in one of ${GLOBAL_ENV_FILES}`,
      ].join('\n'),
    );
  });
});

Deno.test('${localEnv:NAME}: a value of *, a/b, "a b" or empty never reaches repo validation', async () => {
  await withTemp(async (home) => {
    for (const value of ['*', 'a/b', 'a b', '', 'x*', '..*']) {
      await globalWithEnv(
        home,
        githubRepos({ 'acme/${localEnv:R}': {} }),
        `R=${value}\n`,
      );
      const msg = await loadMessage(home);
      assertStringIncludes(
        msg,
        value === ''
          ? 'is empty in ~/.config/devc-sbx/.env'
          : `\${localEnv:R} is "${value}" (from ~/.config/devc-sbx/.env)`,
      );
    }
  });
});

Deno.test("${localEnv:NAME}: the terminal's environment is never read", async () => {
  await withTemp(async (home) => {
    await globalWithEnv(
      home,
      githubRepos({ '${localEnv:DEVC_SBX_TEST_USER}/x': {} }),
      'OTHER=1\n',
    );
    Deno.env.set('DEVC_SBX_TEST_USER', 'fromshell');
    try {
      assertStringIncludes(
        await loadMessage(home),
        '${localEnv:DEVC_SBX_TEST_USER} is not defined',
      );
    } finally {
      Deno.env.delete('DEVC_SBX_TEST_USER');
    }
  });
});

Deno.test('${localEnv:NAME}: the .env files are read only when the config uses a variable', async () => {
  await withTemp(async (home) => {
    await globalWithEnv(home, githubRepos({ 'o/r': {} }), 'not a line\n');
    assertEquals(
      Object.keys((await loadConfig(home)).config.services.github.repos),
      ['o/r'],
    );
    await globalWithEnv(home, githubRepos({ '${localEnv:U}/r': {} }), 'nope\n');
    assertEquals(
      await loadMessage(home),
      '~/.config/devc-sbx/.env:1: not NAME=value',
    );
  });
});

Deno.test('${localEnv:NAME} in services values: Jira, mixed text, custom services, credentials, profiles', async () => {
  await withTemp(async (home) => {
    const written = {
      services: {
        github: {
          profiles: {
            work: {
              allow: ['repo.read'],
              push: [{ branch: '${localEnv:BR}/*' }],
            },
          },
          repos: {
            'o/a': '${localEnv:PROFILE}',
            'o/b': { use: '${localEnv:PROFILE}' },
          },
        },
        jira: {
          credential: { source: { file: '${localEnv:TOKEN_FILE}' } },
          site: '${localEnv:JIRA_SITE}',
          email: '${localEnv:USER}@${localEnv:DOMAIN}',
          allow: ['${localEnv:GROUP}'],
        },
        sentry: {
          credential: {
            source: { command: ['pass', '${localEnv:PASS_ENTRY}'] },
            target: { env: 'SENTRY_AUTH_TOKEN' },
          },
          hosts: ['${localEnv:SENTRY_HOST}'],
          allow: [{
            methods: ['GET'],
            paths: ['/api/0/projects/${localEnv:ORG}/**'],
          }],
        },
      },
    };
    await globalWithEnv(
      home,
      written,
      [
        'BR=agent',
        'PROFILE=work',
        'TOKEN_FILE=~/.config/devc-sbx/jira-token',
        'JIRA_SITE=yourcompany.atlassian.net',
        'USER=me',
        'DOMAIN=example.com',
        'GROUP=issue.read',
        'PASS_ENTRY=work/sentry token',
        'SENTRY_HOST=sentry.io',
        'ORG=acme',
      ].join('\n') + '\n',
    );
    const resolved = {
      services: {
        github: {
          profiles: {
            work: { allow: ['repo.read'], push: [{ branch: 'agent/*' }] },
          },
          repos: { 'o/a': 'work', 'o/b': { use: 'work' } },
        },
        jira: {
          credential: { source: { file: '~/.config/devc-sbx/jira-token' } },
          site: 'yourcompany.atlassian.net',
          email: 'me@example.com',
          allow: ['issue.read'],
        },
        sentry: {
          credential: {
            source: { command: ['pass', 'work/sentry token'] },
            target: { env: 'SENTRY_AUTH_TOKEN' },
          },
          hosts: ['sentry.io'],
          allow: [{ methods: ['GET'], paths: ['/api/0/projects/acme/**'] }],
        },
      },
    };
    const { config } = await loadConfig(home);
    assertEquals(config, validateConfig(resolved));
    assertEquals(await loadConfigOrDefaults(home), config);
    assertEquals((await loadSandboxConfig(home, null)).config, config);
  });
});

Deno.test('${localEnv:NAME} in services values: the result is checked as if written; any text passes substitution', async () => {
  await withTemp(async (home) => {
    const literal = (raw: unknown) =>
      assertThrows(() => validateConfig(raw), SandboxError).message;
    // The field's own message, at its key path.
    for (
      const [over, value] of [
        [{ site: '${localEnv:V}' }, 'https://x.atlassian.net'],
        [{ email: '${localEnv:V}' }, 'a b@example.com'],
        [{ allow: ['${localEnv:V}'] }, 'issue.*'],
      ] as const
    ) {
      await globalWithEnv(home, jiraWith(over), `V=${value}\n`);
      const written = JSON.parse(
        JSON.stringify(over).replace('${localEnv:V}', value),
      );
      assertEquals(await loadMessage(home), literal(jiraWith(written)));
    }
    const sentry = (host: string) => ({
      services: {
        sentry: {
          credential: { source: { env: 'T' }, target: {} },
          hosts: [host],
        },
      },
    });
    await globalWithEnv(home, sentry('${localEnv:V}'), 'V=Foo.com\n');
    const msg = await loadMessage(home);
    assertEquals(msg, literal(sentry('Foo.com')));
    assertStringIncludes(msg, 'services.sentry.hosts');
    // @, /, ~, * and spaces are not refused by substitution (only repo keys keep the name rule).
    for (const value of ['a@b', 'a/b', '~/x', '*', 'a b']) {
      await globalWithEnv(
        home,
        jiraWith({ email: '${localEnv:V}' }),
        `V=${value}\n`,
      );
      const m = await loadConfig(home).then(() => '', (e) => e.message);
      assert(!m.includes('a value here may only hold'), m);
      assert(!m.includes('${localEnv:V}'), m);
    }
  });
});

Deno.test('${localEnv:NAME}: undefined names in a value and a repo key, one error', async () => {
  await withTemp(async (home) => {
    await globalWithEnv(
      home,
      {
        services: {
          github: { repos: { '${localEnv:A}/x': {} } },
          jira: {
            ...JIRA_OK,
            site: '${localEnv:B}',
            email: '${localEnv:A}@x.com',
          },
        },
      },
      null,
    );
    assertEquals(
      await loadMessage(home),
      [
        `config.jsonc: services.github.repos."\${localEnv:A}/x": \${localEnv:A} is not defined; set A in one of ${GLOBAL_ENV_FILES}`,
        `config.jsonc: services.jira.site: \${localEnv:B} is not defined; set B in one of ${GLOBAL_ENV_FILES}`,
      ].join('\n'),
    );
  });
});

Deno.test('${localEnv:NAME} in services values: one pass, other ${…} left as written, the environment never read, no read without a variable', async () => {
  await withTemp(async (home) => {
    const command = (argv: string[]) => ({
      services: { github: { credential: { source: { command: argv } } } },
    });
    // A value holding ${localEnv:B} is not substituted again.
    await globalWithEnv(
      home,
      command(['echo', '${localEnv:A}']),
      'A=${localEnv:B}\nB=no\n',
    );
    assertEquals(
      (await loadConfig(home)).config.services.github.credential.source,
      { command: ['echo', '${localEnv:B}'] },
    );
    // A string with only another ${…}: as written, and no .env read (.env is a directory).
    const dir = `${home}/.config/devc-sbx`;
    await Deno.remove(`${dir}/.env`);
    await Deno.mkdir(`${dir}/.env`);
    await globalWithEnv(home, command(['sh', '-c', 'echo ${HOME}']), null);
    assertEquals(
      (await loadConfig(home)).config.services.github.credential.source,
      { command: ['sh', '-c', 'echo ${HOME}'] },
    );
    await Deno.remove(`${dir}/.env`);
    // The terminal's environment is never read.
    await globalWithEnv(
      home,
      jiraWith({ site: '${localEnv:DEVC_SBX_TEST_SITE}' }),
      'OTHER=1\n',
    );
    Deno.env.set('DEVC_SBX_TEST_SITE', 'yourcompany.atlassian.net');
    try {
      assertStringIncludes(
        await loadMessage(home),
        'services.jira.site: ${localEnv:DEVC_SBX_TEST_SITE} is not defined',
      );
    } finally {
      Deno.env.delete('DEVC_SBX_TEST_SITE');
    }
  });
});

Deno.test('workspace.repos: owner/repo to a path in the workspace; bad keys and paths are refused naming them', () => {
  const repos = { 'acme/api': 'tools/api', 'acme/web': 'web' };
  assertEquals(validateConfig({ workspace: { repos } }).workspace.repos, repos);
  const refused = (bad: unknown) => {
    const err = assertThrows(
      () => validateConfig({ workspace: { repos: bad } }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    return err.message.replace('config.jsonc: workspace.repos', '');
  };
  assertEquals(refused({ acme: 'x' }), '."acme": not owner/repo');
  assertEquals(
    refused({ 'acme/*': 'x' }),
    '."acme/*": must name one repo (no *)',
  );
  assertEquals(
    refused({ 'acme/api': 'a', 'Acme/API': 'b' }),
    '."Acme/API": listed twice (also as "acme/api"); repo names ignore case',
  );
  assertEquals(
    refused({ 'acme/api': '/workspaces/api' }),
    '."acme/api": "/workspaces/api" must be relative to the workspace, such as "tools/api"',
  );
  assertEquals(
    refused({ 'acme/api': 'tools/' }),
    '."acme/api": "tools/" must name the checkout itself, such as "tools/api"',
  );
  for (const p of ['.', '..', '../x', 'a/../b', 'a//b', 'a/.git', './a']) {
    assertEquals(
      refused({ 'acme/api': p }),
      `."acme/api": "${p}" must be a plain path (no //, ., .. or .git)`,
    );
  }
  assertEquals(
    refused({ 'acme/api': 'a\nb' }),
    '."acme/api": must not contain a control character',
  );
  assertEquals(
    refused({ 'acme/api': '' }),
    '."acme/api": must be a non-empty string',
  );
  assertEquals(
    refused({ 'acme/api': 'x', 'acme/web': 'x' }),
    '."acme/web": "x" is also the path of "acme/api"',
  );
  assertEquals(
    refused({ 'acme/api': 'tools', 'acme/web': 'tools/web' }),
    '."acme/web": "tools/web" and "tools" (of "acme/api") are one inside the other',
  );
});
