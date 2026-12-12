// New worktree… and Delete worktree… for a devc-sbx sandbox's repos: `git_worktree.ts`'s dialog
// and results, with **every step in the sandbox**. The host has no mirror of a sandbox's repo and
// no credentials for it, so where `git_worktree.ts` fetches on the host and hands a bundle over,
// here the sandbox's own `git fetch` and `gh` run, through its proxy, whose rules alone decide.
// The branch's upstream is written by the sandbox's own `git config` (no host-side write: in
// volume mode there is no host copy to write).
//
// Same layout: `<repo>.worktrees/<name>` beside the primary, in the sandbox, made on the first
// worktree (`env_sbx.ts`'s `sandboxWorktreesState` offers it only on the workspace mount), and
// worktrees added with `--relative-paths` so a host-mode one resolves on the host too.

import { dirname } from 'jsr:@std/path';
import { gitHubRepoOf } from '@devc-tools/core/bridge.ts';
import type { Environment } from './environment.ts';
import { validBranch, validRemote } from './git_fetch.ts';
import { parsePrRemote, type PrRemote } from './git_repo.ts';
import {
  type Created,
  envGit,
  exclusive,
  firstLine,
  gitVersionProblem,
  headRepoUrl,
  localBranches,
  MAX_PRS,
  MAX_REMOTE_BRANCHES,
  parsePrList,
  type Problem,
  type RemoveProblem,
  validWorktreeName,
  worktreeAddArgv,
  type WorktreeOptions,
  type WorktreePr,
  type WorktreeSource,
} from './git_worktree.ts';

type SandboxEnv = Pick<Environment, 'run' | 'runLimited'>;

/** A sandbox's repo: its environment, its path there, and its host folder (the page's name). */
export interface SandboxWorktreeTarget {
  env: SandboxEnv;
  /** The repo's path in the sandbox. */
  path: string;
  /** The repo's host folder (synthetic in volume mode): the lock's key and the page's name. */
  folder: string;
  /** A path in the sandbox as the page's host folder, or null. */
  hostOf: (path: string) => string | null;
}

/** How long a fetch or `ls-remote` through the proxy may take. */
const NET_TIMEOUT_MS = 2 * 60_000;
/** How long `gh` may take. */
const GH_TIMEOUT_MS = 15_000;
/** How long `git worktree remove` may take (a large tree). */
const REMOVE_TIMEOUT_MS = 10 * 60_000;

const fail = (problem: string): Problem => ({ ok: false, problem });

/** Runs `gh <args>` in the sandbox (`cwd: /`, no repo inferred); stdout, or why not. */
async function sandboxGh(
  env: SandboxEnv,
  args: string[],
): Promise<{ out: string } | Problem> {
  try {
    const r = await env.runLimited({
      cmd: ['gh', ...args],
      cwd: '/',
      env: { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    }, { timeoutMs: GH_TIMEOUT_MS, maxOutput: 4 * 1024 * 1024 });
    if (r.kind === 'timeout') return fail('gh: timed out');
    if (r.kind === 'too_large') return fail('gh: unexpected output');
    if (r.code === 0) return { out: r.stdout };
    const line = firstLine(r.stderr);
    return fail(line ? `gh: ${line}` : 'gh failed');
  } catch (e) {
    return fail(`gh: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Whether `path` is a primary repo in the sandbox: its git dir is its common dir. */
async function primaryProblem(
  env: SandboxEnv,
  path: string,
): Promise<Problem | null> {
  const dirs = await envGit(env, path, [
    'rev-parse',
    '--path-format=absolute',
    '--absolute-git-dir',
    '--git-common-dir',
  ]);
  if ('failed' in dirs) return fail('unknown repo');
  const [gitDir, commonDir] = dirs.out.split('\n');
  if (gitDir !== commonDir) {
    return fail(
      `${basenameOf(path)} is a worktree: create worktrees from its main repo`,
    );
  }
  return null;
}

function basenameOf(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() ?? path;
}

/** The repo's PR remote (`gh`'s order, `git_repo.ts`'s `parsePrRemote`), read in the sandbox. */
async function prRemoteOf(
  env: SandboxEnv,
  path: string,
): Promise<PrRemote | null> {
  const list = await envGit(env, path, ['config', '-z', '--list']);
  return 'failed' in list ? null : parsePrRemote(list.out);
}

/** The PR remote when it is on GitHub and its name is usable, with its `owner/name`, or why not. */
async function usablePrRemote(
  env: SandboxEnv,
  path: string,
): Promise<(PrRemote & { repo: string }) | Problem> {
  const remote = await prRemoteOf(env, path);
  if (remote === null) return fail('origin has no url');
  if (!validRemote(remote.name)) {
    return fail(`unusable remote name: ${remote.name}`);
  }
  const repo = gitHubRepoOf(remote.url);
  if (repo === null) return fail(`${remote.name} is not a GitHub repo`);
  return { ...remote, repo };
}

/** `origin`'s default branch and branches, by `git ls-remote` in the sandbox. */
async function originBranches(
  env: SandboxEnv,
  path: string,
): Promise<
  { defaultBranch: string | null; branches: string[] } | Problem
> {
  const heads = await envGit(
    env,
    path,
    ['ls-remote', '--symref', 'origin', 'HEAD', 'refs/heads/*'],
    NET_TIMEOUT_MS,
  );
  if ('failed' in heads) return fail(heads.failed);
  const defaultBranch =
    /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(heads.out)?.[1] ?? null;
  const names = heads.out.split('\n')
    .map((l) => /^[0-9a-f]+\trefs\/heads\/(.+)$/.exec(l)?.[1])
    .filter((n): n is string => n !== undefined);
  const branches: string[] = [];
  for (const n of names.sort()) {
    if (branches.length >= MAX_REMOTE_BRANCHES) break;
    if (await validBranch(n)) branches.push(n);
  }
  return { defaultBranch, branches };
}

/** The folders already in `<path>.worktrees`, sorted (none when it doesn't exist yet). */
async function worktreeFolders(
  env: SandboxEnv,
  path: string,
): Promise<string[]> {
  try {
    const r = await env.runLimited({
      cmd: [
        'sh',
        '-c',
        '[ -d "$1" ] || exit 0; ls -A1 -- "$1"',
        'ls',
        `${path}.worktrees`,
      ],
      cwd: '/',
    }, { timeoutMs: 15_000, maxOutput: 1024 * 1024 });
    if (r.kind !== 'exit' || r.code !== 0) return [];
    return r.stdout.split('\n').filter((n) => n !== '').sort();
  } catch {
    return [];
  }
}

/** What the New worktree dialog offers for a sandbox's primary repo. Never throws. */
export async function sandboxWorktreeOptions(
  t: SandboxWorktreeTarget,
): Promise<({ ok: true } & WorktreeOptions) | Problem> {
  try {
    const notPrimary = await primaryProblem(t.env, t.path);
    if (notPrimary) return notPrimary;
    const worktreesFolder = t.hostOf(`${t.path}.worktrees`);
    if (worktreesFolder === null) {
      return fail(
        `${
          basenameOf(t.path)
        }.worktrees would be outside the sandbox's workspace`,
      );
    }
    const prRemote = await usablePrRemote(t.env, t.path);
    const [remote, prs, local, folders, current] = await Promise.all([
      originBranches(t.env, t.path),
      'problem' in prRemote ? prRemote : openPrs(t.env, prRemote.repo),
      localBranches(t.env, t.path),
      worktreeFolders(t.env, t.path),
      envGit(t.env, t.path, ['symbolic-ref', '-q', '--short', 'HEAD']),
    ]);
    if ('problem' in local) return local;
    return {
      ok: true,
      worktreesFolder,
      defaultBranch: 'branches' in remote ? remote.defaultBranch : null,
      currentBranch: 'out' in current ? current.out.trim() || null : null,
      remoteBranches: 'branches' in remote ? remote.branches : [],
      remoteProblem: 'problem' in remote ? remote.problem : null,
      prRemote: (await prRemoteOf(t.env, t.path))?.name ?? null,
      prs: 'prs' in prs ? prs.prs : [],
      prsProblem: 'problem' in prs ? prs.problem : null,
      localBranches: local.local,
      checkedOut: local.checkedOut,
      folders,
    };
  } catch (e) {
    return fail(`worktree: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** GitHub repo `repo`'s open PRs, by the sandbox's `gh` (through its proxy). */
async function openPrs(
  env: SandboxEnv,
  repo: string,
): Promise<{ prs: WorktreePr[] } | Problem> {
  const out = await sandboxGh(env, [
    'pr',
    'list',
    '--repo',
    repo,
    '--state',
    'open',
    '--limit',
    String(MAX_PRS),
    '--json',
    'number,title,author,headRefName,headRepositoryOwner,isCrossRepository,isDraft',
  ]);
  if ('problem' in out) return out;
  return { prs: parsePrList(out.out) };
}

/**
 * Creates `<repo>.worktrees/<name>` in the sandbox on `branch` from `source`, as
 * `git_worktree.ts`'s `createWorktree` does on a container, every fetch by the sandbox's own git.
 * Never throws.
 */
export function sandboxCreateWorktree(
  t: SandboxWorktreeTarget,
  req: { name: string; branch: string; source: WorktreeSource },
): Promise<Created | Problem> {
  return exclusive(t.folder, () => createOnce(t, req));
}

async function createOnce(
  t: SandboxWorktreeTarget,
  { name, branch, source }: {
    name: string;
    branch: string;
    source: WorktreeSource;
  },
): Promise<Created | Problem> {
  const repoName = basenameOf(t.path);
  const notPrimary = await primaryProblem(t.env, t.path);
  if (notPrimary) return notPrimary;
  if (!validWorktreeName(name)) return fail(`invalid folder name: ${name}`);
  const worktreesPath = `${t.path}.worktrees`;
  const path = `${worktreesPath}/${name}`;
  const host = t.hostOf(path);
  if (host === null) {
    return fail(
      `${repoName}.worktrees would be outside the sandbox's workspace`,
    );
  }
  if (!await validBranch(branch)) return fail(`invalid branch name: ${branch}`);
  const named = source.kind === 'remote'
    ? source.remoteBranch
    : source.kind === 'local'
    ? source.base
    : null;
  if (named !== null && !await validBranch(named)) {
    return fail(`invalid branch name: ${named}`);
  }
  const old = await gitVersionProblem(t.env, t.path);
  if (old) return old;
  const local = await localBranches(t.env, t.path);
  if ('problem' in local) return local;
  const exists = local.local.includes(branch);
  if (local.checkedOut.includes(branch)) {
    return fail(`branch ${branch} is checked out in another worktree`);
  }
  if (source.kind === 'local' && !local.local.includes(source.base)) {
    return fail(`branch ${source.base} does not exist`);
  }
  // The folder must be new; `.worktrees` is made on the first worktree.
  const made = await t.env.run({
    cmd: [
      'sh',
      '-c',
      '[ -e "$2" ] && exit 3; mkdir -p "$1"',
      'mkdir',
      worktreesPath,
      path,
    ],
    cwd: '/',
  });
  if (made.code === 3) {
    return fail(`${repoName}.worktrees/${name} already exists`);
  }
  if (made.code !== 0) {
    const line = firstLine(made.stderr);
    return fail(
      line ? `mkdir: ${line}` : `could not make ${repoName}.worktrees`,
    );
  }

  /** The ref the fetch writes and the commit is read from; `null` for a local source. */
  let fetched: { remote: string; refspec: string; ref: string } | null = null;
  /** The remote-tracking ref that moves to the commit (a `remote` source, a same-repo PR). */
  let trackingRef = '';
  /** The upstream written for a new branch: see `git_worktree.ts`'s `createOnce`. */
  let upstreamConfig: { remote: string; branch: string; shown: string } | null =
    null;
  if (source.kind === 'remote') {
    const ref = `refs/remotes/origin/${source.remoteBranch}`;
    fetched = {
      remote: 'origin',
      refspec: `+refs/heads/${source.remoteBranch}:${ref}`,
      ref,
    };
    if (source.remoteBranch === branch) {
      upstreamConfig = { remote: 'origin', branch, shown: `origin/${branch}` };
    }
  } else if (source.kind === 'pr') {
    const prRemote = await usablePrRemote(t.env, t.path);
    if ('problem' in prRemote) return prRemote;
    const view = await sandboxGh(t.env, [
      'pr',
      'view',
      String(source.number),
      '--repo',
      prRemote.repo,
      '--json',
      'headRefName,isCrossRepository,state,headRepository,headRepositoryOwner',
    ]);
    if ('problem' in view) return view;
    let pr: Record<string, unknown>;
    try {
      pr = JSON.parse(view.out);
    } catch {
      return fail('gh: unexpected output');
    }
    if (pr?.state !== 'OPEN') {
      return fail(`pull request #${source.number} is not open`);
    }
    const head = typeof pr.headRefName === 'string' ? pr.headRefName : null;
    if (head !== null && !await validBranch(head)) {
      return fail(`invalid branch name: ${head}`);
    }
    const ref = `refs/devc/worktree/pr-${source.number}`;
    fetched = {
      remote: prRemote.name,
      refspec: `+refs/pull/${source.number}/head:${ref}`,
      ref,
    };
    if (pr.isCrossRepository === false && head !== null) {
      trackingRef = `refs/remotes/${prRemote.name}/${head}`;
      if (prRemote.name !== 'origin' || head === branch) {
        upstreamConfig = {
          remote: prRemote.name,
          branch: head,
          shown: `${prRemote.name}/${head}`,
        };
      }
    } else if (pr.isCrossRepository === true && head !== null) {
      const owner = (pr.headRepositoryOwner as { login?: unknown } | null)
        ?.login;
      const forkName = (pr.headRepository as { name?: unknown } | null)?.name;
      const forkUrl = typeof owner === 'string' && typeof forkName === 'string'
        ? headRepoUrl(prRemote.url, owner, forkName)
        : null;
      if (forkUrl !== null) {
        upstreamConfig = {
          remote: forkUrl,
          branch: head,
          shown: `${owner}/${forkName}:${head}`,
        };
      }
    }
  }

  let commit = 'HEAD';
  if (fetched !== null) {
    const f = await envGit(
      t.env,
      t.path,
      [
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-write-fetch-head',
        '--no-recurse-submodules',
        fetched.remote,
        fetched.refspec,
      ],
      NET_TIMEOUT_MS,
    );
    if ('failed' in f) return fail(f.failed);
    const sha = await envGit(t.env, t.path, [
      'rev-parse',
      '--verify',
      `${fetched.ref}^{commit}`,
    ]);
    if ('failed' in sha) return fail(sha.failed);
    commit = sha.out.trim();
  } else if (source.kind === 'local' && !exists) {
    const tip = await envGit(t.env, t.path, [
      'rev-parse',
      '--verify',
      `refs/heads/${source.base}^{commit}`,
    ]);
    if ('failed' in tip) return fail(tip.failed);
    commit = tip.out.trim();
  }
  if (!/^([0-9a-f]{40}|[0-9a-f]{64}|HEAD)$/.test(commit)) {
    return fail('git rev-parse: unexpected output');
  }
  const out = await t.env.run({
    cmd: worktreeAddArgv({
      bundleRef: '',
      commit,
      trackingRef,
      branch,
      path,
      mode: exists ? 'existing' : 'new-at-commit',
    }),
    cwd: t.path,
    env: { GIT_TERMINAL_PROMPT: '0' },
  });
  if (out.code === 4) return fail('the fetched commit is missing: retry');
  if (out.code !== 0) {
    const line = firstLine(out.stderr);
    return fail(line ? `git worktree add: ${line}` : 'git worktree add failed');
  }

  let upstream: string | null = null;
  if (upstreamConfig !== null) {
    const merge = await envGit(t.env, t.path, [
      'config',
      '--get',
      `branch.${branch}.merge`,
    ]);
    if ('failed' in merge) {
      const a = await envGit(t.env, t.path, [
        'config',
        `branch.${branch}.remote`,
        upstreamConfig.remote,
      ]);
      const b = 'failed' in a ? a : await envGit(t.env, t.path, [
        'config',
        `branch.${branch}.merge`,
        `refs/heads/${upstreamConfig.branch}`,
      ]);
      if ('failed' in b) {
        console.error(`devc web: worktree ${name}: upstream: ${b.failed}`);
      } else upstream = upstreamConfig.shown;
    }
  }
  return { ok: true, worktree: host, branch, upstream };
}

/**
 * Removes linked worktree `t` (`git worktree remove`, `--force` with `force`) in the sandbox, from
 * its primary. The branch stays. Never throws.
 */
export async function sandboxRemoveWorktree(
  t: SandboxWorktreeTarget,
  force: boolean,
): Promise<{ ok: true } | RemoveProblem> {
  const name = basenameOf(t.path);
  const dirs = await envGit(t.env, t.path, [
    'rev-parse',
    '--path-format=absolute',
    '--absolute-git-dir',
    '--git-common-dir',
  ]);
  if ('failed' in dirs) return { ...fail('unknown repo'), dirty: false };
  const [gitDir, commonDir] = dirs.out.split('\n');
  if (gitDir === commonDir) {
    return { ...fail(`${name} is not a linked worktree`), dirty: false };
  }
  const primaryPath = dirname(commonDir);
  const primary = t.hostOf(primaryPath) ?? primaryPath;
  const r = await exclusive<{ ok: true }>(primary, async () => {
    const out = await envGit(t.env, primaryPath, [
      'worktree',
      'remove',
      ...(force ? ['--force'] : []),
      t.path,
    ], REMOVE_TIMEOUT_MS);
    if (!('failed' in out)) return { ok: true as const };
    if (out.stderr.includes('contains modified or untracked files')) {
      return { ...fail(`${name} has uncommitted changes`), dirty: true };
    }
    // A timeout kills only the `docker exec` client: git may have finished.
    const list = await envGit(t.env, primaryPath, [
      'worktree',
      'list',
      '--porcelain',
    ]);
    if ('out' in list && !list.out.split('\n').includes(`worktree ${t.path}`)) {
      return { ok: true as const };
    }
    if (out.timedOut) {
      return fail(
        'git worktree remove timed out; it may still finish in the sandbox',
      );
    }
    return fail(out.failed.replace(/^git worktree:/, 'git worktree remove:'));
  });
  if ('problem' in r) return { dirty: false, ...r };
  return r;
}
