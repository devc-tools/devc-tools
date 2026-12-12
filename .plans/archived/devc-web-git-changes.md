---
status: done
completed: 2026-12-12
---

# devc web: changes to commit

Decided with the user on 2026-10-28. First of six plans (see "Git and the trusted host area" in
`PLAN.md`).

## Checklist

- [x] Prerequisite: the user has run `devc-web-host-environments`' manual validation on the Mac
      (done 2026-10-28; only Docker quit and Remove container are left, and neither blocks this).
- [x] `git_changes.ts`: the reading, its parser and a watch (contracts below).
- [x] `server.ts`: run the watch over running environments, and put its readings in the
      `projects` message.
- [x] `projects_view.ts`: `changes` / `changesProblem` on `RepoView`.
- [x] Page: the repo card's git mark shows the count.
- [x] Tests, README.
- [x] Manual (the user, on the Mac): a host project and a container project each show `● n`
      after an edit, and it clears after a commit, within one poll or right after an agent goes
      idle.

2026-10-29: implemented; everything but the manual check above is done (unit tests, `deno task
check`, `deno task test`). Left: that check, with devc web restarted on this checkout. Notes from
the implementation:

- `readChanges` runs through `Environment.runLimited`, not `run`: it already gives the 10 s
  timeout and the 1 MiB cap (`too_large`) for both kinds. It takes `Pick<Environment,
  'runLimited'>`, so its fakes in `tests/web_git_changes_test.ts` answer `runLimited`.
- The watch is `GitChangesWatch` (readings by environment id, then host folder). `server.ts` maps
  them to project folders for `buildProjects`' new last parameter.
- Page: `gitSync(git, problem, changes, changesProblem)`. With changes, the quiet ✓ gives way to
  `● n`; a `changesProblem` with no other mark shows a quiet `?`. `gitRollup` sums `●` too.

Decided 2026-10-29: untracked files count toward the mark (they are changes to commit, and
`.gitignore` already hides the ones that aren't).

## Goal

A repo card says when its working tree has changes to commit, beside the ahead/behind counts that
`GitStatusWatch` already shows.

## Why not on the host

`git status` runs the repo's own config: `core.fsmonitor`, and `filter.<x>.clean` drivers for
files whose stat changed. No flag turns off every config-named command, so the host must never
run it in a container's repo (`git_status.ts`'s header explains the same rule for ahead/behind).
It runs **in the environment** instead, through `Environment.run`:

- **Container:** a `docker exec` with the container's git. It runs the container's config inside
  the container, which crosses no boundary. The output is display data only.
- **Host project:** a direct run. `env_host.ts` already runs `git -C` in host projects, whose
  pages already have a host shell.

## Contracts

`devc/web/git_changes.ts`:

```ts
/** A repo's working tree against its index and HEAD. */
export interface GitChanges {
  /** Entries with a staged change (porcelain v2 `1`/`2` lines whose X is not `.`). */
  staged: number;
  /** Entries with an unstaged change (Y not `.`). */
  unstaged: number;
  /** `?` lines. */
  untracked: number;
  /** `u` lines. */
  conflicted: number;
}

/** Parses `git status --porcelain=v2 -z --untracked-files=normal` output. Ignores `#` headers. */
export function parseChanges(stdout: Uint8Array): GitChanges;

/** Runs it in `env` at `path` (the repo's path in the environment). Never throws. */
export function readChanges(
  env: Environment,
  path: string,
): Promise<GitChanges | { problem: string }>;
```

- argv: `['git', '--no-optional-locks', 'status', '--porcelain=v2', '-z', '--untracked-files=normal']`,
  `cwd` = the repo's path in the environment (`hostToContainerPath(folder, await env.mounts())`;
  for a host project that is the identity).
- Output cap of 1 MiB and a 10 s timeout. Over the cap, give `{ problem: 'too many changes to count' }`.
  A non-zero exit gives `git status: <first stderr line>`.
- **Only running environments.** A stopped container or host session gives no reading, and the
  field is absent.

A watch beside `GitStatusWatch` (not inside it: that class reads host data for every folder;
this one execs per environment). Its name is the implementer's. It polls every `GIT_POLL_MS`, and
refreshes one environment's repos when one of its agents turns `idle` or `done` (the server
already sees those transitions for activity recording). It runs at most one exec per environment
at a time.

Wire, on `RepoView` (`projects_view.ts`):

```ts
/** Its working tree's changes; absent until read, or while its environment isn't running. */
changes?: GitChanges;
/** Why there is no `changes` for a repo that should have one. */
changesProblem?: string;
```

Page (`static/sidebar.js`'s `gitMark` / `gitSync`): when `staged + unstaged + untracked + conflicted > 0`,
the mark shows `● <n>` (`--blocked` color) before `↑a ↓b`. The tooltip lists the four counts.
`changesProblem` goes in the tooltip. Conflicts take `--danger`.

## Concept boundaries

- `GitStatus` / `GitReading` / `GitStatusWatch` (`git_status.ts`) stay ahead/behind only, read
  on the host from data. Don't add the count there: it's a different data source with a
  different trust rule.
- `RepoView.git` stays as is. `changes` is a sibling field, not nested in `git`.

## Validation

- `cd devc && deno task check && deno task test` pass, with `web/git_changes.ts` in `check`'s list.
- Unit: `parseChanges` on fixture output with each line kind (`1`, `2` rename, `u`, `?`, `!`
  ignored, a path containing a newline, which `-z` makes safe), and on empty output.
- Unit: `readChanges` against a fake `Environment` whose `run` returns fixture bytes, exit 128,
  and output over the cap.
- Manual: a host project and a container project each show `● n` after an edit, and it clears
  after a commit, within one poll or immediately after an agent goes idle.

## Relevant files

`devc/web/git_status.ts` (the rule and the neighbour), `devc/web/environment.ts` (`run`),
`devc/web/server.ts` (the `gitWatch` wiring, around line 817), `devc/web/projects_view.ts`,
`devc/web/static/sidebar.js` (`gitMark`), `devc/README.md` (git status paragraph).

## Outcome

Built in 4fb2853 (2026-10-29): a repo card's git mark shows `● n` for changes to commit. The manual check is ticked from later use rather than a recorded run: uncommitted-files and stage-commit were built on `● n` and used, and later commits refined it (cheap `● n` reads, cffafac, 2026-11-12; no mark when there is nothing to do, 0454952, 2026-11-17).
