// The user devcontainer file's writable bind mounts whose source is (or holds) a git repo: each
// source is walked as the workspace folder is (`planFolder`, full depth) and every repo, worktree
// and git dir found there is frozen at its path in the sandbox. The user's own mount of the source
// stays as written; only the freezes are added, after the workspace's mounts. A Feature's mount
// cannot be frozen this way (it is known only after the merge): `guardMergedConfiguration`
// refuses one that reaches a repo.

import { SandboxError, usageError } from './errors.ts';
import {
  assertDistinctTargets,
  containerPathFor,
  createHooksDirs,
  type FolderPlan,
  isWithin,
  planFolder,
} from './folder.ts';
import type { GuardContext, GuardResult } from './user_devcontainer.ts';
import { checkoutsOf } from './config_diff.ts';
import { checkoutCounts, tildePath } from './output.ts';
import { enableRelativeWorktreesAtUp } from './relative_worktrees.ts';
import type { Runner } from './runner.ts';

/** One writable user bind that holds repos, and its freezes. */
export interface UserMountPlan {
  /** The setting as the guards name it (`mount type=bind,…`, `runArgs -v …`). */
  setting: string;
  /** The source, a real path (a directory). */
  source: string;
  /** Its path in the sandbox. */
  target: string;
  /** The source's plan; its `workspaceMount` is not used (the user's mount stays as written). */
  plan: FolderPlan;
  /** The freezes added to the sandbox layer: `plan.mounts` but the one at `target`. */
  mounts: string[];
}

function targetOfSpec(spec: string): string | undefined {
  return /(?:^|,)target=([^,]*)/.exec(spec)?.[1];
}

async function realDir(path: string): Promise<string | null> {
  try {
    const real = await Deno.realPath(path);
    return (await Deno.stat(real)).isDirectory ? real : null;
  } catch {
    return null;
  }
}

/**
 * Plans each of the user file's writable binds (`guarded.writable`) whose source is a directory
 * holding a repo. A target equal to the source uses the host layout (absolute `gitdir:` pointers
 * keep working). Refusals are exit 2 and start with `where` and the setting.
 */
export async function planUserMounts(
  where: string,
  guarded: Pick<GuardResult, 'writable'>,
  opts: { home: string; maxRepos?: number },
): Promise<UserMountPlan[]> {
  const out: UserMountPlan[] = [];
  for (const b of guarded.writable) {
    const source = await realDir(b.source);
    if (source === null) continue;
    let plan: FolderPlan;
    try {
      plan = await planFolder(source, {
        home: opts.home,
        maxRepos: opts.maxRepos,
        target: b.target === source || b.target === b.source
          ? undefined
          : b.target,
        forMount: true,
      });
    } catch (err) {
      if (err instanceof SandboxError) {
        throw usageError(`${where}: ${b.setting}: ${err.message}`);
      }
      throw err;
    }
    if (plan.checkouts.length === 0) continue;
    const target = plan.workspaceFolder;
    out.push({
      setting: b.setting,
      source,
      target,
      plan,
      mounts: plan.mounts.filter((m) => targetOfSpec(m) !== target),
    });
  }
  return out;
}

/**
 * The targets and trees a user plan's freezes own in the sandbox: no other mount may be on them
 * (targets) or at or inside them (trees). The mount's own target is the user's, not owned.
 */
export function userMountOwned(
  p: UserMountPlan,
): Pick<GuardContext, 'ownedTargets' | 'ownedTrees'> {
  const at = (path: string) => containerPathFor(p.plan.layout, path);
  const targets = new Set<string>();
  const trees = new Set<string>();
  for (const c of p.plan.checkouts) {
    if (c.kind !== 'bare') trees.add(`${at(c.path)}/.git`);
  }
  for (const g of p.plan.frozenGitDirs) trees.add(at(g));
  for (const m of p.mounts) {
    const t = targetOfSpec(m);
    if (t !== undefined) targets.add(t);
  }
  targets.delete(p.target);
  trees.delete(p.target);
  return { ownedTargets: [...targets], ownedTrees: [...trees] };
}

/** `ctx` with every user plan's owned targets and trees added (for the Feature guards). */
export function withUserMountsOwned(
  ctx: GuardContext,
  plans: readonly UserMountPlan[],
): GuardContext {
  const targets = new Set(ctx.ownedTargets);
  const trees = new Set(ctx.ownedTrees);
  for (const p of plans) {
    const o = userMountOwned(p);
    for (const t of o.ownedTargets) targets.add(t);
    for (const t of o.ownedTrees) trees.add(t);
  }
  return { ...ctx, ownedTargets: [...targets], ownedTrees: [...trees] };
}

/**
 * Refuses (exit 2) a user mount on a target a user plan's freezes own, or at or inside one of
 * their trees, and two mounts with one target among the workspace's and every plan's freezes.
 */
export function assertUserMountsClear(
  where: string,
  guarded: Pick<GuardResult, 'targets'>,
  plans: readonly UserMountPlan[],
  workspaceMounts: readonly string[],
): void {
  for (const p of plans) {
    const owned = userMountOwned(p);
    for (const { setting, target } of guarded.targets) {
      if (owned.ownedTargets.includes(target)) {
        throw usageError(
          `${where}: ${setting}: the target ${target} is one devc-sbx mounts to freeze the git repos of ${p.setting}`,
        );
      }
      for (const o of owned.ownedTrees) {
        if (isWithin(o, target)) {
          throw usageError(
            `${where}: ${setting}: the target ${target} is ${
              target === o ? '' : 'inside '
            }${o}, git metadata devc-sbx freezes for ${p.setting}`,
          );
        }
      }
    }
  }
  try {
    assertDistinctTargets([
      ...workspaceMounts,
      ...plans.flatMap((p) => p.mounts),
    ]);
  } catch (err) {
    if (err instanceof SandboxError) {
      throw usageError(`${where}: ${err.message}`);
    }
    throw err;
  }
}

/** Every user plan's freeze mounts, in order (the sandbox layer adds them after the workspace's). */
export function userMountSpecs(plans: readonly UserMountPlan[]): string[] {
  return plans.flatMap((p) => p.mounts);
}

/** Creates the missing `hooks` dirs of every user plan's git dirs. */
export async function createUserMountHooksDirs(
  plans: readonly UserMountPlan[],
): Promise<void> {
  for (const p of plans) await createHooksDirs(p.plan);
}

/**
 * Writes the relative-worktree keys in each user plan, as `up` does for the workspace folder
 * (`relative_worktrees.ts`): under a target, and at its own path too when `relative` (the
 * sandbox's gitconfig sets `worktree.useRelativePaths`, so git there would write the keys itself,
 * into a config it cannot write). Returns the output lines (stderr).
 */
export async function enableUserMountRelativeWorktrees(
  runner: Runner,
  plans: readonly UserMountPlan[],
  relative: boolean,
): Promise<string[]> {
  const lines: string[] = [];
  for (const p of plans) {
    const r = await enableRelativeWorktreesAtUp(runner, p.plan, {
      always: relative,
    });
    lines.push(...r.warnings);
    if (r.summary !== null) lines.push(`${r.summary} under ${p.source}`);
  }
  return lines;
}

/** `mount ~/work/web at /workspaces/web · 1 repo frozen`. */
export function userMountLine(p: UserMountPlan, home: string): string {
  const c = checkoutsOf(p.plan);
  return `mount ${tildePath(p.source, home)} at ${
    p.target === p.source ? 'its own path' : p.target
  } · ${checkoutCounts(c.repos, c.worktrees)} frozen`;
}
