// Relative worktrees at `up`. When the sandbox's gitconfig sets `worktree.useRelativePaths` (any
// `workspace.target` but `"host"`), git's first relative `git worktree add` in a repo writes
// `core.repositoryformatversion = 1` and `extensions.relativeWorktrees = true` into its config by
// lock + rename, which the sandbox's read-only single-file mount of that config refuses: the add
// fails up front (only a `-b` branch is left). devc-sbx never writes those keys on its own. `up`
// lists the frozen repos that lack them and, on a terminal, asks once whether to write them from
// the host, in place (the same inode, which the mount follows), with devc web's code from
// devc-core. A repo declined is remembered and not asked about again; every repo still lacking
// them is named in one warning with the command that enables them.
//
// git runs only as `git --version` (through the runner) and `git config --file <path>` (devc-core):
// never with a repo in the folder as its repository.

import {
  enableRelativeWorktrees,
  gitVersionAtLeastMin,
  MIN_GIT,
  parseGitVersion,
  relativeWorktreesEnabled,
} from '@devc-tools/core/git_config_in_place.ts';
import type { Runner } from './runner.ts';
import { warning } from './output.ts';

/**
 * What enables them by hand, in this order: with `repositoryformatversion` still 0, git refuses a
 * repo that has the extension ("v1-only extension found").
 */
export const ENABLE_COMMAND =
  '"git config core.repositoryformatversion 1 && git config extensions.relativeWorktrees true"';

/** One frozen git dir, and its name in the output. */
export interface RelativeRepo {
  gitDir: string;
  label: string;
}

/** What {@link offerRelativeWorktrees} needs of the command's `Deps`. */
export interface RelativeIo {
  runner: Runner;
  isTty: boolean;
  ask(question: string): Promise<string | null>;
  err(line: string): void;
}

/** A git dir's name for the output: its repo's path in the folder (`.git` dropped). */
export function repoName(folder: string, gitDir: string): string {
  const repo = repoDir(gitDir);
  if (repo === folder) return folder.slice(folder.lastIndexOf('/') + 1);
  return repo.startsWith(`${folder}/`) ? repo.slice(folder.length + 1) : repo;
}

/** The repo a git dir belongs to: its work tree, or a bare repo itself. */
export function repoDir(gitDir: string): string {
  return gitDir.endsWith('/.git') ? gitDir.slice(0, -5) : gitDir;
}

/** The host's `git --version` as `[major, minor]`, or why not. */
async function hostGitVersion(
  runner: Runner,
): Promise<[number, number] | string> {
  try {
    const res = await runner.run('git', ['--version']);
    const v = res.code === 0 ? parseGitVersion(res.stdout) : null;
    return v ?? 'version unreadable';
  } catch {
    return 'not found';
  }
}

async function readDeclined(path: string): Promise<Set<string>> {
  try {
    const raw = JSON.parse(await Deno.readTextFile(path));
    return new Set(
      Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : [],
    );
  } catch {
    return new Set();
  }
}

/** `app, tools/bbb`. */
function names(repos: readonly RelativeRepo[]): string {
  return repos.map((r) => r.label).join(', ');
}

/**
 * Asks (on a terminal) whether to enable relative worktrees in the repos of `repos` that lack
 * them and have not been declined (`declinedPath`, a JSON list of git dirs, records a no); writes
 * them on yes. Off a terminal, or with a host git older than {@link MIN_GIT} or none, nothing is
 * asked or written. Every repo still lacking them is then named in one warning. Never throws.
 */
export async function offerRelativeWorktrees(
  io: RelativeIo,
  repos: readonly RelativeRepo[],
  declinedPath: string,
): Promise<void> {
  const lacking: RelativeRepo[] = [];
  for (const r of repos) {
    if (!(await relativeWorktreesEnabled(r.gitDir))) lacking.push(r);
  }
  if (lacking.length === 0) return;
  const declined = await readDeclined(declinedPath);
  const toAsk = lacking.filter((r) => !declined.has(r.gitDir));
  const enabled = new Set<string>();
  if (toAsk.length > 0 && io.isTty) {
    const v = await hostGitVersion(io.runner);
    if (typeof v === 'string' || !gitVersionAtLeastMin(v)) {
      io.err(
        warning(
          `host git ${
            typeof v === 'string' ? v : `is ${v.join('.')}`
          } (relative worktrees need ${
            MIN_GIT.join('.')
          } or later): not offering to enable them`,
        ),
      );
    } else {
      io.err(
        `"git worktree add" fails in the sandbox in ${
          toAsk.length === 1 ? 'this repo' : 'these repos'
        } until relative worktrees are enabled in ${
          toAsk.length === 1 ? 'it' : 'them'
        }: ${names(toAsk)}`,
      );
      const answer = (await io.ask(
        `Enable them now? This sets core.repositoryformatversion = 1 and extensions.relativeWorktrees = true in each repo's .git/config (git older than ${
          MIN_GIT.join('.')
        } can no longer read the repo). [y/N] `,
      ))?.trim().toLowerCase();
      if (answer === 'y' || answer === 'yes') {
        const done: RelativeRepo[] = [];
        for (const r of toAsk) {
          const why = await enableRelativeWorktrees(r.gitDir);
          if (why === null) {
            done.push(r);
            enabled.add(r.gitDir);
          } else {
            io.err(
              warning(
                `could not enable relative worktrees in ${r.label}: ${why}`,
              ),
            );
          }
        }
        if (done.length > 0) {
          io.err(
            `relative worktrees: enabled in ${
              done.length === 1 ? '1 repo' : `${done.length} repos`
            } (${names(done)})`,
          );
        }
      } else {
        for (const r of toAsk) declined.add(r.gitDir);
        try {
          await Deno.writeTextFile(
            declinedPath,
            JSON.stringify([...declined].sort(), null, 2) + '\n',
          );
        } catch { /* asked again next time */ }
      }
    }
  }
  const still = lacking.filter((r) => !enabled.has(r.gitDir));
  if (still.length === 0) return;
  io.err(
    warning(
      `"git worktree add" fails in the sandbox in ${
        still.length === 1 ? '1 repo' : `${still.length} repos`
      } without relative worktrees (${
        names(still)
      }); to allow it, run ${ENABLE_COMMAND} in ${
        still.length === 1 ? 'it' : 'each'
      } on this machine (git ${MIN_GIT.join('.')} or later)`,
    ),
  );
}
