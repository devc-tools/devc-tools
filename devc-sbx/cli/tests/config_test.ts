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
  resolveCodeRoots,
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
    github: { repos: {}, unlisted: 'refuse' },
    egress: { mode: 'open', private: 'deny', allow: [], deny: [] },
    clones: { path: '/clones', volume: 'per-sandbox' },
    agents: ['claude'],
    herdr: true,
    git: {},
    image: DEFAULT_IMAGE,
    unsafe: [],
    paths: { mode: 'host', codeRoots: [] },
  });
});

Deno.test('the starter config validates and equals the defaults', () => {
  assertEquals(parseConfig(STARTER_CONFIG, 'starter'), validateConfig({}));
});

Deno.test('a full config is kept as written', () => {
  const c = parseConfig(
    `{
      // comments and trailing commas are fine
      "github": {
        "repos": {
          "o/r": { "push": [{ "branch": "*", "force": true }, { "branch": "main", "default": true }],
                   "tags": [{ "tag": "v*", "delete": true }], "workflows": true },
          "o/other": { "read": false },
        },
        "unlisted": "anonymous",
      },
      "egress": { "mode": "allowlist", "allow": ["Registry.npmjs.org", "*.pypi.org"] },
      "clones": { "path": "/work/clones", "volume": "shared" },
      "agents": ["claude", "pi"],
      "herdr": false,
      "git": { "name": "A B", "email": "a@b.c" },
      "image": "ubuntu:24.04",
    }`,
    'x',
  );
  assertEquals(c.github.repos['o/r'].push, [
    { branch: '*', force: true },
    { branch: 'main', default: true },
  ]);
  assertEquals(c.github.repos['o/r'].workflows, true);
  assertEquals(c.github.repos['o/other'], { read: false });
  assertEquals(c.github.unlisted, 'anonymous');
  assertEquals(c.egress, {
    mode: 'allowlist',
    private: 'deny',
    allow: ['registry.npmjs.org', '*.pypi.org'],
    deny: [],
  });
  assertEquals(c.clones, { path: '/work/clones', volume: 'shared' });
  assertEquals(c.agents, ['claude', 'pi']);
  assertEquals(c.herdr, false);
  assertEquals(c.git, { name: 'A B', email: 'a@b.c' });
  assertEquals(c.image, 'ubuntu:24.04');
});

Deno.test('each config error names its key', () => {
  refuses({ extra: 1 }, 'extra');
  // Profiles are not read yet: extends is an unknown key.
  refuses({ extends: 'base' }, 'extends');
  refuses({ github: { repos: { 'not-a-repo': {} } } }, 'not-a-repo');
  refuses({ github: { repos: { 'o/r/x': {} } } }, 'o/r/x');
  refuses({ github: { repos: { 'o/r': {}, 'O/R': {} } } }, 'O/R');
  refuses({ github: { repos: { 'o/r': { pull: [] } } } }, 'pull');
  refuses(
    {
      github: { repos: { 'o/r': { push: [{ branch: 'm*', default: true }] } } },
    },
    'push[0].branch',
  );
  refuses(
    { github: { repos: { 'o/r': { push: [{ branch: 'a b' }] } } } },
    'push[0].branch',
  );
  refuses(
    { github: { repos: { 'o/r': { push: [{ branch: 'x', force: 'yes' }] } } } },
    'push[0].force',
  );
  refuses(
    { github: { repos: { 'o/r': { tags: [{ tag: 'v~1' }] } } } },
    'tags[0].tag',
  );
  refuses(
    { github: { repos: { 'o/r': { tags: [{ branch: 'x' }] } } } },
    'tags[0]',
  );
  refuses(
    { github: { repos: { 'o/r': { workflows: 'yes' } } } },
    'github.repos["o/r"].workflows',
  );
  refuses({ github: { unlisted: 'allow' } }, 'github.unlisted');
  refuses({ egress: { mode: 'closed' } }, 'egress.mode');
  refuses({ egress: { allow: ['a b'] } }, 'egress.allow[0]');
  refuses({ clones: { path: 'clones' } }, 'clones.path');
  refuses({ clones: { path: '/' } }, 'clones.path');
  refuses({ clones: { path: '/a/../b' } }, 'clones.path');
  refuses({ clones: { path: '/a,b' } }, 'clones.path');
  refuses({ agents: ['claude', 'claude'] }, 'agents');
  refuses({ agents: ['gpt'] }, 'agents[0]');
  refuses({ herdr: 'yes' }, 'herdr');
  refuses({ git: { name: 'a\nb' } }, 'git.name');
  refuses({ git: { user: 'x' } }, 'git.user');
  refuses({ image: 'a b' }, 'image');
});

Deno.test('clones.volume: per-sandbox, shared and volume names; host paths refused', () => {
  for (const v of ['per-sandbox', 'shared', 'my-clones', 'a.b_c']) {
    assertEquals(validateConfig({ clones: { volume: v } }).clones.volume, v);
  }
  for (const v of ['/Users/me/clones', '~/clones', './clones', '../x']) {
    const err = assertThrows(
      () => validateConfig({ clones: { volume: v } }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(err.message.includes('host path'), true);
  }
  refuses({ clones: { volume: '-bad' } }, 'clones.volume');
  refuses({ clones: { volume: 'a b' } }, 'clones.volume');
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

Deno.test('paths: host by default; workspaces needs code roots; each error names its key', () => {
  assertEquals(validateConfig({ paths: {} }).paths, {
    mode: 'host',
    codeRoots: [],
  });
  assertEquals(
    validateConfig({
      paths: { mode: 'workspaces', codeRoots: ['~/code/', '/srv/src', '~'] },
    }).paths,
    { mode: 'workspaces', codeRoots: ['~/code', '/srv/src', '~'] },
  );
  // host ignores code roots, but they are still checked.
  assertEquals(
    validateConfig({ paths: { codeRoots: ['~/code'] } }).paths.mode,
    'host',
  );
  refuses({ paths: { mode: 'devc' } }, 'paths.mode');
  refuses({ paths: { mode: 'workspaces' } }, 'paths.codeRoots');
  refuses({ paths: { mode: 'workspaces', codeRoots: [] } }, 'paths.codeRoots');
  refuses({ paths: { root: '/x' } }, 'paths.root');
  refuses({ paths: { codeRoots: '~/code' } }, 'paths.codeRoots');
  for (const bad of ['code', '/', '/a/../b', '/a//b', '~x', '/a,b', '']) {
    refuses({ paths: { codeRoots: [bad] } }, 'paths.codeRoots[0]');
  }
  refuses(
    { paths: { codeRoots: ['/a', '/a/'] } },
    'paths.codeRoots[1]',
  );
});

Deno.test('resolveCodeRoots: ~ expanded, real paths when they exist', async () => {
  await withTemp(async (t) => {
    await Deno.mkdir(`${t}/real/code`, { recursive: true });
    await Deno.symlink(`${t}/real`, `${t}/home`);
    assertEquals(
      await resolveCodeRoots(
        ['~/code', '/no/such/root', '~/code'],
        `${t}/home`,
      ),
      [`${t}/real/code`, '/no/such/root'],
    );
  });
});
