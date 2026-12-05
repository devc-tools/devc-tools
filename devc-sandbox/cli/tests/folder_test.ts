import { assertEquals, assertRejects, assertStringIncludes } from '@std/assert';
import { planFolder, walkGit } from '../folder.ts';
import { SandboxError } from '../errors.ts';
import { git, makeRepo, withTemp } from './helpers.ts';

const ro = (p: string) => `type=bind,source=${p},target=${p},readonly`;
const rw = (p: string) => `type=bind,source=${p},target=${p}`;

/** A home that is not an ancestor of the fixtures (they live in the temp dir). */
const HOME = '/nonexistent-home';

async function refused(folder: string, needle: string, home = HOME) {
  const err = await assertRejects(
    () => planFolder(folder, { home }),
    SandboxError,
  );
  assertEquals(err.code, 2);
  assertStringIncludes(err.message, needle);
}

Deno.test('a folder that is a repo: mounted read-write, its git metadata frozen', async () => {
  await withTemp(async (t) => {
    const f = `${t}/app`;
    await makeRepo(f);
    const plan = await planFolder(f, { home: HOME });
    assertEquals(plan.folderIsCheckout, true);
    assertEquals(plan.workspaceMount, rw(f));
    assertEquals(plan.mounts, [
      rw(`${f}/.git`),
      ro(`${f}/.git/config`),
      ro(`${f}/.git/hooks`),
    ]);
    assertEquals(plan.outsideGitDirs, []);
  });
});

Deno.test('a folder of repos and <repo>.worktrees: read-only top, each checkout writable', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    await makeRepo(`${f}/b`);
    await Deno.mkdir(`${f}/a.worktrees`);
    await git(
      `${f}/a`,
      'worktree',
      'add',
      '-q',
      `${f}/a.worktrees/feat`,
      '-b',
      'feat',
    );
    await Deno.writeTextFile(`${f}/a/.git/config.worktree`, '');
    const plan = await planFolder(f, { home: HOME });
    assertEquals(plan.folderIsCheckout, false);
    assertEquals(plan.workspaceMount, ro(f));
    assertEquals(plan.checkouts.map((c) => [c.kind, c.path]), [
      ['primary', `${f}/a`],
      ['worktree', `${f}/a.worktrees/feat`],
      ['primary', `${f}/b`],
    ]);
    const wtDir = `${f}/a/.git/worktrees/feat`;
    assertEquals(plan.mounts, [
      rw(`${f}/a`),
      rw(`${f}/a/.git`),
      ro(`${f}/a/.git/config`),
      ro(`${f}/a/.git/hooks`),
      rw(`${f}/a.worktrees/feat`),
      ro(`${f}/a.worktrees/feat/.git`),
      rw(`${f}/b`),
      rw(`${f}/b/.git`),
      ro(`${f}/b/.git/config`),
      ro(`${f}/b/.git/hooks`),
      ro(`${f}/a/.git/config.worktree`),
      ro(`${wtDir}/gitdir`),
      ro(`${wtDir}/commondir`),
    ]);
  });
});

Deno.test('a worktree folder whose primary is outside: the primary .git is mounted at its own path, frozen', async () => {
  await withTemp(async (t) => {
    await makeRepo(`${t}/main`);
    await git(`${t}/main`, 'worktree', 'add', '-q', `${t}/wt`, '-b', 'wt');
    const plan = await planFolder(`${t}/wt`, { home: HOME });
    assertEquals(plan.folderIsCheckout, true);
    assertEquals(plan.workspaceMount, rw(`${t}/wt`));
    assertEquals(plan.outsideGitDirs, [`${t}/main/.git`]);
    const g = `${t}/main/.git`;
    assertEquals(plan.mounts, [
      ro(`${t}/wt/.git`),
      rw(g),
      ro(`${g}/config`),
      ro(`${g}/hooks`),
      ro(`${g}/worktrees/wt/gitdir`),
      ro(`${g}/worktrees/wt/commondir`),
    ]);
  });
});

Deno.test('a bare repo: read-only whole on the read-only top; frozen inside a repo', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/src`);
    await git(f, 'clone', '-q', '--bare', `${f}/src`, `${f}/top.git`);
    await git(f, 'clone', '-q', '--bare', `${f}/src`, `${f}/src/inner.git`);
    await Deno.remove(`${f}/src/inner.git/hooks`, { recursive: true });
    const plan = await planFolder(f, { home: HOME });
    assertEquals(
      plan.checkouts.map((c) => [c.kind, c.path]),
      [['primary', `${f}/src`], ['bare', `${f}/src/inner.git`], [
        'bare',
        `${f}/top.git`,
      ]],
    );
    assertEquals(plan.frozenGitDirs, [`${f}/src/.git`, `${f}/src/inner.git`]);
    assertEquals(plan.mounts.includes(rw(`${f}/src/inner.git`)), true);
    assertEquals(plan.mounts.includes(ro(`${f}/src/inner.git/config`)), true);
    assertEquals(plan.mounts.some((m) => m.includes('top.git')), false);
    // A missing hooks dir is created on the host before up (a bind source must exist).
    assertEquals(plan.hooksToCreate, [`${f}/src/inner.git/hooks`]);
  });
});

Deno.test('a nested repo inside a repo gets its own freeze', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/outer`);
    await makeRepo(`${f}/outer/vendor/inner`);
    const plan = await planFolder(f, { home: HOME });
    assertEquals(plan.frozenGitDirs, [
      `${f}/outer/.git`,
      `${f}/outer/vendor/inner/.git`,
    ]);
    assertEquals(
      plan.mounts.includes(ro(`${f}/outer/vendor/inner/.git/config`)),
      true,
    );
  });
});

Deno.test('repos under node_modules are found too (nothing is skipped)', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/node_modules/x`);
    assertEquals((await walkGit(f)).map((g) => g.dir), [`${f}/node_modules/x`]);
  });
});

Deno.test('a submodule-style .git file: its git dir is frozen', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/app`);
    await Deno.mkdir(`${f}/app/.git/modules`);
    await git(
      f,
      'clone',
      '-q',
      '--separate-git-dir',
      `${f}/app/.git/modules/lib`,
      `${f}/app`,
      `${f}/app/lib`,
    );
    const plan = await planFolder(f, { home: HOME });
    const g = `${f}/app/.git/modules/lib`;
    assertEquals(
      plan.checkouts.find((c) => c.path === `${f}/app/lib`)?.kind,
      'linked',
    );
    assertEquals(plan.mounts.includes(ro(`${f}/app/lib/.git`)), true);
    assertEquals(plan.mounts.includes(rw(g)), true);
    assertEquals(plan.mounts.includes(ro(`${g}/config`)), true);
    assertEquals(plan.mounts.includes(ro(`${g}/hooks`)), true);
  });
});

Deno.test('a worktree whose pointers do not agree is refused', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    await git(`${f}/a`, 'worktree', 'add', '-q', `${f}/wt`, '-b', 'wt');
    await Deno.writeTextFile(
      `${f}/a/.git/worktrees/wt/gitdir`,
      `${f}/elsewhere/.git\n`,
    );
    await refused(f, 'does not point back');
  });
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    await makeRepo(`${f}/b`);
    await git(`${f}/a`, 'worktree', 'add', '-q', `${f}/wt`, '-b', 'wt');
    await Deno.writeTextFile(
      `${f}/a/.git/worktrees/wt/commondir`,
      `${f}/b/.git\n`,
    );
    await refused(f, 'commondir does not point');
  });
});

Deno.test('a primary .git with a commondir is refused', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    await Deno.writeTextFile(`${f}/a/.git/commondir`, '../../b/.git\n');
    await refused(f, 'commondir');
  });
});

Deno.test('a .git symlink is refused', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/real`);
    await Deno.mkdir(`${f}/link`);
    await Deno.symlink(`${f}/real/.git`, `${f}/link/.git`);
    await refused(f, 'symlink');
  });
});

Deno.test('paths with a comma are refused', async () => {
  await withTemp(async (t) => {
    await makeRepo(`${t}/a,b`);
    await refused(`${t}/a,b`, 'comma');
  });
  await withTemp(async (f) => {
    await makeRepo(`${f}/x,y`);
    await refused(f, 'comma');
  });
});

Deno.test('/, $HOME and devc-sandbox own dirs are refused', async () => {
  await refused('/', 'whole disk');
  await withTemp(async (home) => {
    await refused(home, 'home folder', home);
    await Deno.mkdir(`${home}/.config/devc-sandbox`, { recursive: true });
    await refused(`${home}/.config`, 'overlaps', home);
    await Deno.mkdir(`${home}/.cache/devc-sandbox/x`, { recursive: true });
    await refused(`${home}/.cache/devc-sandbox/x`, 'overlaps', home);
    await Deno.mkdir(`${home}/code`);
    assertEquals((await planFolder(`${home}/code`, { home })).checkouts, []);
  });
});

Deno.test('more repos than --max-repos is refused, and the limit can be raised', async () => {
  await withTemp(async (f) => {
    for (const n of ['a', 'b', 'c']) await makeRepo(`${f}/${n}`);
    const err = await assertRejects(
      () => planFolder(f, { home: HOME, maxRepos: 2 }),
      SandboxError,
    );
    assertStringIncludes(err.message, '--max-repos 3');
    assertEquals(
      (await planFolder(f, { home: HOME, maxRepos: 3 })).checkouts.length,
      3,
    );
  });
});
