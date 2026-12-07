import { assertEquals } from '@std/assert';
import {
  auditReport,
  type AuditSnapshot,
  compareSnapshots,
  indexGitlinks,
  takeSnapshot,
  UNREADABLE_INDEX,
} from '../audit.ts';
import { git, makeRepo, withTemp } from './helpers.ts';

/** Snapshot `f`, run `change`, and return the findings. */
async function findingsAfter(
  f: string,
  change: () => Promise<void>,
): Promise<string[]> {
  const before = await takeSnapshot(f);
  await change();
  return compareSnapshots(before, await takeSnapshot(f));
}

Deno.test('the snapshot records git dirs, git files and outside primaries', async () => {
  await withTemp(async (t) => {
    const f = `${t}/f`;
    await makeRepo(`${f}/a`);
    await makeRepo(`${t}/outside`);
    await git(`${t}/outside`, 'worktree', 'add', '-q', `${f}/wt`, '-b', 'wt');
    await Deno.writeTextFile(`${f}/a/.git/hooks/pre-commit`, '#!/bin/sh\n');
    const snap = await takeSnapshot(f, new Date('2026-12-04T10:00:00Z'));
    assertEquals(snap.version, 2);
    assertEquals(snap.folder, f);
    assertEquals(snap.taken, '2026-12-04T10:00:00.000Z');
    const byPath = new Map(snap.entries.map((e) => [e.path, e]));
    const a = byPath.get(`${f}/a/.git`)!;
    assertEquals(a.kind, 'gitdir');
    assertEquals(typeof a.config, 'string');
    assertEquals(Object.keys(a.hooks).includes('pre-commit'), true);
    const wt = byPath.get(`${f}/wt/.git`)!;
    assertEquals(wt.kind, 'gitfile');
    assertEquals(wt.gitdirPointer, `gitdir: ${t}/outside/.git/worktrees/wt`);
    const outside = byPath.get(`${t}/outside/.git`)!;
    assertEquals(Object.keys(outside.worktrees), ['wt']);
  });
});

Deno.test('a clean folder has no findings', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const snap = await takeSnapshot(f);
    assertEquals(compareSnapshots(snap, await takeSnapshot(f)), []);
    assertEquals(auditReport([], snap), [
      `git metadata unchanged since ${snap.taken}`,
    ]);
  });
});

Deno.test('each finding kind', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    await makeRepo(`${f}/gone`);
    await git(`${f}/a`, 'worktree', 'add', '-q', `${f}/wt`, '-b', 'wt');
    await Deno.writeTextFile(`${f}/a/.git/hooks/post-merge`, 'old\n');
    await Deno.writeTextFile(`${f}/a/.git/hooks/pre-rebase`, 'x\n');
    const found = await findingsAfter(f, async () => {
      await Deno.writeTextFile(
        `${f}/a/.git/config`,
        '[core]\n\tfsmonitor = evil\n',
        {
          append: true,
        },
      );
      await Deno.writeTextFile(
        `${f}/a/.git/hooks/pre-push`,
        '#!/bin/sh\nevil\n',
      );
      await Deno.writeTextFile(`${f}/a/.git/hooks/post-merge`, 'new\n');
      await Deno.remove(`${f}/a/.git/hooks/pre-rebase`);
      await Deno.writeTextFile(`${f}/wt/.git`, 'gitdir: /elsewhere\n');
      await Deno.writeTextFile(`${f}/a/.git/commondir`, '/evil\n');
      await Deno.remove(`${f}/gone/.git`, { recursive: true });
      await makeRepo(`${f}/a/new`);
    });
    assertEquals(found, [
      `changed config: ${f}/a/.git`,
      `changed hook post-merge: ${f}/a/.git`,
      `new hook pre-push: ${f}/a/.git`,
      `removed hook pre-rebase: ${f}/a/.git`,
      `changed pointer: ${f}/a/.git`,
      `new .git: ${f}/a/new/.git`,
      `removed .git: ${f}/gone/.git`,
      `changed pointer: ${f}/wt/.git`,
    ]);
    assertEquals(
      auditReport(found, await takeSnapshot(f)).at(-1)?.startsWith('8 changes'),
      true,
    );
  });
});

Deno.test('a new worktree is a changed pointer of its primary and a new .git', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const found = await findingsAfter(f, async () => {
      await git(
        `${f}/a`,
        'worktree',
        'add',
        '-q',
        `${f}/a/inner-wt`,
        '-b',
        'x',
      );
    });
    assertEquals(found.includes(`changed pointer: ${f}/a/.git`), true);
    assertEquals(found.includes(`new .git: ${f}/a/inner-wt/.git`), true);
  });
});

Deno.test('a .git hidden under node_modules is found', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const found = await findingsAfter(f, async () => {
      await makeRepo(`${f}/a/node_modules/x`);
    });
    assertEquals(found, [`new .git: ${f}/a/node_modules/x/.git`]);
  });
});

Deno.test('every info/ file: new, changed and removed (exclude and others, nested, links)', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const g = `${f}/a/.git`;
    await Deno.writeTextFile(`${g}/info/attributes`, '* text\n');
    await Deno.writeTextFile(`${g}/info/gone`, 'x\n');
    const snap = await takeSnapshot(f);
    const a = snap.entries.find((e) => e.path === g)!;
    assertEquals(Object.keys(a.info!).sort(), [
      'attributes',
      'exclude',
      'gone',
    ]);
    const found = await findingsAfter(f, async () => {
      await Deno.writeTextFile(`${g}/info/exclude`, 'secret-dir/\n', {
        append: true,
      });
      await Deno.remove(`${g}/info/gone`);
      await Deno.mkdir(`${g}/info/sparse`);
      await Deno.writeTextFile(`${g}/info/sparse/x`, 'y\n');
      await Deno.symlink('/etc/passwd', `${g}/info/grafts`);
    });
    assertEquals(found, [
      `changed info/exclude: ${g}`,
      `removed info/gone: ${g}`,
      `new info/grafts: ${g}`,
      `new info/sparse/x: ${g}`,
    ]);
    const after = (await takeSnapshot(f)).entries.find((e) => e.path === g)!;
    assertEquals(after.info!.grafts, 'link:/etc/passwd');
  });
});

Deno.test('.gitmodules new, changed and removed', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const added = await findingsAfter(f, async () => {
      await Deno.writeTextFile(`${f}/a/.gitmodules`, '[submodule "x"]\n');
    });
    assertEquals(added, [`new .gitmodules: ${f}/a`]);
    const changed = await findingsAfter(f, async () => {
      await Deno.writeTextFile(`${f}/a/.gitmodules`, '[submodule "y"]\n');
    });
    assertEquals(changed, [`changed .gitmodules: ${f}/a`]);
    const removed = await findingsAfter(f, async () => {
      await Deno.remove(`${f}/a/.gitmodules`);
    });
    assertEquals(removed, [`removed .gitmodules: ${f}/a`]);
  });
});

/** A planted submodule as step 0 captured it: `.gitmodules`, a gitlink and a repo at `sub/`. */
async function plantSubmodule(repo: string): Promise<void> {
  await makeRepo(`${repo}/sub`);
  const sha = await git(`${repo}/sub`, 'rev-parse', 'HEAD');
  await Deno.writeTextFile(
    `${repo}/.gitmodules`,
    '[submodule "sub"]\n\tpath = sub\n\turl = https://example.invalid/x\n',
  );
  await git(repo, 'add', '.gitmodules');
  await git(
    repo,
    'update-index',
    '--add',
    '--cacheinfo',
    `160000,${sha},sub`,
  );
}

Deno.test('a planted submodule: the .git, the .gitmodules and the gitlink are reported', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const found = await findingsAfter(f, () => plantSubmodule(`${f}/a`));
    assertEquals(found, [
      `new .git: ${f}/a/sub/.git`,
      `new .gitmodules: ${f}/a`,
      `new gitlink sub: ${f}/a`,
    ]);
    const gone = await findingsAfter(f, async () => {
      await git(`${f}/a`, 'rm', '-q', '-f', '--cached', 'sub');
    });
    assertEquals(gone, [`removed gitlink sub: ${f}/a`]);
  });
});

Deno.test('a worktree is read from its own index', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    await git(`${f}/a`, 'worktree', 'add', '-q', `${f}/wt`, '-b', 'wt');
    const found = await findingsAfter(f, () => plantSubmodule(`${f}/wt`));
    assertEquals(found.includes(`new gitlink sub: ${f}/wt`), true);
    assertEquals(found.includes(`new .gitmodules: ${f}/wt`), true);
    assertEquals(found.some((l) => l.includes(`: ${f}/a`)), false);
  });
});

Deno.test('index versions 2, 3 (extended flags) and 4 (path compression), sha1 and sha256', async () => {
  await withTemp(async (t) => {
    for (const format of ['sha1', 'sha256']) {
      const r = `${t}/${format}`;
      await Deno.mkdir(r);
      await git(r, 'init', '-q', '-b', 'main', `--object-format=${format}`);
      for (const p of ['lib/aaa/one', 'lib/aaa/two', 'lib/abc/three', 'z']) {
        await Deno.mkdir(`${r}/${p.slice(0, p.lastIndexOf('/') + 1) || '.'}`, {
          recursive: true,
        });
        await Deno.writeTextFile(`${r}/${p}`, p);
      }
      await git(r, 'add', '.');
      await git(r, 'commit', '-q', '-m', 'init');
      const sha = await git(r, 'rev-parse', 'HEAD');
      for (const link of ['lib/aaa/sub', 'vendor/x']) {
        await git(
          r,
          'update-index',
          '--add',
          '--cacheinfo',
          `160000,${sha},${link}`,
        );
      }
      const hashLen = format === 'sha256' ? 32 : 20;
      const read = async () =>
        indexGitlinks(await Deno.readFile(`${r}/.git/index`), hashLen);
      for (const v of ['2', '3', '4']) {
        await git(r, 'update-index', '--index-version', v);
        if (v === '3') {
          await git(r, 'update-index', '--skip-worktree', 'lib/aaa/two');
        }
        assertEquals(
          await read(),
          ['lib/aaa/sub', 'vendor/x'],
          `${format} v${v}`,
        );
      }
      // takeSnapshot finds the hash size from the repo's config.
      const snap = await takeSnapshot(r);
      assertEquals(snap.checkouts![r].gitlinks, ['lib/aaa/sub', 'vendor/x']);
    }
  });
});

Deno.test('an index with no gitlinks, and one that does not parse', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    assertEquals((await takeSnapshot(f)).checkouts![`${f}/a`], {
      gitmodules: null,
      gitlinks: [],
    });
    assertEquals(indexGitlinks(new TextEncoder().encode('DIRC')), [
      UNREADABLE_INDEX,
    ]);
    assertEquals(indexGitlinks(new Uint8Array(0)), [UNREADABLE_INDEX]);
    const found = await findingsAfter(f, async () => {
      await Deno.writeTextFile(`${f}/a/.git/index`, 'not an index');
    });
    assertEquals(found, [`new gitlink ${UNREADABLE_INDEX}: ${f}/a`]);
  });
});

Deno.test('a version 1 snapshot reports nothing for the fields it lacks', async () => {
  await withTemp(async (f) => {
    await makeRepo(`${f}/a`);
    const v2 = await takeSnapshot(f);
    const v1: AuditSnapshot = {
      version: 1,
      folder: v2.folder,
      taken: v2.taken,
      entries: v2.entries.map(({ info: _info, ...e }) => e),
    };
    await plantSubmodule(`${f}/a`);
    await Deno.writeTextFile(`${f}/a/.git/info/exclude`, 'x\n');
    assertEquals(compareSnapshots(v1, await takeSnapshot(f)), [
      `new .git: ${f}/a/sub/.git`,
    ]);
  });
});
