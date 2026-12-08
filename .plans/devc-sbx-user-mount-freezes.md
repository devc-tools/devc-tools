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

- [ ] Each writable bind source in the user file is planned with `planFolder` at its target; its
      freeze mounts join the sandbox layer
- [ ] Refusals for user bind sources (Contracts, "Refusals")
- [ ] A Feature's bind mount that reaches a git repo is refused
- [ ] The owned targets and trees include the user mounts' freezes
- [ ] Missing `hooks` dirs are created for the user mounts' git dirs too
- [ ] The "git repo" risk is gone; `gitRepoTouched` stays only if something still uses it
- [ ] `up` and `status` show each frozen user mount
- [ ] Docs: `devc-sbx/README.md`, `.plans/design/devc-sbx.md`
- [ ] Tests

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

(Filled in during implementation.)
