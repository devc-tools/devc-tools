---
status: done
completed: 2026-12-07
---

# devc-sbx-workspace-modes — bind or volume workspace; a writable folder top level

With `workspace.target` (devc-sbx-workspace-paths; key and `/workspaces` default from
devc-sbx-config-layout) the user binds a folder of repos such as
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

- **bind** (the default; today's folder mount): convenient; the user accepts that agent-written
  files land in the host folder. The top level of a non-repo folder becomes **writable**.
  Existing repos' freezes and the audit stay, framed as protection of what existed at `up` plus
  a record and early warning, not a guarantee.
- **volume** (opt-in): the workspace is a Docker volume at the workspace target, filled by
  cloning through the proxy. Nothing agent-written lands on the host disk; work leaves only by
  push (or an explicit `docker cp`). Most secure, at a convenience cost: no host editor; use the
  sandbox (or devc web on sbx, later).

In both modes agents clone into the workspace target itself, so the **clones volume** (`/clones`,
`DEVC_SBX_CLONES`, the `clones` config key) **is removed**.

Design: `.plans/design/devc-sbx.md`. After devc-sbx-workspace-paths and devc-sbx-config-layout
(implemented); **before
devc-web-sandboxes**, which depends on how the workspace is mounted.

**Status: implemented** (2026-12-06). Step 1 was answered from the devcontainer CLI's source
(volume mode works as written; the e2e volume run confirms it on a Docker host). Host checks are
the user's (below).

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
     cloning through the proxy. Nothing agent-written lands on host disk. `down` never deletes
     the volume.
2. **Default mode: bind.** Volume is the opt-in.
3. **Config shape**: `workspace: { mode: "bind" | "volume", target }`. (Revised the same day by
   devc-sbx-config-layout, which folded `paths` into `workspace`: `target` defaults to
   `/workspaces`, `"host"` means the folder at its own path, valid only in bind mode; volume
   mode mounts at the target, `/workspaces` by default.)
4. **The clones volume is removed as a feature.** It was only a named volume at `/clones` plus
   `DEVC_SBX_CLONES`, an agent-note line, the 1777 `mkdir` in the Dockerfile and an overlap
   check. Now the workspace target (`workspace.target`) is
   a bind mount (bind mode) or a volume (volume mode), and agents clone into it in both modes
   (bind mode's top level is writable now). The `clones` config key is refused with a message
   saying to remove it (exit 2). A user who wants an extra volume in bind mode adds an ordinary
   mount in `~/.config/devc-sbx/devc.jsonc`; the guards already allow volume mounts (verified in
   `user_devcontainer.ts`, `guardMounts`: a `type=volume` source, or a `-v name:/target` whose
   name is not path-like, is not treated as a host path, so only the target checks apply).
5. **Volume naming**: one volume per sandbox (`devc-sbx-<id>-workspace`). Shared or named
   volumes come later, with profiles.
6. **Sandbox identity in volume mode**: the folder `up` runs in (cwd, or the folder argument), as
   today. The sandbox id comes from its path; the volume is named from the id. The folder is
   never mounted or read; it is passed only as the devcontainer CLI's `--workspace-folder`
   (`commands.ts` passes it with `--config` and the `--id-label`s), and `workspaceMount` is the
   volume. No `--name` option.
7. **Filling the volume**: by hand at first (clone inside the sandbox). A configured clone list
   comes later.
8. **`status` on a stopped volume sandbox** says "start it to see unpushed work"; no throwaway
   container.
9. **Removing a workspace volume**: a new `devc-sbx rm` with a confirmation that names unpushed
   branches when the sandbox can report them (Contracts → `devc-sbx rm`).
10. **Audit additions**: hash every file under `.git/info/` (not only `exclude`); report new or
    changed `.gitmodules` and gitlinks (committed submodule entries) as findings; document that
    `devc-sbx audit` is safe to run mid-session (it reads files only and needs no Docker —
    confirmed in `commands.ts`: `audit` → `runAudit`, which reads and writes the snapshot and
    calls `takeSnapshot`; no `Docker` is constructed).
11. **Claude home: no special handling.** Users may bind-mount one folder shared by all
    sandboxes, one per sandbox, or none, as ordinary mounts in their `devc.jsonc`; nothing on
    the host runs it. The README documents the trade-offs (Contracts → README).
12. **Threat model item 3** in `.plans/design/devc-sbx.md` is rewritten by this plan (text under
    Contracts → "Design doc").
13. **README**: the two modes side by side with what each protects and does not; a short "Using
    the folder from your Mac" section.
14. **Ordering**: this plan before devc-web-sandboxes.

## Checklist

- [x] Step 0 (capture, recorded under Implementation notes): does host `git status` (and
      `git diff`, `git log -p`, prompt integrations calling `git status --porcelain`) in a repo
      recurse into a directory that a committed `.gitmodules` + gitlink names, when that
      directory holds a planted `.git` (with and without `submodule.<name>.url` in
      `.git/config`; with and without `status.submoduleSummary`/`diff.submodule`)? Does a
      planted submodule's `.git/config` (`core.fsmonitor`, `core.hooksPath`) take effect then?
- [x] Step 1 (check, recorded under Implementation notes): the devcontainer CLI accepts
      `workspaceMount: "type=volume,source=<v>,target=<t>"` with `workspaceFolder: <t>` and
      `--workspace-folder <host folder>`, and does not also bind the host folder (inspect the
      started container's mounts). If it does not, **stop volume mode** and record what it needs
      (a primary bind mount, another key); bind mode and the rest go ahead.
- [x] Config: `workspace.mode` (Contracts) beside `workspace.target`, validated, defaulted;
      `"host"` refused in volume mode; `clones` refused; starter
      config updated
- [x] Clones removed: the volume mount, `DEVC_SBX_CLONES`, `assertClonesPath`,
      `clonesVolumeName`, the `clones:` summary and status lines, the Dockerfile `mkdir` (volume
      mode's target `mkdir` replaces it), `ownedTargetsFor`'s `clonesPath` parameter
- [x] bind: a non-repo folder's top level mounted read-write; the agent note updated
- [x] Audit: every `info/` file hashed, `.gitmodules` hash per checkout, gitlinks from each
      index; snapshot version 2 (v1 still read)
- [x] volume: the workspace volume as `workspaceMount` at the target; no folder walk, freezes,
      hooks dirs or audit
- [x] volume: `status` lines (volume, repos, unpushed work when running; "start it" when not)
- [x] `devc-sbx rm` (Contracts); `down` keeps volumes
- [x] Guards: `ownedTargetsFor` covers the workspace target in volume mode
- [x] Design doc: threat model item 3 rewritten; clones removed from the Shape diagram, the
      Decisions and the config example; the workspace-modes Decisions bullet updated from
      "planned" to the built shape; Sub-plans rows
- [x] README: modes side by side; "Using the folder from your Mac"; "The audit" (mid-session);
      clones removed; the Claude home section rewritten; `rm` in Commands
- [x] Tests (unit with the fake runner; e2e gated on `DEVC_SBX_E2E=1` gets a volume-mode run)

## Existing touchpoints

- `devc-sbx/cli/folder.ts`:
  - `planFolder(folder, { home, maxRepos, target })` — walks (`walkGit`), classifies, plans the
    freezes, builds the mount set; `workspaceMount = bind(folder, !folderIsCheckout)` is the
    read-only top level this plan opens in bind mode (the per-repo `bind(c.path, false)` mounts
    then become redundant for writability but stay: they make each repo a mountpoint, as the
    freezes need, and keep the distinct-targets check meaningful; record if dropped).
  - `FolderPlan.folderIsCheckout` — today only decides the top level's `ro`; after this plan it
    no longer changes the mount mode (keep it for the summaries or drop it; record which).
  - `PathLayout`, `containerPathFor`, `layoutLine` — the target mapping; volume mode uses
    `workspace.target` (never `"host"`) with no host paths mounted.
- `devc-sbx/cli/audit.ts`:
  - `AuditEntry` (`config`, `configWorktree`, `hooks`, `gitdirPointer`, `commondir`,
    `worktrees`), `AuditSnapshot` (`version: 1`), `gitDirEntry`, `gitFileEntry`,
    `takeSnapshot(folder)`, `compareSnapshots` (finding lines `new .git:`, `changed config:`,
    `new hook <n>:`, `changed pointer:` …), `readSnapshot` (refuses `version !== 1`),
    `auditReport`. Reads files only.
- `devc-sbx/cli/commands.ts`:
  - `planWithConfig` — the one place `planFolder` gets the config; volume mode branches here or
    beside it.
  - `assertClonesPath(clonesPath, plan)` — removed with the clones volume.
  - `up` — `assertClonesPath(config.clones.path, plan)`, the guard context
    (`ownedTargetsFor(plan, config.clones.path)`), `clonesVolumeName(...)` and
    `docker.ensureVolume(clonesVolume, per-sandbox ? { [LABEL_ID]: id } : {})` (becomes the
    workspace volume in volume mode, always labelled), `dockerfileText(config.image,
    config.clones.path)`, `read-configuration --workspace-folder <folder> --config … --id-label
    …` (the folder stays the `--workspace-folder` in both modes), `auditAtUp(deps, folder,
    paths)`, `createHooksDirs`, `agentNoteText(config.clones.path)`, the summary after
    "devc-sbx is up for" (`… (git metadata frozen), clones: <path> (volume <name>)`).
  - `down` — removes containers and the network, never volumes (message `(volumes kept)`), then
    `runAudit(..., { atDown: true })`.
  - `runAudit` / `audit` — files only; `audit --accept` rewrites the snapshot. Mid-session
    safe today; the README does not say so.
  - `status` — `repos:`, `workspace:`, `clones:` (with `docker.volumeExists`), `git audit:`
    lines.
  - `reload` — its closing line names `clones` among the settings that take `down` and `up`;
    `workspace` replaces it.
  - `sandboxConnection`, `exec` — how a command runs in the sandbox (volume mode's unpushed-work
    check for `status` and `rm` goes through these).
- `devc-sbx/cli/main.ts` — the usage text (`status … repos, clones, policy, audit`); `rm` added.
- `devc-sbx/cli/sandbox_config.ts`:
  - `SandboxSpec` (`clonesVolume`, `plan`), `buildDevcontainerConfig` —
    `workspaceMount: plan.workspaceMount`, `workspaceFolder: plan.workspaceFolder`,
    `...plan.mounts`, the clones volume mount
    `type=volume,source=<clonesVolume>,target=<clones.path>` (removed). Volume mode has no
    `FolderPlan`; the spec carries the workspace mount and folder for either mode (shape is the
    implementer's choice).
  - `sandboxEnv(placeholder, clonesPath)` — `DEVC_SBX_CLONES` removed (and the parameter).
  - `agentNoteText(clonesPath)` — text per mode (Contracts → Agent note).
  - `dockerfileText(image, clonesPath)` — `mkdir -p <clones> && chmod 1777` removed; volume mode
    adds the same for the workspace target (a new volume takes the mode of its first mount
    point; without it the volume is root-owned and the agent cannot clone into it).
- `devc-sbx/cli/config.ts` — `SandboxConfig` (`clones: { path; volume }` removed;
  `workspace: { target }` gains `mode`), `validateConfig` (top-level `onlyKeys`, the
  `workspace` block,
  the `clones` block), `VOLUME_NAME_RE` (still used elsewhere or dropped if not), `mountTarget`,
  `RESERVED_TARGET_ROOTS`, `STARTER_CONFIG` (the `clones` line and its comment).
- `devc-sbx/cli/resources.ts` — `clonesVolumeName(volume, id, profile)` removed;
  `workspaceVolumeName(id)` → `devc-sbx-<id>-workspace`; `LABEL_ID`.
- `devc-sbx/cli/user_devcontainer.ts` — `ownedTargetsFor(plan, clonesPath)` (the folder,
  checkouts, `.git`s, frozen git dirs, mount targets, the clones path) loses `clonesPath`;
  `guardMounts` (volume sources skip the host-path checks; confirmed); `GuardContext`;
  the `README` example comment for a shared Claude home (line ~1004).
- Tests: `tests/folder_test.ts`, `tests/audit_test.ts`, `tests/commands_test.ts`,
  `tests/config_test.ts`, `tests/sandbox_config_test.ts`, `tests/resources_test.ts`,
  `tests/user_devcontainer_test.ts`, `tests/e2e_test.ts` (all but folder/audit mention clones
  today).
- Docs: `devc-sbx/README.md` (intro bullets, "The config file" with its `clones` bullet, "A
  Claude home shared by every sandbox", "What is refused" (the clones path row), "Commands",
  "The folder", "Where the folder is in the sandbox: `workspace`", "The audit", "What is
  where"), `.plans/design/devc-sbx.md`.

## Contracts

### Config

```jsonc
"workspace": {
  "mode": "bind", // "bind" (default) | "volume"
  "target": "/workspaces" // default; a path, or "host" (bind mode only)
}
```

- `workspace` optional; absent means `{ "mode": "bind", "target": "/workspaces" }`. Keys in
  that order (mode first: it decides which targets are valid). Unknown keys refused
  (`config: workspace.<key>: unknown key`, exit 2). Later keys (a shared or named volume, a
  clone list) come with profiles; none now.
- `workspace.mode`: `"bind"` or `"volume"`; anything else
  `config: workspace.mode: must be "bind" or "volume"`, exit 2.
- `workspace.target`: as devc-sbx-config-layout has it (default `/workspaces`; an absolute path
  passing the reserved-root validation; or `"host"`). In volume mode `"host"` is refused:
  `config: workspace.target: "host" is for bind mode only; a volume workspace is mounted at a path (default /workspaces)`,
  exit 2.
- `clones` (any value): `config: clones: removed; agents clone into the workspace now (see the README); remove this key`,
  exit 2.
- The workspace target is `workspace.target` in both modes; in bind mode `"host"` means the
  folder's own path, as today.

### Workspace volume

- Name `devc-sbx-<id>-workspace` (`workspaceVolumeName(id)`), created by `up` with
  `docker.ensureVolume(name, { [LABEL_ID]: id })`. One per sandbox.
- Existing `devc-sbx-<id>-clones` volumes from before this plan are left alone; `rm` removes
  them with the sandbox (they carry `devc-sbx.id`), and the README says how to copy anything out
  first. A shared clones volume (`devc-sbx-<profile>-clones`, no id label) is not removed; the
  README names it.

### bind mode

- `workspaceMount` is read-write whether or not the folder is a checkout. Everything else in the
  plan is unchanged: every repo, worktree and git dir found at `up` is frozen
  (`config`, `hooks`, worktree link files, `config.worktree`) and in the audit snapshot.
- New repos and worktrees made in the sandbox are **not** frozen until the next `up` (they did
  not exist when the mounts were planned); the audit reports each (`new .git:` /
  `changed pointer:`).

### volume mode

- `workspaceMount: "type=volume,source=devc-sbx-<id>-workspace,target=<target>"`,
  `workspaceFolder: <target>`. The host folder is `--workspace-folder` to the devcontainer CLI
  (as today) and identifies the sandbox (`sandboxId(folder)`, state dir, labels); it is never
  mounted or read. No folder walk (`planFolder` is not called), no freezes, no hooks dirs, no
  audit snapshot (`auditAtUp` skipped; `down` prints `git audit: none (volume workspace)`;
  `devc-sbx audit` says the same and exits 0). Nothing in the volume is ever read on the host.
- Step 1 decides whether this works as written; if the CLI needs a primary bind mount, volume
  mode stops there (recorded) until the user decides.
- Dockerfile: `mkdir -p <target> && chmod 1777 <target>` (volume mode only).
- Filling: the agent or user clones through the proxy from inside
  (`git clone https://github.com/<owner>/<repo> <target>/<repo>`). No clone list yet.
- `down` never removes volumes; `devc-sbx rm` does.

### Agent note (`agentNoteText`, per mode)

Replaces the clones bullet ("Clone other repos into `$DEVC_SBX_CLONES` … The top of the sandbox
folder is read-only, so new repos cannot go there.") with:

- bind: `- The workspace is <target>. Clone other repos, add worktrees and create new repos
  anywhere in it, e.g. \`git clone https://github.com/<owner>/<repo> <target>/<repo>\`. Files
  you write here are also in the user's folder on their machine.`
- volume: `- The workspace is <target>, a Docker volume: nothing here is on the user's machine.
  Clone repos into it, e.g. \`git clone https://github.com/<owner>/<repo> <target>/<repo>\`.
  Work leaves only by \`git push\`, so push what should be kept.`

The `.git/config`/`.git/hooks` bullet stays for bind mode only (volume mode freezes nothing).
The other bullets are unchanged.

### Audit (bind mode and `devc-sbx audit` in general)

- `AuditSnapshot.version: 2`. `readSnapshot` accepts 1 and 2; a v1 snapshot has no values for
  the new fields, and `compareSnapshots` reports nothing for a field missing in `before` (the
  next `up` or `audit --accept` writes v2).
- `AuditEntry` gains, for `kind: 'gitdir'`: `info: Record<string, string>` — every regular file
  under `<git dir>/info/` (recursively; symlinks recorded as `link:<target>`, never followed),
  keyed by its path relative to `info/`, valued by sha256 (as `fileHash`). Findings:
  `new info/<rel>: <git dir>`, `changed info/<rel>: <git dir>`, `removed info/<rel>: <git dir>`.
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

### Unpushed work (volume mode; `status` and `rm`)

- Run in the sandbox through `sandboxConnection`/`exec` (never on the host; the repos' git
  config and hooks are agent-written): for each git repo under the target (depth as `walkGit`),
  the branches with no upstream or ahead of it (`git for-each-ref refs/heads` with
  `%(upstream)`/`%(upstream:track)`), and the count of uncommitted files
  (`git status --porcelain`). The command and its output format are the implementer's; the
  host treats the output as untrusted text: control characters stripped, line count capped.
- Line per repo: `<repo>: <n> unpushed commit(s) on <branch>[, …]; <m> uncommitted file(s)`
  (`no upstream` for a branch never pushed); repos with nothing to report are omitted.
- Sandbox not running: `start it (devc-sbx up) to see unpushed work`.

### `devc-sbx rm [folder] [--yes]`

- Removes the sandbox for the folder: what `down` removes (containers, network), then the
  volumes labelled `devc-sbx.id=<id>` (the workspace volume, a leftover clones volume), then
  the state dir `~/.cache/devc-sbx/<id>/` (policy, secrets, snapshot, generated config). Never
  touches the host folder, the proxy's shared `devc-sbx-proxy-cache`, or unlabelled volumes.
- Before removing, prints what goes: each volume by name, the state dir, and for bind mode
  `the folder <folder> is not touched`. For the workspace volume:
  - sandbox running: the unpushed-work lines (above), or `no unpushed work found`;
  - sandbox not running: `the sandbox is not running, so unpushed work cannot be listed; run devc-sbx up to see it first`.
- Bind mode: runs the `down` audit (findings printed) before removing the snapshot.
- Confirmation: `Remove these? [y/N]` on a TTY; only `y`/`yes` proceeds. `--yes` skips it.
  Not a TTY and no `--yes`: `devc-sbx: rm needs --yes when not run from a terminal`, exit 2.
- Exit: 0 removed (or nothing to remove: `devc-sbx: no sandbox for <folder>`); 1 declined
  (`devc-sbx: nothing removed`); 2 usage.

### Guards

- Volume mode: `ownedTargetsFor` gets the target (as the folder's container path today) so a
  user mount on or under it is refused. A user mount whose source is the workspace volume's name
  elsewhere is allowed (it exposes the same volume twice; harmless).
- Bind mode: unchanged, minus the clones path.
- Extra volumes in bind mode are ordinary `devc.jsonc` mounts; no new guard.

### Summary lines

- `up`: the `workspace:` line (devc-sbx-config-layout) names the mode:
  `workspace: bind, the folder is <target> in the sandbox (agent-written files land in <folder>)`,
  `workspace: bind, host (the folder is at its own path; agent-written files land in it)`, or
  `workspace: volume <name> at <target> (nothing written to this machine)`. The
  `, clones: …` suffix goes.
- `status`: `workspace: …` the same (bind mode keeps the running-sandbox suffix); bind mode keeps
  `repos:`/`git audit:`; volume mode
  shows `(not created yet)` when the volume is absent, then the unpushed-work lines or the
  "start it" line. The `clones:` line goes.
- `reload`: `Changes to agents, herdr, git, image, workspace, unsafe or the user devcontainer take "down" and "up".`

### Design doc (`.plans/design/devc-sbx.md`)

At implementation (until then it carries a note that this plan replaces the clones volume):

- Threat model item 3, replacement text:

  > 3. **The host should not run anything from a bind-mounted folder without checking it.** In
  >    bind mode the folder's contents, git metadata included, are writable by the agent: new
  >    repos, worktrees, `.gitmodules`, ignored files, `.git/info/`. The host should not run
  >    git there (including prompt and editor git integrations) or project code from there
  >    without checking first. The freezes protect the git metadata that existed at `up`; the
  >    audit (files only, safe any time, including mid-session) reports everything new or
  >    changed in git metadata. Volume mode keeps agent-written files off the host entirely.

- Shape: the `/clones` line removed; the folder line reads per mode (bind: the folder, top
  level rw, existing git metadata frozen; volume: `devc-sbx-<id>-workspace` at the target).
- Decisions: "Clones go in a Docker volume" removed; "One global config" drops "the clones
  volume"; "A sandbox is a folder, … always mounted" reworded (volume mode identifies by the
  folder, mounts nothing of it); the workspace-paths bullet drops "not overlapping
  `clones.path`" and "the clones volume"; "The proxy keeps its own check clones … never from
  … the sandbox's clones" reworded to "the sandbox's workspace"; the workspace-modes bullet
  rewritten to the built shape. Later → profiles: `"volume": "shared"` becomes shared/named
  workspace volumes.
- Config example: the `"clones"` line removed; the `"workspace"` line becomes
  `"workspace": { "mode": "bind", "target": "/workspaces" }`.
- Sub-plans: the devc-sbx-cli row's "clones volume" noted as removed by workspace-modes.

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
- Clones: the `clones` config bullet removed; a short note for upgraders (the key is refused;
  old `devc-sbx-<id>-clones` volumes: copy out with `docker run --rm -v <vol>:/v …` or
  `devc-sbx rm`); an extra volume in bind mode as a `devc.jsonc` mount example
  (`"type=volume,source=my-scratch,target=/scratch"`).
- "A Claude home shared by every sandbox" becomes "Claude home": three choices as ordinary
  `devc.jsonc` mounts — none (each sandbox keeps its own in the agents Feature's volume), one
  host folder per sandbox, or one shared by all. Trade-offs: a shared home lets each sandbox
  plant hooks, settings, skills and `CLAUDE.md` that the others run, and read the others'
  session history; keep any Claude home out of host config paths (`~/.claude`, devc's
  `~/.config/devc/.claude`) unless that risk is accepted. Nothing on the host runs it.
- "What is refused": the clones path row entry removed; the workspace target in volume mode
  added.
- Commands: `devc-sbx rm [folder] [--yes]`.
- Intro bullets: "It cannot plant code your own git would run" reworded per mode.

## Concept boundaries

- **workspace volume** (`devc-sbx-<id>-workspace`) vs the removed **clones volume**
  (`devc-sbx-<id>-clones`, `/clones`) vs the proxy's **check clones** (`devc-sbx-proxy-cache`,
  untouched). Do not reuse the name `clones` for the workspace.
- `workspace.mode` vs the superseded `paths.mode` (devc-sbx-workspace-paths): `paths` as a whole
  is refused since devc-sbx-config-layout (it is `workspace.target` now); do not reintroduce
  it.
- devcontainer.json's `workspaceMount`/`workspaceFolder` (owned keys refused in the user file)
  are the CLI-level settings; `workspace` is devc-sbx's config key.
- The devcontainer CLI's `--workspace-folder` (the host folder; identity only in volume mode)
  vs `workspaceFolder` (the container path, the target).
- `devc-sbx rm` vs `down`: `down` never removes volumes or state; `rm` does, after confirming.
- devc's own "workspace mirror" (`/workspaces/<rel>`) is unrelated to the workspace volume.

## Open questions (for the user)

None.

## Tests

- folder: bind mode on a non-repo folder gives a read-write `workspaceMount`; the freezes are
  unchanged byte for byte otherwise.
- audit: `info/exclude` and another `info/` file new/changed/removed; `.gitmodules`
  new/changed/removed; index fixtures (v2, v3 with extended flags, v4 with path compression)
  with and without `160000` entries; an unparsable index; a v1 snapshot compared with a v2 one
  reports nothing for the new fields.
- config: `workspace.mode` validation and default; `"target": "host"` refused with
  `"mode": "volume"`, accepted with bind; volume mode's default target `/workspaces`; `clones`
  refused with the removal message.
- commands (fake runner): volume mode never calls `planFolder`/`takeSnapshot`, creates the
  labelled workspace volume, passes the folder as `--workspace-folder`; `down` removes no
  volume; `audit` exits 0 with the volume message; `status` lines (running, stopped, volume
  absent); `rm` with `--yes`, declined, non-TTY without `--yes`, nothing to remove; only
  `devc-sbx.id`-labelled volumes removed; untrusted output sanitized.
- sandbox_config: volume mode's `workspaceMount`/`workspaceFolder`; no clones mount or
  `DEVC_SBX_CLONES` in either mode; the agent note per mode; the Dockerfile `mkdir` only in
  volume mode.
- user_devcontainer: a `type=volume` user mount passes in bind mode; a mount on the volume-mode
  target is refused.
- e2e (`DEVC_SBX_E2E=1`): bind mode — `git worktree add ../app.worktrees/feat` at the top level
  and a `git init` beside the repos succeed; `down` reports both. Volume mode — clone, commit,
  push from `<target>/<repo>`; nothing created under the host folder; `down` keeps the volume;
  `rm --yes` removes it.

## Validation

- `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`.

## Host checks (the user)

- bind with the default target (`/workspaces`) on `~/code-sbx`: `git worktree add` at the top level,
  a new repo and a clone at the top level; `devc-sbx audit` mid-session lists them; a
  `.gitmodules` + gitlink commit is reported.
- volume: `up`, clone, work, push, `down`, `up` again: the work is still there; `status` shows
  unpushed work when running and "start it" when not; `rm` names the unpushed branches and
  removes the volume after `y`.
- an old config with `clones` is refused with the removal message.

## Implementation notes

### Step 0 (capture, 2026-12-06; git 2.56.0, run in a scratch dir, no Docker needed)

A repo `host` with a committed `.gitmodules` (`[submodule "sub"] path = sub url = …`) and a
gitlink `sub` (mode 160000) in its index, and a planted repo at `sub/` whose `.git/config` sets
`core.fsmonitor` to a command and `core.hooksPath` to a dir holding `post-index-change`:

- `git status`, `git status --porcelain` and `git diff` in `host` **run the planted repo's
  `core.fsmonitor` command and its `post-index-change` hook**, whether the submodule is clean or
  dirty, with or without `submodule.sub.url` in `host`'s `.git/config` (no `git submodule init`
  needed), and with `status.submoduleSummary=true` / `diff.submodule=log` too. That is code
  execution on the host from agent-written files, through a repo whose own metadata is frozen.
- `git status --ignore-submodules=all` runs neither. `git log -p` runs neither.
- A gitlink only in a commit (removed from the index: `git rm --cached sub`) is not walked:
  status shows `D  sub` / `?? sub/` and nothing runs. As expected, the index entry is what status
  acts on; so reading gitlinks from the index (Contracts → Audit) covers the case that runs.
- A planted repo with no gitlink (an untracked nested repo) is shown as `?? sub/` and nothing
  runs.

This is not new with this plan (an agent could already plant `sub/.git` and a gitlink in any
writable repo's index), and it is what threat model item 3 and the audit's new `.gitmodules` /
`new gitlink` findings cover: the planted `.git` is also a `new .git:` finding. The README's
"Using the folder from your Mac" says to run `devc-sbx audit` before any host git in the folder
and to turn off prompt/editor git integration for it.

### Step 1 (from source, to confirm on a Docker host)

From `@devcontainers/cli` 0.88.0's source (`devc-core/node_modules/@devcontainers/cli/dist/spec-node/devContainersSpecCLI.js`,
minified; names as in the bundle):

- `Uv(cliHost, workspace, config, mountWorkspaceGitRoot, mountGitWorktreeCommonDir, …)` (upstream
  `getWorkspaceConfiguration`) computes the workspace mount. It returns `config.workspaceFolder`
  and `config.workspaceMount` as given when **both** are set: its whole default block (the
  `/workspaces/<basename>` bind of `--workspace-folder`, the git-root lookup, and the
  worktree common-dir bind returned as `additionalMountString`) runs only
  `if (workspace && (!workspaceFolder || !("workspaceMount" in config)))`. So with both keys set,
  `additionalMountString` is undefined and the host folder is not mounted. The caller then
  re-applies `workspaceMount` from the substituted config.
- `u9(...)` (upstream `spawnDevContainer`) builds `docker run`: `--mount <workspaceMount>`
  (verbatim string, so `type=volume,source=…,target=…` passes through), `--mount
  <additionalMountString>` only when set, then `config.mounts` and the CLI's `--mount` flags. No
  other argument names the workspace folder; `--workspace-folder` only feeds the
  `devcontainer.local_folder` label, `${localWorkspaceFolder}` substitution and config lookup
  (devc-sbx passes `--config`, so no file in the folder is read for configuration).
- `Nn(...)` (container properties) uses the container-side `workspaceFolder` as the exec cwd.

Conclusion: a volume `workspaceMount` with `workspaceFolder` and a host `--workspace-folder` works
and binds nothing of the host folder. The e2e volume run (`DEVC_SBX_E2E=1`) checks the started
container's mounts (`docker inspect`) on a Docker host.

### Choices made during implementation

- **Bare repos are frozen wherever they are.** Before, a bare repo on the read-only top level
  was read-only whole and not frozen; with the top level writable it would have become writable
  unfrozen, so every bare repo found at `up` is now frozen (mounted at its own path, `config` and
  `hooks` read-only), like the git dirs inside repos. Without this, bind mode would have weakened
  the protection of what existed at `up`.
- **Per-repo bind mounts kept** (they make each repo and git dir a mountpoint, so it cannot be
  renamed away, and keep `assertDistinctTargets` meaningful). `FolderPlan.folderIsCheckout` kept
  as information; it no longer changes the mount mode.
- **Workspace shape**: `SandboxSpec.workspace: WorkspaceSpec` (`mode`, `folder`,
  `workspaceMount`, `workspaceFolder`, `mounts`), built by `bindWorkspace(plan)` or
  `volumeWorkspace(folder, volume, target)` in `sandbox_config.ts`. `dockerfileText(image,
  volumeTarget | null)`, `agentNoteText(mode, target)` (target: the workspace's path in the
  sandbox, the folder's own path under `"host"`), `sandboxEnv(placeholder)`,
  `ownedTargetsFor(plan, volumeTarget = null)` (the volume target is both an owned target and an
  owned tree, so on or under it is refused).
- **Which mode a command sees**: `up` writes `~/.cache/devc-sbx/<id>/workspace.json`
  (`{ mode, target, volume? }`). `down`, `audit`, `status` and `rm` use it, falling back to the
  config's mode (never up, or up before this plan), then bind. `status` says when the config's
  mode differs from the sandbox's (`down` and `up` apply it).
- **A bind-mode snapshot left when switching to volume mode**: a volume-mode `up` removes it when
  the folder still matches it, and keeps and reports it (as `up` does in bind mode) when it does
  not, so unaccepted findings are never dropped. `down`/`audit` print
  `git audit: none (volume workspace)` only when there is no snapshot.
- **Audit details**: findings for `.gitmodules` and gitlinks are reported only for checkouts in
  both snapshots (a new checkout is already its `new .git:` finding, as new hooks are not listed
  for a new `.git`). The index hash size (20 or 32) comes from `extensions.objectformat` in the
  repo's (common dir's) config. The index is read only when it is a regular file (lstat); a
  `.git` that is a symlink is not followed (gitlinks `[]`; `up` refuses it anyway). `fileHash` no
  longer reads anything that is not a regular file (a FIFO would block the audit). `info/` values
  are the sha256, `link:<target>` or `other`. `indexGitlinks(bytes, hashLen)` is exported for
  the tests.
- **Unpushed work**: one `sh -c` script run through `execCaptured` with the target as `$1`:
  `find <target> -name .git -prune`, then per repo `git for-each-ref` (`%(upstream)`,
  `%(upstream:track,nobracket)`) and `git status --porcelain | wc -l`, as tab-separated lines.
  The host reads at most 2000 lines, strips C0/C1 control characters from every field and lists
  at most 50 repos (`… and N more repo(s)`). Branch items: `<n> unpushed commit(s) on <b>`,
  `<b> (no upstream)`, `<b> (upstream gone)`. A failed listing prints
  `unpushed work could not be listed …`.
- **`rm`**: "no sandbox" means no containers, no network, no labelled volume and no state dir.
  The listing (containers, network, each labelled volume with the unpushed work under the
  workspace volume, the state dir, `the folder <folder> is not touched` in both modes, and in
  bind mode the `down`-style audit) is printed before the `--yes`/TTY check, so a non-TTY run
  without `--yes` shows what would go before exiting 2. `Deps.ask(question)` reads the answer
  (Deno's `prompt` by default).
- **Removed** with the clones volume: `assertClonesPath`, `clonesVolumeName`,
  `VOLUME_NAME_RE`, `looksLikeHostPath` and `containerPath` in `config.ts` (no other users).
  `clones` joins `MOVED_KEYS`, so it is refused before any other key check.
- **The e2e volume run** inspects the sandbox's mounts (`docker inspect .Mounts`): the volume at
  the target and no source under the folder. That is step 1's confirmation on a Docker host.
- **README** "Using the folder from your Mac": prompt settings named for powerlevel10k
  (`POWERLEVEL9K_VCS_DISABLED_WORKDIR_PATTERN`) and starship (`ignore_submodules`); the
  advice not to change the repos' `.git/config` from the host while the sandbox runs comes from
  git-protect-live-check (a host rewrite can drop the read-only mount).

### Follow-up (2026-12-07): `up` enables relative worktrees

The sandbox gitconfig sets `worktree.useRelativePaths` (474f465), and git's first relative
`git worktree add` in a repo writes `core.repositoryformatversion = 1` and
`extensions.relativeWorktrees = true` by lock + rename, which the read-only single-file mount of
`.git/config` refuses. Decided with the user: `up` writes them from the host instead, with devc
web's code.

- **Moved to devc-core** `git_config_in_place.ts`: `writeConfigInPlace`, `enableRelativeWorktrees`,
  `configValue`, `MIN_GIT`, `parseGitVersion`, plus new `relativeWorktreesEnabled` and
  `gitVersionAtLeastMin`. `devc/web/git_worktree.ts` imports them (behavior unchanged). It is
  `node:` code like the rest of devc-core (`execFile`, `node:fs/promises`), not in `mod.ts`.
  Hardening for both users: `git config --file` now runs with a clean environment (only `PATH`
  passed on, plus `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null`,
  `GIT_CEILING_DIRECTORIES=/`, cwd `/`), so an inherited `GIT_DIR` or `GIT_CONFIG_*` cannot reach
  it; before, Deno's `Command` merged them in.
- **devc-sbx** `relative_worktrees.ts` `enableRelativeWorktreesAtUp(runner, plan)`: bind mode
  with a target only (`"host"` and volume mode do nothing). The repos are `plan.frozenGitDirs`
  (every primary's `.git`, bare repo, worktree common dir and submodule git dir found at `up`;
  with a target they are all in the folder). `git --version` (through the runner, no repo) must be
  2.48+, else one `devc-sbx: host git is X (…)` / `host git not found` line and nothing is
  written. A repo with both keys is not touched; a write failure is one
  `devc-sbx: could not enable relative worktrees in <repo>: <why>` line and `up` goes on. The
  `up` summary gets `relative worktrees: enabled in N repo(s) (<names>)` when any changed;
  names are paths in the folder (the folder's own name for the folder itself).
- **Ordering**: it runs inside `auditAtUp`, after a stored snapshot is compared and before the
  fresh snapshot is taken (and before any container starts). When a stored snapshot with
  findings is kept, each changed repo's config hash in it is updated to the new one if it had
  not changed otherwise, so devc-sbx's own write is never a finding.
- README's manual two-command paragraph replaced; the bind-mode agent note's hint replaced by
  "read-only on purpose in the repos that were here when the sandbox started; a repo you clone or
  create here is not". The design doc never stated the manual step.
- Tests: `FakeRunner` answers `git --version` with 2.50.1 by default (`HOST_GIT`).

### Follow-up (2026-12-07): `unsafe` and the git audit removed

Decided with the user, to simplify: features without a concrete use case go.

- **`unsafe` removed.** The four refusals it lifted (`--network`/`--net`; `--privileged`/
  `"privileged": true`; `SYS_ADMIN`/`ALL` capabilities; Docker/Podman socket and `/`, `/var`,
  `/var/run`, `/run` mounts) are permanent, with their messages minus the "add … to unsafe"
  hint; the every-run warning in `up`/`status` and `Refusals`' lift plumbing go. An `unsafe` key
  is refused through `MOVED_KEYS`, exit 2: `config: unsafe: removed; the refusals it lifted are
  permanent now (see the README); remove this key`. Why: no concrete use case, each value
  defeated the sandbox's purpose; podman-as-docker covers nested containers and `egress.allow`
  with `host.docker.internal:<port>` covers host services.
- **The git audit removed**: `devc-sbx audit` (and `--accept`), `down --accept-audit`, the
  snapshot at `up` (`git-audit.json` in the state dir is no longer written; `rm` deletes a
  leftover one with the dir), the reports at `up`/`down`/`rm`/`status`, exit code 4, volume
  mode's `git audit: none` line and leftover-snapshot handling, `audit.ts` and its tests,
  `Deps.now`. `audit` is now an unknown command (usage error, exit 2). Why: a report at `down`
  comes after the user would already have used git on the host, and an explicit check nobody
  runs at the right time gives false confidence; volume mode is the answer for users who want
  nothing landing on the host. The freezes stay (read-only config, hooks and link files of the
  repos present at `up`, bare repos included); the README's bind-mode section says what they
  protect and what lands on the host.
- **Relative worktrees** still run at the same point (after the folder plan, before any
  container starts), now without the snapshot wrapper: `auditAtUp`, `absorbOwnChanges` and the
  outcome's `changed` list are gone. The "Ordering" note above is history.
- The e2e tests drop their audit steps (the bind-mode run checks the agent-made repos are on the
  host instead). Deno tests: 140 → 123 passed (3 e2e ignored).

## Outcome

`workspace: { "mode", "target" }`:
**bind** (the default) mounts the folder read-write, its top level included, so agents add
worktrees, repos and clones beside the others; every repo, worktree and git dir found at `up`
(bare repos too, now) stays frozen and audited. **volume** mounts a per-sandbox labelled
volume `devc-sbx-<id>-workspace` at the target (`"host"` refused); the folder only names the
sandbox; no walk, freezes or audit; `status` lists unpushed work (run in the sandbox). The
clones volume, `DEVC_SBX_CLONES` and the `clones` key are removed (`clones` is exit 2 saying
to remove it). New `devc-sbx rm [folder] [--yes]` removes containers, network, `devc-sbx.id`
volumes and state after listing them (and unpushed work) and asking. Audit snapshot v2: every
`.git/info/` file, `.gitmodules` and index gitlinks (index v2–4, sha1/sha256 parsed from
bytes); v1 still read. Step 0 (git, run here): a committed `.gitmodules` + an index gitlink
make host `git status`/`git diff` run the planted repo's `core.fsmonitor` and hooks; only
index gitlinks act. Step 1 (from the devcontainer CLI's source, to confirm on Docker): with
both `workspaceMount` and `workspaceFolder` set, the CLI binds nothing of `--workspace-folder`.
Threat model item 3 rewritten; README gains the modes table, "Using the folder from your Mac",
a mid-session audit note and a Claude home section. Deno tests 135 pass (3 e2e ignored).
**Still to run by the user:** remove `clones` from `~/.config/devc-sbx/config.jsonc` (copy out
an old `devc-sbx-<id>-clones` volume first if it holds work); the e2e run
(`DEVC_SBX_E2E=1 DEVC_SBX_E2E_REPO=<owner>/<repo> deno task test`, now three runs incl. volume
mode, which also checks step 1's mounts); bind mode in ~/code-sbx — create a worktree inside
the sandbox (`git worktree add ../<repo>.worktrees/x`), push from it, and see the `down` audit
report it (`devc-sbx audit` mid-session too); volume mode — `"workspace": { "mode": "volume" }`
in an empty folder, `up`, clone + push inside, `down`/`up` keeps the work, `status` shows
unpushed work, `devc-sbx rm` names it and removes the volume.
