---
status: ready
---

# devc-sbx-home-devc-dir — a home's container settings and scripts move to `.devc/`, mounted read-only in the sandbox

Today a sandbox home keeps two kinds of file in `.devc-sbx/`: the policy (`config.jsonc`) and the
container's shape (the user devcontainer file, `devc.jsonc`). No sandbox may mount any of
`.devc-sbx/`, read-only included, so a home has nowhere to keep scripts its `devc.jsonc` runs:
`initializeCommand` (on the host) and `postCreateCommand` and the like (in the sandbox). The
tempting place, `${localWorkspaceFolder}` (`mount/` in host mode), is writable by the agent, and
an `initializeCommand` that runs a file there runs the agent's code on the host.

This plan splits the home by trust level:

```
/some-sbx                ← the home
  .devc-sbx/             ← policy: config.jsonc. Host-only; no sandbox ever reaches it (unchanged)
    config.jsonc
  .devc/                 ← the container: devc.jsonc and the files it uses. Mounted read-only
    devc.jsonc             in the sandbox at /etc/devc-sbx/devc; never writable by any sandbox
    init.sh              ← e.g. "initializeCommand": "${localEnv:DEVC_SBX_DEVC}/init.sh"
    post-create.sh       ← e.g. "postCreateCommand": "$DEVC_SBX_DEVC/post-create.sh"
  mount/                 ← the workspace, writable (unchanged)
```

## Decided with the user (2026-12-15)

1. **The home's user devcontainer file moves from `.devc-sbx/` to `.devc/`.** Same four names,
   same order, same "more than one" refusal, same layering over the global file. `.devc-sbx/`
   holds only `config.jsonc`.
2. **`.devc/` is mounted read-only into every sandbox from that home**, whole: `devc.jsonc` and
   any scripts beside it. What it shows the agent (the container settings, mount source paths,
   the text of `initializeCommand`) is not secret: most of it reaches the container anyway.
3. **No sandbox may write `.devc/`.** The rule "config is never read from anywhere a sandbox can
   write" now covers `.devc/`: it is read by devc-sbx, and `initializeCommand` may run files from
   it on the host. Read-only mounts of it (or of files in it) are allowed; writable ones are not.
4. **The name is `.devc`, not `.devcontainer`.** A `.devcontainer/` would make the home look like
   an ordinary devcontainer project: VS Code would offer "Reopen in Container" on it, starting a
   container with none of devc-sbx's guards, no proxy and the whole home writable. `.devc/` is
   devc's project overlay folder (`devc-core/overlay.ts`), which is acceptable: devc-sbx already
   refuses devc's own keys, so a file valid for devc-sbx is also a valid devc overlay (see
   Concept boundaries).
5. **The global `~/.config/devc-sbx/devc.jsonc` stays where it is.** Its folder's other
   subfolders may already be mounted (`CONFIG_DIR_READ_NAMES`); nothing changes there.
6. **No silent migration.** A user devcontainer file left in `.devc-sbx/` stops every command
   that reads the home's config, saying where to move it.
7. **Post-create is a plain `postCreateCommand` in the home's `devc.jsonc`**, pointing at a
   script in `.devc/` (`"$DEVC_SBX_DEVC/post-create.sh"`). devc-sbx adds no hook runner, no
   Feature and no file-name convention (devc's `devc-post-create.sh` is not copied). Lifecycle
   commands are single-valued in devc's merge (`devc-core/merge.ts`), so a home's
   `postCreateCommand` replaces a global one (devc's merge warns); a global hook that runs
   beside the home's is left to a later plan. Why no runner: verified 2026-12-15 against the
   pinned `@devcontainers/cli` 0.88.0 that a local `./` Feature must resolve inside
   `<--workspace-folder>/.devcontainer/` ("Resolved path must be a child of the .devcontainer/
   folder"), and in host mode that folder is `mount/`, which the agent can write. An image
   `devcontainer.metadata` label was also rejected: it would replace the base image's own label,
   and it would run before the `agents` Feature's post-create.

Choices made in writing this plan (change them here before implementing if they are wrong): the
container path `/etc/devc-sbx/devc`, the variable name `DEVC_SBX_DEVC`, refusing links and
multiply-linked files in `.devc/`, and the `initializeCommand` warning.

## Running unattended

As in devc-sbx-homes: Go, git and `deno` here, no Docker, no `gh`. Everything under Validation's
automated part must pass. Choices the plan leaves open are made and recorded under
"Implementation notes"; stop only for something that would weaken the threat model (decision 3).

## Checklist

- [ ] Paths: `HOME_DEVC_DIR`, `homeDevcDir`, `homeDevcontainerPath` reads `.devc/`; the
      container path and variable as constants (`paths.ts`)
- [ ] Migration refusal: a user devcontainer file in `<home>/.devc-sbx/` (Contracts, "Migration")
- [ ] `.devc/` checks wherever the home's config is read: a real directory, no links, no
      multiply-linked files (Contracts, "The folder")
- [ ] Trust: writable mounts reaching `.devc/` refused; workspace folder and home checks cover
      it (Contracts, "Trust")
- [ ] The read-only mount in the sandbox layer at `/etc/devc-sbx/devc`, only when `.devc/`
      exists; `DEVC_SBX_DEVC` set for the devcontainer CLI on the host and in the sandbox
- [ ] Guard substitution knows `${localEnv:DEVC_SBX_DEVC}`
- [ ] Warning (host mode): `initializeCommand` that names `${localWorkspaceFolder}` or a
      relative path
- [ ] `applied.json`: whether `.devc/` was mounted; a change is listed under `needs build:`
- [ ] `init --host|--volume` writes the starter `devc.jsonc` to `.devc/`, with the commented
      `initializeCommand`/`postCreateCommand` examples; `init`'s hints name it
- [ ] `status` (and `up`'s summary) name `.devc/devc.jsonc` as the home's file and show the
      `.devc/` mount line
- [ ] Agent note (`sandbox_config.ts`, `CLAUDE_NOTE_PATH`): one line saying `/etc/devc-sbx/devc`
      holds the user's container settings and scripts, read-only on purpose; changes are made on
      the host
- [ ] Docs: `devc-sbx/README.md` (sandbox homes; "Your own devcontainer settings", whose
      `${localWorkspaceFolder}` paragraph points at `.devc/` and `DEVC_SBX_DEVC`; the
      lifecycle-commands line), `.plans/design/devc-sbx.md`, `.plans/design/devc-sbx-config.md`
- [ ] Host checks added to `.plans/devc-sbx-host-tests.md` (Validation, "On a host")
- [ ] Tests (Validation, "Automated")

## Existing touchpoints

- `devc-sbx/cli/paths.ts` — `HOME_CONFIG_DIR`, `homeConfigDir`, `homeDevcontainerPath` (today
  reads `homeConfigDir`), `USER_DEVCONTAINER_NAMES`, `userDevcontainerCandidates`,
  `CONFIG_DIR_READ_NAMES` (global only; unchanged), `statePaths` (`devcontainerDir`, `applied`).
- `devc-sbx/cli/home.ts` — `findSandboxHome` (lstat refusal of a linked `.devc-sbx`, the model
  for `.devc`), `assertHomeTrusted`, `knownHomeConfigDirs`, `assertFolderClearOfHomes`,
  `assertHomeNotNested`.
- `devc-sbx/cli/user_devcontainer.ts` — `GuardContext.homeConfigDirs`, `checkSource` (refuses
  any mount reaching a home's `.devc-sbx`, and only the read names of the global config dir),
  `guardMounts`, `substitute` (`${localEnv:HOME}` only today), `ownedTargetsFor`
  (`/etc/devc-sbx` is already an owned tree, so no user mount can target `/etc/devc-sbx/devc`),
  the risky-settings warnings (`risks`, the `weakens the sandbox` line),
  `STARTER_USER_DEVCONTAINER`.
- `devc-sbx/cli/commands.ts` — `userDevcontainer` (global + home layers), `guardUserDevcontainer`,
  `up` (builds the guard context with `knownHomeConfigDirs` ~998/~1055; `localFolder` ~1037:
  `mount/` in host mode, `devcontainerDir` in volume mode), `status` (~2495), `init` /
  `initHome` (~2896/~2944: `initHome` writes `.devc-sbx/devc.jsonc` today).
- `devc-sbx/cli/sandbox_config.ts` — `buildDevcontainerConfig` (the sandbox layer: where the
  `.devc/` mount and `DEVC_SBX_DEVC` in `containerEnv` go), the agent note (`CLAUDE_NOTE_PATH`).
- `devcontainer-selfexec/devcontainer_selfexec.ts` — devc-sbx's `DevcontainerRunner`: a child
  process of the devc-sbx binary, inheriting its environment (how `DEVC_SBX_DEVC` reaches the
  CLI and `initializeCommand`).
- `devc-sbx/cli/config_diff.ts` — `Applied` (`applied.json`: `devc`, `checkouts`, …) and the
  `needs build:` items.
- Tests: `devc-sbx/cli/tests/` — `home_test.ts`, `user_devcontainer_test.ts`, `commands_test.ts`,
  `sandbox_config_test.ts`, `config_test.ts`.

## Contracts

### Paths

- `HOME_DEVC_DIR = '.devc'` and `homeDevcDir(sandboxHome) = <sandboxHome>/.devc` in `paths.ts`;
  nothing else spells the name.
- `homeDevcontainerPath(sandboxHome)` looks in `homeDevcDir`, by `USER_DEVCONTAINER_NAMES`
  (`devc.jsonc`, `devc.json`, `devcontainer.jsonc`, `devcontainer.json`); more than one: the
  existing message, naming `<home>/.devc`.
- `HOME_DEVC_TARGET = '/etc/devc-sbx/devc'`: where `.devc/` is mounted in the sandbox.
- `DEVC_SBX_DEVC`: an environment variable. On the host, in the environment of every
  devcontainer CLI run for a sandbox from a home with a `.devc/`: the real path of that `.devc/`,
  so `devc.jsonc` may write `${localEnv:DEVC_SBX_DEVC}/init.sh`. In the sandbox (`containerEnv`
  of the sandbox layer): `HOME_DEVC_TARGET`, so `postCreateCommand` may write
  `"$DEVC_SBX_DEVC/post-create.sh"`. Without a `.devc/` it is unset in both. It joins devc-sbx's
  own env keys, which a user file may not set.
- How it reaches the host side: `DevcontainerRunner.run(args)` (`devc-core/devcontainer.ts`)
  takes no environment, and devc-sbx's runner starts a child of the devc-sbx binary, which
  inherits devc-sbx's environment. Set (or delete) `DEVC_SBX_DEVC` in devc-sbx's own process
  environment before every devcontainer CLI run for the sandbox (`read-configuration` and `up`
  alike); `initializeCommand` runs in that child and inherits it. Do not change devc-core's
  `DevcontainerRunner` interface for this.

### Migration

Any command that reads a home's config (`up`, `build`, `status`, `policy`, and the rest that go
through the per-sandbox config resolver), when any of the four names exists in
`<home>/.devc-sbx/` (lstat: a link counts): exit 2,

`<home>/.devc-sbx/<name>: a sandbox home's devcontainer file now lives in <home>/.devc/; move it there (mkdir -p <home>/.devc && mv <home>/.devc-sbx/<name> <home>/.devc/)`

When `<home>/.devc/` already holds a user devcontainer file (any of the four names), the `mv`
would overwrite it, so the message instead ends
`…; <home>/.devc/<other> exists too: merge the two by hand and remove <home>/.devc-sbx/<name>`.
With `~` shortening as elsewhere. Nothing else in `.devc-sbx/` is read, as today.

### The folder

`.devc/` is optional. When `<home>/.devc` exists (lstat), at every command that reads the home's
config:

- It is a link, or not a directory: exit 2,
  `<home>/.devc must be a directory, not a link: it is mounted into the sandbox and may hold files your computer runs`.
- Anything under it, at any depth, is a link: exit 2,
  `<home>/.devc/<rel> is a link; .devc/ may not hold links (one could lead the sandbox's or your computer's reads into a folder the sandbox can write)`.
- A regular file under it has more than one hard link: exit 2,
  `<home>/.devc/<rel> has another hard link; a copy elsewhere could be written by a sandbox`.
- More than 1000 entries: exit 2, naming the count (a bound on the walk, as `maxRepos` is for
  `mount/`).

### Trust

`.devc/` is a protected folder of the home alongside `.devc-sbx/`, with one difference: it may
be reached read-only.

- `knownHomeConfigDirs` keeps returning `.devc-sbx` dirs; a sibling (e.g. `knownHomeDevcDirs`, or
  one function returning both kinds) gives the `.devc` dirs of every recorded home plus the home
  being started. Every caller that passes `homeConfigDirs` into the guard context also passes
  these.
- `checkSource`: a **writable** mount (user file, Feature or image) whose source is, holds, or is
  inside a known home's `.devc/`: refused,
  `the source <p> reaches <dir>, a sandbox home's container settings, which a sandbox may mount only read-only`.
  A read-only mount of it or of anything in it passes. (A writable mount holding `.devc/` also
  holds `.devc-sbx/` and is refused for that already; keep both refusals.)
- `assertFolderClearOfHomes`: the workspace folder may not be, hold, or be inside a known home's
  `.devc/` (it is mounted writable), with the same message shape as for `.devc-sbx`.
- `assertHomeTrusted` is unchanged: a home inside a writable mount is refused, which covers its
  `.devc/`.

### The mount

When `<home>/.devc` exists at creation, the sandbox layer gains
`type=bind,source=<real path of .devc>,target=/etc/devc-sbx/devc,readonly`. It is devc-sbx's
own mount: not subject to the user guards, and its target is under an owned tree, so no user
mount can shadow it. In volume and host mode alike.

Edits to files in `.devc/` show in the sandbox at once (it is a bind); a `postCreateCommand`
script that changed runs again only at the next `build`, as any create-time command. Creating or
removing `.devc/` on a sandbox made without it, or with it: `Applied` gains `devcDir: boolean`,
and a difference is listed under `needs build:` as `.devc/ added` or `.devc/ removed`. A missing
`devcDir` in an older `applied.json` means `false`. A changed `devc.jsonc` is already a
`needs build:` item; unchanged.

### Warning

Host mode only (in volume mode `${localWorkspaceFolder}` and the CLI's working folder are the
sandbox's state dir, which no mount reaches). Among the risky settings (warned every run, never
refused), in the merged user layer: `initializeCommand` (string or any element of an array or
object form) containing `${localWorkspaceFolder}`, or a word starting with `./` or `../`, or a
first word without `/` that names a file in `mount/`:

`initializeCommand runs on your computer, and <what> is in mount/, which the sandbox can write; keep scripts it runs in <home>/.devc/ and write ${localEnv:DEVC_SBX_DEVC}/<file>`

The devcontainer CLI runs `initializeCommand` in `--workspace-folder`, which in host mode is
`mount/`, so a relative path lands there.

### `init` and `status`

- `devc-sbx init --host|--volume` writes `.devc/devc.jsonc` (`STARTER_USER_DEVCONTAINER`, plus a
  commented example of `"initializeCommand": "${localEnv:DEVC_SBX_DEVC}/init.sh"` and
  `"postCreateCommand": "$DEVC_SBX_DEVC/post-create.sh"`, noting that a home's
  `postCreateCommand` replaces a global one), never overwriting, and does not write
  `.devc-sbx/devc.jsonc`. An existing user devcontainer file in `.devc/` is kept, as today in
  `.devc-sbx/`. Its hints add `edit .devc/devc.jsonc`. `init --global` is unchanged.
- `status` (and `up`'s summary) name the home's file as `<home>/.devc/devc.jsonc`, and add a line
  `container settings: <~home>/.devc at /etc/devc-sbx/devc (read-only)` when it is mounted.

## Concept boundaries

- **`.devc-sbx/` vs `.devc/` in a home.** `.devc-sbx/` is policy, host-only, never reached by a
  sandbox; `.devc/` is the container's settings, visible read-only. A folder is a home because it
  holds `.devc-sbx/` (unchanged); `.devc/` never makes a home.
- **A home's `.devc/` vs devc's project `.devc/`** (`devc-core/overlay.ts`,
  `PROJECT_CANDIDATES`). Same folder name, different readers: devc-sbx reads a home's `.devc/`
  as its user devcontainer layer; plain `devc` run on the home folder would read the same file as
  a project overlay. Running plain `devc` on a home is already a mistake today (it would mount
  `.devc-sbx/` writable); this plan does not change devc. A devc guard against starting on a home
  is a possible later plan, not this one.
- **No `devc-post-create.sh` convention.** devc runs `.devc/devc-post-create.sh` by name through
  its `devc-config` Feature; devc-sbx runs nothing by name. A file of that name in a home's
  `.devc/` does nothing unless `devc.jsonc` names it.
- **`HOME_DEVC_DIR` vs `HOME_CONFIG_DIR` vs `HOME_MOUNT_DIR`.** Three fixed names in a home. Do
  not fold `.devc` into `homeConfigDir`.
- **`/etc/devc-sbx/devc` vs `/etc/devc-sbx/*` files** (`policy.json` for the proxy, `ca.crt`):
  devc-sbx's own files in the same tree, owned and not user-mountable.
- **`DEVC_SBX_DEVC` vs `${localWorkspaceFolder}`.** The latter is `mount/` in host mode
  (writable); the former is the safe place for files the host runs.
- **Global `~/.config/devc-sbx/` subfolders** may already be mounted, even writable (a Claude
  home); a home's `.devc/` may be mounted only read-only. Different rules on purpose: the global
  dir's subfolders are not read by devc-sbx and not referenced by `initializeCommand` by
  convention, while `.devc/` exists to be.

## .gitignore

Nothing new.

## Validation

### Automated (here)

- [ ] `deno task test` in `devc-sbx/cli` passes; `deno fmt --check` and `deno lint` clean
- [ ] Tests: a home with `.devc/devc.jsonc` layers it over the global file; with the file in
      `.devc-sbx/` instead, every config-reading command exits 2 with the migration message; with
      both, the merge-by-hand message
- [ ] Tests: `.devc` as a link, as a file, holding a link, holding a hard-linked file: each
      refused with its message; an empty `.devc/` is fine and mounted
- [ ] Tests: a user mount of `<home>/.devc` and of `<home>/.devc/x.sh`: read-only passes,
      writable refused; a writable mount of `<home>` refused (both messages); another recorded
      home's `.devc/` treated the same
- [ ] Tests: the sandbox layer has the read-only mount at `/etc/devc-sbx/devc` and
      `DEVC_SBX_DEVC` in `containerEnv` only when `.devc/` exists; a user file setting
      `DEVC_SBX_DEVC` or mounting onto `/etc/devc-sbx/devc` is refused
- [ ] Tests: a mount source `${localEnv:DEVC_SBX_DEVC}/x` resolves in the guard
- [ ] Tests: the `initializeCommand` warning for `${localWorkspaceFolder}/x.sh` and `./x.sh` in
      host mode; none for `${localEnv:DEVC_SBX_DEVC}/x.sh`; none in volume mode
- [ ] Tests: `applied.json` without `devcDir` reads as false; adding `.devc/` gives
      `needs build: .devc/ added`
- [ ] Tests: `init --host` writes `.devc/devc.jsonc` and no `.devc-sbx/devc.jsonc`

### On a host (added to devc-sbx-host-tests.md)

- [ ] A home with `.devc/devc.jsonc` setting `postCreateCommand: "$DEVC_SBX_DEVC/post-create.sh"`
      and `initializeCommand: "${localEnv:DEVC_SBX_DEVC}/init.sh"`: both run, the post-create
      after the `agents` Feature's setup; in the sandbox `/etc/devc-sbx/devc` is read-only
      (`touch` fails) and shows an edit made on the host without a rebuild
- [ ] Moving an old home's `.devc-sbx/devc.jsonc` as the migration message says: `up` works
- [ ] Adding `.devc/` to a running home: `up` lists `needs build: .devc/ added`; `build` mounts it

## Implementation notes

(Filled in during implementation.)
