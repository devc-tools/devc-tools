---
status: done
completed: 2026-12-15
---

# devc-sbx-home-devcontainer — a home's container settings in `.devcontainer/`, the home as the CLI's workspace folder, mounted read-only at `/sbx-home`

Today a sandbox home keeps two kinds of file in `.devc-sbx/`: the policy (`config.jsonc`) and the
container's shape (the user devcontainer file, `devc.jsonc`). No sandbox may mount any of
`.devc-sbx/`, read-only included, so a home has nowhere to keep scripts or local Features its
`devc.jsonc` uses. The tempting place, `${localWorkspaceFolder}` (`mount/` in host mode), is
writable by the agent, and an `initializeCommand` that runs a file there runs the agent's code on
the host. The home itself is not mounted only to keep `.devc-sbx/` (and a second view of `mount/`)
out of the sandbox.

This plan makes a home behave like an ordinary devcontainer project folder whose container
settings live in `.devcontainer/`:

```
/some-sbx                  ← the home: the devcontainer CLI's --workspace-folder; read-only at /sbx-home
  .devc-sbx/               ← policy: config.jsonc. Host-only; masked in the sandbox (unchanged otherwise)
    config.jsonc
  .devcontainer/           ← the container: devc.jsonc and the files it uses
    devc.jsonc
    init.sh                ← "initializeCommand": ".devcontainer/init.sh"          (runs in the home, on the host)
    post-create.sh         ← "postCreateCommand": "/sbx-home/.devcontainer/post-create.sh"
    my-feature/            ← "features": { "./my-feature": {} }
  mount/                   ← the workspace, writable (unchanged); masked under /sbx-home
```

## Decided with the user (2026-12-15)

1. **The home's user devcontainer file moves from `.devc-sbx/` to `.devcontainer/`**, named
   `devc.jsonc` or `devc.json` (both: the existing "more than one" refusal). The names
   `devcontainer.json` and `devcontainer.jsonc` are refused there: they would make VS Code (and
   the devcontainer CLI run on the home) treat the home as a devcontainer project and offer to
   open it without devc-sbx. `.devcontainer/` alone; no `.devc/`. `.devc-sbx/` holds only
   `config.jsonc`.
2. **The home is the devcontainer CLI's `--workspace-folder` in both modes** (today `mount/` in
   host mode, the state `devcontainer/` dir in volume mode). The generated config stays in the
   state dir, passed with `--config`; `workspaceMount` and `workspaceFolder` stay as devc-sbx sets
   them. So `${localWorkspaceFolder}` is the home, and `initializeCommand` runs in the home, where
   a relative path such as `.devcontainer/init.sh` means what it says. **Behaviour change:** in
   host mode `${localWorkspaceFolder}` no longer means `mount/` (see Migration).
3. **The home is mounted read-only in every sandbox at `/sbx-home`**, with `.devc-sbx/` and
   `mount/` masked by an empty read-only folder. The masks keep the policy out of view and avoid a
   second (read-only) view of the repos; `mount/` is already at the workspace target (host) or
   `/host` (volume). A missing or failed mask can only expose `config.jsonc` for reading, never
   make anything writable: the home mount is read-only and the sandbox has no `SYS_ADMIN` to
   unmount anything. The sandbox's workspace and shells stay where they are (`/workspaces`).
4. **No sandbox may write anything in a home outside `mount/`.** The rule "config is never read
   from anywhere a sandbox can write" now covers `.devcontainer/`: devc-sbx reads it, the
   devcontainer CLI builds Features from it, and `initializeCommand` may run files from it on the
   host. Writable mounts reaching it are refused; read-only ones are allowed. The existing rules
   stay: a home inside any writable mount is refused, and no user mount (read-only included) may
   reach `.devc-sbx/`; devc-sbx's own masked home mount is the one exception.
5. **Local Features in the home's `.devcontainer/` work.** Verified 2026-12-15 against the pinned
   `@devcontainers/cli` 0.88.0: a local `./…` Feature resolves against the config file's folder
   and must land inside `<--workspace-folder>/.devcontainer/` (else "Resolved path must be a
   child of the .devcontainer/ folder"); only absolute ids are refused. With the home as the
   workspace folder, devc-sbx rewrites the home file's `./x` to the relative path from the state
   `devcontainer/` dir to `<home>/.devcontainer/x`, which the CLI accepts (tested with
   `read-configuration --include-features-configuration`).
6. **Post-create is a plain `postCreateCommand`** naming a script by its sandbox path
   (`/sbx-home/.devcontainer/post-create.sh`). devc-sbx adds no hook runner and no file-name
   convention. Lifecycle commands are single-valued in devc's merge (`devc-core/merge.ts`), so a
   home's `postCreateCommand` replaces a global one (devc's merge warns). Named hooks
   (`devc-post-create.sh`, `devc-initialize.sh`) and a global hook beside the home's are a
   possible later plan (see Later).
7. **The global `~/.config/devc-sbx/devc.jsonc` stays where it is**, with its four accepted
   names. A local `./…` Feature in it is refused (it has no `.devcontainer/` to live in).
8. **No silent migration.** A user devcontainer file left in `.devc-sbx/` stops every command
   that reads the home's config, saying how to move it.

Choices made in writing this plan (change them here before implementing if they are wrong): the
sandbox path `/sbx-home`, the masks as a read-only bind of an empty state folder, refusing links
and multiply-linked files in `.devcontainer/`, and the `initializeCommand` warning.

## Running unattended

As in devc-sbx-homes: Go, git, `deno` and `node` here, no Docker, no `gh`. Everything under
Validation's automated part must pass. Choices the plan leaves open are made and recorded under
"Implementation notes"; stop only for something that would weaken the threat model (decision 4).

## Checklist

- [x] Paths: `HOME_DEVCONTAINER_DIR`, `homeDevcontainerDir`, `HOME_DEVCONTAINER_NAMES`,
      `homeDevcontainerPath` reads `.devcontainer/`; `SANDBOX_HOME_TARGET` (`paths.ts`)
- [x] Migration refusals: a user devcontainer file in `<home>/.devc-sbx/`; a
      `devcontainer.json(c)` in `<home>/.devcontainer/` (Contracts, "Migration")
- [x] `.devcontainer/` checks wherever the home's config is read: a real directory, no links, no
      multiply-linked files (Contracts, "The folder")
- [x] The home as `--workspace-folder` in both modes, everywhere `localFolder` is computed (`up`,
      `build`, `status`), and in the guard context's `folder`
- [x] The read-only home mount at `/sbx-home` with the two masks; `/sbx-home` an owned tree
- [x] Trust: writable mounts reaching `.devcontainer/` refused; the home mount exempt from the
      `.devc-sbx` refusal only as devc-sbx's own masked mount (Contracts, "Trust")
- [x] Local Features: the home file's `./x` rewritten; escaping `.devcontainer/` and a global
      file's `./x` refused (Contracts, "Local Features")
- [x] Missing-source hint for `${localWorkspaceFolder}` that meant `mount/` (Contracts, "Migration")
- [x] Warning (host mode): `initializeCommand` that names something in `mount/`
- [x] `applied.json`: `homeMount`; a sandbox built without it is listed under `needs build:`
- [x] devc web: the moved `devcontainer.local_folder` label keeps sandboxes sandboxes (Contracts,
      "devc web")
- [x] `init --host|--volume` writes the starter to `.devcontainer/devc.jsonc`, with commented
      examples; `init`'s hints name it
- [x] `status` (and `up`'s summary) name `.devcontainer/devc.jsonc` and show the home mount line
- [x] Agent note (`sandbox_config.ts`, `CLAUDE_NOTE_PATH`): one line on `/sbx-home`
- [x] Docs: `devc-sbx/README.md`, `.plans/design/devc-sbx.md`, `.plans/design/devc-sbx-config.md`
- [x] Host checks added to `.plans/devc-sbx-host-tests.md` (Validation, "On a host")
- [x] Tests (Validation, "Automated")

## Existing touchpoints

- `devc-sbx/cli/paths.ts` — `HOME_CONFIG_DIR`, `homeConfigDir`, `homeDevcontainerPath` (today
  reads `homeConfigDir` with all four `USER_DEVCONTAINER_NAMES`), `userDevcontainerCandidates`,
  `CONFIG_DIR_READ_NAMES` (global only; unchanged), `HOME_MOUNT_DIR`, `statePaths`
  (`devcontainerDir`, `devcontainerJson`, `applied`).
- `devc-sbx/cli/home.ts` — `findSandboxHome` (lstat refusal of a linked `.devc-sbx`, the model
  for `.devcontainer`), `assertHomeTrusted`, `knownHomeConfigDirs`, `assertFolderClearOfHomes`,
  `assertHomeNotNested`.
- `devc-sbx/cli/user_devcontainer.ts` — `GuardContext` (`folder` is `${localWorkspaceFolder}`,
  `containerFolder`, `homeConfigDirs`), `checkSource`, `guardMounts`, `substitute`,
  `ownedTargetsFor` (owned trees; add `/sbx-home`), the risky-settings warnings (`risks`),
  `STARTER_USER_DEVCONTAINER`.
- `devc-sbx/cli/commands.ts` — `userDevcontainer` (global + home layers), `guardUserDevcontainer`,
  `up`: `localFolder` (~1037 and ~1190: `volumeMode ? paths.devcontainerDir : folder`), the guard
  context (~1050), `mountSpecProblems(merged, localFolder)` (~1269), `read-configuration`
  (~1283), `buildUpArgs({ localFolder, … })` (~1478), `resolveRemoteEnv` (~1512); `status`
  (~2486, its own `localFolder`); `init` / `initHome` (~2896/~2944: `initHome` writes
  `.devc-sbx/devc.jsonc` today).
- `devc-sbx/cli/sandbox_config.ts` — `WorkspaceSpec.localFolder`, `hostWorkspace`,
  `volumeWorkspace` ("Nothing of `localFolder` is mounted"), `buildDevcontainerConfig` (the
  sandbox layer: where the home mount and masks go), the agent note (`CLAUDE_NOTE_PATH`).
- `devc-sbx/cli/config_diff.ts` — `Applied` and the `needs build:` items.
- `devc-core/container.ts` `buildUpArgs` (`--workspace-folder` from `localFolder`);
  `devc-core/mount_check.ts` `mountSpecProblems`.
- `devc/web/containers.ts` (`LOCAL_FOLDER_LABEL`, `listDevcontainers`: every container with a
  `devcontainer.local_folder` label, sandboxes included) and `devc/web/env_sbx.ts`
  (`SANDBOX_LABEL`; a sandbox's project folder is already its home; repos mapped through the
  container's mounts with `containerToHostPath`).
- Tests: `devc-sbx/cli/tests/` — `home_test.ts`, `user_devcontainer_test.ts`, `commands_test.ts`,
  `sandbox_config_test.ts`, `config_test.ts`; `devc/tests/` for devc web discovery.

## Contracts

### Paths and names

- `HOME_DEVCONTAINER_DIR = '.devcontainer'`, `homeDevcontainerDir(sandboxHome)` =
  `<sandboxHome>/.devcontainer`; nothing else spells the name.
- `HOME_DEVCONTAINER_NAMES = ['devc.jsonc', 'devc.json']`: the names read in it.
  `homeDevcontainerPath(sandboxHome)` returns the one that exists, or null; both: the existing
  "more than one" message naming `<home>/.devcontainer`. The global file keeps
  `USER_DEVCONTAINER_NAMES` (four names).
- `SANDBOX_HOME_TARGET = '/sbx-home'`: the home's path in every sandbox.

### Migration

At every command that reads a home's config (`up`, `build`, `status`, `policy`, and the rest that
go through the per-sandbox config resolver), all exit 2, with `~` shortening as elsewhere:

- Any of the four `USER_DEVCONTAINER_NAMES` in `<home>/.devc-sbx/` (lstat: a link counts):
  `<home>/.devc-sbx/<name>: a sandbox home's devcontainer file now lives in <home>/.devcontainer/devc.jsonc; move it (mkdir -p <home>/.devcontainer && mv <home>/.devc-sbx/<name> <home>/.devcontainer/<devc.jsonc or devc.json>)`
  (a `.json` source keeps `.json`). When `<home>/.devcontainer/` already holds `devc.jsonc` or
  `devc.json`, the message instead ends
  `…; <home>/.devcontainer/<other> exists too: merge the two by hand and remove <home>/.devc-sbx/<name>`.
  If the moved file uses `${localWorkspaceFolder}`, the message adds: `it now means <home>, not <home>/mount`.
- `devcontainer.json` or `devcontainer.jsonc` in `<home>/.devcontainer/`:
  `<home>/.devcontainer/<name>: name it devc.jsonc; a devcontainer.json there makes VS Code and the devcontainer CLI treat the home as a project they can open without devc-sbx`.
- A missing bind source (the existing "Bind mount sources must exist" refusal) whose path starts
  with `<home>/` and which exists under `<home>/mount/` instead: the message adds
  `(${localWorkspaceFolder} is now the home; write ${localWorkspaceFolder}/mount/<rest>)`.

Nothing else in `.devc-sbx/` is read, as today.

### The folder

`.devcontainer/` is optional. When `<home>/.devcontainer` exists (lstat), at every command that
reads the home's config:

- It is a link, or not a directory: exit 2,
  `<home>/.devcontainer must be a directory, not a link: devc-sbx reads it and your computer may run files from it`.
- Anything under it, at any depth, is a link: exit 2,
  `<home>/.devcontainer/<rel> is a link; .devcontainer/ may not hold links (one could lead reads into a folder the sandbox can write)`.
- A regular file under it has more than one hard link: exit 2,
  `<home>/.devcontainer/<rel> has another hard link; a copy elsewhere could be written by a sandbox`.
- More than 1000 entries: exit 2, naming the count.

### The home mount

Every sandbox's layer (both modes) gains, in this order:

- `type=bind,source=<real path of the home>,target=/sbx-home,readonly`
- `type=bind,source=<state dir>/empty,target=/sbx-home/.devc-sbx,readonly`
- `type=bind,source=<state dir>/empty,target=/sbx-home/mount,readonly`

`<state dir>/empty` is an empty folder in `~/.cache/devc-sbx/<name>/`, made by `up` (mode
0555), never written. These are devc-sbx's own mounts: not subject to the user guards.
`/sbx-home` joins the owned trees, so no user mount can target it or anything under it.

Edits to files in the home show in the sandbox at once (it is a bind). A changed
`postCreateCommand` script runs again only at the next `build`, as any create-time command.
`Applied` gains `homeMount: boolean` (true from this plan on); a missing value means false and
is a `needs build:` item, `home mounted at /sbx-home`. A changed `devc.jsonc` is already a
`needs build:` item; unchanged.

### Trust

- `knownHomeConfigDirs` keeps returning `.devc-sbx` dirs; a sibling (or one function returning
  both kinds) gives the `.devcontainer` dirs of every recorded home plus the home being started.
  Every caller that passes `homeConfigDirs` into the guard context also passes these.
- `checkSource` (user file, Feature or image mounts): a **writable** mount whose source is,
  holds, or is inside a known home's `.devcontainer/`: refused,
  `the source <p> reaches <dir>, a sandbox home's container settings, which a sandbox may mount only read-only`.
  Read-only passes. Any mount reaching `.devc-sbx/` stays refused, read-only included (so a user
  mount of the whole home stays refused); only devc-sbx's own home mount above, masked, reaches
  it.
- `assertFolderClearOfHomes`: the workspace folder may not be, hold, or be inside a known home's
  `.devcontainer/`, with the same message shape as for `.devc-sbx`.
- `assertHomeTrusted` is unchanged.

### Local Features

In the **home's** file only, after the merge inputs are read and before the guards: each
`features` key starting with `./` is rewritten to the relative path from `devcontainerDir` to
`<home>/.devcontainer/<rest>` (POSIX, `../…`), keeping its options. Refused (exit 2):

- a key whose resolved path is not inside `<home>/.devcontainer/`:
  `features."<key>": a local Feature must be inside <home>/.devcontainer/`;
- a key starting with `../` or `/` in either file:
  `features."<key>": write a local Feature as ./<folder> inside <home>/.devcontainer/`;
- a `./` key in the global file:
  `features."<key>": a local Feature can only be in a sandbox home's .devcontainer/, not in <global file>`.

The Feature's own declared mounts, lifecycle commands and settings go through the existing
merged-config guards like any Feature's.

### Warning

Host mode only (in volume mode `mount/` is not the CLI's working folder). Among the risky
settings (warned every run, never refused), in the merged user layer: `initializeCommand`
(string, or any element of the array or object form) naming a path in `mount/`:
`${localWorkspaceFolder}/mount`, a word starting with `mount/` or `./mount/`, or an absolute path
inside `<home>/mount/`:

`initializeCommand runs on your computer, and <what> is in mount/, which the sandbox can write; keep scripts it runs in .devcontainer/`

### devc web

`devcontainer.local_folder` on a sandbox container moves from `mount/` (host) or the state dir
(volume) to the home. Check what `listDevcontainers` and devc's projects (`devc/projects.ts`)
do with a sandbox container's label, and make sure a sandbox is still shown and acted on only as
a sandbox (by `SANDBOX_LABEL`), never as a devcontainer of its home folder: if the generic
discovery would now match it to the home, exclude containers carrying `SANDBOX_LABEL` there.
Record the finding under Implementation notes. A home may have more than one sandbox
(`up --name NAME` in it), so several containers now share one `local_folder` value: the
devcontainer CLI is unaffected (devc-sbx passes `--id-label`, and each sandbox's `--config` is its
own state file), but nothing in devc web or devc-core may assume one container per
`local_folder` for sandboxes. The new `/sbx-home` mount must not change how
`env_sbx.ts` maps repos: they are under the workspace mounts, not `/sbx-home` (whose `mount/` is
masked).

### `init` and `status`

- `devc-sbx init --host|--volume` writes `.devcontainer/devc.jsonc`
  (`STARTER_USER_DEVCONTAINER`, plus commented examples:
  `"initializeCommand": ".devcontainer/init.sh"` (runs on your computer, in the home),
  `"postCreateCommand": "/sbx-home/.devcontainer/post-create.sh"` (replaces a global
  `postCreateCommand`), `"features": { "./my-feature": {} }`), never overwriting; it no longer
  writes `.devc-sbx/devc.jsonc`. Its hints add `edit .devcontainer/devc.jsonc`. `init --global`
  is unchanged.
- `status` (and `up`'s summary) name the home's file as `<home>/.devcontainer/devc.jsonc`, and add
  `home: <~home> at /sbx-home (read-only; .devc-sbx and mount hidden)`.

## Concept boundaries

- **`.devc-sbx/` vs `.devcontainer/` in a home.** `.devc-sbx/` is policy, host-only, masked;
  `.devcontainer/` is the container's settings, visible read-only. A folder is a home because it
  holds `.devc-sbx/` (unchanged); `.devcontainer/` never makes a home.
- **A home's `.devcontainer/devc.jsonc` vs devc's project overlay** (`devc-core/overlay.ts`,
  `PROJECT_CANDIDATES`, which include `.devcontainer/devc.jsonc`). Same path, different readers:
  plain `devc` run on the home would read it as an overlay over devc's own default config and
  mount the home writable. Running plain `devc` on a home is already a mistake; this plan does
  not change devc. A devc guard against starting on a home is a possible later plan.
- **`/sbx-home` vs `/host` vs `workspace.target`.** `/sbx-home` is the home, read-only, with
  `mount/` hidden; `/host` is volume mode's writable `mount/`; `workspace.target` (default
  `/workspaces`) is the workspace. Shells and `${containerWorkspaceFolder}` stay at the workspace.
- **`${localWorkspaceFolder}` before and after.** Before: `mount/` (host) or the state dir
  (volume). After: the home, in both modes.
- **The home (`sandboxHome`) vs `deps.home` / `$HOME`.** Existing naming; the new constants say
  `HOME_DEVCONTAINER_*` / `SANDBOX_HOME_TARGET`, never bare `home`.
- **`HOME_DEVCONTAINER_NAMES` vs `USER_DEVCONTAINER_NAMES`.** Two names in a home, four in the
  global dir.
- **Global `~/.config/devc-sbx/` subfolders** may already be mounted, even writable (a Claude
  home); a home's `.devcontainer/` only read-only. Different on purpose: `.devcontainer/` holds
  what devc-sbx reads and what the host runs.

## Later

- Named hooks run by devc-sbx without a Feature: `.devcontainer/devc-initialize.sh` run by
  devc-sbx on the host before the devcontainer CLI, and a `devc-post-create.sh` runner (global,
  then home, then the user's own `postCreateCommand`) mounted from the state dir and set as the
  sandbox layer's `postCreateCommand`.

## .gitignore

Nothing new.

## Validation

### Automated (here)

- [x] `deno task test` in `devc-sbx/cli` passes; `deno fmt --check` and `deno lint` clean; devc's
      web tests pass
- [x] Tests: a home with `.devcontainer/devc.jsonc` layers it over the global file; a file in
      `.devc-sbx/` exits 2 with the move message (and the merge-by-hand one when
      `.devcontainer/` has one); `devcontainer.json` in `.devcontainer/` refused
- [x] Tests: `.devcontainer` as a link, as a file, holding a link, holding a hard-linked file:
      each refused; an empty `.devcontainer/` is fine
- [x] Tests: `--workspace-folder` and the guard's `${localWorkspaceFolder}` are the home in both
      modes (`up`, `build`, `status`)
- [x] Tests: the sandbox layer has the read-only home mount and both masks, in order, in both
      modes; a user mount onto `/sbx-home/…` refused
- [x] Tests: user mounts of `<home>/.devcontainer` and of a file in it: read-only passes, writable
      refused; a mount of `<home>` refused (read-only too); another recorded home's treated the
      same
- [x] Tests: local Feature `./f` in the home file rewritten to the relative path; `./../x`,
      `../x`, `/x` and a global `./f` refused with their messages
- [x] Tests: the missing-source hint for `${localWorkspaceFolder}/x` when `<home>/mount/x` exists
- [x] Tests: the `initializeCommand` warning for `./mount/x.sh` and `${localWorkspaceFolder}/mount/x`
      in host mode; none for `.devcontainer/init.sh`; none in volume mode
- [x] Tests: `applied.json` without `homeMount` gives `needs build: home mounted at /sbx-home`
- [x] Tests: `init --host` writes `.devcontainer/devc.jsonc` and no `.devc-sbx/devc.jsonc`
- [x] Tests: devc web discovery shows a container with `SANDBOX_LABEL` whose `local_folder` is a
      home only as a sandbox; two sandboxes from one home (same `local_folder`) are two sandboxes
- [x] A local Feature check against the pinned CLI with `node` (no Docker; a stub `docker` on
      `PATH` that exits 0): `read-configuration --workspace-folder <home> --config
      <state>/devcontainer/devcontainer.json --include-features-configuration` resolves the
      rewritten Feature

### On a host (added to devc-sbx-host-tests.md)

- [~] A home with `.devcontainer/devc.jsonc` setting `initializeCommand: ".devcontainer/init.sh"`,
  `postCreateCommand: "/sbx-home/.devcontainer/post-create.sh"` and a local Feature
  `./my-feature`: all three take effect, the post-create after the `agents` Feature's setup
- [~] In the sandbox: `/sbx-home` is read-only (`touch` fails), shows an edit made on the host
  at once, `/sbx-home/.devc-sbx` and `/sbx-home/mount` are empty and read-only, and
  `/workspaces` is writable as before (host mode; volume mode with `/host`)
- [~] Opening the home folder in VS Code: no "Reopen in Container" offer
- [~] An old home: the move message, then `up` works; a sandbox built before this plan shows
  `needs build: home mounted at /sbx-home`, and `build` fixes it
- [~] devc web: a sandbox from a home still shows as a sandbox (not as a devcontainer of the
  home), and a second sandbox from the same home (`up --name`) shows separately

## Implementation notes

- **devc web: the label does not move.** devc-sbx starts the sandbox with `--id-label`s, and the
  devcontainer CLI (0.88.0, `bg` in its bundle) then labels the container with those alone: a
  sandbox has no `devcontainer.local_folder` at all, before or after this plan (as
  devc-sbx-cli's Outcome recorded). So devc web's generic discovery never matched a sandbox, and
  making the home the workspace folder changes nothing there. Defensively, `devc/web/containers.ts`
  now leaves out any container carrying `devc-sbx.role` (`SBX_ROLE_LABEL`) from the devcontainer
  discovery, in `docker ps` (`parseDevcontainerPsLine`: the role is the first column) and in
  `docker events` (`parseEventLine`). `env_sbx.ts` keys sandboxes by devc-sbx's own `ls --json`
  (name, home), so two sandboxes from one home were already two environments; a test says so.
- **The home mount line** (`home: ~/x at /sbx-home (read-only; .devc-sbx and mount hidden)`) is
  printed by `status` (after the profile notes) and by `up`/`build` when they start a sandbox,
  not by `up`'s terse "Already up" summary.
- **The `initializeCommand` warning** is one of the risks, so it prints as
  `devc.jsonc weakens the sandbox: initializeCommand (runs on your computer, and ./mount/x.sh is in mount/, …)`.
  Words are split on shell punctuation; `./mountain.sh` and `<home>/mountx/` do not match.
- **`workspace.target`** may not be, hold or be inside `/sbx-home` (as for `/host`), besides
  `/sbx-home` being an owned tree for user mounts.
- **Where the checks run:** `assertHomeDevcontainer` (migration, `devcontainer.json(c)`, the
  folder checks) runs in `sandboxConfig` (every command reading a home's config) and in
  `userDevcontainer`. `status` reports it on its `devc.jsonc:` line, as other user-file errors.
- **`init` on a home whose devcontainer file is still in `.devc-sbx/`** keeps it, writes no new
  one, and says `Kept … (exists; move it to <home>/.devcontainer/devc.jsonc, …)`.
- **`empty/`** (`StatePaths.empty`) is made by `start` with mode 0555; anything found in it is
  exit 1 rather than silently mounted over the home.
- `WorkspaceSpec.localFolder` was unused and is gone; `volumeWorkspace` no longer takes it.
- A user mount of `${localWorkspaceFolder}` (volume mode used to point it at the state dir) is now
  refused because the home holds `.devc-sbx/`; the existing test was changed to say so.
- Local Feature check against the pinned CLI: with a stub `docker` (exit 0) on `PATH`,
  `node …/@devcontainers/cli/0.88.0/devcontainer.js read-configuration --workspace-folder <home>
  --config <state>/devcontainer/devcontainer.json --include-features-configuration` resolved
  `../../proj/.devcontainer/my-feature` to the home's folder (`type: file-path`).

## Outcome

Built as specified. A sandbox home's user devcontainer file is `<home>/.devcontainer/devc.jsonc`
(or `devc.json`); one left in `.devc-sbx/`, a `devcontainer.json(c)` in `.devcontainer/`, and a
`.devcontainer/` that is a link, holds a link or a hard-linked file, or has over 1000 entries are
exit 2 wherever the home's config is read. The home is the devcontainer CLI's
`--workspace-folder` in both modes (`up`, `build`, `status`, the guard context), and every
sandbox mounts it read-only at `/sbx-home` with `.devc-sbx/` and `mount/` masked by the state's
empty `empty/` folder (devc-sbx's own mounts; `/sbx-home` an owned tree). Writable user mounts
reaching any known home's `.devcontainer/` are refused, read-only ones pass; the workspace folder
may not reach one. Local `./x` Features in the home's file are rewritten relative to the state
dir; escaping ones and any in the global file are refused. A missing bind source in the home that
exists under `mount/` gets the `${localWorkspaceFolder}` hint; host mode warns about an
`initializeCommand` naming something in `mount/`. `applied.json` gains `homeMount` (missing:
`needs build: home mounted at /sbx-home`). `init --host|--volume` writes the commented
`.devcontainer/devc.jsonc` starter; `status` and a start print the home mount line; the agent
note mentions `/sbx-home`. devc web leaves `devc-sbx.role` containers out of its devcontainer
discovery (defensive; see Implementation notes). README and the two design docs updated; host
checks added to [devc-sbx-host-tests](../devc-sbx-host-tests.md).

Tests: `deno task test` in `devc-sbx/cli`: 296 passed, 0 failed (5 ignored, the gated e2e), with
the new `tests/home_devcontainer_test.ts` (14 tests) and updated expectations elsewhere;
`deno fmt --check`, `deno lint` and `deno task check` clean. `deno task test` in `devc`: all
pass but `docker_exec_single_path_test.ts`, which fails on an ignored, stale
`devc-core/dist/container.d.ts` build output in this checkout (unrelated). The local Feature
read-configuration check against the pinned CLI passed (Implementation notes).

Not run (no Docker, no VS Code, no host here): the "On a host" checks, deferred and listed in
devc-sbx-host-tests.md.
