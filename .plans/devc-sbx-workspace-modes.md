# devc-sbx-workspace-modes — bind or volume workspace; a writable folder top level

With `paths.target` (devc-sbx-workspace-paths) the user binds a folder of repos such as
`~/code-sbx` (`aaa`, `aaa.worktrees/x`, `tools/bbb`, …) at `/workspaces`. Agents must be able to
work as a developer does there: `git worktree add ../aaa.worktrees/feat`, `git init` or
`git clone` a new repo beside the others. Today the folder's top level is read-only when it is
not itself a repo, so none of that works outside `/clones`.

The read-only top level protects little. An agent can already `git init` or add a worktree
inside any writable repo (the audit reports it, but only at `down`). Agent-written files that
never show in host `git status` exist today: files in ignored paths (`node_modules`, `.venv`,
`build`), `.git/info/exclude` (writable, not audited), files outside any repo. A committed
`.gitmodules` plus a gitlink may make host `git status` in the parent recurse into a planted
repo (**unverified**: the capture step below checks it).

This plan makes that explicit with two workspace modes, both supporting agents doing all their
work in the sandbox and pushing through the proxy:

- **bind** (today's folder mount, the default unless the user decides otherwise): convenient;
  the user accepts that agent-written files land in the host folder. The top level of a
  non-repo folder becomes **writable**. Existing repos' freezes and the audit stay, framed as
  protection of what existed at `up` plus a record and early warning, not a guarantee.
- **volume**: the workspace is a Docker volume at the workspace target (e.g. `/workspaces`),
  filled by cloning through the proxy. Nothing agent-written lands on the host disk; work leaves
  only by push (or an explicit `docker cp`). Most secure, at a convenience cost: no host editor;
  use the sandbox (or devc web on sbx, later).

Design: `.plans/design/devc-sbx.md`. After devc-sbx-workspace-paths (implemented); **before
devc-web-sandboxes**, which depends on how the workspace is mounted.

**Status: draft, not ready.** Open questions for the user are listed under "Open questions";
the touchpoints and contracts below are filled from the code as of 2026-12-06.

## Decided with the user (2026-12-06)

1. Two workspace modes, `bind` and `volume`, as above. Both support agents doing all work and
   pushing through the proxy.
   - **bind**: the user accepts agent-written files in the host folder. It still closes the
     bigger risks: credentials live only in the proxy, push rules apply, nothing on the host
     outside the folder is reachable, no damage to the host's root filesystem. The top level of a
     non-repo folder becomes writable so worktrees and new repos work. Existing repos' metadata
     freezes and the audit stay, framed as protection of what existed at `up` plus a record and
     early warning, not a guarantee.
   - **volume**: the workspace lives in a Docker volume at the workspace target, filled by
     cloning through the proxy (as the clones volume is today). Nothing agent-written lands on
     host disk. `down` never deletes the volume. `status` shows unpushed work if feasible. A
     Claude home in a volume pairs with it; a bind-mounted shared Claude home is acceptable as
     storage only if nothing on the host reads it as config.
   - The config shape is this plan's to propose; the default mode is a question for the user
     (bind stays the default until they answer).
2. **Threat model item 3** in `.plans/design/devc-sbx.md` is rewritten by this plan (text under
   Contracts → "Design doc").
3. **Audit additions**: hash `.git/info/exclude`; report new or changed `.gitmodules` and
   gitlinks (committed submodule entries) as findings; document that `devc-sbx audit` is safe to
   run mid-session (it reads files only and needs no Docker — confirmed in `commands.ts`:
   `audit` → `runAudit`, which reads and writes the snapshot and calls `takeSnapshot`; no
   `Docker` is constructed).
4. **README**: the two modes side by side with what each protects and does not; a short "Using
   the folder from your Mac" section.
5. **Ordering**: this plan before devc-web-sandboxes.

## Checklist

- [ ] Step 0 (capture, recorded under Implementation notes): does host `git status` (and
      `git diff`, `git log -p`, prompt integrations calling `git status --porcelain`) in a repo
      recurse into a directory that a committed `.gitmodules` + gitlink names, when that
      directory holds a planted `.git` (with and without `submodule.<name>.url` in
      `.git/config`; with and without `status.submoduleSummary`/`diff.submodule`)? Does a
      planted submodule's `.git/config` (`core.fsmonitor`, `core.hooksPath`) take effect then?
- [ ] The user's answers to "Open questions" recorded here; the plan marked ready
- [ ] Config: the `workspace` key (Contracts), validated, defaulted; starter config comment
- [ ] bind: a non-repo folder's top level mounted read-write; the agent note and README updated
- [ ] Audit: `.git/info/exclude` hash, `.gitmodules` hash per checkout, gitlinks from each
      index; snapshot version 2 (v1 still read)
- [ ] volume: the workspace volume at the target; no folder walk, freezes or audit; the clones
      decision (Open questions) applied
- [ ] volume: `status` lines (volume, repos, unpushed work as decided)
- [ ] volume: `down` keeps the volume; how it is removed (as decided)
- [ ] Guards: `ownedTargetsFor` covers the workspace volume's target in volume mode
- [ ] Design doc: threat model item 3 rewritten; the Decisions bullet updated from "planned" to
      the built shape; Sub-plans row
- [ ] README: modes side by side; "Using the folder from your Mac"; "The audit" (mid-session)
- [ ] Tests (unit with the fake runner; e2e gated on `DEVC_SBX_E2E=1` gets a volume-mode run)

## Existing touchpoints

- `devc-sbx/cli/folder.ts`:
  - `planFolder(folder, { home, maxRepos, target })` — walks (`walkGit`), classifies, plans the
    freezes, builds the mount set; `workspaceMount = bind(folder, !folderIsCheckout)` is the
    read-only top level this plan opens in bind mode (the per-repo `bind(c.path, false)` mounts
    then become redundant for writability but stay: they make each repo a mountpoint, as the
    freezes need, and keep the distinct-targets check meaningful; record if dropped).
  - `FolderPlan.folderIsCheckout` — today only decides the top level's `ro`; after this plan it
    no longer changes the mount mode (keep it for the summaries or drop it; record which).
  - `PathLayout`, `containerPathFor`, `layoutLine` — the target mapping; volume mode uses the
    target with no host paths at all.
- `devc-sbx/cli/audit.ts`:
  - `AuditEntry` (`config`, `configWorktree`, `hooks`, `gitdirPointer`, `commondir`,
    `worktrees`), `AuditSnapshot` (`version: 1`), `gitDirEntry`, `gitFileEntry`,
    `takeSnapshot(folder)`, `compareSnapshots` (finding lines `new .git:`, `changed config:`,
    `new hook <n>:`, `changed pointer:` …), `readSnapshot` (refuses `version !== 1`),
    `auditReport`. Reads files only.
- `devc-sbx/cli/commands.ts`:
  - `planWithConfig` — the one place `planFolder` gets the config; volume mode branches here or
    beside it.
  - `up` — `assertClonesPath(config.clones.path, plan)`, the guard context
    (`ownedTargetsFor(plan, config.clones.path)`), `clonesVolumeName(...)` and
    `docker.ensureVolume(clonesVolume, per-sandbox ? { [LABEL_ID]: id } : {})`,
    `auditAtUp(deps, folder, paths)`, `createHooksDirs`, the summary after "devc-sbx is up for"
    (`… (git metadata frozen), clones: <path> (volume <name>)`).
  - `down` — removes containers and the network, never volumes (message `(volumes kept)`), then
    `runAudit(..., { atDown: true })`.
  - `runAudit` / `audit` — files only; `audit --accept` rewrites the snapshot. Mid-session
    safe today; the README does not say so.
  - `status` — `repos:`, `paths:`, `clones:` (with `docker.volumeExists`), `git audit:` lines.
  - `sandboxConnection`, `exec` — how a command runs in the sandbox (volume mode's unpushed-work
    check, if run in the sandbox, goes through these).
- `devc-sbx/cli/sandbox_config.ts`:
  - `buildDevcontainerConfig` — `workspaceMount: plan.workspaceMount`,
    `workspaceFolder: plan.workspaceFolder`, the clones volume mount
    `type=volume,source=<clonesVolume>,target=<clones.path>`.
  - `sandboxEnv(placeholder, clonesPath)` — `DEVC_SBX_CLONES`.
  - `agentNoteText(clonesPath)` — says "The top of the sandbox folder is read-only, so new repos
    cannot go there"; changes per mode.
  - `dockerfileText(image, clonesPath)` — `mkdir -p <clones> && chmod 1777`; a volume-mode
    target needs the same (a new volume takes the mode of its first mount point).
- `devc-sbx/cli/config.ts` — `SandboxConfig` (`clones: { path; volume }`, `paths: { target? }`),
  `validateConfig` (top-level `onlyKeys`), `VOLUME_NAME_RE`, `looksLikeHostPath`,
  `mountTarget`, `RESERVED_TARGET_ROOTS`, `STARTER_CONFIG`.
- `devc-sbx/cli/resources.ts` — `clonesVolumeName(volume, id, profile)`
  (`devc-sbx-<id>-clones`, `devc-sbx-<profile>-clones`, or the name); `LABEL_ID`.
- `devc-sbx/cli/user_devcontainer.ts` — `ownedTargetsFor(plan, clonesPath)` (the folder,
  checkouts, `.git`s, frozen git dirs, mount targets, the clones path); `GuardContext`.
- `features/agents/devcontainer-feature.json` — declares the per-devcontainer `~/.claude`
  volume `devc-${devcontainerId}-claude-code-config` (the "Claude home in a volume" volume mode
  pairs with; the user's shared bind mount replaces it).
- Tests: `tests/folder_test.ts`, `tests/audit_test.ts`, `tests/commands_test.ts`, `tests/config_test.ts`,
  `tests/sandbox_config_test.ts`, `tests/user_devcontainer_test.ts`, `tests/e2e_test.ts`.
- Docs: `devc-sbx/README.md` (intro bullets, "The config file", "The folder", "paths", "The
  audit", "A Claude home shared by every sandbox", "What is where"), `.plans/design/devc-sbx.md`.

## Contracts

### Config (draft; the user confirms the shape and the default)

```jsonc
"workspace": {
  "mode": "bind",          // "bind" (default) | "volume"
  "volume": "per-sandbox"  // volume mode only: "per-sandbox" | a Docker volume name
}
```

- `workspace` optional; unknown keys refused (`config: workspace.<key>: unknown key`).
- `workspace.mode`: `"bind"` or `"volume"`; anything else `config: workspace.mode: …`, exit 2.
- `workspace.volume`: only with `"volume"` (set with `"bind"` is an error naming both keys);
  `"per-sandbox"` → `devc-sbx-<id>-workspace` labelled `devc-sbx.id=<id>`; any other value must
  match `VOLUME_NAME_RE` and not look like a host path (`looksLikeHostPath`), as
  `clones.volume`. A shared workspace volume (`"shared"`) is not offered: two sandboxes writing
  one checkout at once is not a mode worth supporting (open: the user may want it).
- Volume mode needs a container path for the workspace: `paths.target` when set, else
  `/workspaces` (validated as `paths.target` is). Bind mode without `paths.target` is today's
  host layout.

### bind mode

- `workspaceMount` is read-write whether or not the folder is a checkout. Everything else in the
  plan is unchanged: every repo, worktree and git dir found at `up` is frozen
  (`config`, `hooks`, worktree link files, `config.worktree`) and in the audit snapshot.
- New repos and worktrees made in the sandbox are **not** frozen until the next `up` (they did
  not exist when the mounts were planned); the audit reports each (`new .git:` /
  `changed pointer:`).
- Agent note: replaces "The top of the sandbox folder is read-only…" with: new repos and
  worktrees may go anywhere in the folder; `$DEVC_SBX_CLONES` remains for scratch clones (or
  goes, per the clones decision).

### Audit (both: bind mode and `devc-sbx audit` in general)

- `AuditSnapshot.version: 2`. `readSnapshot` accepts 1 and 2; a v1 snapshot has no values for
  the new fields, and `compareSnapshots` reports nothing for a field missing in `before` (the
  next `up` or `audit --accept` writes v2).
- `AuditEntry` gains, for `kind: 'gitdir'`: `infoExclude: string | null` (sha256 of
  `info/exclude`, as `fileHash`). Finding: `changed info/exclude: <git dir>` (new, removed and
  changed all read "changed").
- Per non-bare checkout (each `primary`, `worktree`, `linked` found by `walkGit`), a
  `CheckoutEntry` keyed by the checkout path:
  - `gitmodules: string | null` — sha256 of `<checkout>/.gitmodules`;
  - `gitlinks: string[]` — sorted paths of index entries with mode `160000`, read from the
    checkout's index file (`<git dir>/index`, the worktree's own for a worktree) by parsing the
    index format (versions 2–4; a file that does not parse is recorded as `["<unreadable>"]`,
    never an error). Files only, no git.
  - Findings: `new .gitmodules: <checkout>`, `changed .gitmodules: <checkout>`,
    `removed .gitmodules: <checkout>`; `new gitlink <path>: <checkout>`,
    `removed gitlink <path>: <checkout>`.
  - Gitlinks only in commits (not in the index) are not read: that needs object decompression
    and pack reading. Documented as a limit; the capture in step 0 says whether host
    `git status` acts on a gitlink that is only committed and not checked out (expected: an
    index entry is what status walks; **unverified**).
- The README's "The audit" says: `devc-sbx audit` reads files only and does not need the sandbox
  down or Docker running; run it any time, and always before host git in the folder.
  `audit --accept` mid-session accepts what is there now; later changes are still reported.

### volume mode

- Mounts: `type=volume,source=<workspace volume>,target=<target>`; no `workspaceMount` bind of
  the host folder, no folder walk (`planFolder` is not called), no freezes, no hooks dirs, no
  audit snapshot (`auditAtUp` skipped; `down` prints `git audit: none (volume workspace)`;
  `devc-sbx audit` says the same and exits 0). Nothing in the volume is ever read on the host.
- `workspaceFolder` is the target. The host folder `up` is given still identifies the sandbox
  (`sandboxId(folder)`, state dir, labels) but is never mounted or read (open: whether it must
  exist, or `up --name` replaces it).
- Filling the volume: the agent or user clones through the proxy from inside
  (`git clone https://github.com/<owner>/<repo> <target>/<repo>`). Optional (open):
  `workspace.clone: ["owner/repo", …]` cloned at first `up` into `<target>/<repo>` by
  `devc-sbx exec` running `git clone` in the sandbox (through the proxy; never on the host).
- `down` never removes the workspace volume (as the clones volume today). Removal: open
  (documented `docker volume rm devc-sbx-<id>-workspace`, or a `devc-sbx rm` that first lists
  unpushed work).
- `status`, volume mode: `workspace: volume <name> at <target>` (`(not created yet)` when
  absent); when the sandbox is running, per repo under the target (depth as `walkGit`, run in
  the sandbox): `<repo>: <n> unpushed commit(s) on <branch>…, <m> uncommitted file(s)`. When it
  is not running: open (say "start the sandbox to see unpushed work", or run a throwaway
  container on the image with the volume and `--network=none`; git config and hooks in the
  volume are agent-written, so whatever runs there is treated as untrusted and must not see the
  host or the network).
- Claude home: the agents Feature's per-sandbox `~/.claude` volume pairs with volume mode. A
  user's shared bind mount on `~/.claude` stays allowed; README says it is safe only as storage
  that nothing on the host reads as configuration (not `~/.config/devc/.claude`, not the host's
  own `~/.claude`).

### Guards

- Volume mode: `ownedTargetsFor` gets the target (as the folder's container path today) so a
  user mount on or under it is refused, and the workspace volume's name joins the refused mount
  sources (a user `type=volume,source=devc-sbx-<id>-workspace` elsewhere would expose it twice;
  harmless but confusing — record whether refused or warned).
- Bind mode: unchanged.

### Summary lines

- `up`: `  workspace: bind (agent-written files land in <folder>)` or
  `  workspace: volume <name> at <target> (nothing written to this machine)`, before the
  `paths:` line (which bind mode keeps and volume mode drops).
- `status`: `workspace: …` the same; bind mode keeps `repos:`/`paths:`/`git audit:`.

### Design doc (`.plans/design/devc-sbx.md`), threat model item 3, replacement text

> 3. **The host should not run anything from a bind-mounted folder without checking it.** In
>    bind mode the folder's contents, git metadata included, are writable by the agent: new
>    repos, worktrees, `.gitmodules`, ignored files, `.git/info/exclude`. The host should not run
>    git there (including prompt and editor git integrations) or project code from there without
>    checking first. The freezes protect the git metadata that existed at `up`; the audit (files
>    only, safe any time, including mid-session) reports everything new or changed in git
>    metadata. Volume mode keeps agent-written files off the host entirely. Clones live in a
>    volume, off the host disk.

### README

- "The folder" becomes "The workspace": a table of bind vs volume — where files live, host
  editor, what protects (credentials in the proxy, push rules, nothing outside the folder, freezes
  of what existed at `up`, the audit) and what does not (agent-written files, new repos and
  worktrees, ignored files, `.gitmodules`/gitlinks before the audit is read).
- "Using the folder from your Mac" (bind mode): turn off shell-prompt git status for the folder
  (e.g. starship/oh-my-zsh/powerlevel10k settings for a path), turn off editor git integration
  for it (VS Code `git.enabled: false` in a workspace setting kept outside the folder, or open
  it in a profile without git), run `devc-sbx audit` before host git in it, do not run project
  code (`npm test`, `make`, `.envrc`) from it on the host.
- Intro bullets: "It cannot plant code your own git would run" reworded per mode.

## Concept boundaries

- **workspace volume** vs **clones volume** (`clones.volume`, `/clones`) vs the proxy's
  **check clones** (`devc-sbx-proxy-cache`): three different volumes. If volume mode subsumes the
  clones volume, the name `clones` must not be reused for the workspace.
- `workspace.mode` vs the superseded `paths.mode` (devc-sbx-workspace-paths, refused as an
  unknown key): do not reintroduce `paths.mode`.
- devcontainer.json's `workspaceMount`/`workspaceFolder` (owned keys refused in the user file)
  are the CLI-level settings; `workspace` is devc-sbx's config key.
- devc's own "workspace mirror" (`/workspaces/<rel>`) is unrelated to the workspace volume.

## Open questions (for the user)

1. **Default mode**: bind (convenient, today's behavior) or volume (most secure)? The plan keeps
   bind until answered.
2. **Config shape**: `workspace: { mode, volume }` as above, or a key under `paths`
   (`paths.source: "bind" | "volume"`)?
3. **Clones volume in volume mode**: subsume it (one volume at the target; `clones` ignored or
   refused in volume mode; `DEVC_SBX_CLONES` points at the target) or keep it beside the
   workspace volume? Proposed: subsume. In bind mode, keep `/clones` (scratch clones that should
   not land on the host) or drop it now that the top level is writable? Proposed: keep.
4. **Volume naming**: per sandbox only, or also a named/shared one (`"shared"`)?
5. **Sandbox identity in volume mode**: still the cwd/folder argument (never read), or a
   `--name`?
6. **Filling the volume**: only by hand from inside, or also `workspace.clone` at first `up`?
7. **Unpushed work in `status` when stopped**: "start it to see", or a throwaway
   `--network=none` container?
8. **Removing a workspace volume**: document `docker volume rm`, or add `devc-sbx rm` that lists
   unpushed work first?
9. **Audit scope**: also hash `.git/info/attributes` (and the rest of `info/`)? Proposed: all of
   `info/` except `info/refs`/`info/packs` (generated).

## Tests

- folder: bind mode on a non-repo folder gives a read-write `workspaceMount`; the freezes are
  unchanged byte for byte otherwise.
- audit: `info/exclude` change; `.gitmodules` new/changed/removed; index fixtures (v2, v3 with
  extended flags, v4 with path compression) with and without `160000` entries; an unparsable
  index; a v1 snapshot compared with a v2 one reports nothing for the new fields.
- config: `workspace` validation; `workspace.volume` with `bind` refused.
- commands (fake runner): volume mode never calls `planFolder`/`takeSnapshot`, creates the
  volume with the label, `down` removes no volume, `audit` exits 0 with the volume message;
  `status` lines.
- sandbox_config: volume mode's mounts and `workspaceFolder`; the agent note per mode.
- e2e (`DEVC_SBX_E2E=1`): bind mode — `git worktree add ../app.worktrees/feat` at the top level
  and a `git init` beside the repos succeed; `down` reports both. Volume mode — clone, commit,
  push from `/workspaces/<repo>`; nothing created under the host folder; `down` keeps the volume.

## Validation

- `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`.

## Host checks (the user)

- bind with `paths.target: "/workspaces"` on `~/code-sbx`: `git worktree add` at the top level
  and a new repo; `devc-sbx audit` mid-session lists them; a `.gitmodules` + gitlink commit is
  reported.
- volume: `up`, clone, work, push, `down`, `up` again: the work is still there; `status` shows
  unpushed work as decided.
