# devc-sbx-workspace-paths — mount under /workspaces like devc, as an option

Today devc-sbx mounts the folder, its repos, worktrees and frozen git pieces at their own host
paths (`/Users/<you>/…`). devc mirrors projects to `/workspaces/<path under code root>`. Claude
Code keys sessions by working-directory path, so the same project gets different session keys in
the two, and the user's existing sessions and plans use `/workspaces/…`. The user's repos use
relative worktree pointers (`git worktree add --relative-paths` / `worktree.useRelativePaths`),
which work at any mount location.

Decided with the user (2026-12-05): support both layouts. `host` stays the default (least
surprising for others; works with git's default absolute pointers); `workspaces` matches devc
for users who already normalized on it. This also fixes the layout the later devc-web-sandboxes
plan builds on (devc web is to move onto sbx; the user shares `~/.config/devc/.claude` with
sandboxes during the transition, accepting that a sandboxed agent can plant hooks that run in
devc containers until devc web runs everything on sbx).

**Status: implemented** (2026-12-06, unattended). Host checks are the user's (below).

## Running unattended

Go, git and deno here; no Docker, no `gh`. Choices the plan leaves open: decide, record under
"Implementation notes", continue; stop only for something weakening the threat model in
`.plans/design/devc-sbx.md`.

## Checklist

- [x] Fill in Existing touchpoints and exact Contracts from the current code
- [x] Config: `paths` in `~/.config/devc-sbx/config.jsonc` (below), validated, defaulted
- [x] Mount planning in `workspaces` mode: every target (folder, repos, worktrees, frozen git
      pieces, a worktree's primary outside the folder) mapped through devc-core's code-root
      mapping; `workspaceMount`/`workspaceFolder` to match
- [x] Refusals in `workspaces` mode (below)
- [x] `status`/`up` summary shows the mode and the mapped path
- [x] User-devcontainer guards: the "protected targets" set follows the mapped targets
- [x] README section; design doc decision bullet
- [x] Tests (unit with the fake runner; e2e gated on `DEVC_SBX_E2E=1` covers one `workspaces` run)

## Existing touchpoints

- `devc-sbx/cli/folder.ts`:
  - `planFolder(folder, { home, maxRepos })` — walks the folder (`walkGit`), classifies each find
    (`classify`: `primary`, `worktree`, `linked`, `bare`; `resolveWorktreeCheckout` checks the
    `.git` / `worktrees/<n>/gitdir` / `commondir` triangle on real paths), and builds the mount
    set. Every mount goes through `bind(path, ro)`, which writes `source=<p>,target=<p>` — the one
    place a host path becomes a container path. Also `gitProtectMounts` / `gitDirProtectMounts`
    (devc-core `mounts.ts`) with `{ source: p, target: p }`.
  - `FolderPlan` — `folder`, `folderIsCheckout`, `checkouts`, `frozenGitDirs`, `outsideGitDirs`
    (git dirs outside the folder, mounted "at their own path"), `hooksToCreate`,
    `workspaceMount`, `mounts`. Host paths everywhere; no container path field.
  - `readGitdirPointer(dotGit)` — the raw `gitdir:` text of a `.git` file.
- `devc-sbx/cli/sandbox_config.ts` — `buildDevcontainerConfig`: `workspaceMount:
  plan.workspaceMount`, `workspaceFolder: plan.folder`, `mounts: [...plan.mounts, …]`.
- `devc-sbx/cli/commands.ts`:
  - `up` — `planFolder` then `assertClonesPath(config.clones.path, plan)` (compares the clones
    path with `plan.folder` and `plan.outsideGitDirs`: container paths that are host paths today);
    the guard context (`home`, `folder`, `unsafe`, `ownedTargetsFor(plan, clones)`);
    `resolveRemoteEnv(merged, folder, folder)` and `remoteWorkspaceFolder ?? folder` for the
    saved connection; the summary lines after "devc-sbx is up for".
  - `status` — plans the folder (host mode) before loading the config, prints `repos: …`; the
    user file's guard context uses `ownedTargetsFor(null, …)`.
  - `sandboxConnection` — `remoteWorkspaceFolder ?? folder` (only when connection.json is lost).
- `devc-sbx/cli/user_devcontainer.ts`:
  - `GuardContext` (`folder` = `${localWorkspaceFolder}`) and `substitute`, which passes the
    host folder as **both** `${containerWorkspaceFolder}` and `${localWorkspaceFolder}`.
  - `ownedTargetsFor(plan, clonesPath)` — `ownedTargets`: the clones path, `plan.folder`, every
    non-bare checkout path, every mount target; `ownedTrees`: `/etc/devc-sbx`, `/etc/gitconfig`,
    `/etc/claude-code`, `<checkout>/.git`, every frozen git dir. Host paths for the folder,
    checkouts and git dirs; mount targets parsed from the specs.
- `devc-sbx/cli/config.ts` — `SandboxConfig`, `validateConfig` (top-level `onlyKeys` list),
  `STARTER_CONFIG`.
- `devc-sbx/cli/audit.ts` — snapshots host paths on the host; unchanged.
- devc-core (reused, unchanged): `mounts.ts` `defaultTarget('source', hostPath, root)` →
  `/workspaces/<path under root>`; `worktree.ts` `longestRootAncestor(path, roots)`; `mounts.ts`
  `unfoldHome`; `workspace_mirror.ts`'s rules (no mirror when the source **is** a code root; a
  worktree mirrors from the longest root holding it **and** its primary; absolute `gitdir:` is not
  mirrored).
- Tests: `tests/folder_test.ts`, `tests/config_test.ts`, `tests/commands_test.ts`,
  `tests/user_devcontainer_test.ts`, `tests/sandbox_config_test.ts`, `tests/e2e_test.ts`.
- Docs: `devc-sbx/README.md` ("The config file", "The folder"), `.plans/design/devc-sbx.md`.

## Contracts

### Config (`~/.config/devc-sbx/config.jsonc`)

```jsonc
"paths": {
  "mode": "host",              // "host" (default) | "workspaces"
  "codeRoots": ["~/code"]      // required (non-empty) for "workspaces"; ignored by "host"
}
```

- `paths` optional; unknown keys under it refused (`config: paths.<key>: unknown key`).
- `paths.mode`: `"host"` or `"workspaces"`, default `"host"`.
- `paths.codeRoots[i]`: an absolute path, `~` or `~/<rest>`; no `//`, `.`, `..` segments, no
  trailing `/` (one is trimmed), not `/`, no comma, quote or control character; listed once.
  Default `[]`. `paths.mode: "workspaces"` with no code roots: `config: paths.codeRoots: required
  when paths.mode is "workspaces"`. All exit 2.
- `SandboxConfig.paths: { mode: 'host' | 'workspaces'; codeRoots: string[] }`, as written.
- `resolveCodeRoots(codeRoots, home): string[]` (config.ts) — `~` through devc-core's
  `unfoldHome`, then `Deno.realPath` when the root exists (the folder is a real path, so a code
  root behind a symlink must be compared real), the expanded path otherwise.

### Mapping (`folder.ts`)

- `planFolder(folder, { home, maxRepos?, paths?: { mode, codeRoots } })` — `codeRoots` already
  resolved. Absent `paths` = `host`.
- `PathLayout = { mode: 'host' } | { mode: 'workspaces'; codeRoot: string }`;
  `containerPathFor(layout, hostPath)`: `host` → `hostPath`; `workspaces` →
  `defaultTarget('source', hostPath, codeRoot)` (devc-core), only ever called with a path strictly
  under `codeRoot`.
- One code root per sandbox: the longest code root (`longestRootAncestor`) that holds the folder
  **and** every git dir outside it (`outsideGitDirs`), strictly. One base keeps every relative
  pointer valid in the sandbox, and it is devc's choice for a worktree ("the longest root holding
  both"). Every bind's target is `containerPathFor(layout, source)`.
- `FolderPlan` gains `layout: PathLayout` and `workspaceFolder` (the folder's container path);
  `buildDevcontainerConfig` writes `workspaceFolder: plan.workspaceFolder`. `host` output is
  unchanged byte for byte.

### Refusals in `workspaces` mode (exit 2, naming the path)

- Folder under no code root:
  `<folder> is under no code root (paths.codeRoots: <r1>, <r2>); paths.mode "workspaces" mounts a folder at /workspaces/<its path under a code root>. Add its code root, or set paths.mode to "host"`.
- Folder **is** a code root:
  `<folder> is a code root itself; paths.mode "workspaces" mounts a folder inside one at /workspaces/<its path under it>. Pick a folder inside it, or set paths.mode to "host"`.
- A git dir outside the folder (a worktree's primary, a submodule's git dir) under no code root
  that also holds the folder:
  `<git dir> (used by <checkout>) is under no code root that also holds <folder>; under paths.mode "workspaces" both must mirror from one code root. Move it, add a code root holding both, or set paths.mode to "host"`.
- Absolute pointers, for each checkout **in the folder**: a worktree's `.git` `gitdir:` line, its
  `worktrees/<n>/gitdir` and `commondir`; a linked checkout's `.git` `gitdir:` line:
  `<file> holds an absolute path (<value>), which does not exist in the sandbox under paths.mode "workspaces". Run "git worktree repair --relative-paths" in <checkout> (git 2.48+), or set paths.mode to "host"`
  (for a linked checkout: `Make the gitdir: line relative, or set paths.mode to "host"`).
- Two sources on one target (any mode; cannot happen with one base, checked anyway):
  `two mounts map to <target> in the sandbox: <source1> and <source2>`.
- `clones.path` overlapping the folder's or an outside git dir's **container** path (today's
  `assertClonesPath`, on mapped paths).

### Guards

- `GuardContext.containerFolder` (new, required): `${containerWorkspaceFolder}` in the user file
  substitutes to it (the devcontainer CLI's own value), `${localWorkspaceFolder}` to the host
  folder.
- `ownedTargetsFor(plan, clonesPath)`: the folder, checkouts, `<checkout>/.git` and frozen git
  dirs by their container paths (mount targets were already container paths).

### Summary lines

- `up`, after the `repos:` line: `  paths: host (the folder is at its own path in the sandbox)` or
  `  paths: workspaces (the folder is <container folder> in the sandbox; code root <root>)`.
- `status`, after `repos:`: `paths: …` the same text (from the config); when the running
  sandbox's saved `remoteWorkspaceFolder` differs: `… — the running sandbox has it at <path>;
  "devc-sbx down" and "up" to apply`. A config or planning error prints the reason instead.

### Unchanged

- The audit (host paths on the host), the clones volume, the policy, the proxy.
- `paths` is an ordinary config key; nothing profile-specific.

## Concept boundaries

- devc's "workspace mirror" (`mirrorCodeRoots`) is the mapping being reused; devc-sbx's
  `workspaces` mode is not devc's setting and does not read it.

## Validation

- `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`.
- devc-core `deno task check` / `deno task test` if touched (2 pre-existing failures in this
  container: default_config_test materialized config, git_dirs_test cliWorktreeMounts).

## Host checks (the user)

- `paths.mode: "workspaces"` on a real code folder with relative worktrees: `up`, `pwd` in the
  sandbox is `/workspaces/<rel>`, `claude --resume` lists existing devc-container sessions for
  that project (with the shared Claude home), commit and push from a worktree, clean audit at
  `down`.

## Implementation notes

Implemented unattended (no Docker, no `gh`). Choices made where the plan left one open:

- **One code root per sandbox.** Every target is mapped from the same root: the longest code
  root (`longestRootAncestor`) holding the folder **and** every git dir outside it, strictly.
  That is devc's choice for a worktree ("the longest root holding both") generalized to a folder
  of many checkouts, and it keeps every relative link valid in the sandbox. With nested roots and
  no outside git dir it is simply the longest root holding the folder, as devc.
- **A folder that is a code root itself is refused**, as devc's mirror skips it (there is no
  path under the root to mirror); falling back to an outer root would disagree with devc's
  targets for the repos inside.
- **Code roots are resolved** with devc-core's `unfoldHome` (`~`, `~/…`) and then
  `Deno.realPath` when they exist (the folder is always a real path; a root behind a symlink
  would otherwise never hold it). Duplicates after resolution are dropped. Validation accepts an
  absolute path, `~` or `~/<rest>` (one trailing `/` trimmed); `/`, `//`/`.`/`..` segments,
  commas, quotes and control characters are refused; `codeRoots` is checked in `host` mode too
  but unused there.
- **Absolute pointers are checked only for checkouts in the folder** (a worktree's `.git`
  `gitdir:` line, its `worktrees/<n>/gitdir` and `commondir`; a linked checkout's `.git`
  `gitdir:` line, with "make it relative" rather than `git worktree repair`). Worktrees outside
  the folder are not mounted in either mode, so their link files (still frozen) are not used in
  the sandbox; they are not refused. `core.worktree` in a submodule's config is not checked
  (not one of the plan's pointers).
- **Two sources on one target** cannot happen with a single root (the mapping is injective on
  paths under it); `assertDistinctTargets` checks the folder's whole mount set anyway, in both
  modes, after planning. Clones-path overlap stays in `assertClonesPath`, now on mapped paths.
- **Guards.** `GuardContext.containerFolder` is new and required: the guard's
  `${containerWorkspaceFolder}` substitution used the host folder, which under `workspaces`
  would have let a user mount at `${containerWorkspaceFolder}/app/.git` slip past the owned
  targets (tested). `ownedTargetsFor` maps the folder, checkouts, `<checkout>/.git` and frozen
  git dirs through the layout. `status` now passes its plan to `ownedTargetsFor` (it passed
  `null`), so its user-file check sees the same owned targets as `up`.
- **API.** `planFolder(…, { paths?: { mode, codeRoots } })` with resolved roots;
  `FolderPlan.layout` (`{ mode: 'host' } | { mode: 'workspaces', codeRoot }`) and
  `FolderPlan.workspaceFolder`; `containerPathFor(layout, hostPath)` (throws on a path not under
  the root: a bug, never user input); `layoutLine(plan)` for the summaries;
  `resolveCodeRoots(codeRoots, home)` in `config.ts`. Host-mode plans are unchanged (a test
  compares a `host` plan with code roots to the old call).
- **Summaries.** `up` prints `  paths: <layoutLine>` after the repos line; `status` prints
  `paths: …` after `repos:`, and when the sandbox is running and its saved
  `remoteWorkspaceFolder` (connection.json) differs, `— the running sandbox has it at <path>;
  "devc-sbx down" and "up" to apply`. `status` now loads the config before planning (a config
  error plans in host mode, as before, and prints no `paths:` line).
- **Connection.** `up` falls back to `plan.workspaceFolder` (not the host folder) when the CLI's
  outcome has no `remoteWorkspaceFolder`, and `remoteEnv` is resolved with it.
- **Starter config** gets a commented `"paths"` example; the starter still equals the defaults.
- **e2e** (`DEVC_SBX_E2E=1`, not run here): a second test with `paths.mode: "workspaces"` on
  `<tmp>/code/tools/work` (a repo plus a `--relative-paths` worktree): `pwd` is
  `/workspaces/tools/work`, the host path is absent, freezes at the mapped paths, `git worktree
  list` without `prunable`, commit and push from the worktree, clean audit at `down` (exit 0),
  host git still lists the worktree.

Validation run here: in `devc-sbx/cli/`, `deno fmt --check`, `deno lint`, `deno task check`
clean; `deno task test` 111 passed, 0 failed, 2 ignored (the two e2e tests). devc-core not
touched. Host checks not run.
