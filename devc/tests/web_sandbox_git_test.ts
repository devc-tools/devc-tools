// A devc-sbx sandbox's repos read and changed by git in the sandbox: a commit's files, diff and
// text (`git_commit.ts`'s `*InEnv`), New / Delete worktree (`git_worktree_env.ts`), whether a
// repo offers New worktree (`sandboxWorktreesState`), and file tiles' checks of a volume-only file
// (`sandboxFileOps`). Commands run locally in place of `docker exec`, against throwaway repos.

import { assert, assertEquals, assertRejects } from 'jsr:@std/assert';
import { join } from 'jsr:@std/path';
import type { ContainerMount } from '@devc-tools/core/container.ts';
import {
  parseStat,
  sandboxFileOps,
  sandboxWorktreesState,
  statInSandbox,
} from '../web/env_sbx.ts';
import type { Environment, ExecOutput } from '../web/environment.ts';
import type { FileWatchOps } from '../web/file_watch.ts';
import {
  readCommitDiffInEnv,
  readCommitFileAtInEnv,
  readCommitFilesInEnv,
} from '../web/git_commit.ts';
import {
  sandboxCreateWorktree,
  sandboxRemoveWorktree,
  sandboxWorktreeOptions,
  type SandboxWorktreeTarget,
} from '../web/git_worktree_env.ts';
import { runCapped } from '../web/proc.ts';

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
};

/** An environment whose commands run here, as a sandbox's would run in it. */
const localEnv: Pick<Environment, 'run' | 'runLimited'> = {
  runLimited: (x, limits) =>
    runCapped(x.cmd[0], x.cmd.slice(1), limits, {
      ...(x.cwd ? { cwd: x.cwd } : {}),
      env: { ...x.env, ...GIT_ENV },
    }),
  async run(x, input): Promise<ExecOutput> {
    const child = new Deno.Command(x.cmd[0], {
      args: x.cmd.slice(1),
      ...(x.cwd ? { cwd: x.cwd } : {}),
      env: { ...x.env, ...GIT_ENV },
      stdin: 'piped',
      stdout: 'piped',
      stderr: 'piped',
    }).spawn();
    const w = child.stdin.getWriter();
    if (input) await w.write(input);
    await w.close();
    const out = await child.output();
    return {
      code: out.code,
      stdout: out.stdout,
      stderr: new TextDecoder().decode(out.stderr),
    };
  },
};

async function git(cwd: string, ...args: string[]): Promise<string> {
  const out = await new Deno.Command('git', {
    args,
    cwd,
    env: GIT_ENV,
    stdout: 'piped',
    stderr: 'piped',
  }).output();
  if (!out.success) {
    throw new Error(
      `git ${args.join(' ')}: ${new TextDecoder().decode(out.stderr)}`,
    );
  }
  return new TextDecoder().decode(out.stdout).trim();
}

/** A bare remote with `main` and `feat`, and a clone of it at `<root>/ws/app` on `main`. */
async function repos() {
  const root = await Deno.realPath(await Deno.makeTempDir());
  const remote = join(root, 'remote.git');
  const app = join(root, 'ws', 'app');
  await git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  await git(root, 'clone', '-q', remote, app);
  await git(app, 'checkout', '-q', '-b', 'main');
  await Deno.writeTextFile(join(app, 'a.txt'), 'one\n');
  await git(app, 'add', 'a.txt');
  await git(app, 'commit', '-q', '-m', 'one');
  await Deno.writeTextFile(join(app, 'a.txt'), 'one\ntwo\n');
  await git(app, 'mv', 'a.txt', 'b.txt');
  await git(app, 'commit', '-q', '-am', 'two');
  await git(app, 'push', '-q', '-u', 'origin', 'main');
  await git(app, 'push', '-q', 'origin', 'main:feat');
  return { root, remote, app };
}

const bind = (source: string, destination: string): ContainerMount => ({
  type: 'bind',
  source,
  destination,
  rw: true,
});

Deno.test("a commit's files, diff and text, read by the repo's own git", async () => {
  const { root, app } = await repos();
  try {
    const sha = await git(app, 'rev-parse', 'HEAD');
    const files = await readCommitFilesInEnv(localEnv, app, sha);
    assert(!('problem' in files));
    assertEquals(files.hash, sha);
    assertEquals(files.files.map((f) => [f.path, f.status, f.previousPath]), [
      ['b.txt', 'renamed', 'a.txt'],
    ]);
    const diff = await readCommitDiffInEnv(localEnv, app, sha, 'b.txt');
    assert(!('problem' in diff));
    assertEquals(diff.commit.subject, 'two');
    assert(diff.file.patch?.startsWith('@@'));
    assert(diff.file.patch?.includes('+two'));
    assertEquals(await readCommitFileAtInEnv(localEnv, app, sha, 'b.txt'), {
      available: true,
      text: 'one\ntwo\n',
    });
    assertEquals(await readCommitFileAtInEnv(localEnv, app, sha, 'nope'), {
      available: false,
      message: 'file not in this commit',
    });
    const missing = await readCommitFilesInEnv(localEnv, app, 'f'.repeat(40));
    assert('problem' in missing);
    assert('problem' in await readCommitFilesInEnv(localEnv, app, 'HEAD'));
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test('sandboxWorktreesState: a primary repo on the workspace mount offers New worktree', () => {
  const mounts = [bind('/.devc-sbx/acme/workspace', '/workspaces')];
  assertEquals(
    sandboxWorktreesState(
      { path: '/workspaces/app', primary: '/workspaces/app' },
      mounts,
    ),
    {
      worktreesFolder: '/.devc-sbx/acme/workspace/app.worktrees',
      worktreesProblem: null,
    },
  );
  // The workspace itself: its `.worktrees` would be off the mount.
  const top = sandboxWorktreesState(
    { path: '/workspaces', primary: '/workspaces' },
    mounts,
  );
  assertEquals(top.worktreesFolder, null);
  assert(top.worktreesProblem?.includes('outside'));
  // A linked worktree offers none.
  assertEquals(
    sandboxWorktreesState(
      { path: '/workspaces/app.worktrees/x', primary: '/workspaces/app' },
      mounts,
    ),
    { worktreesFolder: null, worktreesProblem: null },
  );
});

Deno.test('New worktree and Delete worktree, by git in the sandbox', async () => {
  const { root, app } = await repos();
  // The sandbox's paths are its own; the host's are `/host/…` here.
  const hostOf = (p: string) =>
    p.startsWith(`${root}/ws/`) ? `/host/${p.slice(root.length + 4)}` : null;
  const t: SandboxWorktreeTarget = {
    env: localEnv,
    path: app,
    folder: '/host/app',
    hostOf,
  };
  try {
    const options = await sandboxWorktreeOptions(t);
    assert(options.ok);
    assertEquals(options.worktreesFolder, '/host/app.worktrees');
    assertEquals(options.defaultBranch, 'main');
    assertEquals(options.currentBranch, 'main');
    assertEquals(options.remoteBranches, ['feat', 'main']);
    assertEquals(options.localBranches, ['main']);
    assertEquals(options.folders, []);
    // A local path is no GitHub remote: no PRs, and why.
    assert(options.prsProblem !== null);

    // From origin's branch, under its own name: fetched in the sandbox, and it tracks it.
    const made = await sandboxCreateWorktree(t, {
      name: 'feat',
      branch: 'feat',
      source: { kind: 'remote', remoteBranch: 'feat' },
    });
    assertEquals(made, {
      ok: true,
      worktree: '/host/app.worktrees/feat',
      branch: 'feat',
      upstream: 'origin/feat',
    });
    const wt = join(root, 'ws', 'app.worktrees', 'feat');
    assertEquals(await git(wt, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feat');
    assertEquals(
      await git(wt, 'rev-parse', '--abbrev-ref', '@{upstream}'),
      'origin/feat',
    );
    // Relative paths, so a host-mode worktree resolves on the host too.
    assert(!(await Deno.readTextFile(join(wt, '.git'))).includes(root));

    // From a local branch, under a new name: no upstream.
    const local = await sandboxCreateWorktree(t, {
      name: 'x',
      branch: 'x',
      source: { kind: 'local', base: 'main' },
    });
    assertEquals(local, {
      ok: true,
      worktree: '/host/app.worktrees/x',
      branch: 'x',
      upstream: null,
    });
    const again = await sandboxCreateWorktree(t, {
      name: 'x',
      branch: 'y',
      source: { kind: 'local', base: 'main' },
    });
    assert(!again.ok && again.problem.includes('already exists'));
    const busy = await sandboxCreateWorktree(t, {
      name: 'z',
      branch: 'feat',
      source: { kind: 'local', base: 'main' },
    });
    assert(!busy.ok && busy.problem.includes('checked out'));
    const listed = await sandboxWorktreeOptions(t);
    assert(listed.ok);
    assertEquals(listed.folders, ['feat', 'x']);

    // Delete: refused with local changes, unless forced; the branch stays.
    const xPath = join(root, 'ws', 'app.worktrees', 'x');
    await Deno.writeTextFile(join(xPath, 'new.txt'), 'n\n');
    const x: SandboxWorktreeTarget = {
      ...t,
      path: xPath,
      folder: '/host/app.worktrees/x',
    };
    const dirty = await sandboxRemoveWorktree(x, false);
    assertEquals(dirty, {
      ok: false,
      problem: 'x has uncommitted changes',
      dirty: true,
    });
    assertEquals(await sandboxRemoveWorktree(x, true), { ok: true });
    assert(!(await Deno.stat(xPath).then(() => true, () => false)));
    assert((await git(app, 'branch', '--list', 'x')).includes('x'));
    const primary = await sandboxRemoveWorktree(t, false);
    assert(!primary.ok && primary.problem.includes('not a linked worktree'));
  } finally {
    await Deno.remove(root, { recursive: true });
  }
});

Deno.test("sandboxFileOps: a volume-only repo's file is stat'ed and hashed in the sandbox", async () => {
  const dir = await Deno.realPath(await Deno.makeTempDir());
  const calls: string[] = [];
  const host: FileWatchOps = {
    resolve: (_r, p) => (calls.push(`host resolve ${p}`), Promise.resolve(p)),
    stat: () => Promise.resolve(null),
    hash: () => Promise.resolve('host'),
    watch: () => {
      throw new Error('host watch');
    },
  };
  const env = {
    ...localEnv,
    files: {
      read: (path: string) =>
        Deno.readTextFile(path).then((text) => ({
          text,
          size: text.length,
          hash: `h:${text}`,
        })),
    } as unknown as Environment['files'],
  };
  const ops = sandboxFileOps(
    host,
    (root) => root === '/.devc-sbx/a/workspace' ? { env, path: dir } : null,
  );
  try {
    await Deno.writeTextFile(join(dir, 'f.txt'), 'abc');
    const real = await ops.resolve('/.devc-sbx/a/workspace', 'f.txt');
    assert(real !== null && !real.startsWith('/'));
    assertEquals(
      await ops.resolve('/.devc-sbx/a/workspace', '../x'),
      null,
    );
    const stamp = await ops.stat(real);
    assertEquals(stamp?.size, 3);
    assert((stamp?.mtimeMs ?? 0) > 0);
    assertEquals(await ops.hash('/.devc-sbx/a/workspace', 'f.txt'), 'h:abc');
    await Deno.remove(join(dir, 'f.txt'));
    assertEquals(await ops.stat(real), null);
    // Its folder's watch never fires; closing it ends it.
    const w = ops.watch(real.slice(0, real.lastIndexOf('/')));
    const it = w[Symbol.asyncIterator]();
    const next = it.next();
    w.close();
    assertEquals((await next).done, true);
    // Any other root is the host's.
    assertEquals(await ops.resolve('/Users/me/p', 'a'), 'a');
    assertEquals(await ops.hash('/Users/me/p', 'a'), 'host');
    assertEquals(calls, ['host resolve a']);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test('statInSandbox: a file or a link to one; null for a folder or nothing; else throws', async () => {
  const dir = await Deno.makeTempDir();
  try {
    await Deno.writeTextFile(join(dir, "it's a.txt"), 'abc');
    await Deno.symlink("it's a.txt", join(dir, 'link'));
    const at = (name: string) => statInSandbox(localEnv, join(dir, name));
    assertEquals((await at("it's a.txt"))?.size, 3);
    assertEquals((await at('link'))?.size, 3);
    assertEquals(await at('.'), null);
    assertEquals(await at('gone'), null);
    // `docker exec` into a stopped container exits 1: unknown, not missing.
    await assertRejects(() =>
      statInSandbox({
        runLimited: (x, limits) =>
          localEnv.runLimited({ ...x, cmd: ['sh', '-c', 'exit 1'] }, limits),
      }, dir)
    );
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test('parseStat: fractional or whole seconds, and size', () => {
  assertEquals(parseStat('1700000000.250000000 12\n'), {
    mtimeMs: 1700000000250,
    size: 12,
  });
  assertEquals(parseStat('1700000000 0\n'), {
    mtimeMs: 1700000000000,
    size: 0,
  });
  assertEquals(parseStat('nope'), null);
});
