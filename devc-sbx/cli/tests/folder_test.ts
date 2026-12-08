import {
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from '@std/assert';
import {
  assertDistinctTargets,
  containerPathFor,
  layoutLine,
  planFolder,
  walkGit,
} from '../folder.ts';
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
    assertEquals(plan.layout, { mode: 'host' });
    assertEquals(plan.workspaceFolder, f);
    assertEquals(plan.workspaceMount, rw(f));
    assertEquals(plan.mounts, [
      rw(`${f}/.git`),
      ro(`${f}/.git/config`),
      ro(`${f}/.git/hooks`),
    ]);
    assertEquals(plan.outsideGitDirs, []);
  });
});

Deno.test('a folder of repos and <repo>.worktrees: a writable top, each checkout writable', async () => {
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
    // Read-write (workspace-modes): agents add worktrees and repos beside the others.
    assertEquals(plan.workspaceMount, rw(f));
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

Deno.test('a bare repo is frozen wherever it is (the top is writable too)', async () => {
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
    assertEquals(plan.frozenGitDirs, [
      `${f}/src/.git`,
      `${f}/src/inner.git`,
      `${f}/top.git`,
    ]);
    assertEquals(plan.mounts.includes(rw(`${f}/src/inner.git`)), true);
    assertEquals(plan.mounts.includes(ro(`${f}/src/inner.git/config`)), true);
    assertEquals(plan.mounts.includes(rw(`${f}/top.git`)), true);
    assertEquals(plan.mounts.includes(ro(`${f}/top.git/config`)), true);
    assertEquals(plan.mounts.includes(ro(`${f}/top.git/hooks`)), true);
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

Deno.test('/, $HOME and devc-sbx own dirs are refused', async () => {
  await refused('/', 'whole disk');
  await withTemp(async (home) => {
    await refused(home, 'home folder', home);
    await Deno.mkdir(`${home}/.config/devc-sbx`, { recursive: true });
    await refused(`${home}/.config`, 'overlaps', home);
    await Deno.mkdir(`${home}/.cache/devc-sbx/x`, { recursive: true });
    await refused(`${home}/.cache/devc-sbx/x`, 'overlaps', home);
    await Deno.mkdir(`${home}/code`);
    assertEquals((await planFolder(`${home}/code`, { home })).checkouts, []);
  });
});

Deno.test('more repos than workspace.maxRepos is refused, and the limit can be raised', async () => {
  await withTemp(async (f) => {
    for (const n of ['a', 'b', 'c']) await makeRepo(`${f}/${n}`);
    const err = await assertRejects(
      () => planFolder(f, { home: HOME, maxRepos: 2 }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      `${f} holds 3 git repos (more than 2); mount a smaller folder or raise workspace.maxRepos in config.jsonc`,
    );
    assertEquals(
      (await planFolder(f, { home: HOME, maxRepos: 3 })).checkouts.length,
      3,
    );
  });
});

// workspace.target: the folder is the target, everything in it <target>/<rel>.

/** A bind spec from `source` to `target`. */
const map = (source: string, target: string, readonly = false) =>
  `type=bind,source=${source},target=${target}${readonly ? ',readonly' : ''}`;

async function refusedWs(folder: string, ...needles: string[]) {
  const err = await assertRejects(
    () => planFolder(folder, { home: HOME, target: '/workspaces' }),
    SandboxError,
  );
  assertEquals(err.code, 2);
  for (const n of needles) assertStringIncludes(err.message, n);
}

async function relWorktree(repo: string, path: string, branch: string) {
  await git(
    repo,
    'worktree',
    'add',
    '-q',
    '--relative-paths',
    path,
    '-b',
    branch,
  );
}

Deno.test('target: the folder is /workspaces; nested repos and worktrees map by their path in it', async () => {
  await withTemp(async (t) => {
    const f = `${t}/code-sbx`;
    await makeRepo(`${f}/aaa`);
    await Deno.mkdir(`${f}/aaa.worktrees`);
    await relWorktree(`${f}/aaa`, `${f}/aaa.worktrees/x`, 'x');
    await makeRepo(`${f}/tools/bbb`);
    await Deno.mkdir(`${f}/tools/bbb.worktrees`);
    await relWorktree(`${f}/tools/bbb`, `${f}/tools/bbb.worktrees/y`, 'y');
    const plan = await planFolder(f, { home: HOME, target: '/workspaces' });
    assertEquals(plan.layout, {
      mode: 'target',
      folder: f,
      target: '/workspaces',
    });
    assertEquals(plan.workspaceFolder, '/workspaces');
    assertEquals(plan.workspaceMount, map(f, '/workspaces'));
    const W = '/workspaces';
    const ax = 'aaa/.git/worktrees/x';
    const by = 'tools/bbb/.git/worktrees/y';
    assertEquals(plan.mounts, [
      map(`${f}/aaa`, `${W}/aaa`),
      map(`${f}/aaa/.git`, `${W}/aaa/.git`),
      map(`${f}/aaa/.git/config`, `${W}/aaa/.git/config`, true),
      map(`${f}/aaa/.git/hooks`, `${W}/aaa/.git/hooks`, true),
      map(`${f}/aaa.worktrees/x`, `${W}/aaa.worktrees/x`),
      map(`${f}/aaa.worktrees/x/.git`, `${W}/aaa.worktrees/x/.git`, true),
      map(`${f}/tools/bbb`, `${W}/tools/bbb`),
      map(`${f}/tools/bbb/.git`, `${W}/tools/bbb/.git`),
      map(`${f}/tools/bbb/.git/config`, `${W}/tools/bbb/.git/config`, true),
      map(`${f}/tools/bbb/.git/hooks`, `${W}/tools/bbb/.git/hooks`, true),
      map(
        `${f}/tools/bbb.worktrees/y`,
        `${W}/tools/bbb.worktrees/y`,
      ),
      map(
        `${f}/tools/bbb.worktrees/y/.git`,
        `${W}/tools/bbb.worktrees/y/.git`,
        true,
      ),
      map(`${f}/${ax}/gitdir`, `${W}/${ax}/gitdir`, true),
      map(`${f}/${ax}/commondir`, `${W}/${ax}/commondir`, true),
      map(`${f}/${by}/gitdir`, `${W}/${by}/gitdir`, true),
      map(`${f}/${by}/commondir`, `${W}/${by}/commondir`, true),
    ]);
    // Every repo and worktree discovered and frozen, as in host mode; host paths stay host paths.
    const host = await planFolder(f, { home: HOME });
    assertEquals(plan.checkouts, host.checkouts);
    assertEquals(plan.frozenGitDirs, host.frozenGitDirs);
    assertEquals(plan.frozenGitDirs, [
      `${f}/aaa/.git`,
      `${f}/tools/bbb/.git`,
    ]);
    assertEquals(plan.mounts.length, host.mounts.length);
    assertEquals(
      layoutLine(plan),
      `bind, the folder is /workspaces in the sandbox (agent-written files land in ${f})`,
    );
  });
});

Deno.test('target: a repo folder is /workspaces itself; host mode is unchanged', async () => {
  await withTemp(async (t) => {
    const f = `${t}/x/app`;
    await makeRepo(f);
    const plan = await planFolder(f, { home: HOME, target: '/workspaces' });
    assertEquals(plan.workspaceFolder, '/workspaces');
    assertEquals(plan.workspaceMount, map(f, '/workspaces'));
    assertEquals(plan.mounts, [
      map(`${f}/.git`, '/workspaces/.git'),
      map(`${f}/.git/config`, '/workspaces/.git/config', true),
      map(`${f}/.git/hooks`, '/workspaces/.git/hooks', true),
    ]);
    const host = await planFolder(f, { home: HOME, target: undefined });
    assertEquals(host, await planFolder(f, { home: HOME }));
    // Any target, not only /workspaces.
    const srv = await planFolder(f, { home: HOME, target: '/srv/app' });
    assertEquals(srv.workspaceFolder, '/srv/app');
    assertEquals(srv.mounts[0], map(`${f}/.git`, '/srv/app/.git'));
    assertEquals(host.workspaceFolder, f);
    assertEquals(
      layoutLine(host),
      'bind, host (the folder is at its own path; agent-written files land in it)',
    );
  });
});

Deno.test('target: a git dir outside the folder is refused, naming it and its checkout', async () => {
  await withTemp(async (t) => {
    await makeRepo(`${t}/main`);
    await Deno.mkdir(`${t}/inner`);
    await relWorktree(`${t}/main`, `${t}/inner/wt`, 'wt');
    await refusedWs(
      `${t}/inner`,
      `${t}/main/.git (used by ${t}/inner/wt) is outside ${t}/inner`,
      'Run "devc-sbx up" in a folder that holds both',
      'set "workspace": { "target": "host" }',
    );
    // The worktree as the folder itself: its main repo is outside it too.
    await refusedWs(
      `${t}/inner/wt`,
      `${t}/main/.git (used by ${t}/inner/wt) is outside ${t}/inner/wt`,
    );
    // host mode mounts it beside the folder, as before.
    assertEquals(
      (await planFolder(`${t}/inner`, { home: HOME })).outsideGitDirs,
      [`${t}/main/.git`],
    );
    // A folder holding both is fine: the main repo is /workspaces/main.
    const plan = await planFolder(t, { home: HOME, target: '/workspaces' });
    assertEquals(plan.outsideGitDirs, []);
    assertEquals(
      plan.mounts.includes(map(`${t}/inner/wt`, '/workspaces/inner/wt')),
      true,
    );
    assertEquals(
      plan.mounts.includes(map(`${t}/main/.git`, '/workspaces/main/.git')),
      true,
    );
  });
});

Deno.test('target: a submodule git dir outside the folder is refused', async () => {
  await withTemp(async (t) => {
    await makeRepo(`${t}/app`);
    await Deno.mkdir(`${t}/app/.git/modules`);
    await git(
      t,
      'clone',
      '-q',
      '--separate-git-dir',
      `${t}/app/.git/modules/lib`,
      `${t}/app`,
      `${t}/app/lib`,
    );
    await Deno.writeTextFile(
      `${t}/app/lib/.git`,
      'gitdir: ../.git/modules/lib\n',
    );
    await refusedWs(
      `${t}/app/lib`,
      `${t}/app/.git/modules/lib (used by ${t}/app/lib) is outside ${t}/app/lib`,
    );
  });
});

Deno.test('target: absolute worktree and gitdir links are refused, naming the file', async () => {
  await withTemp(async (t) => {
    const f = `${t}/f`;
    await makeRepo(`${f}/a`);
    // git's default: absolute paths in .git and worktrees/<n>/gitdir.
    await git(`${f}/a`, 'worktree', 'add', '-q', `${f}/wt`, '-b', 'wt');
    await refusedWs(
      f,
      `the worktree ${f}/wt: ${f}/wt/.git holds an absolute path (${f}/a/.git/worktrees/wt)`,
      'in the sandbox at workspace.target /workspaces',
      `git worktree repair --relative-paths" in ${f}/wt`,
      'or set "workspace": { "target": "host" } to mount the folder at its own path',
    );
    // host mode takes it as before.
    await planFolder(f, { home: HOME });
    // Only the back link absolute.
    await git(`${f}/a`, 'worktree', 'repair', '--relative-paths');
    await planFolder(f, { home: HOME, target: '/workspaces' });
    const relGitdir = await Deno.readTextFile(
      `${f}/a/.git/worktrees/wt/gitdir`,
    );
    await Deno.writeTextFile(
      `${f}/a/.git/worktrees/wt/gitdir`,
      `${f}/wt/.git\n`,
    );
    await refusedWs(
      f,
      `${f}/a/.git/worktrees/wt/gitdir holds an absolute path (${f}/wt/.git)`,
    );
    await Deno.writeTextFile(`${f}/a/.git/worktrees/wt/gitdir`, relGitdir);
    await Deno.writeTextFile(
      `${f}/a/.git/worktrees/wt/commondir`,
      `${f}/a/.git\n`,
    );
    await refusedWs(
      f,
      `${f}/a/.git/worktrees/wt/commondir holds an absolute path`,
    );
  });
});

Deno.test('target: a submodule-style .git file must point relatively', async () => {
  await withTemp(async (t) => {
    const f = `${t}/f`;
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
    await refusedWs(
      f,
      `the checkout ${f}/app/lib: ${f}/app/lib/.git holds an absolute path`,
      'Make its gitdir: line relative',
    );
    await Deno.writeTextFile(
      `${f}/app/lib/.git`,
      'gitdir: ../.git/modules/lib\n',
    );
    const plan = await planFolder(f, { home: HOME, target: '/workspaces' });
    const g = `${f}/app/.git/modules/lib`;
    assertEquals(
      plan.mounts.includes(map(g, '/workspaces/app/.git/modules/lib')),
      true,
    );
  });
});

Deno.test('containerPathFor and assertDistinctTargets', () => {
  assertEquals(containerPathFor({ mode: 'host' }, '/a/b'), '/a/b');
  const layout = { mode: 'target', folder: '/c', target: '/w' } as const;
  assertEquals(containerPathFor(layout, '/c'), '/w');
  assertEquals(containerPathFor(layout, '/c/x/y'), '/w/x/y');
  assertThrows(() => containerPathFor(layout, '/cx'));
  assertThrows(() => containerPathFor(layout, '/d/x'));
  assertDistinctTargets([map('/a', '/t'), map('/a', '/t', true)]);
  const err = assertThrows(
    () => assertDistinctTargets([map('/a', '/t'), map('/b', '/t')]),
    SandboxError,
  );
  assertEquals(err.code, 2);
  assertStringIncludes(
    err.message,
    'two mounts map to /t in the sandbox: /a and /b',
  );
});
