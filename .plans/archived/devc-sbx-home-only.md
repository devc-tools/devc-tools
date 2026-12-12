---
status: done
completed: 2026-12-10
---

# devc-sbx-home-only — every sandbox is a sandbox home, made by `init`

Today a sandbox is one of three things: the volume sandbox `default` (`up`), a bind sandbox on a
folder (`up PATH`), or a sandbox from a home (a folder holding `.devc-sbx/`, made by hand), whose
mode is whether `<home>/<workspace.source>` existed at its first `up`. Nothing creates a home.

After this plan there is one kind: **a sandbox home, made by `devc-sbx init`**, which writes the
mode into the home's config. The home's `mount/` folder is always mounted; the mode only says
where it appears in the container.

```
~/sbx/acme                 ← the home; its sandbox is named acme
  .devc-sbx/               ← never mounted
    config.jsonc           ← merged over ~/.config/devc-sbx/config.jsonc; sets workspace.mode
    devc.jsonc             ← layered over ~/.config/devc-sbx/devc.jsonc
  mount/                   ← always mounted, writable
    aaa/  aaa.worktrees/  bbb/
```

| `workspace.mode` | `<home>/mount/` appears at | `workspace.target` (`/workspaces`) is |
| ---------------- | -------------------------- | ------------------------------------- |
| `"host"`         | `workspace.target`         | `mount/` itself                       |
| `"volume"`       | `/host` (fixed)            | a Docker volume                       |

Design: `.plans/design/devc-sbx.md`; config contract: `.plans/design/devc-sbx-config.md` (both
updated by this plan). Predecessor: [devc-sbx-homes](devc-sbx-homes.md), whose rules
stay unless replaced here.

**Status: done** (decided with the user 2026-12-09; built 2026-12-10).

## Decided with the user (2026-12-09)

1. **Only home sandboxes.** `default`, `up PATH` and sandboxes without a home are removed, with
   no compatibility: there are no other users. A sandbox is defined by cloning specific repos into
   a home's `mount/` and setting its rules; mounting an existing folder elsewhere is not supported.
2. **`init` makes a home; the mode is chosen there, explicitly.** `init (--host | --volume)`; no
   default. `init --global` writes the global starter files (today's bare `init`).
3. **The mode lives in the home's config** (`workspace.mode`), never on `up`. `up` takes no mode
   flag and no PATH argument; `--path P` says which home.
4. **`mount/` is always mounted, writable**, in both modes. The mode only decides whether it is
   the workspace (`host`) or a copy-out folder at `/host` beside a volume workspace (`volume`).
5. **`workspace.source` is removed.** The folder is always `mount/`.
6. **A home is complete only with `.devc-sbx/config.jsonc` setting `workspace.mode`.** Anything
   less is exit 2 telling the user how to finish it. Trust checks run first.
7. **The mode is fixed at creation.** A later edit of `workspace.mode` is reported by `up` and
   `status`, not applied (`devc-sbx rm`, then `up`).
8. **Two sandboxes from one home** (`up --name NAME`) are allowed and share `mount/`.

## Running unattended

As in devc-sbx-homes: Go, git and `deno` here, no Docker, no `gh`. Everything under Validation must
pass here. Choices the plan leaves open are made and recorded under "Implementation notes"; stop
only for something that would weaken the trust rules (devc-sbx-homes decision 8, kept).

## Checklist

- [x] CLI surface: `init --global`, `init (--host|--volume) [--path P]`, `up`/`build` with
      `--path` and `--name` only; positional PATH removed (Contracts, "CLI")
- [x] `init` for a home (Contracts, "`init`")
- [x] Config: `workspace.mode` (home only, required there); `workspace.source` removed; `/host`
      reserved
- [x] Record: `mode: 'host' | 'volume'`, `home` and `folder` required; older records refused
- [x] `up` target resolution (Contracts, "`up`"); `default`, `up PATH` and `refusePathInHome`
      removed
- [x] Volume mode mounts `mount/` at `/host`, planned and frozen like a host-mode folder
- [x] Sandbox lookup for `down`/`rm`/`status`/`exec`/`policy`: homes only, no `default`
- [x] Trust: every record's `folder` is a writable mount (both modes)
- [x] Output: `up`, `status`, `ls`; mode drift reported; agent note in volume mode names `/host`
- [x] Docs: `devc-sbx/README.md`, `.plans/design/devc-sbx.md`,
      `.plans/design/devc-sbx-config.md`, `.plans/devc-sbx-host-tests.md`
- [x] Tests
- [x] `.plans/PLAN.md` Completed entry; plan archived

## Existing touchpoints

- `devc-sbx/cli/main.ts` — `USAGE`, `USAGE_LINE`, `COMMAND_HELP`, `FLAGS`, `TAKES_PATH`,
  `parseArgs` (`Parsed.path`), dispatch in `run`.
- `devc-sbx/cli/commands.ts` — `init` (global starter; becomes `init --global`), `upTarget`,
  `homeUpTarget`, `refusePathInHome`, `recordWhere`, `assertRecordUsable`, `sandboxConfig`,
  `homeLine`, `sourceDrift` (becomes mode drift), `up`/`build`/`start`/`converge`,
  `sandboxName`/`cwdName`/`knownSandbox`, `status`, `ls`, `policyCmd`, `rm`, `resolveFolder`.
- `devc-sbx/cli/home.ts` — `findSandboxHome`, `assertHomeAllowed`, `writableMounts` (today bind
  records only), `assertHomeTrusted`, `knownHomeConfigDirs`, `assertFolderClearOfHomes`.
- `devc-sbx/cli/names.ts` — `SandboxMode` (`'bind' | 'volume'`), `SandboxRecord`, `parseRecord`,
  `DEFAULT_NAME`, `nameFromFolder`, `resolveName`, `listSandboxes`.
- `devc-sbx/cli/config.ts` — `SandboxConfig.workspace` (`target`, `maxRepos`, `source`),
  `sourcePath`, the `homeConfig` option of validation, `RESERVED_TARGET_ROOTS`, the workspace
  target check, `loadSandboxConfig`, `STARTER_CONFIG`, `initConfig`, `writeNewFile`, the
  `run "devc-sbx init"` errors.
- `devc-sbx/cli/paths.ts` — `HOME_CONFIG_DIR`, `homeConfigDir`, `homeConfigPath`,
  `homeDevcontainerPath`, `statePaths`.
- `devc-sbx/cli/sandbox_config.ts` — `volumeWorkspace`, the bind workspace, `agentNoteText`
  (takes the record's mode), the volume-target `mkdir`/`chmod` in the post-create command.
- `devc-sbx/cli/folder.ts` — `planFolder` (repos, freezes, worktrees at a target),
  `assertFolderAllowed`.
- `devc-sbx/cli/user_devcontainer.ts` / `user_mounts.ts` — user mount targets checked against
  devc-sbx's own targets (add `/host` there).
- `devc-sbx/cli/resources.ts` — labels (`devc-sbx.mode`, `devc-sbx.folder`, `devc-sbx.home`).
- Tests: `devc-sbx/cli/tests/` (`main_test.ts`, `commands_test.ts`, `home_test.ts`,
  `names_test.ts`, `config_test.ts`, `sandbox_config_test.ts`, `folder_test.ts`,
  `user_devcontainer_test.ts`, `e2e_test.ts`).

## Contracts

### CLI

```
devc-sbx init --global                         write the global starter files
devc-sbx init (--host | --volume) [--path P]   make the current folder (or P) a sandbox home
devc-sbx up    [--path P] [--name NAME]        start the home's sandbox
devc-sbx build [--path P] [--name NAME]        rebuild it
devc-sbx down   [NAME]   rm [NAME] [--yes]   status [NAME]   exec [NAME] [-- cmd…]   (unchanged)
devc-sbx policy [SERVICE] [--name NAME] [--config] [--json]                       (unchanged)
devc-sbx ls     version                                                           (unchanged)
```

- `--path` takes a value (`--path P` or `--path=P`), like `--name`. P is resolved against the
  current folder; `~` is the shell's business.
- `init`: exactly one of `--global`, `--host`, `--volume`. None:
  `init needs --host or --volume (a sandbox home here), or --global (the global config)` (exit 2,
  with the usage line). Two of them, or `--global` with `--path`: `… cannot be used together`
  (exit 2).
- `up`/`build` with a positional argument: exit 2,
  `up takes no PATH; run it in a sandbox home, or use --path` (same for `build`).
- `up`/`build` with `--host`, `--volume` or `--mount`: the generic unknown-option error is enough.
- The `no config at … run "devc-sbx init"` errors become `run "devc-sbx init --global"`.

### `init`

`init --global` is today's `init`, unchanged except the hints.

`init (--host | --volume) [--path P]`, with `H` = P (default: the current folder):

1. If `H` does not exist, it is created (`mkdir -p`). Then `H = realPath(H)`.
2. Refusals, all before anything is written (exit 2):
   - `assertHomeAllowed(H)` (not `/`, not `$HOME`, not overlapping devc-sbx's config or cache).
   - `assertHomeTrusted(H)` (not inside a folder a sandbox mounts writable).
   - **Inside another home:** `findSandboxHome(parent of H)` is non-null →
     `<H> is inside the sandbox home <outer>; a home cannot be inside another`.
   - **Holding a recorded home:** some record's `home` is strictly inside `H` →
     `<H> holds the sandbox home <inner>; a home cannot hold another`.
   - `H/.devc-sbx` or `H/mount` exists and is not a directory (or is a link): name it.
3. Writes, never overwriting (`writeNewFile`):
   - `H/.devc-sbx/config.jsonc`: the **home starter** (below) with the chosen mode.
   - `H/.devc-sbx/devc.jsonc`: the existing devc.jsonc starter (adds nothing), unless any of the
     four user devcontainer names already exists in `H/.devc-sbx/`.
   - `H/mount/` (directory).
4. Output, one line per item: `Wrote <path>`, `Made  <path>/` (mount), `Kept  <path> (exists)`.
   Then:
   `home: <~H> · sandbox <name> · workspace: mount/ at <target>` (host) or
   `home: <~H> · sandbox <name> · workspace: a volume at <target>; mount/ at /host` (volume),
   followed by hints: `clone repos into mount/`, `edit .devc-sbx/config.jsonc`, `devc-sbx up`
   (with `--path <H>` when H is not the current folder).
5. An existing `config.jsonc` is not edited. If its `workspace.mode` is missing or differs from
   the flag, print `config.jsonc sets workspace.mode "<m>"; --<flag> was not applied` or
   `config.jsonc does not set workspace.mode; add "workspace": { "mode": "<flag>" }`.
6. Nothing written or made: exit 2, `<H> is already a sandbox home; edit <H>/.devc-sbx/ instead`.
7. If a sandbox named `nameFromFolder(H)` exists from another home, add a warning line:
   `a sandbox named <name> already exists (from <its home>); start this one with up --name NAME`.

**Home starter `config.jsonc`:** valid as written; its only setting is
`"workspace": { "mode": "<host|volume>" }`. Everything else is commented and explains: it is
merged over the global config (objects key by key, lists and values replace, a GitHub repo entry
and a `credential` replaced whole); `workspace.mode` is fixed when the sandbox is created; what
each mode means (the table above); one commented example of a home-only setting (a GitHub repo
under `services.github.repos`). It must not repeat the global defaults as live settings.

### Config

- **`workspace.mode`**: `"host" | "volume"`. Only in a home's `config.jsonc`; in the global file:
  `config.jsonc: workspace.mode: only a sandbox home's .devc-sbx/config.jsonc may set it`
  (exit 2), as `workspace.source` is refused today. Any other value: exit 2 keyed
  `workspace.mode`. `SandboxConfig.workspace` becomes `{ target, maxRepos, mode }`; `mode` is
  required in the merged config of any sandbox (every sandbox has a home).
- **`workspace.source` is removed**: the key is unknown everywhere (existing unknown-key error).
  `sourcePath` goes.
- **`/host` is reserved**: `HOST_TARGET = '/host'` (one exported constant). `workspace.target` may
  not be, hold or be inside it; a user mount target (devc.jsonc) may not be it or inside it
  (refused as for devc-sbx's other own targets).
- **Complete home** (checked when a home's config is read, after `assertHomeTrusted`): exit 2 when
  - `H/.devc-sbx/config.jsonc` is missing:
    `<H>/.devc-sbx/ is not a complete sandbox home (no config.jsonc); run "devc-sbx init --host" or "--volume" there`;
  - it does not set `workspace.mode`:
    `<H>/.devc-sbx/config.jsonc does not set workspace.mode; add "workspace": { "mode": "host" } or "volume"`.
- Layering (global + home), the global file being optional when the home has one, and the
  devc.jsonc merge are unchanged from devc-sbx-homes.

### Record and labels

```ts
type SandboxMode = 'host' | 'volume';
interface SandboxRecord {
  name: string;
  mode: SandboxMode;
  home: string; // the home's real path
  folder: string; // realPath(<home>/mount) at creation, both modes
}
```

- `parseRecord` requires all four. A record without them (made before this plan): exit 2,
  `sandbox "<name>" was made by an older devc-sbx; "devc-sbx rm <name>" removes it`, from every
  command except `rm` and `ls`. `rm` removes such a sandbox (by labels and its state dir, as for a
  damaged record today); `ls` lists it with mode `?` and workspace `(older devc-sbx; rm it)`.
- Labels: `devc-sbx.mode` is `host`/`volume`; `devc-sbx.folder` and `devc-sbx.home` always set.

### `up [--path P] [--name NAME]` (`upTarget`)

Let `H = findSandboxHome(P ?? cwd)`.

| `H`  | `--name`    | Result                                                                                                                                                                   |
| ---- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| null | any         | exit 2: `<P or cwd> is not in a sandbox home; run "devc-sbx init --host" or "--volume" there to make one` (with `--name` of an existing sandbox: that sandbox, as below) |
| H    | none        | name `nameFromFolder(H)`; existing record with `home === H`: it; none: new from `H`; a record from another home: the existing "not this home's" exit 2                   |
| H    | NAME exists | that record, whatever its home (devc-sbx-homes decision 7)                                                                                                               |
| H    | NAME new    | new sandbox from `H` named NAME                                                                                                                                          |

`--name` of an existing sandbox outside any home is allowed (start it by name from anywhere).
`--name` of a new sandbox outside a home is the "not in a sandbox home" exit 2.

A new sandbox from `H`: `assertHomeTrusted(H)`, the complete-home check, then the merged config's
`workspace.mode` is the record's `mode`; `H/mount` must be a directory, else exit 2
`<H>/mount/ is missing; create it (it is mounted at <target> or /host)`; `folder` is its real path.
An existing sandbox whose `folder` is gone: today's `assertRecordUsable` exit 2.

**Mode drift**: on an existing sandbox, when the merged `workspace.mode` differs from the record,
`up` and `status` print
`workspace.mode: "<new>" is not applied; the sandbox is <host|volume> (fixed when created; devc-sbx rm then up)`
and carry on with the recorded mode. Replaces the `workspace.source` drift line.

### The workspace mounts

- **host**: as today's bind mode with the home: `folder` at `workspace.target`, planned with
  `planFolder` (repos, freezes, worktrees beside their repo).
- **volume**: as today's volume mode at `workspace.target`, **plus** `folder` mounted writable at
  `HOST_TARGET`, planned with `planFolder` at `HOST_TARGET` (an empty `mount/` plans to just the
  bind). Its freezes, hooks dirs and relative-worktree handling are the same as a host-mode
  folder's; `maxRepos` applies to it.
- Every user mount guard that today considers "the workspace folder" considers `folder` in both
  modes (e.g. `assertFolderClearOfHomes`, the folder refusals of `assertFolderAllowed`).
- **Agent note** (`agentNoteText`): host mode unchanged. Volume mode keeps its current text and
  adds: `/host is a folder on the user's machine for handing files to them; work in <target>, not
  in /host.`

### Lookup for the other commands (`resolveName`)

`arg` as given; else the sandbox whose `home` holds the current folder (deepest home wins; two
sandboxes from that home: the existing "name one" exit 2); else exit 2,
`the current folder is not in a sandbox home; name a sandbox (devc-sbx ls lists them)`.
`DEFAULT_NAME` and the bind-folder branch go. `policy --config` follows the same lookup.

### Trust

- `writableMounts`: every record's `folder` (both modes), plus `workspace.json`'s `userBinds`, as
  today.
- Everything else in devc-sbx-homes' Trust section stands (recorded homes' `.devc-sbx/` never
  mounted; an unrecorded `.devc-sbx/` inside a mounted folder ignored, not refused).

### Output

- `up` and `status`: the home line becomes
  `home: <~H> (<host|volume>; config: config.jsonc + .devc-sbx/config.jsonc)`; in volume mode the
  workspace block adds `/host ← <~H>/mount` with its repos-frozen summary.
- `ls` columns: name, mode (`host`/`volume`), state, home.

## Concept boundaries

- **`HOME_CONFIG_DIR` / "home"** (the sandbox home folder) vs **`deps.home`** (the user's `$HOME`)
  vs **`/home/vscode`** in the container. Code already uses `sandboxHome` for the first; keep it.
- **`workspace.mode` (config)** vs **`SandboxRecord.mode`** (fixed at creation): the record wins;
  the config is compared only to report drift.
- **`HOST_TARGET` (`/host`)** vs **"host checks"** (`.plans/devc-sbx-host-tests.md`) vs **"host
  mode"**: unrelated uses of "host". Do not name anything `hostTarget` that means the workspace.
- **`mount/` (the home's folder)** vs **`--mount`** (a flag this plan does not add) vs Docker
  `--mount` / `mounts` in devc.jsonc.
- **`init --global`** writes `~/.config/devc-sbx/`; **`init --host|--volume`** writes
  `<H>/.devc-sbx/`. The global starter (`STARTER_CONFIG`) and the home starter are different
  texts; do not derive one from the other.
- The old **bind mode** name goes from user-facing text (README, help, `ls`, labels); "bind" stays
  only for Docker bind mounts.

## Validation

In `devc-sbx/cli`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`.

Tests (at least):

- `parseArgs`: `init` flag combinations; `--path` with and without `=`; `up PATH` refused with the
  message; `--name` still works.
- `init`: writes the three items; never overwrites; `Kept` lines; exit 2 when nothing new;
  refusals (`/`, `$HOME`, inside a writable mount, inside another home, holding a recorded home,
  `.devc-sbx` a file); existing `config.jsonc` with another or no mode reported; creates a missing
  `--path` folder; the name-collision warning; the home starter validates as a home config and
  sets only `workspace.mode`.
- Config: `workspace.mode` refused in the global file; bad value; `workspace.source` unknown;
  `workspace.target` at or under `/host` refused; incomplete home messages (no `config.jsonc`, no
  mode).
- `upTarget`: each row of the `up` table; `mount/` missing; mode drift line; an older record's
  message.
- Volume mode: `/host` bind present, its repos planned and frozen at `/host`; host mode has no
  `/host` mount; agent note text per mode.
- `resolveName`: home lookup, nested homes, no home → exit 2, two sandboxes from one home.
- `writableMounts` includes a volume-mode record's `folder`.

## Host checks (add to `.plans/devc-sbx-host-tests.md`)

- `devc-sbx init --volume --path ~/sbx/t1 && cd ~/sbx/t1 && devc-sbx up`: `/workspaces` is a
  volume, `/host` is `~/sbx/t1/mount`; a file written to `/host/x` appears on the Mac.
- `git clone` a repo into `~/sbx/t2/mount/` after `init --host --path ~/sbx/t2`; `up`: repo at
  `/workspaces/<repo>`, its git config read-only in the sandbox.
- Same repo cloned into a volume home's `mount/`: frozen at `/host/<repo>`.
- Edit `workspace.mode` after `up`: `status` shows the drift line; `rm` then `up` applies it.
- `devc-sbx up` in `~/Downloads`: exit 2 pointing at `init`.

## Implementation notes

- **Names.** The `/host` path is `HOST_FOLDER_TARGET` in `config.ts`, not `HOST_TARGET`: that name
  already meant the `workspace.target` value `"host"` ("at its own path"). The two never mix: a
  volume sandbox refuses the `"host"` target, and `mountTarget` refuses a path at, under or
  holding `/host`. `bindWorkspace` is now `hostWorkspace`; "bind" is left only for Docker bind
  mounts. `HOME_MOUNT_DIR` / `homeMountDir` are in `paths.ts`.
- **Volume mode plans `mount/` like host mode** (`planFolder` at target `/host`), so its repos are
  frozen, its hooks dirs mounted, and the relative-worktree question and warning cover them (with
  `/host` a target, absolute worktree links there are refused as in host mode).
  `volumeWorkspace` takes the plan and adds its mounts beside the volume.
- **The agent note.** Volume mode adds a line saying `/host` is a folder on the user's machine for
  handing files over, and to work in the target; the frozen-repos line now names "the repos that
  were in /host" (host mode keeps "here").
- **Hints.** `up`/`build` hints are bare (`devc-sbx up`) only when the cwd's home would start that
  same sandbox (`cwdUpName`); the other commands still go by `resolveName`. The `status` hint after
  `up` is printed in host mode only, keeping volume output short. `status` prints `repos: none`
  for an empty `mount/`, and in volume mode a `/host: <folder>` line.
- **`status` without a record** (a sandbox with containers but no `sandbox.json`) prints the
  damaged-state message and loads no config. `policy --config` outside every home shows the global
  file alone (no mode needed).
- **Older records** (mode `bind`, or volume without `home`/`folder`) raise `OlderRecordError`
  (exit 2, "`devc-sbx rm NAME` removes it"); `ls` lists them with `?` and `rm` removes them, the
  only two commands that accept them. `listSandboxEntries` returns both kinds; `listSandboxes`
  filters it.
- **`init` refusals run before anything is written,** on the given path when it does not exist yet
  (then on its real path once made): not `/` or `$HOME`, not inside a folder a sandbox mounts
  writable, not inside another home (its `mount/` included) or around a recorded one, and
  `.devc-sbx` / `mount` must be folders if present. A kept `config.jsonc` with another or no
  mode is reported on its own line, not changed. A name already used by another home's sandbox
  is warned with `up --name NAME`.
- **Tests.** `fakeDeps`' cwd is `<t>/default`, a volume home in `commands_test`'s `setup()`, so
  the older tests read as before. `home_test.ts` was rewritten for this model (init, layering,
  refusals, both modes, drift); `main_test.ts` covers the init flag combinations and `up PATH`.
  260 pass, 5 ignored (the Docker e2e tests, updated to make homes but not run here).
- Nothing was run against Docker; the host checks are in `.plans/devc-sbx-host-tests.md`.

## Outcome

every sandbox is a sandbox
home made by `devc-sbx init (--host | --volume) [--path P]` (`init --global` writes the global
starters), which writes `workspace.mode` (home config only, required there) into
`.devc-sbx/config.jsonc`, plus `devc.jsonc` and `mount/`, never overwriting; refused in `/`,
`$HOME`, inside a mounted folder, inside or around another home. `mount/` is always mounted and
frozen: at `workspace.target` (host) or at `/host` beside a volume workspace (volume; the agent
note names it). `up`/`build` take `--path`/`--name` only; `default`, `up PATH`, homeless records
and `workspace.source` are removed; an incomplete home or no home is exit 2 pointing at `init`;
a later mode edit is reported, not applied; older records are refused except by `ls`/`rm`.
Every record's `mount/` counts as writable for the trust checks. README, design and config
contract rewritten for homes only; host checks added (nothing run against Docker).
