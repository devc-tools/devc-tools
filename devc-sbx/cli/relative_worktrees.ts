// Relative worktrees at `up`, in bind mode with a target. The sandbox's gitconfig sets
// `worktree.useRelativePaths`, and git's first relative `git worktree add` in a repo writes
// `core.repositoryformatversion = 1` and `extensions.relativeWorktrees = true` into its config by
// lock + rename, which the sandbox's read-only single-file mount of that config refuses. So `up`
// writes the two keys from the host first, in place (the same inode, which the mount follows),
// in each repo git dir it freezes that lacks them — with devc web's code, from devc-core.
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
import type { FolderPlan } from './folder.ts';
import type { Runner } from './runner.ts';

export interface RelativeWorktreesOutcome {
  /** `up`'s progress line (stderr), or null when no repo needed it. */
  summary: string | null;
  /** One line each: a host git too old or missing, a repo whose config could not be written. */
  warnings: string[];
}

const NOTHING: RelativeWorktreesOutcome = {
  summary: null,
  warnings: [],
};

/** A git dir's name for the output: its repo's path in the folder (`.git` dropped). */
export function repoName(folder: string, gitDir: string): string {
  const repo = gitDir.endsWith('/.git') ? gitDir.slice(0, -5) : gitDir;
  if (repo === folder) return folder.slice(folder.lastIndexOf('/') + 1);
  return repo.startsWith(`${folder}/`) ? repo.slice(folder.length + 1) : repo;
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

/**
 * Writes the relative-worktree keys, in place, into each of `plan`'s frozen git dirs that lacks
 * them. Only with a target (`"host"` does nothing), unless `always` (a user mount's source at its
 * own path in a sandbox whose gitconfig still asks for relative worktrees); skipped, with one
 * warning, when the host's git is older than {@link MIN_GIT} (it would then refuse the repos) or
 * missing. Never throws.
 */
export async function enableRelativeWorktreesAtUp(
  runner: Runner,
  plan: FolderPlan,
  opts: { always?: boolean } = {},
): Promise<RelativeWorktreesOutcome> {
  if (
    (plan.layout.mode !== 'target' && !opts.always) ||
    plan.frozenGitDirs.length === 0
  ) {
    return NOTHING;
  }
  const v = await hostGitVersion(runner);
  if (typeof v === 'string' || !gitVersionAtLeastMin(v)) {
    const found = typeof v === 'string' ? v : `is ${v.join('.')}`;
    return {
      ...NOTHING,
      warnings: [
        `devc-sbx: warning: host git ${found} (relative worktrees need ${
          MIN_GIT.join('.')
        } or later): not enabling them, so "git worktree add" in the sandbox fails in repos without extensions.relativeWorktrees.`,
      ],
    };
  }
  const changed: string[] = [];
  const warnings: string[] = [];
  for (const g of plan.frozenGitDirs) {
    if (await relativeWorktreesEnabled(g)) continue;
    const why = await enableRelativeWorktrees(g);
    if (why === null) changed.push(g);
    else {
      warnings.push(
        `devc-sbx: warning: could not enable relative worktrees in ${
          repoName(plan.folder, g)
        }: ${why}`,
      );
    }
  }
  const names = changed.map((g) => repoName(plan.folder, g));
  return {
    summary: changed.length === 0
      ? null
      : `relative worktrees: enabled in ${
        changed.length === 1 ? '1 repo' : `${changed.length} repos`
      } (${names.join(', ')})`,
    warnings,
  };
}
