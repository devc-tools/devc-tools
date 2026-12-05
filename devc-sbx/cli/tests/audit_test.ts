import { assertEquals } from '@std/assert';
import { auditReport, compareSnapshots, takeSnapshot } from '../audit.ts';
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
    assertEquals(snap.version, 1);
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
