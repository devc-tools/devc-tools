// The user file's writable binds that hold git repos: planned with planFolder at their target,
// their freezes guarded against other mounts, and refusals naming the user file and the setting.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from '@std/assert';
import { SandboxError } from '../errors.ts';
import { planFolder } from '../folder.ts';
import {
  type GuardContext,
  guardMergedConfiguration,
  guardUserLayer,
  ownedTargetsFor,
} from '../user_devcontainer.ts';
import {
  assertUserMountsClear,
  createUserMountHooksDirs,
  planUserMounts,
  userMountLine,
  type UserMountPlan,
  withUserMountsOwned,
} from '../user_mounts.ts';
import { git, makeRepo, withTemp } from './helpers.ts';

const WHERE = '/u/devc.jsonc';
const ro = (s: string, t: string) =>
  `type=bind,source=${s},target=${t},readonly`;
const rw = (s: string, t: string) => `type=bind,source=${s},target=${t}`;

/** A home with devc-sbx's dirs, a workspace folder holding repo `app`, and the guard context. */
async function setup(
  t: string,
  volumeTarget: string | null = null,
): Promise<GuardContext & { workspaceMounts: string[] }> {
  const home = `${t}/home`;
  await Deno.mkdir(`${home}/.config/devc-sbx/claude`, { recursive: true });
  await Deno.mkdir(`${home}/.cache/devc-sbx`, { recursive: true });
  if (volumeTarget !== null) {
    return {
      home,
      folder: `${home}/.cache/devc-sbx/x/devcontainer`,
      containerFolder: volumeTarget,
      ...ownedTargetsFor(null, volumeTarget),
      workspaceMounts: [],
    };
  }
  const folder = `${t}/work`;
  await makeRepo(`${folder}/app`);
  const plan = await planFolder(folder, { home, target: '/workspaces' });
  return {
    home,
    folder,
    containerFolder: plan.workspaceFolder,
    ...ownedTargetsFor(plan),
    workspaceMounts: [plan.workspaceMount, ...plan.mounts],
  };
}

/** Guards `layer`, plans its writable binds and checks them, as `up` does. */
async function plan(
  layer: Record<string, unknown>,
  ctx: GuardContext & { workspaceMounts: string[] },
  maxRepos?: number,
): Promise<UserMountPlan[]> {
  const guarded = await guardUserLayer(layer, WHERE, ctx);
  assertEquals(guarded.risks, []);
  const plans = await planUserMounts(WHERE, guarded, {
    home: ctx.home,
    maxRepos,
  });
  assertUserMountsClear(WHERE, guarded, plans, ctx.workspaceMounts);
  return plans;
}

async function refused(
  layer: Record<string, unknown>,
  ctx: GuardContext & { workspaceMounts: string[] },
  ...needles: string[]
): Promise<string> {
  const err = await assertRejects(() => plan(layer, ctx), SandboxError);
  assertEquals(err.code, 2, err.message);
  assert(err.message.startsWith(`${WHERE}: `), err.message);
  for (const n of needles) assertStringIncludes(err.message, n);
  return err.message;
}

Deno.test('a bind of a repo: its git metadata frozen at the target, no warning', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    await makeRepo(`${t}/other`);
    const [p, ...rest] = await plan(
      { mounts: [`type=bind,source=${t}/other,target=/workspaces/other`] },
      ctx,
    );
    assertEquals(rest, []);
    assertEquals(p.source, `${t}/other`);
    assertEquals(p.target, '/workspaces/other');
    assertEquals(
      p.setting,
      `mount type=bind,source=${t}/other,target=/workspaces/other`,
    );
    assertEquals(p.mounts, [
      rw(`${t}/other/.git`, '/workspaces/other/.git'),
      ro(`${t}/other/.git/config`, '/workspaces/other/.git/config'),
      ro(`${t}/other/.git/hooks`, '/workspaces/other/.git/hooks'),
    ]);
    assertEquals(
      userMountLine(p, `${t}/home`),
      'mount ' + `${t}/other at /workspaces/other · 1 repo frozen`,
    );
    // The -v and --mount forms too.
    for (
      const runArgs of [
        ['-v', `${t}/other:/workspaces/other`],
        ['--mount', `type=bind,source=${t}/other,target=/workspaces/other`],
      ]
    ) {
      const [q] = await plan({ runArgs }, ctx);
      assertEquals(q.mounts, p.mounts);
    }
  });
});

Deno.test('a folder of repos with a worktree and a bare repo: every git dir frozen under the target', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const s = `${t}/src`;
    await makeRepo(`${s}/a`);
    await git(
      `${s}/a`,
      'worktree',
      'add',
      '-q',
      '--relative-paths',
      `${s}/a-wt`,
      '-b',
      'feat',
    );
    await git(s, 'clone', '-q', '--bare', `${s}/a`, `${s}/b.git`);
    const [p] = await plan(
      { mounts: [`type=bind,source=${s},target=/w`] },
      ctx,
    );
    assertEquals(p.plan.frozenGitDirs, [`${s}/a/.git`, `${s}/b.git`]);
    for (
      const target of [
        '/w/a/.git/config',
        '/w/a/.git/hooks',
        '/w/a-wt/.git',
        '/w/a/.git/worktrees/a-wt/gitdir',
        '/w/b.git/config',
        '/w/b.git/hooks',
      ]
    ) {
      assert(
        p.mounts.some((m) => m.includes(`target=${target},readonly`)),
        `${target} in ${p.mounts.join('\n')}`,
      );
    }
    // The user's own mount of the source is not repeated.
    assert(!p.mounts.some((m) => m.endsWith('target=/w')));
    assertEquals(
      userMountLine(p, t),
      'mount ~/src at /w · 2 repos, 1 worktree frozen',
    );
  });
});

Deno.test('a target equal to the source: the host layout, absolute pointers allowed', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const s = `${t}/src`;
    await makeRepo(`${s}/a`);
    // An absolute worktree pointer (git's default).
    await git(`${s}/a`, 'worktree', 'add', '-q', `${s}/wt`, '-b', 'feat');
    const [p] = await plan(
      { mounts: [`type=bind,source=${s},target=${s}`] },
      ctx,
    );
    assertEquals(p.plan.layout, { mode: 'host' });
    assert(p.mounts.includes(ro(`${s}/a/.git/config`, `${s}/a/.git/config`)));
    assertEquals(
      userMountLine(p, t),
      'mount ~/src at its own path · 1 repo, 1 worktree frozen',
    );
    // Under another target, the same pointer is refused.
    await refused(
      { mounts: [`type=bind,source=${s},target=/w`] },
      ctx,
      `mount type=bind,source=${s},target=/w: the worktree ${s}/wt`,
      'the mount target /w',
      'mount the source at its own path',
    );
  });
});

Deno.test('nothing planned: a read-only bind, a file, a folder without repos, a volume, a tmpfs', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    await makeRepo(`${t}/other`);
    await Deno.mkdir(`${t}/plain/x`, { recursive: true });
    await Deno.writeTextFile(`${t}/file`, 'x');
    for (
      const layer of [
        { mounts: [`type=bind,source=${t}/other,target=/o,readonly`] },
        { mounts: [`type=bind,source=${t}/other,target=/o,ro=true`] },
        { runArgs: ['-v', `${t}/other:/o:ro`] },
        { mounts: [`type=bind,source=${t}/file,target=/f`] },
        { mounts: [`type=bind,source=${t}/plain,target=/p`] },
        { mounts: ['type=volume,source=v,target=/v'] },
        { runArgs: ['--tmpfs', '/tmpfs'] },
      ]
    ) {
      assertEquals(await plan(layer, ctx), [], JSON.stringify(layer));
    }
  });
});

Deno.test('refused: the home folder, /, a .git link, a git dir outside the source, too many repos', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const home = ctx.home;
    await refused(
      { mounts: [`type=bind,source=\${localEnv:HOME},target=/h`] },
      ctx,
      'mount type=bind,source=${localEnv:HOME},target=/h: ',
    );
    await refused(
      { mounts: ['type=bind,source=/,target=/host'] },
      ctx,
      'mount type=bind,source=/,target=/host: ',
    );
    await makeRepo(`${t}/real`);
    await Deno.mkdir(`${t}/linked`);
    await Deno.symlink(`${t}/real/.git`, `${t}/linked/.git`);
    await refused(
      { mounts: [`type=bind,source=${t}/linked,target=/l`] },
      ctx,
      `${t}/linked/.git is a symlink`,
    );
    // A worktree whose main repo is outside the source.
    await makeRepo(`${t}/main`);
    await Deno.mkdir(`${t}/wts`);
    await git(
      `${t}/main`,
      'worktree',
      'add',
      '-q',
      '--relative-paths',
      `${t}/wts/feat`,
      '-b',
      'feat',
    );
    await refused(
      { mounts: [`type=bind,source=${t}/wts,target=/wts`] },
      ctx,
      `is outside ${t}/wts; with the mount target /wts only the source is mounted`,
    );
    await makeRepo(`${t}/many/a`);
    await makeRepo(`${t}/many/b`);
    const guarded = await guardUserLayer(
      { mounts: [`type=bind,source=${t}/many,target=/m`] },
      WHERE,
      ctx,
    );
    const err = await assertRejects(
      () => planUserMounts(WHERE, guarded, { home, maxRepos: 1 }),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertStringIncludes(
      err.message,
      `${WHERE}: mount type=bind,source=${t}/many,target=/m: ${t}/many holds 2 git repos (more than 1)`,
    );
  });
});

Deno.test('a devc-sbx config subfolder (the shared Claude home) is planned, not refused', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    const claude = `${ctx.home}/.config/devc-sbx/claude`;
    assertEquals(
      await plan(
        {
          mounts: [
            'type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude',
          ],
        },
        ctx,
      ),
      [],
    );
    await makeRepo(`${claude}/plugins/marketplaces/m`);
    const [p] = await plan(
      {
        mounts: [
          'type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude',
        ],
      },
      ctx,
    );
    assert(
      p.mounts.includes(
        ro(
          `${claude}/plugins/marketplaces/m/.git/config`,
          '/home/vscode/.claude/plugins/marketplaces/m/.git/config',
        ),
      ),
    );
  });
});

Deno.test('refused: another user mount on or inside a frozen target; two mounts at one target', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    await makeRepo(`${t}/other`);
    await Deno.mkdir(`${t}/hooks`);
    const repo = `type=bind,source=${t}/other,target=/o`;
    await refused(
      { mounts: [repo, `type=bind,source=${t}/hooks,target=/o/.git/hooks`] },
      ctx,
      `mount type=bind,source=${t}/hooks,target=/o/.git/hooks: the target /o/.git/hooks`,
      `of mount ${repo}`,
    );
    await refused(
      { mounts: [repo, 'type=volume,source=v,target=/o/.git'] },
      ctx,
      'mount type=volume,source=v,target=/o/.git: the target /o/.git',
    );
    // Inside the repo's working tree is fine.
    await Deno.mkdir(`${t}/sub`);
    assertEquals(
      (await plan(
        { mounts: [repo, `type=bind,source=${t}/sub,target=/o/sub`] },
        ctx,
      )).length,
      1,
    );
    // Two user binds whose freezes land on one target from different sources.
    await makeRepo(`${t}/second`);
    await refused(
      {
        mounts: [repo, `type=bind,source=${t}/second,target=/o`],
      },
      ctx,
      'two mounts map to /o/.git',
    );
  });
});

Deno.test('a Feature mount on a user freeze is refused; a Feature bind of a repo is refused, a read-only one passes', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    await makeRepo(`${t}/other`);
    const plans = await plan(
      { mounts: [`type=bind,source=${t}/other,target=/o`] },
      ctx,
    );
    const id = 'ghcr.io/example/features/x:1';
    const read = (mounts: unknown[]) =>
      'log\n' + JSON.stringify({
        featuresConfiguration: {
          featureSets: [{
            sourceInformation: { userFeatureId: id },
            features: [{ id: 'x', mounts }],
          }],
        },
        mergedConfiguration: { mounts },
      }) + '\n';
    const fctx = withUserMountsOwned(ctx, plans);
    let err = await assertRejects(
      () =>
        guardMergedConfiguration(
          read([{ type: 'volume', source: 'v', target: '/o/.git/hooks' }]),
          {},
          'img',
          fctx,
        ),
      SandboxError,
    );
    assertStringIncludes(err.message, `Feature ${id}: `);
    assertStringIncludes(err.message, 'the target /o/.git/hooks');
    await makeRepo(`${t}/fr`);
    err = await assertRejects(
      () =>
        guardMergedConfiguration(
          read([`type=bind,source=${t}/fr,target=/fr`]),
          {},
          'img',
          fctx,
        ),
      SandboxError,
    );
    assertEquals(err.code, 2);
    assertEquals(
      err.message,
      `Feature ${id}: mount type=bind,source=${t}/fr,target=/fr: ${t}/fr is (or holds) the git repo ${t}/fr; devc-sbx cannot freeze a Feature's mounts`,
    );
    await makeRepo(`${t}/holder/deep`);
    err = await assertRejects(
      () =>
        guardMergedConfiguration(
          read([`type=bind,source=${t}/holder,target=/h`]),
          {},
          'img',
          fctx,
        ),
      SandboxError,
    );
    assertStringIncludes(err.message, `the git repo ${t}/holder/deep`);
    assertEquals(
      await guardMergedConfiguration(
        read([`type=bind,source=${t}/fr,target=/fr,readonly`]),
        {},
        'img',
        fctx,
      ),
      [],
    );
  });
});

Deno.test('volume mode: user binds are still frozen', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t, '/workspaces');
    await makeRepo(`${t}/other`);
    const [p] = await plan(
      { mounts: [`type=bind,source=${t}/other,target=/data/other`] },
      ctx,
    );
    assert(
      p.mounts.includes(
        ro(`${t}/other/.git/config`, '/data/other/.git/config'),
      ),
    );
  });
});

Deno.test('missing hooks dirs of user binds are created', async () => {
  await withTemp(async (t) => {
    const ctx = await setup(t);
    await makeRepo(`${t}/other`);
    await Deno.remove(`${t}/other/.git/hooks`, { recursive: true });
    const plans = await plan(
      { mounts: [`type=bind,source=${t}/other,target=/o`] },
      ctx,
    );
    assertEquals(plans[0].plan.hooksToCreate, [`${t}/other/.git/hooks`]);
    await createUserMountHooksDirs(plans);
    assert((await Deno.stat(`${t}/other/.git/hooks`)).isDirectory);
  });
});
