import { assertEquals, assertRejects, assertThrows } from '@std/assert';
import {
  DEFAULT_IMAGE,
  initConfig,
  loadConfig,
  parseConfig,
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
    github: { repos: {}, unlisted: 'refuse' },
    egress: { mode: 'open', allow: [] },
    clones: { path: '/clones', volume: 'per-sandbox' },
    agents: ['claude'],
    herdr: true,
    git: {},
    image: DEFAULT_IMAGE,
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
    allow: ['registry.npmjs.org', '*.pypi.org'],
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

Deno.test('a missing config suggests devc-sandbox init; init writes once', async () => {
  await withTemp(async (home) => {
    const err = await assertRejects(() => loadConfig(home), SandboxError);
    assertEquals(err.code, 2);
    assertEquals(err.message.includes('devc-sandbox init'), true);

    const path = await initConfig(home);
    assertEquals(path, `${home}/.config/devc-sandbox/config.jsonc`);
    assertEquals((await loadConfig(home)).config, validateConfig({}));
    const again = await assertRejects(() => initConfig(home), SandboxError);
    assertEquals(again.code, 2);
  });
});

Deno.test('only the default profile resolves to a config path', () => {
  assertEquals(
    configPathForProfile('default', '/h'),
    '/h/.config/devc-sandbox/config.jsonc',
  );
  assertThrows(() => configPathForProfile('work', '/h'), SandboxError);
});
