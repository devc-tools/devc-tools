import { assert, assertEquals } from 'jsr:@std/assert@^1';
import {
  configValue,
  enableRelativeWorktrees,
  gitVersionAtLeastMin,
  MIN_GIT,
  parseGitVersion,
  relativeWorktreesEnabled,
  writeConfigInPlace,
} from '../git_config_in_place.ts';
import { withTemp } from './helpers.ts';

/** A bare-bones git dir at `<dir>/.git` whose config is `config`. Read as files only. */
async function gitDir(dir: string, config: string): Promise<string> {
  const g = `${dir}/.git`;
  await Deno.mkdir(g, { recursive: true });
  await Deno.writeTextFile(`${g}/config`, config);
  return g;
}

const PLAIN = '[core]\n\trepositoryformatversion = 0\n\tbare = false\n';

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.lstat(path);
    return true;
  } catch {
    return false;
  }
}

Deno.test('parseGitVersion and the minimum', () => {
  assertEquals(parseGitVersion('git version 2.52.0\n'), [2, 52]);
  assertEquals(parseGitVersion('git version 2.39.5 (Apple Git-154)'), [2, 39]);
  assertEquals(parseGitVersion('nope'), null);
  assertEquals(MIN_GIT, [2, 48]);
  assertEquals(gitVersionAtLeastMin([2, 48]), true);
  assertEquals(gitVersionAtLeastMin([3, 0]), true);
  assertEquals(gitVersionAtLeastMin([2, 47]), false);
  assertEquals(gitVersionAtLeastMin([1, 99]), false);
});

Deno.test('enableRelativeWorktrees writes both keys in place (same inode)', async () => {
  await withTemp(async (dir) => {
    const g = await gitDir(dir, PLAIN);
    const before = await Deno.stat(`${g}/config`);
    assertEquals(await relativeWorktreesEnabled(g), false);
    assertEquals(await enableRelativeWorktrees(g), null);
    const after = await Deno.stat(`${g}/config`);
    assertEquals(after.ino, before.ino);
    assertEquals(await configValue(g, 'core.repositoryformatversion'), '1');
    assertEquals(await configValue(g, 'extensions.relativeWorktrees'), 'true');
    assertEquals(await configValue(g, 'core.bare'), 'false');
    assertEquals(await relativeWorktreesEnabled(g), true);
    // No lock or temp copy left behind.
    assertEquals(await exists(`${g}/config.lock`), false);
  });
});

Deno.test('enableRelativeWorktrees leaves a config that has both keys untouched', async () => {
  await withTemp(async (dir) => {
    const text =
      '[core]\n\trepositoryformatversion = 1\n[extensions]\n\trelativeWorktrees = true\n';
    const g = await gitDir(dir, text);
    const before = await Deno.stat(`${g}/config`);
    assertEquals(await enableRelativeWorktrees(g), null);
    assertEquals(await Deno.readTextFile(`${g}/config`), text);
    assertEquals(
      (await Deno.stat(`${g}/config`)).mtime?.getTime(),
      before.mtime?.getTime(),
    );
  });
});

Deno.test('writeConfigInPlace gives up while the config is locked', async () => {
  await withTemp(async (dir) => {
    const g = await gitDir(dir, PLAIN);
    await Deno.writeTextFile(`${g}/config.lock`, '');
    assertEquals(
      await writeConfigInPlace(g, [['a.b', 'c']]),
      'the repo config is locked',
    );
    assertEquals(await Deno.readTextFile(`${g}/config`), PLAIN);
    // Someone else's lock stays.
    assertEquals(await exists(`${g}/config.lock`), true);
  });
});

Deno.test('writeConfigInPlace: a missing config or a bad key is a reason, not a throw', async () => {
  await withTemp(async (dir) => {
    const missing = await writeConfigInPlace(`${dir}/nope`, [['a.b', 'c']]);
    assert(missing !== null && missing.startsWith('could not'), missing ?? '');
    const g = await gitDir(dir, PLAIN);
    const bad = await writeConfigInPlace(g, [['nodot', 'x']]);
    assert(bad !== null && bad.startsWith('git config: '), bad ?? '');
    assertEquals(await Deno.readTextFile(`${g}/config`), PLAIN);
    assertEquals(await exists(`${g}/config.lock`), false);
  });
});

Deno.test('configValue reads the file only: no includes, no inherited git environment', async () => {
  await withTemp(async (dir) => {
    await Deno.writeTextFile(
      `${dir}/inc`,
      '[extensions]\n\trelativeWorktrees = true\n',
    );
    const g = await gitDir(
      dir,
      `[core]\n\trepositoryformatversion = 1\n[include]\n\tpath = ${dir}/inc\n`,
    );
    Deno.env.set('GIT_CONFIG_COUNT', '1');
    Deno.env.set('GIT_CONFIG_KEY_0', 'extensions.relativeWorktrees');
    Deno.env.set('GIT_CONFIG_VALUE_0', 'true');
    try {
      assertEquals(await configValue(g, 'extensions.relativeWorktrees'), null);
      assertEquals(await relativeWorktreesEnabled(g), false);
    } finally {
      Deno.env.delete('GIT_CONFIG_COUNT');
      Deno.env.delete('GIT_CONFIG_KEY_0');
      Deno.env.delete('GIT_CONFIG_VALUE_0');
    }
  });
});
