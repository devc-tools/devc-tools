---
status: ready
---

# devc-sbx-home-devc-dir — a home's container settings move to `.devc/`, mounted read-only in the sandbox; global and home post-create hooks

Today a sandbox home keeps two kinds of file in `.devc-sbx/`: the policy (`config.jsonc`) and the
container's shape (the user devcontainer file, `devc.jsonc`). No sandbox may mount any of
`.devc-sbx/`, read-only included, so a home has nowhere to keep scripts its `devc.jsonc` runs:
`initializeCommand` (on the host) and `postCreateCommand` and the like (in the sandbox). The
tempting place, `${localWorkspaceFolder}` (`mount/`), is writable by the agent, and an
`initializeCommand` that runs a file there runs the agent's code on the host.

This plan splits the home by trust level:

```
/some-sbx                ← the home
  .devc-sbx/             ← policy: config.jsonc. Host-only; no sandbox ever reaches it (unchanged)
    config.jsonc
  .devc/                 ← the container: devc.jsonc and the files it uses. Mounted read-only
    devc.jsonc             in the sandbox at /etc/devc-sbx/devc; never writable by any sandbox
    init.sh
    devc-post-create.sh  ← run at create, after the global hook (decision 7)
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
7. **Post-create hooks, devc's pattern.** Lifecycle commands are single-valued in the merge
   (`devc-core/merge.ts`), so a home's `postCreateCommand` replaces the global one. As devc does
   with `devc-post-create.sh`, devc-sbx runs hook scripts from a Feature's `postCreateCommand`,
   which the devcontainer CLI runs before the config's own and never replaces: the global hook,
   then the home's, each when present. Either file may still set `postCreateCommand` as well.
8. **devc-sbx's own local Feature, not devc's `devc-config`.** `devc-config` runs the hook from
   the workspace (`$PROJECT_PATH/.devc/`, which in a sandbox is the agent-writable `mount/`) and
   brings devc's `~/.bashrc` block and herdr-core setup, which devc-sbx does not impose. devc-sbx
   writes a small Feature beside its generated config and references it by relative path: it
   ships with devc-sbx, nothing is published, and no floating tag reaches released binaries.
   devc's bundled default template stays out of devc-sbx, as now.

Choices made in writing this plan (change them here before implementing if they are wrong): the
container path `/etc/devc-sbx/devc`, the variable name `DEVC_SBX_DEVC`, refusing links and
multiply-linked files in `.devc/`, the `initializeCommand` warning, the global hooks folder
`~/.config/devc-sbx/hooks/` at `/etc/devc-sbx/hooks`, and the Feature's folder name
`devc-sbx-hooks`.

## Running unattended

As in devc-sbx-homes: Go, git and `deno` here, no Docker, no `gh`. Everything under Validation's
automated part must pass. Choices the plan leaves open are made and recorded under
"Implementation notes"; stop only for something that would weaken the threat model (decision 3).

## Checklist

- [ ] Paths: `HOME_DEVC_DIR`, `homeDevcDir`, `homeDevcontainerPath` reads `.devc/`; the
      container path and variable as constants (`paths.ts`)
- [ ] Migration refusal: a user devcontainer file in `<home>/.devc-sbx/` (Contracts, "Migration")
- [ ] `.devc/` checks at `up`, `build` and `status`: a real directory, no links, no
      multiply-linked files (Contracts, "The folder")
- [ ] Trust: writable user mounts reaching `.devc/` refused; workspace folder and home checks
      cover it (Contracts, "Trust")
- [ ] The read-only mount in the sandbox layer at `/etc/devc-sbx/devc`, only when `.devc/`
      exists; `DEVC_SBX_DEVC` set on the host for the devcontainer CLI and in the sandbox
- [ ] Guard substitution knows `${localEnv:DEVC_SBX_DEVC}`
- [ ] Warning (host mode): `initializeCommand` that names `${localWorkspaceFolder}` or a
      relative path
- [ ] `applied.json`: whether `.devc/` was mounted; a change is listed under `needs build:`
- [ ] Global hooks folder: `~/.config/devc-sbx/hooks/` mounted read-only when it exists; a
      writable mount reaching it refused (Contracts, "Post-create hooks")
- [ ] The local Feature `devc-sbx-hooks` written beside the generated config and added to the
      sandbox layer's `features`; its runner runs the global hook, then the home's
- [ ] Starters mention the hooks: `init --global`'s and `init --host|--volume`'s `devc.jsonc`
      gain a comment naming the hook file (no script written)
- [ ] `init --host|--volume` writes the starter `devc.jsonc` to `.devc/`; `init`'s hints name it
- [ ] `status` names `.devc/devc.jsonc` as the home's file and shows the `.devc/` mount line
- [ ] Agent note (`sandbox_config.ts`, `/etc/claude-code/CLAUDE.md` in the sandbox): one line
      saying `/etc/devc-sbx/devc` and `/etc/devc-sbx/hooks` are the user's container settings and
      hooks, read-only on purpose; changes are made on the host
- [ ] Verified how the pinned devcontainer CLI resolves a local `./` Feature from the generated
      config; Feature or Dockerfile-label route chosen and recorded (Contracts, "Post-create hooks")
- [ ] Docs: `devc-sbx/README.md`, `.plans/design/devc-sbx.md`, `.plans/design/devc-sbx-config.md`
- [ ] Host checks added to `.plans/devc-sbx-host-tests.md` (Validation, "On a host")
- [ ] Tests (Validation, "Automated")

## Existing touchpoints

- `devc-sbx/cli/paths.ts` — `HOME_CONFIG_DIR`, `homeConfigDir`, `homeDevcontainerPath` (today
  reads `homeConfigDir`), `USER_DEVCONTAINER_NAMES`, `userDevcontainerCandidates`,
  `CONFIG_DIR_READ_NAMES` (global only; unchanged).
- `devc-sbx/cli/home.ts` — `findSandboxHome` (lstat refusal of a linked `.devc-sbx`, the model
  for `.devc`), `assertHomeTrusted`, `knownHomeConfigDirs`, `assertFolderClearOfHomes`,
  `assertHomeNotNested`.
- `devc-sbx/cli/user_devcontainer.ts` — `GuardContext.homeConfigDirs`, `checkSource` (refuses
  any mount reaching a home's `.devc-sbx`, and only the read names of the global config dir),
  `guardMounts`, `substitute` (`${localEnv:HOME}` only today), `ownedTargetsFor`
  (`/etc/devc-sbx` is already an owned tree, so no user mount can target `/etc/devc-sbx/devc`),
  the risky-settings warnings.
- `devc-sbx/cli/commands.ts` — `userDevcontainer` (global + home layers), `guardUserDevcontainer`,
  `up` (builds the guard context with `knownHomeConfigDirs` ~998/~1055), `status` (~2495), `init`
  for homes (~2962–3060: writes `.devc-sbx/devc.jsonc` today), the `needs build:` list.
- `devc-sbx/cli/sandbox_config.ts` — `buildDevcontainerConfig` (the sandbox layer: where the
  `.devc/` mount and `DEVC_SBX_DEVC` in `containerEnv` go), the agent note.
- `devc-sbx/cli/commands.ts` ~1227: `paths.devcontainerDir` (`~/.cache/devc-sbx/<name>/devcontainer`,
  `paths.ts` `statePaths`) is where `up` writes the generated `devcontainer.json` and
  `Dockerfile`; the local Feature goes there too. `sandbox_config.ts` `featuresFor` builds the
  layer's `features`.
- `features/devc-config/post-create.sh` — devc's hook runner: the model for the hook semantics
  (existence selects, not executable fails the create, `cd` to the workspace first). Read it; do
  not depend on it.
- `devcontainer-selfexec/devcontainer_selfexec.ts` — devc-sbx's `DevcontainerRunner`: a child
  process of the devc-sbx binary, inheriting its environment (how `DEVC_SBX_DEVC` reaches the
  CLI and `initializeCommand`).
- `devc-sbx/cli/config_diff.ts` — what `applied.json` compares; `needs build:` items.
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
  takes no environment, and devc-sbx's runner (`devcontainer-selfexec/devcontainer_selfexec.ts`)
  starts a child of the devc-sbx binary, which inherits devc-sbx's environment. Set (or delete)
  `DEVC_SBX_DEVC` in devc-sbx's own process environment before every devcontainer CLI run for
  the sandbox (`read-configuration` and `up` alike); `initializeCommand` runs in that child and
  inherits it. Do not change devc-core's `DevcontainerRunner` interface for this.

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

Edits to files in `.devc/` show in the sandbox at once (it is a bind). Creating or removing
`.devc/` on a sandbox made without it, or with it: `applied.json` records `devcDir: boolean`,
and a difference is listed under `needs build:` as `.devc/ added` or `.devc/ removed`. A missing
`devcDir` in an older `applied.json` means `false`. A changed `devc.jsonc` is already a
`needs build:` item; unchanged.

### Warning

Host mode only (in volume mode `${localWorkspaceFolder}` and the CLI's working folder are the
sandbox's state dir, which no mount reaches). Among the risky settings (warned every run, never
refused), in the merged user layer:
`initializeCommand` (string or any element of an array or object form) containing
`${localWorkspaceFolder}`, or a word starting with `./` or `../`, or a first word without `/`
that names a file in `mount/`:

`initializeCommand runs on your computer, and <what> is in mount/, which the sandbox can write; keep scripts it runs in <home>/.devc/ and write ${localEnv:DEVC_SBX_DEVC}/<file>`

The devcontainer CLI runs `initializeCommand` in the local workspace folder, which for a home is
`mount/`, so a relative path lands there.

### Post-create hooks

- **Files.** Global: `~/.config/devc-sbx/hooks/devc-post-create.sh` (the folder
  `GLOBAL_HOOKS_DIR = 'hooks'` in `configDir`, mounted read-only at `/etc/devc-sbx/hooks` when it
  exists). Home: `<home>/.devc/devc-post-create.sh` (already in the `.devc/` mount, at
  `/etc/devc-sbx/devc/devc-post-create.sh`). Folders, not single files, are mounted, so an
  editor that saves by replacing the file is still seen.
- **The global hooks folder's checks** are those of `.devc/` ("The folder": a real directory, no
  links, no multiply-linked files). Trust: a writable mount whose source is, holds, or is inside
  it is refused,
  `the source <p> reaches <dir>, devc-sbx's hooks, which a sandbox may mount only read-only`;
  read-only passes. `CONFIG_DIR_READ_NAMES` is not the place: it refuses read-only mounts too.
- **The Feature.** `up` writes `<devcontainerDir>/devc-sbx-hooks/` holding
  `devcontainer-feature.json` (`id` `devc-sbx-hooks`, `version` devc-sbx's own from
  `version.ts`, `postCreateCommand` `bash /usr/local/share/devc-sbx/hooks/post-create.sh`,
  `installsAfter` the ids, without tags, of the Features `featuresFor` adds, so the agent CLIs
  are in place first), an `install.sh` that copies the runner there, and the runner,
  `post-create.sh`. devc-sbx ships as a `deno compile` binary with no file includes for this, so
  all three are text constants in the TypeScript source (as `dockerfileText` is), written with
  `writeInPlace` like the Dockerfile. The sandbox layer's `features` always gains
  `"./devc-sbx-hooks": {}` (the runner does nothing when no hook exists, so adding a hook file
  later needs no build).
- **Verify first: the CLI accepts the local Feature from here.** The generated config is
  `--config <devcontainerDir>/devcontainer.json` with `--workspace-folder` set to `mount/` (host
  mode) or `devcontainerDir` (volume mode). Before building on it, read how the pinned
  `@devcontainers/cli` (0.88.0, `devc-core/package.json`) resolves a `./…` Feature: relative to
  the config file's folder, and whether it demands that folder be named `.devcontainer` or sit
  inside the workspace folder. Record the finding under Implementation notes. If host mode's
  layout is refused, use the fallback instead and say so there: the runner `COPY`'d in the
  Dockerfile devc-sbx already writes, and its `postCreateCommand` declared in a
  `LABEL devcontainer.metadata='[{"postCreateCommand": …}]'` on that image. Image metadata's
  lifecycle commands, like a Feature's, run before the config's own and are not replaced by it.
- **Owned.** A user file whose `features` has a key ending in `devc-sbx-hooks` (after a `/` or as
  the whole key) is refused, a new refusal beside the existing ones:
  `features."<key>": devc-sbx-hooks is devc-sbx's own Feature; hooks go in ~/.config/devc-sbx/hooks/ or <home>/.devc/`.
- **The runner**, as the remote user, in the folder the CLI runs Feature lifecycle commands in
  (the workspace folder), for
  `/etc/devc-sbx/hooks/devc-post-create.sh` then `/etc/devc-sbx/devc/devc-post-create.sh`:
  absent (and not a dangling link) → skipped; present and not executable → the create fails,
  `devc-sbx: <path> is not executable; chmod +x it on your computer, or remove it`; otherwise
  `devc-sbx: running <path>` and run it, a non-zero exit failing the create. Both run when both
  exist.
- **Re-running.** Hooks run once per container creation. Editing a hook changes nothing until
  the next `build`; `status` does not track hook contents.
- **`applied.json`** also records `hooksDir: boolean` (the global folder mounted); a difference
  is a `needs build:` item, `hooks/ added` or `hooks/ removed`, as for `.devc/`.

### `init` and `status`

- `devc-sbx init --host|--volume` writes `.devc/devc.jsonc` (the existing starter, plus a comment
  showing `${localEnv:DEVC_SBX_DEVC}` and `$DEVC_SBX_DEVC`), never overwriting, and does not write
  `.devc-sbx/devc.jsonc`. An existing user devcontainer file in `.devc/` is kept, as today in
  `.devc-sbx/`. Its hints add `edit .devc/devc.jsonc`.
- `status` (and `up`'s summary) list the hooks that exist, on one line:
  `post-create: ~/.config/devc-sbx/hooks/devc-post-create.sh, <~home>/.devc/devc-post-create.sh`
  (only the existing ones; none: no line).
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
- **`HOME_DEVC_DIR` vs `HOME_CONFIG_DIR` vs `HOME_MOUNT_DIR`.** Three fixed names in a home. Do
  not fold `.devc` into `homeConfigDir`.
- **`/etc/devc-sbx/devc` vs `/etc/devc-sbx/*` files** (`policy.json` for the proxy, `ca.crt`):
  devc-sbx's own files in the same tree, owned and not user-mountable.
- **`DEVC_SBX_DEVC` vs `${localWorkspaceFolder}`.** The latter is `mount/` (writable); the
  former is the safe place for files the host runs.
- **Global `~/.config/devc-sbx/` subfolders** may already be mounted, even writable (a Claude
  home); a home's `.devc/` may be mounted only read-only. Different rules on purpose: the global
  dir's subfolders are not read by devc-sbx and not referenced by `initializeCommand` by
  convention, while `.devc/` exists to be.
- **devc-sbx's hooks vs devc's.** Same file name (`devc-post-create.sh`) and semantics as devc's
  project hook; a different runner (the `devc-sbx-hooks` local Feature, not `devc-config`) and
  different places (`/etc/devc-sbx/…`, never the workspace). devc-sbx never adds `devc-config`;
  a user file may still add it, which would run a hook from `mount/` as devc does.
- **`~/.config/devc-sbx/hooks/` vs a repo's `.git/hooks`** (frozen read-only by devc-sbx in
  `mount/`): unrelated; the former holds container lifecycle scripts only.
- **The `devc-sbx-hooks` local Feature vs published Features** (`features/`,
  `ghcr.io/devc-tools/…`): generated per sandbox from devc-sbx's own source and never published;
  the Feature standing rules (own version, publish allowlist) do not apply.

## .gitignore

Nothing new.

## Validation

### Automated (here)

- [ ] `deno task test` in `devc-sbx/cli` passes; `deno fmt --check` and `deno lint` clean
- [ ] Tests: a home with `.devc/devc.jsonc` layers it over the global file; with the file in
      `.devc-sbx/` instead, every config-reading command exits 2 with the migration message; with
      both, the migration message
- [ ] Tests: `.devc` as a link, as a file, holding a link, holding a hard-linked file: each
      refused with its message; an empty `.devc/` is fine and mounted
- [ ] Tests: a user mount of `<home>/.devc` and of `<home>/.devc/x.sh`: read-only passes,
      writable refused; a writable mount of `<home>` refused (both messages); another recorded
      home's `.devc/` treated the same
- [ ] Tests: the sandbox layer has the read-only mount at `/etc/devc-sbx/devc` and
      `DEVC_SBX_DEVC` in `containerEnv` only when `.devc/` exists; a user file setting
      `DEVC_SBX_DEVC` or mounting onto `/etc/devc-sbx/devc` is refused
- [ ] Tests: a mount source `${localEnv:DEVC_SBX_DEVC}/x` resolves in the guard
- [ ] Tests: the `initializeCommand` warning for `${localWorkspaceFolder}/x.sh`, `./x.sh`, and
      none for `${localEnv:DEVC_SBX_DEVC}/x.sh`
- [ ] Tests: `applied.json` without `devcDir` reads as false; adding `.devc/` gives
      `needs build: .devc/ added`
- [ ] Tests: `init --host` writes `.devc/devc.jsonc` and no `.devc-sbx/devc.jsonc`
- [ ] Tests: the migration message when `.devc/` already has a devcontainer file says to merge
      by hand, not `mv`
- [ ] Tests: no `initializeCommand` warning in volume mode
- [ ] Tests: the generated layer always has `"./devc-sbx-hooks": {}` and the Feature folder is
      written with its manifest and runner; a user file naming the Feature is refused
- [ ] Tests (the runner, against temp folders): neither hook, global only, home only, both
      (global first), one not executable (fails, naming it), one exiting non-zero (fails)
- [ ] Tests: the global hooks folder mounted read-only only when it exists; writable user mounts
      of it refused, read-only ones pass; a link in it refused

### On a host (added to devc-sbx-host-tests.md)

- [ ] A home with `.devc/devc.jsonc` setting `postCreateCommand: "$DEVC_SBX_DEVC/post-create.sh"`
      and `initializeCommand: "${localEnv:DEVC_SBX_DEVC}/init.sh"`: both run; in the sandbox
      `/etc/devc-sbx/devc` is read-only (`touch` fails) and shows an edit made on the host
      without a rebuild
- [ ] A global `hooks/devc-post-create.sh`, a home `.devc/devc-post-create.sh` and a
      `postCreateCommand` in the home's `devc.jsonc`: all three run at `build`, the two hooks
      first and in that order
- [ ] The local Feature builds with the devcontainer CLI from `~/.cache/devc-sbx/<name>/devcontainer`
      (relative local Feature path accepted)
- [ ] Moving an old home's `.devc-sbx/devc.jsonc` as the migration message says: `up` works
- [ ] Adding `.devc/` to a running home: `up` lists `needs build: .devc/ added`; `build` mounts it

## Implementation notes

(Filled in during implementation.)
