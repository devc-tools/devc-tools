---
status: done
completed: 2026-12-09
---

# devc-sbx-user-mount-freezes — freeze the git repos that `devc.jsonc` bind mounts reach

Today only the folder given to `up` (bind mode) gets frozen git metadata. A bind mount in the user
devcontainer file (`~/.config/devc-sbx/devc.jsonc`) whose source is a git repo, or holds one,
only gets a warning on every run (`mount <source> (is the git repo <repo>: its git metadata is
writable, no freezes)`). The user expected those repos to be protected the same way as the
folder: devc protects `mounts` rows through devc-core's `gitProtectLayer`, but devc-sbx never used
it.

This plan runs devc-sbx's own folder scan (`planFolder`, full depth) on each writable bind source
in the user file. It freezes every repo, worktree and git dir found there at its path in the
sandbox, in both workspace modes. The "git repo" warning goes away. Design:
`.plans/design/devc-sbx.md`. Decided with the user on 2026-12-07: option 2 (devc-sbx's scan, not
devc-core's shallower `gitProtectLayer`).

## Running unattended

As in devc-sbx-cli: Go, git and `deno` here, no Docker, no `gh`. Everything under Validation must
pass here; "Host checks" are run later by the user. Choices the plan leaves open are made and
recorded under "Implementation notes"; stop only for something that would weaken the threat model.

Another agent may be changing `devc-sbx/` at the same time (the CLI surface rework,
`.plans/design/devc-sbx-cli-surface.md`). Re-read the touchpoints before editing and keep commits
to this plan's files.

## Checklist

- [x] Each writable bind source in the user file is planned with `planFolder` at its target; its
      freeze mounts join the sandbox layer
- [x] Refusals for user bind sources (Contracts, "Refusals")
- [x] A Feature's bind mount that reaches a git repo is refused
- [x] The owned targets and trees include the user mounts' freezes
- [x] Missing `hooks` dirs are created for the user mounts' git dirs too
- [x] The "git repo" risk is gone; `gitRepoTouched` stays only if something still uses it
- [x] `up` and `status` show each frozen user mount
- [x] Docs: `devc-sbx/README.md`, `.plans/design/devc-sbx.md`
- [x] Tests

## Existing touchpoints

- `devc-sbx/cli/folder.ts`:
  - `planFolder(folder, { home, maxRepos, target })` walks a folder (reading files only), classifies
    each checkout, refuses what cannot be protected, and returns a `FolderPlan`. That plan holds
    `mounts` (the freezes and per-checkout binds), `workspaceMount` (the folder itself, rw),
    `frozenGitDirs`, `hooksToCreate` and `layout`.
  - `createHooksDirs(plan)`.
  - `assertDistinctTargets(specs)`.
  - `assertFolderAllowed(folder, home)`.
- `devc-sbx/cli/user_devcontainer.ts`:
  - `guardUserLayer` checks the user file; `guardMounts` collects `result.binds` and the risks.
  - `guardMergedConfiguration` checks what Features and the image add, after the devcontainer
    CLI's `read-configuration`.
  - `ownedTargetsFor(plan, volumeTarget)` gives the targets and trees a user mount may not
    overlay.
  - `gitRepoTouched` and `repoTouchMeaning` produce today's warning.
- `devc-sbx/cli/sandbox_config.ts`: `buildDevcontainerConfig` layers defaults → user file →
  sandbox layer. The sandbox layer's `mounts` start with `workspace.mounts`.
- `devc-sbx/cli/commands.ts`:
  - `up` guards the user file, builds the config, reads the merged configuration and creates the
    hooks dirs.
  - `status` recomputes the user file's risks.
- `devc-sbx/cli/relative_worktrees.ts`: what `up` does to a bind-mode folder's worktrees when there
  is a target.
- `devc-core/overlay.ts` (`classifyGitRows`, `gitProtectLayer`): devc's version of this, for
  comparison only. Do not call it from devc-sbx.

## Contracts

### Which mounts

A **user bind** is a bind mount the user file declares in `mounts` or `runArgs` (`-v`, `--mount`),
as `guardMounts` already recognises it, that is **not `readonly`**. Its source `S` is resolved to
a real host path and is a directory. A read-only bind needs no freezes and gives no warning. A bind
whose source is a file is not planned. Named volumes and tmpfs are not affected.

For each user bind with target `T`:

```
plan = planFolder(S, { home, maxRepos, target: T === S ? undefined : T })
```

- `plan.mounts` is added to the sandbox layer's `mounts`, after the workspace's mounts.
  `plan.workspaceMount` is **not** added: the user's own mount of `S` stays as the user wrote it.
- When `S` holds no repo, nothing is added.
- `T === S` uses the host layout: absolute `gitdir:` pointers keep working, as with
  `workspace.target: "host"`.
- A worktree inside `S` with an absolute pointer, under a `T` that differs from `S`, gets the same
  treatment as the workspace folder under a target (see `relative_worktrees.ts`). If `up` repairs
  the workspace's worktrees, it repairs these too; otherwise they are refused with the same
  message.
- `maxRepos` is the same limit the workspace folder uses, counted per source.

### Refusals (exit 2, naming the setting and the path)

Everything `planFolder` refuses applies to a user bind:

- `/` and the home folder (`assertFolderAllowed`);
- devc-sbx's config and cache dirs (already refused by `checkSource`);
- a path that cannot be mounted;
- a `.git` that is a link;
- broken worktree links;
- more than `maxRepos` repos;
- a git dir outside `S` when `T` differs from `S`.

The message starts with the user file and the setting, as other user-file refusals do:
`devc.jsonc: mounts[2]: …`.

A **Feature's** bind mount (from `guardMergedConfiguration`) that reaches a git repo is refused,
not frozen: it is only known after the merge, so freezing it would mean writing the config and
reading it a second time. Message: `Feature <id>: mounts[…]: <source> is (or holds) the git repo
<repo>; devc-sbx cannot freeze a Feature's mounts`.

### Guards

- The freeze targets of every user bind are added to the owned trees and targets
  (`ownedTargetsFor` or its caller). No other user mount, and no Feature mount, may sit on or
  inside them.
- `assertDistinctTargets` runs over the workspace's mounts and every user bind's freezes together.
- `hooksToCreate` from every user bind's plan is created before the container starts, as for the
  workspace.

### Output

The `mount … (is the git repo …)` risk is no longer produced. `up` and `status` add one line per
user bind that holds repos, after the workspace line, in the format of
`.plans/design/devc-sbx-cli-surface.md`:

```
mount ~/work/web at /workspaces/web · 1 repo frozen
```

## Concept boundaries

- **devc's `gitProtect`** (`devc-core/overlay.ts`, the `gitProtect` key in devc's `devc.jsonc`) is
  devc's per-row protection. This plan does not use it and adds no `gitProtect` key to devc-sbx.
  `devc.jsonc` here means devc-sbx's user file, `~/.config/devc-sbx/devc.jsonc`.
- **The workspace folder plan** stays one `FolderPlan` with `workspaceMount`. User binds get their
  own `FolderPlan`s whose `workspaceMount` is ignored. Do not fold them into the workspace's plan.
  `status`'s `repos:` count stays the workspace's.
- **Risks** (warned) vs **refusals** (exit 2): this plan turns one risk into freezes, and adds one
  refusal (Feature mounts that reach repos).

## .gitignore

Nothing.

## Tests

- A user bind of a repo: freezes at `T` (`.git/config` and `hooks` read-only), with no warning.
- A user bind of a folder of repos, with a worktree and a bare repo: every git dir is frozen, at
  its path under `T`.
- `T === S`: host layout, with absolute pointers allowed.
- `readonly` user bind: no freezes and no warning.
- A file source, a named volume or a tmpfs: nothing planned.
- Refusals: the home folder, `/`, a `.git` link, a git dir outside `S` with `T` differing from
  `S`, more than `maxRepos` repos. Each message names `devc.jsonc` and the setting.
- A second user mount on a frozen target: refused.
- A Feature mount of a repo: refused.
- Volume mode: user binds are still frozen.
- `hooksToCreate` from user binds is created.
- `status`: shows the `mount:` line, and no longer gives the git repo warning.

## Validation

In `devc-sbx/cli`: `deno task check`, `deno task test`.

## Host checks (the user, on the host, after the plan)

- `devc.jsonc` with `"mounts": ["type=bind,source=${localEnv:HOME}/code/other-repo,target=/workspaces/other"]`.
  Run `devc-sbx up`, then in the sandbox `echo x >> /workspaces/other/.git/config`: refused
  (read-only file system). Commit and push in `/workspaces/other` still work.
- The same with a folder of repos as the source.
- The same mount with `,readonly`: no freezes, no warning.

## Implementation notes

Implemented 2026-12-09.

- New `devc-sbx/cli/user_mounts.ts`: `planUserMounts`, `userMountOwned` / `withUserMountsOwned`,
  `assertUserMountsClear`, `userMountSpecs`, `createUserMountHooksDirs`,
  `userMountRelativeRepos`, `userMountLine`. The sandbox layer takes the freezes as
  `SandboxSpec.userMountFreezes`, after `workspace.mounts`; the workspace's `FolderPlan` is
  untouched.
- `guardUserLayer` now returns `writable` (writable binds with an absolute target: setting,
  source, target) and `targets` (every mount's target). `readonly` is read from `--mount` specs
  (`readonly`, `ro`, `readonly=true`) and from a `-v` flag's `:ro`. `-v` targets are now checked
  against the owned targets too (they were not before).
- `planFolder` takes `forMount`: only `/` and the home folder are refused (the guards already
  check devc-sbx's own dirs and allow `~/.config/devc-sbx/claude`), and the target refusals name
  "the mount target" and suggest `target` = `source` instead of `workspace.target`. In practice
  `checkSource` refuses `$HOME` and `/` first (they hold devc-sbx's dirs); the message still names
  the file and the setting.
- Refusal messages use the setting as the guards already name it (`/…/devc.jsonc: mount
  type=bind,…: …`), not `mounts[2]`: "as other user-file refusals do".
- A plan's own mount of the source (a bare repo as the source gives one at `T`) is dropped from the
  freezes, and `T` itself is not owned: the user's mount stays as written.
- Feature (and image-metadata) binds reaching a repo are refused only when writable; a `readonly`
  one passes, as a read-only user bind needs no freezes. Volume `device=` paths in a Feature count
  as binds for this. In the user file they are no longer warned about (named volumes are not
  affected).
- Relative worktrees (follow-up, decided with the user 2026-12-09): devc-sbx no longer writes
  `core.repositoryformatversion` / `extensions.relativeWorktrees` on its own, for the folder or
  the user mounts. When the sandbox's gitconfig sets `useRelativePaths` (target not `"host"`),
  `up` (also on a running sandbox, using the applied config) lists the frozen repos lacking them
  and, on a terminal with host git 2.48+, asks `[y/N]`; yes writes them in place, no is recorded
  in `~/.cache/devc-sbx/<name>/relative-worktrees-declined.json` and not asked again. Every repo
  still lacking them gets one warning with the by-hand commands (version first: the extension
  alone with version 0 makes git refuse the repo, checked here). Without them `git worktree add`
  in the sandbox fails up front with only a `-b` branch left (checked with a read-only bind mount
  of `.git/config`). `relative_worktrees.ts` now exports `offerRelativeWorktrees`;
  `enableRelativeWorktreesAtUp` and the earlier `{ always }` option are gone; the agent note says
  why `git worktree add` can fail and to tell the user. devc web's own write
  (`devc/web/git_worktree.ts`, on a worktree the user asks it to make) is unchanged.
- `gitRepoTouched` stays (the Feature refusal); `repoTouchMeaning` is gone. `warnings.json` from
  an older `up` may still hold the old risk: `savedRisks` drops it (`isLegacyRepoRisk`).
- `status` buffers its workspace lines so the `mount` lines follow `repos:`, then `devc.jsonc:`.
- Not done (follow-up): a repo added under a user mount's source while the sandbox runs is not a
  `needs build:` item (only the workspace folder's checkouts are tracked in `applied.json`).
  With `workspace.target: "host"` and a user mount under another target, the sandbox's gitconfig
  does not set `useRelativePaths`, so `git worktree add` there writes absolute container paths that
  the next `up` refuses.

Verified: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` (240 passed, 5
ignored, after the follow-up) in `devc-sbx/cli`. Host checks are in `.plans/devc-sbx-host-tests.md`.

## Outcome

a
writable bind mount in devc-sbx's `devc.jsonc` (`mounts`, `-v`, `--mount`) whose source is (or
holds) a git repo is frozen like the workspace folder: `planFolder` (new `forMount` option) runs
on the source at its target (host layout when target = source), in both workspace modes, with
the folder's refusals naming the file and the setting (new `devc-sbx/cli/user_mounts.ts`). The
freezes join the sandbox layer after the workspace's, become owned targets and trees for other
user and Feature mounts, and get their missing `hooks` dirs. `up` and
`status` print `mount ~/work/web at /workspaces/web · 1 repo frozen`. The "git repo, no
freezes" warning is gone (an older `warnings.json`'s is dropped); a Feature's (or the image's)
writable bind that reaches a repo is refused. README § Your mounts of git repos: frozen; design
updated. Verified: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` (238
passed, 5 ignored) in `devc-sbx/cli`. Not run: the host checks, gathered in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md). Follow-ups in the plan's notes (new repos under
a user mount are not a `needs build:` item). Follow-up (same day): `up` no longer writes the
relative-worktree keys into repos on its own; on a terminal it asks `[y/N]` (a no is remembered),
and warns about each repo still lacking them with the by-hand commands.
