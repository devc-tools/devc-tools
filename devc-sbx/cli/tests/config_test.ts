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
  unsafeWarning,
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
    egress: { mode: 'open', private: 'deny', allow: [], deny: [] },
    git: {},
    herdr: true,
    image: DEFAULT_IMAGE,
    workspace: { mode: 'bind', target: '/workspaces' },
    unsafe: [],
    services: { github: { repos: {}, unlisted: 'refuse' } },
  });
});

Deno.test('the starter config validates and equals the defaults', () => {
  assertEquals(parseConfig(STARTER_CONFIG, 'starter'), validateConfig({}));
});

Deno.test('the starter config lists the sandbox settings, unsafe last, then services', () => {
  const keys = [...STARTER_CONFIG.matchAll(/^ {2}(?:\/\/ )?"([a-z]+)":/gm)]
    .map((m) => m[1]);
  assertEquals(keys, [
    'agents',
    'egress',
    'git',
    'herdr',
    'image',
    'workspace',
    'unsafe',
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
      "egress": { "mode": "allowlist", "allow": ["Registry.npmjs.org", "*.pypi.org"] },
      "git": { "name": "A B", "email": "a@b.c" },
      "herdr": false,
      "image": "ubuntu:24.04",
      "workspace": { "mode": "bind", "target": "host" },
      "services": {
        "github": {
          "repos": {
            "o/r": { "push": [{ "branch": "*", "force": true }, { "branch": "main", "default": true }],
                     "tags": [{ "tag": "v*", "delete": true }], "workflows": true },
            "o/other": { "read": false },
          },
          "unlisted": "anonymous",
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
  assertEquals(c.services.github.repos['o/other'], { read: false });
  assertEquals(c.services.github.unlisted, 'anonymous');
  assertEquals(c.egress, {
    mode: 'allowlist',
    private: 'deny',
    allow: ['registry.npmjs.org', '*.pypi.org'],
    deny: [],
  });
  assertEquals(c.agents, ['claude', 'pi']);
  assertEquals(c.herdr, false);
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
  refuses(
    { services: { github: { unlisted: 'allow' } } },
    'services.github.unlisted',
  );
  refuses({ egress: { mode: 'closed' } }, 'egress.mode');
  refuses({ egress: { allow: ['a b'] } }, 'egress.allow[0]');
  refuses({ agents: ['claude', 'claude'] }, 'agents');
  refuses({ agents: ['gpt'] }, 'agents[0]');
  refuses({ herdr: 'yes' }, 'herdr');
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
    () => parseConfig('{\n  "herdr": true,,\n}', '/c.jsonc'),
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
    await Deno.writeTextFile(first.path, '{ "herdr": false }');
    assertEquals((await initConfig(home)).wrote, false);
    assertEquals(await Deno.readTextFile(first.path), '{ "herdr": false }');
  });
});

Deno.test('only the default profile resolves to a config path', () => {
  assertEquals(
    configPathForProfile('default', '/h'),
    '/h/.config/devc-sbx/config.jsonc',
  );
  assertThrows(() => configPathForProfile('work', '/h'), SandboxError);
});

Deno.test('egress: private, deny and host:port entries', () => {
  const c = validateConfig({
    egress: {
      mode: 'open',
      private: 'allow',
      allow: [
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
    mode: 'open',
    private: 'allow',
    allow: [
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
  refuses({ egress: { private: 'sometimes' } }, 'egress.private');
  refuses({ egress: { private: true } }, 'egress.private');
  refuses({ egress: { allow: ['a.com', 'a.com:0'] } }, 'egress.allow[1]');
  refuses({ egress: { allow: ['a.com:65536'] } }, 'egress.allow[0]');
  refuses({ egress: { allow: ['a.com:080'] } }, 'egress.allow[0]');
  refuses({ egress: { allow: ['*:443'] } }, 'egress.allow[0]');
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

Deno.test('unsafe: the four values; others and duplicates name unsafe[i]; the warning', () => {
  assertEquals(
    validateConfig({
      unsafe: ['network', 'privileged', 'sys-admin', 'docker-socket'],
    }).unsafe,
    ['network', 'privileged', 'sys-admin', 'docker-socket'],
  );
  refuses({ unsafe: ['network', 'nope'] }, 'unsafe[1]');
  refuses({ unsafe: [3] }, 'unsafe[0]');
  refuses({ unsafe: ['network', 'network'] }, 'unsafe[1]');
  refuses({ unsafe: 'network' }, 'unsafe');
  assertEquals(unsafeWarning([]), null);
  assertEquals(
    unsafeWarning(['network', 'privileged', 'sys-admin', 'docker-socket']),
    'devc-sbx: WARNING: sandbox protections are off (config "unsafe"): network (the sandbox can bypass the proxy), privileged (the sandbox can take over the Docker host), sys-admin (the sandbox can remount and escape more easily), docker-socket (the sandbox controls Docker on this machine and can read your credentials)',
  );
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
