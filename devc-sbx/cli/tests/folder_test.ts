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
  type PathsOption,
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

// paths.mode "workspaces": devc's code-root mapping.

/** A bind spec from `source` to `target`. */
const map = (source: string, target: string, readonly = false) =>
  `type=bind,source=${source},target=${target}${readonly ? ',readonly' : ''}`;

const ws = (...codeRoots: string[]): PathsOption => ({
  mode: 'workspaces',
  codeRoots,
});

async function refusedWs(
  folder: string,
  paths: PathsOption,
  ...needles: string[]
) {
  const err = await assertRejects(
    () => planFolder(folder, { home: HOME, paths }),
    SandboxError,
  );
  assertEquals(err.code, 2);
  for (const n of needles) assertStringIncludes(err.message, n);
}

Deno.test('workspaces: a folder of repos and relative worktrees maps every target under /workspaces', async () => {
  await withTemp(async (t) => {
    const f = `${t}/tools`;
    await makeRepo(`${f}/a`);
    await makeRepo(`${f}/b`);
    await Deno.mkdir(`${f}/a.worktrees`);
    await git(
      `${f}/a`,
      'worktree',
      'add',
      '-q',
      '--relative-paths',
      `${f}/a.worktrees/feat`,
      '-b',
      'feat',
    );
    const plan = await planFolder(f, { home: HOME, paths: ws(t) });
    assertEquals(plan.layout, { mode: 'workspaces', codeRoot: t });
    assertEquals(plan.workspaceFolder, '/workspaces/tools');
    assertEquals(
      plan.workspaceMount,
      map(f, '/workspaces/tools', true),
    );
    const W = '/workspaces/tools';
    const wtDir = 'a/.git/worktrees/feat';
    assertEquals(plan.mounts, [
      map(`${f}/a`, `${W}/a`),
      map(`${f}/a/.git`, `${W}/a/.git`),
      map(`${f}/a/.git/config`, `${W}/a/.git/config`, true),
      map(`${f}/a/.git/hooks`, `${W}/a/.git/hooks`, true),
      map(`${f}/a.worktrees/feat`, `${W}/a.worktrees/feat`),
      map(`${f}/a.worktrees/feat/.git`, `${W}/a.worktrees/feat/.git`, true),
      map(`${f}/b`, `${W}/b`),
      map(`${f}/b/.git`, `${W}/b/.git`),
      map(`${f}/b/.git/config`, `${W}/b/.git/config`, true),
      map(`${f}/b/.git/hooks`, `${W}/b/.git/hooks`, true),
      map(`${f}/${wtDir}/gitdir`, `${W}/${wtDir}/gitdir`, true),
      map(`${f}/${wtDir}/commondir`, `${W}/${wtDir}/commondir`, true),
    ]);
    // Host paths stay host paths.
    assertEquals(plan.frozenGitDirs, [`${f}/a/.git`, `${f}/b/.git`]);
    assertEquals(
      layoutLine(plan),
      `workspaces (the folder is /workspaces/tools in the sandbox; code root ${t})`,
    );
  });
});

Deno.test('workspaces: a repo folder is /workspaces/<path under the code root>; host mode is unchanged', async () => {
  await withTemp(async (t) => {
    const f = `${t}/x/app`;
    await makeRepo(f);
    const plan = await planFolder(f, { home: HOME, paths: ws(t) });
    assertEquals(plan.workspaceFolder, '/workspaces/x/app');
    assertEquals(plan.workspaceMount, map(f, '/workspaces/x/app'));
    const host = await planFolder(f, {
      home: HOME,
      paths: { mode: 'host', codeRoots: [t] },
    });
    assertEquals(host, await planFolder(f, { home: HOME }));
    assertEquals(host.workspaceFolder, f);
    assertEquals(
      layoutLine(host),
      'host (the folder is at its own path in the sandbox)',
    );
  });
});

Deno.test('workspaces: the longest code root holding the folder, and one holding its outside primary too', async () => {
  await withTemp(async (t) => {
    await makeRepo(`${t}/main`);
    await Deno.mkdir(`${t}/inner`);
    await git(
      `${t}/main`,
      'worktree',
      'add',
      '-q',
      '--relative-paths',
      `${t}/inner/wt`,
      '-b',
      'wt',
    );
    // Only the outer root holds both the worktree and its primary.
    const plan = await planFolder(`${t}/inner/wt`, {
      home: HOME,
      paths: ws(`${t}/inner`, t),
    });
    assertEquals(plan.layout, { mode: 'workspaces', codeRoot: t });
    assertEquals(plan.workspaceFolder, '/workspaces/inner/wt');
    assertEquals(plan.outsideGitDirs, [`${t}/main/.git`]);
    const g = `${t}/main/.git`;
    assertEquals(plan.mounts, [
      map(`${t}/inner/wt/.git`, '/workspaces/inner/wt/.git', true),
      map(g, '/workspaces/main/.git'),
      map(`${g}/config`, '/workspaces/main/.git/config', true),
      map(`${g}/hooks`, '/workspaces/main/.git/hooks', true),
      map(
        `${g}/worktrees/wt/gitdir`,
        '/workspaces/main/.git/worktrees/wt/gitdir',
        true,
      ),
      map(
        `${g}/worktrees/wt/commondir`,
        '/workspaces/main/.git/worktrees/wt/commondir',
        true,
      ),
    ]);
    // A primary under no root that holds the folder too.
    await refusedWs(
      `${t}/inner/wt`,
      ws(`${t}/inner`),
      `${t}/main/.git (used by ${t}/inner/wt) is under no code root that also holds ${t}/inner/wt`,
    );
    // Nested roots without an outside git dir: the longest wins.
    await makeRepo(`${t}/inner/solo`);
    assertEquals(
      (await planFolder(`${t}/inner/solo`, {
        home: HOME,
        paths: ws(t, `${t}/inner`),
      })).workspaceFolder,
      '/workspaces/solo',
    );
  });
});

Deno.test('workspaces: refused when the folder is under no code root, or is one', async () => {
  await withTemp(async (t) => {
    await makeRepo(`${t}/app`);
    await refusedWs(
      `${t}/app`,
      ws('/elsewhere/code', '/other'),
      `${t}/app is under no code root (paths.codeRoots: /elsewhere/code, /other)`,
      'set paths.mode to "host"',
    );
    await refusedWs(
      `${t}/app`,
      ws(`${t}/app`, t),
      `${t}/app is a code root itself`,
    );
  });
});

Deno.test('workspaces: absolute worktree and gitdir links are refused, naming the file', async () => {
  await withTemp(async (t) => {
    const f = `${t}/f`;
    await makeRepo(`${f}/a`);
    // git's default: absolute paths in .git and worktrees/<n>/gitdir.
    await git(`${f}/a`, 'worktree', 'add', '-q', `${f}/wt`, '-b', 'wt');
    await refusedWs(
      f,
      ws(t),
      `${f}/wt/.git holds an absolute path (${f}/a/.git/worktrees/wt)`,
      `git worktree repair --relative-paths" in ${f}/wt`,
    );
    // host mode takes it as before.
    await planFolder(f, { home: HOME });
    // Only the back link absolute.
    await git(`${f}/a`, 'worktree', 'repair', '--relative-paths');
    await planFolder(f, { home: HOME, paths: ws(t) });
    const relGitdir = await Deno.readTextFile(
      `${f}/a/.git/worktrees/wt/gitdir`,
    );
    await Deno.writeTextFile(
      `${f}/a/.git/worktrees/wt/gitdir`,
      `${f}/wt/.git\n`,
    );
    await refusedWs(
      f,
      ws(t),
      `${f}/a/.git/worktrees/wt/gitdir holds an absolute path (${f}/wt/.git)`,
    );
    await Deno.writeTextFile(`${f}/a/.git/worktrees/wt/gitdir`, relGitdir);
    await Deno.writeTextFile(
      `${f}/a/.git/worktrees/wt/commondir`,
      `${f}/a/.git\n`,
    );
    await refusedWs(
      f,
      ws(t),
      `${f}/a/.git/worktrees/wt/commondir holds an absolute path`,
    );
  });
});

Deno.test('workspaces: a submodule-style .git file must point relatively', async () => {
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
      ws(t),
      `${f}/app/lib/.git holds an absolute path`,
      'Make its gitdir: line relative',
    );
    await Deno.writeTextFile(
      `${f}/app/lib/.git`,
      'gitdir: ../.git/modules/lib\n',
    );
    const plan = await planFolder(f, { home: HOME, paths: ws(t) });
    const g = `${f}/app/.git/modules/lib`;
    assertEquals(
      plan.mounts.includes(map(g, '/workspaces/f/app/.git/modules/lib')),
      true,
    );
  });
});

Deno.test('containerPathFor and assertDistinctTargets', () => {
  assertEquals(containerPathFor({ mode: 'host' }, '/a/b'), '/a/b');
  assertEquals(
    containerPathFor({ mode: 'workspaces', codeRoot: '/c' }, '/c/x/y'),
    '/workspaces/x/y',
  );
  assertThrows(() =>
    containerPathFor({ mode: 'workspaces', codeRoot: '/c' }, '/c')
  );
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
