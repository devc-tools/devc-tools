---
status: done
completed: 2026-12-06
---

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

Revised with the user (2026-12-06), superseding the code-root design and the `paths.mode`
switch: the folder `up` is given (cwd by default) **is** the root, mounted at an optional
`paths.target` (e.g. `/workspaces`); everything in it is at `<target>/<path relative to the
folder>`. See "Revision 2026-12-06" under Implementation notes.

**Status: implemented** (2026-12-06, unattended; revised the same day). Host checks are the
user's (below).

## Running unattended

Go, git and deno here; no Docker, no `gh`. Choices the plan leaves open: decide, record under
"Implementation notes", continue; stop only for something weakening the threat model in
`.plans/design/devc-sbx.md`.

## Checklist

- [x] Fill in Existing touchpoints and exact Contracts from the current code
- [x] Config: `paths` in `~/.config/devc-sbx/config.jsonc` (below), validated, defaulted
- [x] Mount planning with a target: every target (folder, repos, worktrees, frozen git pieces)
      mapped to `<target>/<path relative to the folder>`; `workspaceMount`/`workspaceFolder` to
      match
- [x] Refusals with a target (below)
- [x] Revision 2026-12-06: `paths.target` replaces `paths.mode`/`paths.codeRoots`; the folder is
      the root; a git dir outside it is refused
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
- devc-core (reused, unchanged): `posix.ts` `relativeUnderPosix(base, path)`. (`mounts.ts`
  `defaultTarget` was used by the code-root design; see the revision notes for why it no longer
  fits.)
- Tests: `tests/folder_test.ts`, `tests/config_test.ts`, `tests/commands_test.ts`,
  `tests/user_devcontainer_test.ts`, `tests/sandbox_config_test.ts`, `tests/e2e_test.ts`.
- Docs: `devc-sbx/README.md` ("The config file", "The folder"), `.plans/design/devc-sbx.md`.

## Contracts

### Config (`~/.config/devc-sbx/config.jsonc`)

```jsonc
"paths": { "target": "/workspaces" } // optional; unset: every path at its own host path
```

- `paths` optional; unknown keys under it refused (`config: paths.<key>: unknown key`), including
  the superseded `mode` and `codeRoots`.
- `paths.target` optional. When set: an absolute path; one trailing `/` trimmed; no `//`, `.`,
  `..` segments; not `/`; no comma, double quote or control character; not equal to or under a
  reserved root (`RESERVED_TARGET_ROOTS` in `config.ts`: `/bin`, `/boot`, `/dev`, `/etc`, `/home`,
  `/lib*` (prefix), `/opt`, `/proc`, `/root`, `/run`, `/sbin`, `/sys`, `/tmp`, `/usr`, `/var`).
  Each refusal: `config: paths.target: …`, exit 2.
- `SandboxConfig.paths: { target?: string }`; `reservedRootOf(path): string | null` exported.

### Mapping (`folder.ts`)

- `planFolder(folder, { home, maxRepos?, target? })`. Absent `target` = host layout.
- `PathLayout = { mode: 'host' } | { mode: 'target'; folder: string; target: string }`;
  `containerPathFor(layout, hostPath)`: `host` → `hostPath`; `target` → the target for the
  folder itself, `<target>/<relativeUnderPosix(folder, hostPath)>` for a path inside it, throws
  for a path outside it (a bug: planning refuses those first).
- `FolderPlan.layout`, `FolderPlan.workspaceFolder` (the folder's container path);
  `buildDevcontainerConfig` writes `workspaceFolder: plan.workspaceFolder`. Host output is
  unchanged byte for byte.

### Refusals with a target (exit 2, naming the path)

- A git dir outside the folder (a worktree's main repo, a submodule's git dir):
  `<git dir> (used by <checkout>) is outside <folder>; with paths.target only the folder is mounted, at <target>, so it has no place in the sandbox. Run "devc-sbx up" in a folder that holds both, or remove paths.target`.
- Absolute pointers, for each checkout in the folder: a worktree's `.git` `gitdir:` line, its
  `worktrees/<n>/gitdir` and `commondir`; a linked checkout's `.git` `gitdir:` line:
  `<file> holds an absolute path (<value>), which does not exist in the sandbox with paths.target set. Run "git worktree repair --relative-paths" in <checkout> (git 2.48+), or remove paths.target`
  (for a linked checkout: `Make its gitdir: line relative, or remove paths.target`).
- Two sources on one target (any layout; cannot happen with one root, checked anyway):
  `two mounts map to <target> in the sandbox: <source1> and <source2>`.
- `clones.path` overlapping the target (`assertClonesPath`, on mapped paths):
  `config: clones.path: "<p>" overlaps <target> in the sandbox; pick another path`.

### Guards

- `GuardContext.containerFolder` (required): `${containerWorkspaceFolder}` in the user file
  substitutes to it (the devcontainer CLI's own value), `${localWorkspaceFolder}` to the host
  folder.
- `ownedTargetsFor(plan, clonesPath)`: the folder, checkouts, `<checkout>/.git` and frozen git
  dirs by their container paths (mount targets were already container paths). The sandbox
  layer's fixed trees (`/etc/devc-sbx`, `/etc/gitconfig`, `/etc/claude-code`) all sit under a
  reserved root, so a target can never cover them (tested).

### Summary lines

- `up`, after the `repos:` line: `paths: host (the folder is at its own path in the sandbox)` or
  `paths: the folder is <target> in the sandbox`.
- `status`, after `repos:`: `paths: …` the same text (from the config); when the running
  sandbox's saved `remoteWorkspaceFolder` differs: `… — the running sandbox has it at <path>;
  "devc-sbx down" and "up" to apply`. A config or planning error prints the reason instead.

### Unchanged

- The audit (host paths on the host), the clones volume, the policy, the proxy.
- `paths` is an ordinary config key; nothing profile-specific.

## Concept boundaries

- devc's "workspace mirror" (`mirrorCodeRoots`) produces the same `/workspaces/<rel>` paths when
  the sandbox folder is a devc code root and the target is `/workspaces`; devc-sbx reads no devc
  setting and has no code roots of its own.

## Validation

- `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`.
- devc-core `deno task check` / `deno task test` if touched (2 pre-existing failures in this
  container: default_config_test materialized config, git_dirs_test cliWorktreeMounts).

## Host checks (the user)

- With `"paths": { "target": "/workspaces" }`: `up` in a folder of repos with relative
  worktrees; `pwd` is `/workspaces`; repos at `/workspaces/<rel>`; `claude --resume` in a repo
  lists its devc sessions (devc's Claude home mounted); commit+push from a worktree; clean audit
  at `down`.

## Implementation notes

### Revision 2026-12-06: the folder is the root, at `paths.target`

The user wants whatever is in the folder `up` starts in (the cwd by default) included, with that
folder as the root: `up` in `~/code-sbx` holding `aaa`, `aaa.worktrees/x`, `tools/bbb`,
`tools/bbb.worktrees/y` gives `/workspaces/aaa`, `/workspaces/aaa.worktrees/x`,
`/workspaces/tools/bbb`, `/workspaces/tools/bbb.worktrees/y`, every repo and worktree discovered,
frozen and audited as in host mode. The user then chose a **target path over a mode switch**:
`"paths": { "target": "/workspaces" }` rather than `"mode": "workspaces"`, so the mount point is
explicit and not tied to devc's directory name. Superseded: `paths.mode`, `paths.codeRoots`,
`resolveCodeRoots`, the "one code root per sandbox" choice, and the refusals "folder under no code
root", "folder is a code root itself" and "outside git dir under another root" (the first-round
notes below are kept as history).

- **No devc-core mapping helper.** `defaultTarget('source', p, root)` always roots at
  `/workspaces` (a target is now any path) and maps the root itself to
  `/workspaces/<basename>`, not `/workspaces`. `containerPathFor` is a three-line local function
  on devc-core's `relativeUnderPosix`. devc-core unchanged.
- **A git dir outside the folder is refused** (exit 2, naming it and the checkout using it,
  suggesting a folder that holds both or removing `paths.target`): with the folder as the root it
  has no place under the target, and mounting it elsewhere would break relative links. This
  only mounts less; no threat-model property changes (the freeze, guards and audit are the same).
- **Reserved target roots** (`RESERVED_TARGET_ROOTS`): `/bin`, `/boot`, `/dev`, `/etc`, `/home`
  (holds `/home/vscode`, the remote user's home, and any other user's), `/lib*` by prefix,
  `/opt` (features install there), `/proc`, `/root`, `/run`, `/sbin`, `/sys`, `/tmp`, `/usr`,
  `/var`; plus `/` itself. A target equal to or under one is refused; none can contain one (the
  only path containing them is `/`). The sandbox layer's fixed mounts (`/etc/devc-sbx/ca.crt`,
  `/etc/gitconfig`, `/etc/claude-code/CLAUDE.md`) are under `/etc`, so the guards' fixed owned
  trees are all reserved (a test checks every fixed owned tree against `reservedRootOf`); the
  clones path, the other fixed owned target, is compared with the target by `assertClonesPath`
  at `up`. Spaces are allowed in a target (only comma, quote and control characters break a
  mount spec).
- **Summaries**: `paths: the folder is <target> in the sandbox` (no mode word, no code root);
  host unchanged.
- **e2e** (not run here): `paths.target: "/workspaces"` on `<tmp>/code-sbx` holding `app`, a
  `--relative-paths` worktree `app.worktrees/wt` and a nested repo `tools/lib`: `pwd` is
  `/workspaces`, `tools/lib` at `/workspaces/tools/lib` with its config frozen, the host path
  absent, freezes at the mapped paths, `git worktree list` without `prunable`, commit and push
  from the worktree, clean audit at `down`.

Validation of the revision: in `devc-sbx/cli/`, `deno fmt --check`, `deno lint`, `deno task
check` clean; `deno task test` 111 passed, 0 failed, 2 ignored (the e2e tests).

### First round (2026-12-06, superseded where the revision says)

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
- **Summaries.** `up` prints `paths: <layoutLine>` after the repos line; `status` prints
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

## Outcome

optional `paths.target` in
`config.jsonc` (revised 2026-12-06 from `paths.mode`/`codeRoots`): unset, the host layout
(unchanged); set (e.g. `"/workspaces"`), the folder `up` is given mounts at the target and
everything in it at `<target>/<path in the folder>`, so Claude session keys match devc's.
Target validated (plain absolute path; not `/` or under /bin /boot /dev /etc /home /lib* /opt
/proc /root /run /sbin /sys /tmp /usr /var; not overlapping `clones.path`). Exit 2: absolute
worktree/gitdir/commondir links in the folder (`git worktree repair --relative-paths`), a git
dir outside the folder, two sources on one target. Guards follow the mapped targets and
substitute `${containerWorkspaceFolder}` as the CLI does; `up` and `status` print the layout
(`status` flags a running sandbox with another). Deno tests 111 pass (2 e2e ignored; a gated
target e2e). **Still to run by the user:** the host checks (`up` in a folder of repos with
relative worktrees; `pwd` is `/workspaces`; repos at `/workspaces/<rel>`; `claude --resume` in
a repo lists its devc sessions (devc's Claude home mounted); commit+push from a worktree; clean
audit at `down`; and the e2e with `DEVC_SBX_E2E=1`).
