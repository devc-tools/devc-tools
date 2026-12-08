import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from '@std/assert';
import {
  DEFAULT_IMAGE,
  initConfig,
  loadConfig,
  parseConfig,
  reservedRootOf,
  STARTER_CONFIG,
  validateConfig,
} from '../config.ts';
import { SandboxError } from '../errors.ts';
import { configPathForProfile } from '../paths.ts';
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
    egress: { allow: ['*'], deny: [] },
    git: {},
    image: DEFAULT_IMAGE,
    workspace: { mode: 'bind', target: '/workspaces' },
    services: {
      github: {
        credential: { command: ['gh', 'auth', 'token'] },
        repos: {},
      },
    },
  });
});

Deno.test('the starter config validates and equals the defaults', () => {
  assertEquals(parseConfig(STARTER_CONFIG, 'starter'), validateConfig({}));
});

Deno.test('the starter config lists the sandbox settings, then services', () => {
  const keys = [...STARTER_CONFIG.matchAll(/^ {2}(?:\/\/ )?"([a-z]+)":/gm)]
    .map((m) => m[1]);
  assertEquals(keys, [
    'agents',
    'egress',
    'git',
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

Deno.test('the old top-level github and paths keys are refused with where they went', () => {
  const github = assertThrows(
    () => validateConfig({ github: { repos: {} } }),
    SandboxError,
  );
  assertEquals(github.code, 2);
  assertStringIncludes(github.message, 'config: github: moved');
  assertStringIncludes(github.message, '"services": { "github"');
  const paths = assertThrows(
    () => validateConfig({ paths: { target: '/workspaces' } }),
    SandboxError,
  );
  assertEquals(paths.code, 2);
  assertStringIncludes(paths.message, 'config: paths: renamed');
  assertStringIncludes(paths.message, '"workspace": { "target"');
  refuses({ services: { jira: {} } }, 'services.jira');
  refuses({ services: [] }, 'services');
});

Deno.test('a full config is kept as written', () => {
  const c = parseConfig(
    `{
      // comments and trailing commas are fine
      "agents": ["claude", "pi"],
      "egress": { "allow": ["Registry.npmjs.org", "*.pypi.org"] },
      "git": { "name": "A B", "email": "a@b.c" },
      "image": "ubuntu:24.04",
      "workspace": { "mode": "bind", "target": "host" },
      "services": {
        "github": {
          "credential": { "env": "GH_SBX_TOKEN" },
          "repos": {
            "o/r": { "push": [{ "branch": "*", "force": true }, { "branch": "main", "default": true }],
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
    { branch: 'main', default: true },
  ]);
  assertEquals(c.services.github.repos['o/r'].workflows, true);
  assertEquals(c.services.github.repos['o/other'], {});
  assertEquals(c.services.github.credential, { env: 'GH_SBX_TOKEN' });
  assertEquals(c.egress, {
    allow: ['registry.npmjs.org', '*.pypi.org'],
    deny: [],
  });
  assertEquals(c.agents, ['claude', 'pi']);
  assertEquals(c.git, { name: 'A B', email: 'a@b.c' });
  assertEquals(c.image, 'ubuntu:24.04');
  assertEquals(c.workspace, { mode: 'bind', target: 'host' });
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
          repos: { 'o/r': { push: [{ branch: 'm*', default: true }] } },
        },
      },
    },
    'push[0].branch',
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
    'services.github.repos["o/r"].workflows',
  );
  refuses({ egress: { allow: ['a b'] } }, 'egress.allow[0]');
  refuses({ agents: ['claude', 'claude'] }, 'agents');
  refuses({ agents: ['gpt'] }, 'agents[0]');
  refuses({ git: { name: 'a\nb' } }, 'git.name');
  refuses({ git: { user: 'x' } }, 'git.user');
  refuses({ image: 'a b' }, 'image');
});

Deno.test('clones is refused with the removal message', () => {
  for (const v of [{}, { path: '/clones' }, { volume: 'shared' }, 'x', null]) {
    const err = assertThrows(
      () => validateConfig({ clones: v }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'config: clones: removed; agents clone into the workspace now (see the README); remove this key',
    );
  }
});

Deno.test('a JSONC syntax error names the file and line', () => {
  const err = assertThrows(
    () => parseConfig('{\n  "image": "x",,\n}', '/c.jsonc'),
    SandboxError,
  );
  assertEquals(err.code, 2);
  assertEquals(err.message.startsWith('/c.jsonc: line 2'), true);
});

Deno.test('a missing config suggests devc-sbx init; init writes once', async () => {
  await withTemp(async (home) => {
    const err = await assertRejects(() => loadConfig(home), SandboxError);
    assertEquals(err.code, 2);
    assertEquals(err.message.includes('devc-sbx init'), true);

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
      allow: [
        '*',
        'Host.Docker.Internal:5432',
        '*.example.com:8443',
        '10.0.0.5:8080',
        '[FD00:0::5]:8080',
        '[::ffff:10.0.0.1]',
        'a.b',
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
    allow: [
      '*',
      'host.docker.internal:5432',
      '*.example.com:8443',
      '10.0.0.5:8080',
      '[fd00::5]:8080',
      '[::ffff:a00:1]',
      'a.b',
    ],
    deny: [
      '*.example.net',
      'metrics.example.org:443',
      '*.github.com',
      'gist.github.com',
    ],
  });
  assertEquals(validateConfig({ egress: { allow: [] } }).egress.allow, []);
  refuses({ egress: { allow: ['*', '*'] } }, 'egress.allow');
  refuses({ egress: { deny: ['*'] } }, 'egress.deny[0]');
  refuses({ egress: { allow: ['a.com', 'a.com:0'] } }, 'egress.allow[1]');
  refuses({ egress: { allow: ['a.com:65536'] } }, 'egress.allow[0]');
  refuses({ egress: { allow: ['a.com:080'] } }, 'egress.allow[0]');
  refuses({ egress: { allow: ['*:443'] } }, 'egress.allow[0]');
  assertStringIncludes(
    (assertThrows(() =>
      validateConfig({ egress: { allow: ['*:443'] } })
    ) as Error)
      .message,
    'takes no port',
  );
  refuses({ egress: { allow: ['10.0.0.0/8'] } }, 'egress.allow[0]');
  refuses({ egress: { allow: ['[fd00::zz]'] } }, 'egress.allow[0]');
  refuses({ egress: { allow: ['[1.2.3.4]'] } }, 'egress.allow[0]');
  refuses({ egress: { deny: ['a.com', 'fd00::5'] } }, 'egress.deny[1]');
  refuses({ egress: { deny: ['GitHub.com'] } }, 'egress.deny[0]');
  refuses({ egress: { deny: ['api.github.com:443'] } }, 'egress.deny[0]');
  refuses({ egress: { deny: ['uploads.github.com'] } }, 'egress.deny[0]');
  refuses({ egress: { deny: 'a.com' } }, 'egress.deny');
  refuses({ egress: { block: [] } }, 'egress.block');
  const err = assertThrows(() =>
    validateConfig({ egress: { allow: ['fd00::5:80'] } })
  ) as Error;
  assertStringIncludes(err.message, 'in brackets');
});

Deno.test('herdr is refused with the removal message', () => {
  for (const v of [true, false]) {
    const err = assertThrows(
      () => validateConfig({ herdr: v }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'config: herdr: removed; every sandbox is a Herdr machine now (see the README); remove this key',
    );
  }
});

Deno.test('unsafe is refused with the removal message', () => {
  for (const v of [[], ['network'], 'network', null]) {
    const err = assertThrows(
      () => validateConfig({ unsafe: v }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'config: unsafe: removed; the refusals it lifted are permanent now (see the README); remove this key',
    );
  }
});

Deno.test('workspace.target: /workspaces by default; "host" or a plain absolute path off the reserved roots', () => {
  assertEquals(validateConfig({ workspace: {} }).workspace, {
    mode: 'bind',
    target: '/workspaces',
  });
  assertEquals(
    validateConfig({ workspace: { target: 'host' } }).workspace,
    { mode: 'bind', target: 'host' },
  );
  assertEquals(
    validateConfig({ workspace: { target: '/workspaces' } }).workspace,
    { mode: 'bind', target: '/workspaces' },
  );
  assertEquals(
    validateConfig({ workspace: { target: '/srv/code/' } }).workspace,
    { mode: 'bind', target: '/srv/code' },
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
    ]
  ) {
    refuses({ workspace: { target: reserved } }, 'workspace.target');
  }
  assertEquals(reservedRootOf('/lib32/x'), '/lib*');
  assertEquals(reservedRootOf('/workspaces'), null);
  assertEquals(reservedRootOf('/srv/etc'), null);
});

Deno.test('workspace.mode: bind by default, or volume; "host" is for bind mode only', () => {
  assertEquals(validateConfig({}).workspace.mode, 'bind');
  assertEquals(
    validateConfig({ workspace: { mode: 'bind' } }).workspace,
    { mode: 'bind', target: '/workspaces' },
  );
  assertEquals(
    validateConfig({ workspace: { mode: 'volume' } }).workspace,
    { mode: 'volume', target: '/workspaces' },
  );
  assertEquals(
    validateConfig({ workspace: { mode: 'volume', target: '/srv/ws' } })
      .workspace,
    { mode: 'volume', target: '/srv/ws' },
  );
  assertEquals(
    validateConfig({ workspace: { mode: 'bind', target: 'host' } }).workspace,
    { mode: 'bind', target: 'host' },
  );
  for (const bad of ['Bind', 'clone', '', 3, null]) {
    const err = assertThrows(
      () => validateConfig({ workspace: { mode: bad } }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      'config: workspace.mode: must be "bind" or "volume"',
    );
  }
  const host = assertThrows(
    () => validateConfig({ workspace: { mode: 'volume', target: 'host' } }),
    SandboxError,
  );
  assertEquals(host.code, 2);
  assertEquals(
    host.message,
    'config: workspace.target: "host" is for bind mode only; a volume workspace is mounted at a path (default /workspaces)',
  );
  refuses(
    { workspace: { mode: 'volume', target: '/etc/x' } },
    'workspace.target',
  );
});

Deno.test("egress.mode, egress.private, a repo's read and unlisted are refused with the contract's messages", () => {
  const msg = (raw: unknown) => {
    const err = assertThrows(() => validateConfig(raw), SandboxError);
    assertEquals(err.code, 2);
    return err.message;
  };
  for (const mode of ['open', 'allowlist']) {
    assertEquals(
      msg({ egress: { mode } }),
      'config: egress.mode: removed; "allow": ["*"] is open, a list without "*" an allowlist; remove this key',
    );
  }
  for (const priv of ['deny', 'allow']) {
    assertStringIncludes(
      msg({ egress: { private: priv } }),
      'config: egress.private: removed; private addresses are reached only through an exact host:port in "allow"',
    );
  }
  for (const read of [true, false]) {
    assertEquals(
      msg({ services: { github: { repos: { 'o/r': { read } } } } }),
      'config: services.github.repos["o/r"].read: removed; a listed repo can always be fetched; remove this key',
    );
  }
  for (const unlisted of ['refuse', 'anonymous', 'allow']) {
    assertEquals(
      msg({ services: { github: { unlisted } } }),
      'config: services.github.unlisted: removed; repos not listed follow "egress" (public ones open with "*", refused with an allowlist); remove this key',
    );
  }
});

Deno.test('services.github.credential: one of env, file or command', () => {
  const cred = (credential: unknown) =>
    validateConfig({ services: { github: { credential } } }).services.github
      .credential;
  assertEquals(cred({ env: 'GH_SBX_TOKEN' }), { env: 'GH_SBX_TOKEN' });
  assertEquals(cred({ file: '~/.config/devc-sbx/gh-token' }), {
    file: '~/.config/devc-sbx/gh-token',
  });
  assertEquals(cred({ file: '/etc/t' }), { file: '/etc/t' });
  assertEquals(cred({ command: ['gh', 'auth', 'token', '--user', 'work'] }), {
    command: ['gh', 'auth', 'token', '--user', 'work'],
  });
  const k = 'services.github.credential';
  refuses({ services: { github: { credential: 'gh auth token' } } }, k);
  refuses({ services: { github: { credential: {} } } }, k);
  refuses(
    { services: { github: { credential: { env: 'A', file: '/x' } } } },
    k,
  );
  refuses(
    { services: { github: { credential: { token: 'ghp_x' } } } },
    `${k}.token`,
  );
  refuses({ services: { github: { credential: { env: 'A-B' } } } }, `${k}.env`);
  refuses({ services: { github: { credential: { env: '' } } } }, `${k}.env`);
  refuses(
    { services: { github: { credential: { file: 'rel/t' } } } },
    `${k}.file`,
  );
  refuses({ services: { github: { credential: { file: '' } } } }, `${k}.file`);
  refuses(
    { services: { github: { credential: { command: [] } } } },
    `${k}.command`,
  );
  refuses(
    { services: { github: { credential: { command: 'gh auth token' } } } },
    `${k}.command`,
  );
  refuses(
    { services: { github: { credential: { command: ['gh', ''] } } } },
    `${k}.command`,
  );
});

Deno.test('services.claude: one credential, a Claude-using agent, none of its hosts denied', () => {
  const claude = (raw: Record<string, unknown>) =>
    validateConfig(raw).services.claude;
  assertEquals(claude({}), undefined);
  assertEquals(
    claude({
      services: { claude: { credential: { file: '~/.config/devc-sbx/t' } } },
    }),
    { credential: { file: '~/.config/devc-sbx/t' } },
  );
  // pi or opencode alone is enough.
  assertEquals(
    claude({
      agents: ['opencode'],
      services: { claude: { credential: { env: 'K' } } },
    }),
    { credential: { env: 'K' } },
  );
  const k = 'services.claude';
  refuses({ services: { claude: {} } }, `${k}.credential`);
  refuses({ services: { claude: { credential: {} } } }, `${k}.credential`);
  refuses(
    { services: { claude: { credential: { env: 'K' }, type: 'oauth' } } },
    `${k}.type`,
  );
  refuses(
    { services: { claude: { credentialCommand: ['x'] } } },
    `${k}.credentialCommand`,
  );
  refuses({ services: { claude: 'x' } }, k);
  refuses(
    { agents: ['copilot'], services: { claude: { credential: { env: 'K' } } } },
    k,
  );
  // Its host is never refused by egress; without services.claude it may be.
  for (
    const d of ['api.anthropic.com', '*.anthropic.com', 'api.anthropic.com:443']
  ) {
    refuses(
      {
        egress: { deny: [d] },
        services: { claude: { credential: { env: 'K' } } },
      },
      'egress.deny[0]',
    );
    validateConfig({ egress: { deny: [d] } });
  }
  validateConfig({
    egress: { deny: ['api.anthropic.com:8443'] },
    services: { claude: { credential: { env: 'K' } } },
  });
  // A top-level "claude" is an unknown key, as any other.
  refuses({ claude: { credential: { env: 'K' } } }, 'claude');
});

Deno.test('services.jira: credential, site and email required; write defaults to false; its hosts never denied', () => {
  const jira = (raw: Record<string, unknown>) =>
    validateConfig({ services: { jira: raw } }).services.jira;
  const ok = {
    credential: { file: '~/.config/devc-sbx/jira-token' },
    site: 'yourcompany.atlassian.net',
    email: 'you@example.com',
  };
  assertEquals(validateConfig({}).services.jira, undefined);
  // The Contracts config, with and without "write".
  assertEquals(jira({ ...ok, write: false }), { ...ok, write: false });
  assertEquals(jira(ok), { ...ok, write: false });
  assertEquals(jira({ ...ok, write: true }), { ...ok, write: true });
  assertEquals(
    parseConfig(
      `{ "services": { "jira": {
        "credential": { "file": "~/.config/devc-sbx/jira-token" }, // env / file / command
        "site": "yourcompany.atlassian.net",
        "email": "you@example.com",
        "write": false // default
      } } }`,
      'contract',
    ).services.jira,
    { ...ok, write: false },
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
  for (const write of ['false', 0, null]) {
    refuses({ services: { jira: { ...ok, write } } }, `${k}.write`);
  }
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
