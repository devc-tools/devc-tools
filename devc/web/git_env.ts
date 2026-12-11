// A repo's git state read **in its environment**, for the kinds whose repos the host must not (or
// cannot) read: a devc-sbx sandbox's (`env_sbx.ts`). Its workspace may be a Docker volume with no
// host path at all, and devc-sbx's rule is that the host never runs git in a sandbox's `mount/`.
// So the ↑↓ counts, the Commits section, Fetch, Pull and Reset to PR, and Push run the sandbox's
// own git through `Environment.run…` (`docker exec`), and nothing goes through the host's mirrors
// (`git_status.ts`). The output is display data, parsed as defensively as any repo's.
//
// Remote-tracking refs are what the sandbox fetched: a Fetch (and the periodic fetch) is the
// sandbox's own `git fetch` through its proxy, so `unfetched` is always 0.

import { gitHubRepoOf } from '@devc-tools/core/bridge.ts';
import type { Environment } from './environment.ts';
import type { GitProblem, GitReading } from './git_status.ts';
import {
  type CommitHistory,
  type HistoryCommit,
  LOG_ARGS,
  parseLog,
  PUSHED_SHOWN,
  UNPUSHED_SHOWN,
} from './git_history.ts';
import { moveArgv, type PullOutcome } from './git_fetch.ts';

type EnvRunner = Pick<Environment, 'runLimited'>;

const GIT_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  LC_ALL: 'C',
};

const READ_LIMITS = { timeoutMs: 15_000, maxOutput: 64 * 1024 };
const FETCH_LIMITS = { timeoutMs: 120_000, maxOutput: 64 * 1024 };
const LOG_LIMITS = { timeoutMs: 15_000, maxOutput: 4 * 1024 * 1024 };
/** A push through the proxy may be slow: as `granted_push.ts`'s `PUSH_TIMEOUT_MS`. */
const PUSH_LIMITS = { timeoutMs: 900_000, maxOutput: 65_536 };

/** Exit codes the scripts below use beside git's own. */
const NOT_A_REPO = 3;
const DETACHED = 4;
const NO_UPSTREAM = 5;
const URL_UPSTREAM = 6;

/**
 * Run as `sh -c STATUS_SCRIPT status`, in the repo: `B <branch>`; with an upstream
 * `U <remote>\t<branch>` and, when its remote-tracking ref exists, `C <ahead>\t<behind>`; without
 * one, `O` when `origin/<branch>` exists and `N <commits on no remote-tracking ref>`. Exits
 * {@link NOT_A_REPO} outside a repo and {@link DETACHED} on a detached HEAD.
 */
export const STATUS_SCRIPT = [
  `git rev-parse --git-dir >/dev/null 2>&1 || exit ${NOT_A_REPO}`,
  `b=$(git symbolic-ref -q --short HEAD) || exit ${DETACHED}`,
  `printf 'B %s\\n' "$b"`,
  'r=$(git config "branch.$b.remote" || true)',
  'm=$(git config "branch.$b.merge" || true)',
  'case "$m" in refs/heads/*) ;; *) m= ;; esac',
  'if [ -n "$r" ] && [ "$r" != . ] && [ -n "$m" ]; then',
  '  mb=${m#refs/heads/}',
  `  printf 'U %s\\t%s\\n' "$r" "$mb"`,
  '  if git rev-parse -q --verify "refs/remotes/$r/$mb" >/dev/null; then',
  `    printf 'C %s\\n' "$(git rev-list --left-right --count "HEAD...refs/remotes/$r/$mb")"`,
  '  fi',
  'else',
  '  git rev-parse -q --verify "refs/remotes/origin/$b" >/dev/null && echo O',
  `  printf 'N %s\\n' "$(git rev-list --count HEAD --not --remotes)"`,
  'fi',
].join('\n');

/** Whether `remote` names a remote rather than giving a URL or path. */
function namedRemote(remote: string): boolean {
  return !remote.includes('/') && !remote.includes(':');
}

/** {@link STATUS_SCRIPT}'s output as a reading; a problem when it is not what it prints. */
export function parseEnvStatus(out: string): GitReading {
  let branch: string | null = null;
  let upstream: { remote: string; branch: string } | null = null;
  let counts: [number, number] | null = null;
  let originHas = false;
  let unpushed = 0;
  for (const line of out.split('\n')) {
    if (line.startsWith('B ')) branch = line.slice(2);
    else if (line.startsWith('U ')) {
      const [remote, b] = line.slice(2).split('\t');
      if (remote && b) upstream = { remote, branch: b };
    } else if (line.startsWith('C ')) {
      const [a, b] = line.slice(2).trim().split(/\s+/).map(Number);
      if (Number.isInteger(a) && Number.isInteger(b)) counts = [a, b];
    } else if (line === 'O') originHas = true;
    else if (line.startsWith('N ')) unpushed = Number(line.slice(2)) || 0;
  }
  if (branch === null || branch === '') {
    return { problem: 'git status: unexpected output' };
  }
  if (upstream === null) {
    return {
      branch,
      upstream: null,
      ahead: unpushed,
      behind: 0,
      gone: false,
      unfetched: 0,
      ...(originHas ? {} : { pushCreates: true }),
    };
  }
  const named = namedRemote(upstream.remote);
  const repo = named ? null : gitHubRepoOf(upstream.remote);
  const name = named
    ? `${upstream.remote}/${upstream.branch}`
    : repo !== null
    ? `${repo}:${upstream.branch}`
    : `${upstream.remote} ${upstream.branch}`;
  const foreign = upstream.remote !== 'origin' || upstream.branch !== branch;
  return {
    branch,
    upstream: name,
    ahead: counts?.[0] ?? 0,
    behind: counts?.[1] ?? 0,
    gone: named && counts === null,
    unfetched: 0,
    ...(foreign ? { foreign: true as const } : {}),
  };
}

/** The first non-empty line of `stderr` as `<what>: <line>`, else `<what> failed`. */
function problemOf(what: string, stderr: string): string {
  const line = stderr.split('\n').map((l) => l.trim()).find((l) => l);
  return line ? `${what}: ${line}` : `${what} failed`;
}

/** The repo at `path` in `env`: its push/pull state, why it has none, or null when it is no repo. */
export async function readGitStateInEnv(
  env: EnvRunner,
  path: string,
): Promise<GitReading> {
  try {
    const r = await env.runLimited({
      cmd: ['sh', '-c', STATUS_SCRIPT, 'status'],
      cwd: path,
      env: GIT_ENV,
    }, READ_LIMITS);
    if (r.kind === 'timeout') return { problem: 'git status: timed out' };
    if (r.kind === 'too_large') {
      return { problem: 'git status: unexpected output' };
    }
    if (r.code === NOT_A_REPO) return null;
    if (r.code === DETACHED) return { problem: 'detached HEAD' };
    if (r.code !== 0) return { problem: problemOf('git', r.stderr) };
    return parseEnvStatus(r.stdout);
  } catch (e) {
    return { problem: `git: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/**
 * Run as `sh -c FETCH_SCRIPT fetch`, in the repo: fetches the checked-out branch's upstream into
 * its remote-tracking ref, and prints `<local>\t<remote>\t<branch>\t<old>\t<new>` (the ref's
 * commit before and after, empty when none). Exits {@link DETACHED}, {@link NO_UPSTREAM}, or
 * {@link URL_UPSTREAM} (a branch that tracks a URL has no ref to fetch into).
 */
export const FETCH_SCRIPT = [
  `b=$(git symbolic-ref -q --short HEAD) || exit ${DETACHED}`,
  'r=$(git config "branch.$b.remote" || true)',
  'm=$(git config "branch.$b.merge" || true)',
  'case "$m" in refs/heads/*) ;; *) m= ;; esac',
  `{ [ -n "$r" ] && [ "$r" != . ] && [ -n "$m" ]; } || exit ${NO_UPSTREAM}`,
  `case "$r" in */*|*:*) exit ${URL_UPSTREAM} ;; esac`,
  'mb=${m#refs/heads/}',
  'ref="refs/remotes/$r/$mb"',
  'old=$(git rev-parse -q --verify "$ref" || true)',
  'git fetch --quiet --no-tags --no-recurse-submodules "$r" "+refs/heads/$mb:$ref" || exit 1',
  'new=$(git rev-parse -q --verify "$ref" || true)',
  `printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$b" "$r" "$mb" "$old" "$new"`,
].join('\n');

/** A finished in-environment fetch: what it fetched, or why it could not. */
export type EnvFetched =
  | {
    ok: true;
    local: string;
    remote: string;
    branch: string;
    updated: boolean;
  }
  | { ok: false; problem: string };

/** Fetches the upstream of the repo at `path` in `env` (see {@link FETCH_SCRIPT}). Never throws. */
export async function fetchInEnv(
  env: EnvRunner,
  path: string,
): Promise<EnvFetched> {
  try {
    const r = await env.runLimited({
      cmd: ['sh', '-c', FETCH_SCRIPT, 'fetch'],
      cwd: path,
      env: GIT_ENV,
    }, FETCH_LIMITS);
    if (r.kind === 'timeout') {
      return { ok: false, problem: 'git fetch: timed out' };
    }
    if (r.kind === 'too_large') {
      return { ok: false, problem: 'git fetch: unexpected output' };
    }
    if (r.code === DETACHED) return { ok: false, problem: 'detached HEAD' };
    if (r.code === NO_UPSTREAM) {
      return { ok: false, problem: 'the branch has no upstream to fetch' };
    }
    if (r.code === URL_UPSTREAM) {
      return {
        ok: false,
        problem: 'the branch tracks a URL: fetch it in the sandbox',
      };
    }
    if (r.code !== 0) {
      return { ok: false, problem: problemOf('git fetch', r.stderr) };
    }
    const [local, remote, branch, old = '', now = ''] = r.stdout
      .replace(/\n$/, '').split('\t');
    if (!local || !remote || !branch) {
      return { ok: false, problem: 'git fetch: unexpected output' };
    }
    return { ok: true, local, remote, branch, updated: old !== now };
  } catch (e) {
    return {
      ok: false,
      problem: `git fetch: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** One in-environment move per repo path at a time; a second of the same kind shares it. */
const moving = new Map<string, { op: string; p: Promise<PullOutcome> }>();

/**
 * Pull (`git merge --ff-only`) or Reset to PR (`git reset --keep`, only for a branch that does not
 * track `origin/<branch>`) in the environment: a {@link fetchInEnv}, then `git_fetch.ts`'s
 * `MOVE_SCRIPT` to the fetched remote-tracking ref. `key` names the repo (its folder). Never throws.
 */
export function moveInEnv(
  op: 'pull' | 'reset',
  env: EnvRunner,
  key: string,
  path: string,
): Promise<PullOutcome> {
  const current = moving.get(key);
  if (current) {
    return current.op === op ? current.p : Promise.resolve({
      ok: false,
      problem: `a ${current.op} is running: try again soon`,
    });
  }
  const p = moveOnce(op, env, path).finally(() => moving.delete(key));
  moving.set(key, { op, p });
  return p;
}

async function moveOnce(
  op: 'pull' | 'reset',
  env: EnvRunner,
  path: string,
): Promise<PullOutcome> {
  const what = op === 'pull' ? 'git merge' : 'git reset';
  const fetched = await fetchInEnv(env, path);
  if (!fetched.ok) return fetched;
  if (
    op === 'reset' &&
    fetched.remote === 'origin' && fetched.branch === fetched.local
  ) {
    return {
      ok: false,
      problem: "not a PR branch: reset is for branches you don't push",
    };
  }
  try {
    const r = await env.runLimited({
      cmd: moveArgv(
        op,
        `refs/remotes/${fetched.remote}/${fetched.branch}`,
        fetched.local,
      ),
      cwd: path,
      env: { ...GIT_ENV, GIT_MERGE_AUTOEDIT: 'no' },
    }, { timeoutMs: 120_000, maxOutput: 4096 });
    if (r.kind === 'timeout') {
      return { ok: false, problem: `${what}: timed out` };
    }
    if (r.kind === 'too_large') {
      return { ok: false, problem: `${what}: unexpected output` };
    }
    if (r.code === 3) {
      return { ok: false, problem: 'the branch changed: try again' };
    }
    if (r.code === 4) {
      return { ok: false, problem: 'the fetched commit is missing' };
    }
    if (r.code !== 0) return { ok: false, problem: problemOf(what, r.stderr) };
    const [before = '', after = ''] = r.stdout.replace(/\n$/, '').split(' ');
    return { ok: true, updated: before !== after };
  } catch (e) {
    return {
      ok: false,
      problem: `${op}: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/**
 * Run as `sh -c HISTORY_SCRIPT history`, in the repo: `B <branch>`, then `X <rev>` for what the
 * branch is compared with (its upstream's remote-tracking ref; else `--remotes`, every one) and
 * `L <label>` for that comparison's name (empty when the repo knows no remote branch).
 */
export const HISTORY_SCRIPT = [
  `git rev-parse --git-dir >/dev/null 2>&1 || exit ${NOT_A_REPO}`,
  `b=$(git symbolic-ref -q --short HEAD) || exit ${DETACHED}`,
  `printf 'B %s\\n' "$b"`,
  'r=$(git config "branch.$b.remote" || true)',
  'm=$(git config "branch.$b.merge" || true)',
  'mb=${m#refs/heads/}',
  'if [ -n "$r" ] && [ -n "$m" ] && git rev-parse -q --verify "refs/remotes/$r/$mb" >/dev/null; then',
  `  printf 'X refs/remotes/%s/%s\\nL %s/%s\\n' "$r" "$mb" "$r" "$mb"`,
  'elif git rev-parse -q --verify "refs/remotes/origin/$b" >/dev/null; then',
  `  printf 'X --remotes\\nL origin/%s\\n' "$b"`,
  'elif [ -n "$(git for-each-ref --count=1 refs/remotes)" ]; then',
  `  printf 'X --remotes\\nL remote branches\\n'`,
  'fi',
].join('\n');

/**
 * The Commits section for the repo at `path` in `env`, read by its own git: local commits (on no
 * ref it is compared with), incoming (on its upstream, not in the branch) and pushed. Never throws.
 */
export async function readCommitHistoryInEnv(
  env: EnvRunner,
  path: string,
): Promise<CommitHistory | GitProblem> {
  const git = async (
    args: string[],
    limits = LOG_LIMITS,
  ): Promise<{ out: string } | GitProblem> => {
    try {
      const r = await env.runLimited({
        cmd: ['git', ...args],
        cwd: path,
        env: GIT_ENV,
      }, limits);
      if (r.kind === 'timeout') return { problem: `git ${args[0]}: timed out` };
      if (r.kind === 'too_large') {
        return { problem: 'commit history too large to show' };
      }
      if (r.code !== 0) {
        return { problem: problemOf(`git ${args[0]}`, r.stderr) };
      }
      return { out: r.stdout };
    } catch (e) {
      return { problem: `git: ${e instanceof Error ? e.message : String(e)}` };
    }
  };
  let head: string;
  try {
    const r = await env.runLimited({
      cmd: ['sh', '-c', HISTORY_SCRIPT, 'history'],
      cwd: path,
      env: GIT_ENV,
    }, READ_LIMITS);
    if (r.kind !== 'exit') return { problem: 'git: timed out' };
    if (r.code === NOT_A_REPO) return { problem: 'not a git repo' };
    if (r.code === DETACHED) return { problem: 'detached HEAD' };
    if (r.code !== 0) return { problem: problemOf('git', r.stderr) };
    head = r.stdout;
  } catch (e) {
    return { problem: `git: ${e instanceof Error ? e.message : String(e)}` };
  }
  const field = (k: string) =>
    head.split('\n').find((l) => l.startsWith(`${k} `))?.slice(2) ?? null;
  const branch = field('B');
  if (!branch) return { problem: 'git: unexpected output' };
  const against = field('X');
  const compare = field('L');
  const upstreamRef = against?.startsWith('refs/') ? against : null;
  const not = against === null ? [] : ['--not', against];
  const count = async (...revs: string[]) => {
    const r = await git(['rev-list', '--count', ...revs], READ_LIMITS);
    if ('problem' in r) return r;
    const n = Number(r.out.trim());
    return Number.isInteger(n)
      ? n
      : { problem: 'git rev-list: unexpected output' };
  };
  const log = async (
    limit: number,
    ...revs: string[]
  ): Promise<HistoryCommit[] | GitProblem> => {
    const r = await git([...LOG_ARGS, `--max-count=${limit}`, ...revs]);
    return 'problem' in r ? r : parseLog(r.out);
  };
  const localTotal = await count('HEAD', ...not);
  if (typeof localTotal !== 'number') return localTotal;
  const local = await log(UNPUSHED_SHOWN, 'HEAD', ...not);
  if ('problem' in local) return local;
  let incoming: HistoryCommit[] = [];
  let incomingTotal = 0;
  if (upstreamRef !== null) {
    const n = await count(upstreamRef, '--not', 'HEAD');
    if (typeof n !== 'number') return n;
    incomingTotal = n;
    const listed = await log(UNPUSHED_SHOWN, upstreamRef, '--not', 'HEAD');
    if ('problem' in listed) return listed;
    incoming = listed;
  }
  let pushed: HistoryCommit[] = [];
  let morePushed = false;
  if (against !== null && localTotal <= UNPUSHED_SHOWN) {
    const mine = new Set(local.map((c) => c.hash));
    const listed = await log(localTotal + PUSHED_SHOWN + 1, 'HEAD');
    if ('problem' in listed) return listed;
    const others = listed.filter((c) => !mine.has(c.hash));
    pushed = others.slice(0, PUSHED_SHOWN);
    morePushed = others.length > PUSHED_SHOWN;
  }
  return {
    branch,
    compare: compare === null || compare === '' ? null : compare,
    incoming,
    incomingTotal,
    local,
    localTotal,
    pushed,
    morePushed,
  };
}

/** How an in-environment push ended. */
export type EnvPushOutcome =
  | { ok: true; message: string }
  | { ok: false; problem: string };

/**
 * Pushes `branch` (the checked-out branch, as the git watch last read it) of the repo at `path`
 * to `origin` by the environment's own `git push`, setting it as the upstream when it has none:
 * a sandbox's Push, whose proxy's push rules decide (a refusal comes back as git's error). The
 * branch must still be the one checked out. Never throws.
 */
export async function pushInEnv(
  env: EnvRunner,
  path: string,
  branch: string,
): Promise<EnvPushOutcome> {
  try {
    const r = await env.runLimited({
      cmd: [
        'sh',
        '-c',
        '[ "$(git symbolic-ref -q --short HEAD || true)" = "$1" ] || exit 3\n' +
        'git push --porcelain -u origin "refs/heads/$1:refs/heads/$1"',
        'push',
        branch,
      ],
      cwd: path,
      env: GIT_ENV,
    }, PUSH_LIMITS);
    if (r.kind === 'timeout') {
      return { ok: false, problem: 'git push: timed out' };
    }
    if (r.kind === 'too_large') {
      return { ok: false, problem: 'git push: output too large' };
    }
    if (r.code === 3) {
      return { ok: false, problem: `${branch} is no longer checked out` };
    }
    if (r.code !== 0) {
      // A refusal (the proxy's push rules) is on stdout's `!` line or stderr.
      const refused = r.stdout.split('\n').find((l) => l.startsWith('!'));
      return {
        ok: false,
        problem: refused
          ? `git push: ${refused.slice(1).trim()}`
          : problemOf('git push', r.stderr),
      };
    }
    return { ok: true, message: `pushed ${branch} to origin` };
  } catch (e) {
    return {
      ok: false,
      problem: `git push: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
