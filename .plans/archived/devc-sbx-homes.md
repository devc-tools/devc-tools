---
status: done
completed: 2026-12-09
---

# devc-sbx-homes — a sandbox that lives in a folder: its config beside its workspace

Today a sandbox's config is only `~/.config/devc-sbx/` (`config.jsonc`, `devc.jsonc`), and a
sandbox is a name: `up` (volume `default`) or `up PATH` (bind, named after the folder). This plan
adds a **sandbox home**: a folder holding a config dir and, optionally, the folder to mount.

```
/some-sbx               ← the home; the sandbox is named some-sbx
  .devc-sbx/          ← the home's config: config.jsonc and/or devc.jsonc, layered on the global ones
    config.jsonc
    devc.jsonc
  mount/                ← workspace.source (default "mount"): mounted at workspace.target
    aaa/
    aaa.worktrees/
    bbb/
```

`devc-sbx up` anywhere under `/some-sbx` starts that sandbox: bind on `/some-sbx/mount` when it
exists at creation, else a volume. Design: `.plans/design/devc-sbx.md`; config contract:
`.plans/design/devc-sbx-config.md` (updated with this plan's keys and the amended "host-only"
principle; its Gaps section lists this plan until done).

**Status: implemented** (2026-12-09). Nothing here ran against Docker; "Host checks" are the
user's, gathered in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md).

## Decided with the user (2026-12-09)

1. **The home's config builds on the global config.** Global `config.jsonc` is the base, the
   home's `config.jsonc` is merged over it (rules in Contracts). The two `devc.jsonc` files are
   layered with devc-core's `mergeConfigs` (global, then home). Either home file may be absent.
2. **The mounted folder is `workspace.source`**, a folder name relative to the home, default
   `"mount"`. Where it appears in the sandbox stays `workspace.target` (default `/workspaces`),
   which the home's config may set like any key.
3. **No source folder at creation means volume mode.** The mode is fixed when `up` creates the
   sandbox, as today; a `mount/` made later does not turn a volume sandbox into a bind one.
4. **The config belongs to the sandbox, not to the folder a command runs in.** The home is
   recorded in `sandbox.json` at creation; every command acting on that sandbox (from anywhere,
   by `--name` or the current folder) reads global + home config, and a sandbox without a home
   reads the global config only.
5. **`up` without PATH finds a home by walking up from the current folder.** Outside a home,
   bare `up` is still the volume sandbox `default` (the existing quirk that bare `up` ignores
   bind folders, unlike `status`, is left alone).
6. **A home owns its whole tree: `up PATH` is refused when PATH is a home or inside one**, the
   home root included (it would also mount `.devc-sbx/`). A second sandbox from a home is
   `up --name NAME` there. Allowing a nested plain bind sandbox was considered and declined
   (global-only config inside a configured project, and a lookup quirk); relaxing it later
   breaks nothing.
7. **`--name` in a home**: a NAME that exists is used as its record says (its own home, or
   none), whatever folder the command runs in; a new NAME creates a sandbox from this home.
8. **Config is never read from anywhere a sandbox can write.** The "host-only" principle becomes:
   configuration is read from `~/.config/devc-sbx/` and from recorded homes' `.devc-sbx/`, and
   no sandbox may mount (read-write or read-only) any home's `.devc-sbx/`, nor may a home be
   inside a folder a sandbox mounts writable.

## Running unattended

As in devc-sbx-cli: Go, git and `deno` here, no Docker, no `gh`. Everything under Validation must
pass here. Choices the plan leaves open are made and recorded under "Implementation notes"; stop
only for something that would weaken the threat model (decision 8).

## Checklist

- [x] Home discovery and trust checks (`home.ts`)
- [x] Config: `workspace.source` (home config only), home layering of `config.jsonc`
- [x] `devc.jsonc`: global + home layered; the home's file found by the same four names
- [x] Record: `home` in `sandbox.json`; `up` target resolution (Contracts, "`up`")
- [x] Every config reader goes through one per-sandbox resolver (`up`, `build`, `status`,
      `policy` with and without `--config`, `reload`-like convergence)
- [x] Refusals: PATH at or in a home; a workspace folder or mount reaching a known home's
      `.devc-sbx/`; a home inside a writable mount
- [x] Writable user bind sources recorded in `workspace.json` (for the trust check)
- [x] `resolveName` (other commands' current-folder lookup) knows homes
- [x] Output: `up`, `status`, `ls` show the home; `workspace.source` drift reported
- [x] Container label `devc-sbx.home`
- [x] Docs: `devc-sbx/README.md`, `.plans/design/devc-sbx.md`, `.plans/design/devc-sbx-config.md`
      (clear its Gaps entry), `.plans/devc-sbx-host-tests.md` (host checks below)
- [x] Tests
- [x] `.plans/PLAN.md` Completed entry

## Existing touchpoints

- `devc-sbx/cli/paths.ts` — `configDir`, `configPathForProfile`, `USER_DEVCONTAINER_NAMES`,
  `userDevcontainerCandidates`, `userDevcontainerPathForProfile` (the one place config paths are
  named; extend for a home), `CONFIG_DIR_READ_NAMES`, `statePaths`.
- `devc-sbx/cli/config.ts` — `validateConfig`, `parseConfig`, `loadConfig`,
  `loadConfigOrDefaults`, `SandboxConfig.workspace` (`target`, `maxRepos`), `mountTarget`.
- `devc-sbx/cli/names.ts` — `SandboxRecord` (`name`, `mode`, `folder?`), `parseRecord`,
  `read/writeSandboxRecord`, `listSandboxes`, `nameFromFolder`, `resolveName` (deepest bind
  folder holding the cwd, else `default`).
- `devc-sbx/cli/commands.ts` — `upTarget` (which sandbox `up [PATH] [--name]` means), `up`
  (loads config with `DEFAULT_PROFILE`, `userDevcontainer`, `planWithConfig`), `status` (loads
  config at ~2036), `policy` (`--config` and applied fallbacks at ~1849/~1881),
  `WorkspaceState` / `readWorkspaceState`, `containerLabels`, `ls`.
- `devc-sbx/cli/folder.ts` — `assertFolderAllowed` (refuses overlap with config/cache dirs),
  `planFolder` (the walk; where a `.devc-sbx/` inside a mounted folder is found), `isWithin`.
- `devc-sbx/cli/user_devcontainer.ts` — `checkSource` / `ownDirsOf` (sources reaching devc-sbx's
  own dirs), `guardMounts`, `GuardContext`, `loadUserDevcontainer`.
- `devc-sbx/cli/sandbox_config.ts` — `buildDevcontainerConfig` (user layer input becomes the
  merged global + home layer).
- `devc-core/merge.ts` — `mergeConfigs(layers)` (devc's devcontainer.json layering).
- Tests: `devc-sbx/cli/tests/` (`config_test.ts`, `commands_test.ts`, `folder_test.ts`,
  `names_test.ts` if present, `user_devcontainer_test.ts`, `e2e_test.ts`).

## Contracts

### The home

- `HOME_CONFIG_DIR = '.devc-sbx'` (one exported constant; the name may change, nothing else
  spells it).
- A **home** is a folder `H` (real path) holding `H/.devc-sbx` as a real directory (lstat: a
  link is refused, exit 2, `<H>/.devc-sbx is a link; a sandbox home's config dir must be a
  directory`).
- `findHome(cwd): Promise<string | null>` — walks up from `realPath(cwd)` to `/`; the first folder
  holding `.devc-sbx` (as above) is the home. Pure reading, no git.
- A home may not be `/` or `$HOME`, nor overlap `~/.config/devc-sbx` or `~/.cache/devc-sbx`
  (exit 2, the messages of `assertNotRootOrHome` / `assertFolderAllowed`, naming the home).
- Home files, in `H/.devc-sbx/`: `config.jsonc`; the user devcontainer file by the same four
  names in the same order (more than one: the existing "more than one" exit 2, naming the dir).
  Nothing else there is read.

### Trust (decision 8)

- `assertHomeTrusted(home, deps)`: exit 2 when `home` is inside (or equal to) a folder some
  sandbox mounts writable: every record's bind `folder`, and every sandbox's recorded writable
  user bind sources (below). Message:
  `refusing the sandbox home <home>: it is inside <folder>, which the sandbox <name> mounts; a sandbox could have written <home>/.devc-sbx`.
  Run on every command that would read a home's config (not only at creation).
- `workspace.json` gains `userBinds: string[]`: the real paths of the writable bind sources of
  the merged user devcontainer layer, written at each `up`. Absent in older files: treated as
  `[]`.
- **Known homes** are the `home` of every record, plus the home being started. The workspace
  folder (`assertFolderAllowed`) may not be, hold, or be inside a known home's `.devc-sbx`:
  `refusing to mount <folder>: it reaches <home>/.devc-sbx, a sandbox home's config, which a sandbox must never reach`.
- `checkSource` refuses any user mount (read-only too) whose source is, holds, or is inside a
  known home's `.devc-sbx`, as it does for `CONFIG_DIR_READ_NAMES`:
  `the source <p> reaches <home>/.devc-sbx, a sandbox home's config, which the sandbox must never reach`.
- A `.devc-sbx/` that is not a known home's is **not** refused when found inside a mounted
  folder: it can never become a home (`assertHomeTrusted`), and refusing it would let an agent
  block the next `up` by making an empty directory.
- A home's `workspace.source` folder is checked by `assertFolderAllowed` and walked like any bind
  folder.

### Config

- **`workspace.source`**: allowed only in a home's `config.jsonc`. In the global file:
  `config.jsonc: workspace.source: only a sandbox home's .devc-sbx/config.jsonc may set it`
  (exit 2). Value: a relative path of one or more segments, no `.`, `..`, empty segment, leading
  `/`, comma, quote or control character, not starting with `.devc-sbx`; default `"mount"`.
  Errors keyed `workspace.source`.
- **Layering** (`loadSandboxConfig(home | null, deps)` → `{ config, paths: string[] }`):
  1. Global: as today; a missing global file is the defaults when a home `config.jsonc` exists,
     and the existing `run "devc-sbx init"` error otherwise.
  2. Each file is checked on its own first (keys and value shapes), so an error names the file
     it is in (`<path>: <key path>: <why>`, as today).
  3. The raw objects are merged, home over global: objects merge key by key; arrays and scalars
     replace. Replaced whole, never merged: each `services.github.repos."<owner/repo>"` entry,
     and each `credential` block (a merge could yield two sources).
  4. The merged object is validated as a whole (cross-key rules, e.g. `services.claude` needing
     an agent).
- **`devc.jsonc`**: `mergeConfigs([global layer, home layer])`, each loaded and guarded as the
  user file is today; refusals name the file a setting came from.
- `devc-sbx policy --config` uses the current folder's home (`findHome`) and `--name`'s record
  when given; its header names the files layered.

### Record and labels

- `SandboxRecord` gains `home?: string` (real path). A record with `home` and `mode: 'bind'` has
  `folder = realPath(home/<workspace.source>)` as of creation. `parseRecord` accepts records
  without `home` (every existing sandbox).
- Containers carry `devc-sbx.home=<home>` when the sandbox has one.

### `up [PATH] [--name NAME]` (`upTarget`)

Let `H = findHome(cwd)`.

| PATH                             | `--name`    | Result                                                                                                                               |
| -------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| given, `findHome(PATH) !== null` | any         | exit 2 (below)                                                                                                                       |
| given                            | any         | as today (bind on PATH, global config)                                                                                               |
| none, `H === null`               | any         | as today                                                                                                                             |
| none, `H !== null`               | none        | name `nameFromFolder(H)`; existing record with `home === H`: it; no record: new from `H`; a record without that home: exit 2 (below) |
| none, `H !== null`               | NAME exists | that record, as it says (decision 7)                                                                                                 |
| none, `H !== null`               | NAME new    | new sandbox from `H` named NAME                                                                                                      |

A new sandbox from `H`: config from `H`; `<H>/<workspace.source>` a directory → `mode: 'bind'`,
`folder` its real path; absent → `mode: 'volume'`; present but not a directory → exit 2.
`assertHomeTrusted(H)` before anything is written.

Messages (exit 2):

- PATH at a home: `<path> is a sandbox home (.devc-sbx/); run "devc-sbx up" there, which mounts <H>/<source>`
  (or `… which uses a volume (no <H>/<source>)`).
- PATH inside a home: `<path> is inside the sandbox home <H>; run "devc-sbx up" there (or "devc-sbx up --name NAME" for another sandbox from that home)`.
- Name taken: `sandbox "<name>" is not this home's (<its folder, home, or "a volume sandbox">); use --name for a sandbox from <H>`.

On an existing home sandbox, a merged `workspace.source` that no longer names the recorded folder
is not applied: `up` and `status` print
`workspace.source: "<new>" is not applied; the sandbox mounts <folder> (fixed when created; devc-sbx rm then up)`
(volume sandbox: `… the sandbox uses a volume …`). A recorded home that is gone or no longer holds
`.devc-sbx/`: exit 2,
`sandbox "<name>" comes from the home <H>, which is gone; "devc-sbx rm <name>" removes the sandbox`.

### Other commands (`resolveName`)

Without NAME: candidates are bind records whose `folder` holds the cwd (as today) **and** records
whose `home` holds the cwd (compared by the home's path). Deepest path wins; ties exit 2 as today
(two sandboxes from one home → "name one"). No candidate → `default`.

### Output

- `up`/`status`: a `home: <H> (config: <files layered>)` line before `workspace:`; `ls` gains
  the home in its workspace column (`<H> (home)` for a home's volume sandbox).
- Exact wording of anything not given above is the implementer's, in the README's style.

## Concept boundaries

- A home's `.devc-sbx/` (`HOME_CONFIG_DIR`, inside a project folder) vs devc-sbx's own
  `~/.config/devc-sbx/` (`configDir`) and `~/.cache/devc-sbx/` (`cacheRoot`). Code compares
  paths, never the bare name `devc-sbx`.
- **home** (this plan: the folder holding `.devc-sbx/`) vs `deps.home` / `$HOME` (the user's
  home folder, used across the CLI) vs Claude home (`README § Claude home`). Name things
  `sandboxHome` / `homeDir` in code where `home` alone would be ambiguous; `deps.home` keeps its
  meaning.
- `workspace.source` (host folder name, relative to the home) vs `workspace.target` (path in the
  sandbox) vs the record's `folder` (the resolved real path) vs devcontainer.json's
  `workspaceMount`/`workspaceFolder` (owned, refused in user files).
- Home layering vs **profiles** (`configPathForProfile`, `DEFAULT_PROFILE`, the
  `devc-sbx.profile` label): homes do not add a profile; the profile seam stays as it is.
- `.devc-sbx/devc.jsonc` (home user devcontainer layer) vs a project's `.devcontainer/` (never
  read by devc-sbx).

## Validation

- `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`.
- Tests at least: discovery (nested folders, link refused, `/`/`$HOME`), every `upTarget` row,
  merge rules (repo entry and `credential` replaced whole, arrays replace, objects merge, errors
  name the right file, `workspace.source` refused globally), trust refusals (home inside a bind
  folder, inside a recorded user bind, a workspace folder or mount reaching a known home's
  `.devc-sbx`, an unrecorded `.devc-sbx` inside a bind folder not refused), `resolveName`
  with homes, record round-trip with and without `home`.

## Host checks (the user)

- `/tmp/h/.devc-sbx/config.jsonc` with one repo added, `/tmp/h/mount/aaa` a repo:
  `cd /tmp/h/mount/aaa && devc-sbx up` → sandbox `h`, bind on `/tmp/h/mount`, `/workspaces/aaa`;
  `devc-sbx policy` shows the merged repos; `status` from `/tmp/h` shows the `home:` line.
- `devc-sbx up .` in `/tmp/h` and in `/tmp/h/mount/aaa`: both exit 2 with the messages above.
- A home with no `mount/`: `up` there makes a volume sandbox named after it.
- `up --name h2` in `/tmp/h`: a second sandbox, same config; bare `status` there asks for a name.
- In a sandbox on `~/code-sbx`, `mkdir -p /workspaces/x/.devc-sbx`; on the host,
  `cd ~/code-sbx/x && devc-sbx up` → refused (inside a folder the sandbox mounts);
  `devc-sbx up ~/code-sbx` still works (an unrecorded `.devc-sbx` is ignored).
- With the home `/tmp/h` recorded: `devc-sbx up /tmp` → refused (reaches `/tmp/h/.devc-sbx`).

## Implementation notes

Implemented 2026-12-09 (new `devc-sbx/cli/home.ts`, `tests/home_test.ts`; 257 tests pass).
Choices the plan left open:

- **Error labels.** The validator's `config.jsonc:` prefix is restated with the file's path
  (`relabel` in `config.ts`) rather than threading a label through every validator. The home
  file alone is validated too, but its error is reported only when the merge also fails, so a
  home file relying on a global key (e.g. `services.claude` with the global `agents`) is fine.
- **`devc.jsonc`.** With two files, each is guarded on its own first (a refusal names its file),
  then the merged layer (what the sandbox gets; devc's `mergeConfigs`, so a home mount on the
  same target replaces the global one). Messages about the merged layer name `a + b`.
  `applied.json`'s `devc` for two files is one entry: path `a + b`, a hash over both
  (`devcFiles`); one file is recorded as before, so existing sandboxes see no change.
- **Output.** `up` (start and converge) prints the `home:` line and a `workspace.source` drift
  note under the heading; `status` prints them after the containers. `ls` shows
  `<folder> (home <H>)` or `<volume> (home <H>)`.
- **Trust checks run on every config read of a home** (`sandboxConfig` in `commands.ts`): `up`,
  `status`, `policy` (with and without `--config`). `policy --config --name N` uses N's home;
  without `--name`, the home holding the current folder.
- **`workspace.json` `userBinds`** is written at start only; adding a `devc.jsonc` bind takes a
  build anyway, so a running sandbox's list is current.
- **Hints** for a home sandbox keep the existing `--name` forms (`devc-sbx up --name proj`),
  which work from anywhere.

## Outcome

sandbox homes. A folder holding
`.devc-sbx/` is a home: bare `devc-sbx up` anywhere under it starts the sandbox named after it,
mounting its `mount/` (`workspace.source`, home config only) at `workspace.target`, or a volume
when that is absent at creation. The home's `config.jsonc` is merged over the global one
(objects key by key, lists and values replace, a GitHub repo entry and a `credential` replaced
whole; errors name their file), its `devc.jsonc` layered with devc's merge. The home is in
`sandbox.json` (and label `devc-sbx.home`), so every command on that sandbox reads the same
config; `status`/`exec` find it from anywhere in the home. `up PATH` at or in a home is exit 2.
Trust: a home inside a folder any sandbox mounts writable (bind folders, `devc.jsonc` binds now
recorded in `workspace.json`) is refused, and no mount may reach a recorded home's `.devc-sbx/`.
New `devc-sbx/cli/home.ts`. README § Sandbox homes; config contract and design updated.
Verified: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` (257 passed,
5 ignored) in `devc-sbx/cli`. Not run: the host checks, in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md).
