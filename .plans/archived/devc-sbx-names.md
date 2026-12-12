---
status: done
completed: 2026-12-07
---

# devc-sbx-names — a sandbox is a name: `up [PATH] [--name NAME]`, volume by default, `ls`

Today a sandbox is a folder: `up [folder]` (cwd by default) names it by the first 12 hex of
sha256 of the folder's real path (`sandboxId`), and `workspace.mode` in `config.jsonc` decides
whether that folder is mounted (`bind`, the default) or only names a Docker volume (`volume`).
The agreed target CLI ([design/devc-sbx-cli-surface.md](../design/devc-sbx-cli-surface.md),
decided with the user 2026-12-07) turns this around:

- A sandbox is identified by its **name**. Its containers, network and volumes are
  `devc-sbx-<name>-…`, its state is `~/.cache/devc-sbx/<name>/`, its Herdr machine is
  `devc-sbx-<name>`.
- `up` without PATH is a **volume** sandbox (the default) named `default`; `up PATH` is a
  **bind** sandbox on that folder, named after it. `--name NAME` overrides. The mode and the bind
  folder are fixed when the sandbox is created.
- The other commands take `[NAME]`: without one, the bind sandbox whose folder holds the current
  folder, else `default`.
- `devc-sbx ls` lists every sandbox.
- `workspace.mode` leaves `config.jsonc`; `workspace.maxRepos` (default 500) replaces the
  `--max-repos` flag.

This plan goes first. [devc-sbx-cli-output](devc-sbx-cli-output.md) follows it: help, the output
conventions and every other command's output, `up` converging a running sandbox (and `reload`
going), the `herdr` key. Here, the existing commands keep today's message texts with the folder
replaced by the sandbox's name where they named the folder; only the messages listed under
Contracts are new or reworded. Design: [design/devc-sbx.md](../design/devc-sbx.md).

**Greenfield** (decided with the user): no backward compatibility and no migration. Old
folder-hash sandboxes (`devc-sbx-<12hex>-…`, `~/.cache/devc-sbx/<12hex>/`) are removed by the
user by hand; no code looks for them. `workspace.mode` and `--max-repos` simply go (an unknown
key / unknown option like any other; no special refusal message).

## Running unattended

As in devc-sbx-cli: Go, git and `deno` here, no Docker, no `gh`. Everything under Validation must
pass here; "Host checks" are run later by the user. Choices the plan leaves open are made and
recorded under "Implementation notes"; stop only for something that would weaken the threat model.

Another agent may be changing `devc-sbx/` or `.plans/design/devc-sbx-config.md` at the same time
(a services config redesign). Re-read the touchpoints before editing, edit only the `workspace`
parts of the config contract, and keep commits to this plan's files.

## Checklist

- [x] `names.ts`: name rules, the name from a folder, the sandbox record, the list of sandboxes,
      `[NAME]` resolution from the current folder
- [x] `main.ts`: `up`/`build` take `[PATH] [--name NAME]`; `down`/`rm`/`status`/`reload`/`exec`
      take `[NAME]`; new `ls`; `--max-repos` gone; the usage text updated for these
- [x] `up`/`build`: mode from PATH (none = volume), the name, the record written at creation;
      refusals for a mode or folder mismatch; `up` without PATH restarts a sandbox as created
- [x] Volume sandboxes need no folder: the devcontainer CLI's local folder is the state's
      `devcontainer/` dir
- [x] Resources, labels, state paths and the Herdr machine name keyed by the name; sandbox
      hostname is the name; `sandboxId` removed
- [x] `down`, `rm`, `status`, `reload`, `exec` on a NAME; unknown name is exit 2
- [x] `ls`
- [x] `config.ts`: `workspace.mode` removed, `workspace.maxRepos` added; `"host"` target refused at
      `up` for a volume sandbox; starter config updated
- [x] `planFolder`'s repo limit message names `workspace.maxRepos`
- [x] Docs: `devc-sbx/README.md` (quick start, commands, the workspace section, Herdr names,
      "What is where")
- [x] `.plans/design/devc-sbx.md`: Decisions ("A sandbox is a folder" → a name; the two
      workspace modes chosen by PATH; named profiles' "one sandbox per folder"), Shape
      (`devc-sbx-<name>-int`), the user config example (no `mode`), Sub-plans row
- [x] `.plans/design/devc-sbx-config.md`: `workspace.mode` removed, `workspace.maxRepos` added,
      `"host"` for bind sandboxes only; the example without `mode` (re-read first: another agent
      may be editing this file)
- [x] Tests (unit and the gated e2e's invocations)

## Existing touchpoints

- `devc-sbx/cli/main.ts` — `USAGE`, `FLAGS`, `parseArgs` (`Parsed.folder`, `--max-repos`), `run`
  (dispatch; passes `p.folder` to every command).
- `devc-sbx/cli/commands.ts`:
  - `Deps` and `defaultDeps` (gain `cwd`).
  - `resolveFolder(arg)` (real path, must be a directory) stays for PATH.
  - `up(deps, folderArg, opts)` / `build`: `sandboxId(folder)`, `config.workspace.mode`,
    `planWithConfig(…, opts.maxRepos)`, `volumeWorkspace(folder, …)`, `containerLabels(id, role,
    folder, profile)`, the `read-configuration` and `buildUpArgs` calls with
    `--workspace-folder folder` / `localFolder: folder` and `--id-label devc-sbx.id=<id>`,
    `WorkspaceState` written to `workspace.json` (`mode`, `target`, `volume`).
  - `down`, `status`, `reload`, `rm`, `exec`, `execCaptured`, `sandboxConnection`,
    `unpushedWork` all take a folder and derive the id.
  - `herdrMachineName(folder)`, `herdrLines(self, folder)`, `herdrStatus(runner, self, folder)`.
  - `status`: `readWorkspaceState`, the "workspace mode: the sandbox is …, the config says …"
    line (goes: the mode is no longer in the config).
- `devc-sbx/cli/resources.ts` — `LABEL_ID` (`devc-sbx.id`), `LABEL_ROLE`, `LABEL_FOLDER`,
  `LABEL_PROFILE`, `sandboxId`, `resourceNames(id)`, `workspaceVolumeName(id)`,
  `herdrVolumeName(id)`, `containerLabels`.
- `devc-sbx/cli/paths.ts` — `cacheRoot`, `statePaths(home, id)` (`workspace.json` and the rest).
- `devc-sbx/cli/docker.ts` — `Docker.containers(id)` and `Docker.volumes(id)` filter on
  `LABEL_ID`; `ContainerRow`.
- `devc-sbx/cli/config.ts` — `WorkspaceMode`, `SandboxConfig.workspace`, the `workspace` block in
  `validateConfig` (`mode`, `target`, the `"host"`-with-volume refusal), `STARTER_CONFIG`.
- `devc-sbx/cli/folder.ts` — `DEFAULT_MAX_REPOS` (500), `planFolder(folder, { home, maxRepos,
  target })` and its "holds N repos and worktrees … pass --max-repos" refusal,
  `assertFolderAllowed`, `isWithin`.
- `devc-sbx/cli/sandbox_config.ts` — `WorkspaceSpec.folder`, `bindWorkspace`, `volumeWorkspace`,
  `buildDevcontainerConfig` (`name: devc-sbx <basename>`, `runArgs` `--network`/`--name`/labels),
  `agentNoteText(mode, target)`, `dockerfileText(image, volumeTarget, …)`.
- `devc-sbx/cli/user_devcontainer.ts` — `GuardContext.folder` (`${localWorkspaceFolder}`),
  `ownedTargetsFor(plan, volumeTarget)`; the source check that refuses mounts reaching
  `~/.cache/devc-sbx/`.
- `devc-sbx/cli/tests/` — `helpers.ts` (`fakeDeps`), `main_test.ts`, `resources_test.ts`,
  `commands_test.ts`, `config_test.ts`, `folder_test.ts`, `e2e_test.ts` (gated: `DEVC_SBX_E2E`).

## Contracts

### Names (new module `devc-sbx/cli/names.ts`)

```ts
/** The volume sandbox `up` makes without PATH or --name. */
export const DEFAULT_NAME = 'default';
/** `devc-sbx-<name>` is the Herdr machine: herdr-core keeps at most 32 characters. */
export const NAME_MAX = 23;
/** A sandbox name. */
export const NAME_RE = /^[a-z0-9][a-z0-9.-]*$/;

/** `name` if it is a valid sandbox name, else exit 2 naming `--name`. */
export function checkName(name: string): string;
/** The name a bind sandbox gets from its folder's basename; exit 2 when nothing usable is left. */
export function nameFromFolder(folder: string): string;
```

- Valid: matches `NAME_RE`, at most `NAME_MAX` characters. Refusals (exit 2):
  - a character outside `a-z0-9.-` (upper case included):
    `--name: "my box" may hold only a-z, 0-9, "." and "-"` (the doc's text);
  - a first character that is `.` or `-`: `--name: "<name>" must start with a letter or digit`;
  - too long: `--name: "<name>" is longer than 23 characters`.
- `nameFromFolder`: the basename, lowercased, every character outside `a-z0-9.-` turned into
  `-`, leading characters that are not `a-z0-9` dropped, cut to `NAME_MAX`. Empty after that:
  exit 2, `cannot name a sandbox after the folder "<basename>"; pass --name NAME`.
- Names are shell-safe by construction (no quoting needed in the printed `hc` line).

### The sandbox record

The one place a sandbox's identity is kept: `~/.cache/devc-sbx/<name>/sandbox.json` (0644),
`StatePaths.record`. Written once, when the sandbox is created; never rewritten by a later `up`
or `build` of the same name.

```json
{ "name": "acme", "mode": "bind", "folder": "/Users/ana/code/acme" }
{ "name": "default", "mode": "volume" }
```

```ts
/** Fixed at creation. Replaces config.ts's WorkspaceMode. */
export type SandboxMode = 'bind' | 'volume';
export interface SandboxRecord {
  name: string;
  mode: SandboxMode;
  /** Bind only: the folder's real path. */
  folder?: string;
}
/** null when there is no `sandbox.json`; a damaged one is exit 1 (message below). */
export function readSandboxRecord(
  home: string,
  name: string,
): Promise<SandboxRecord | null>;
export function writeSandboxRecord(
  home: string,
  record: SandboxRecord,
): Promise<void>;
/** Every directory under cacheRoot with a readable record, sorted by name; others skipped. */
export function listSandboxes(home: string): Promise<SandboxRecord[]>;
```

- A damaged record (not JSON, wrong `mode`, `name` not the directory's, bind without `folder`):
  exit 1, `the sandbox's state is missing or damaged; run "devc-sbx build"` (the doc's text).
- `listSandboxes` skips directories without `sandbox.json` silently (old folder-hash state dirs
  included; nothing else looks at them).
- `workspace.json` (`WorkspaceState`) stays as what the last `up` mounted, without `mode`:
  `{ "target": "/workspaces", "volume"?: "devc-sbx-default-workspace" }`.

### `up` and `build`: which sandbox, which mode

`up [PATH] [--name NAME]`, `build [PATH] [--name NAME]` (`--name=NAME` too). Resolution, before
Docker is touched:

1. **The name**: `--name` (checked with `checkName`), else with PATH `nameFromFolder(real PATH)`,
   else `DEFAULT_NAME`. Never the current folder: `up` without arguments is always `default`.
2. **The record** for that name:
   - **None**: a new sandbox. Mode `bind` on the real PATH with PATH, `volume` without. If
     labelled resources (containers, volumes or the network carrying `devc-sbx.name=<name>`)
     exist without a record: `up` is exit 1 with the damaged-state message; `build` goes on as a
     new sandbox (it removes those containers as it removes a running sandbox's).
   - **Bind**, PATH given, real PATH ≠ `record.folder`: exit 2,
     `sandbox "acme" mounts /Users/ana/code/acme; use --name for another sandbox`.
   - **Volume**, PATH given: exit 2,
     `sandbox "default" is a volume sandbox; "devc-sbx rm default" first, or pick another name`.
   - **No PATH**: the sandbox restarts as created: its mode, and for bind `record.folder`. A bind
     folder that is gone (or no longer a directory): exit 2,
     `sandbox "acme" mounts /Users/ana/code/acme, which no longer exists; "devc-sbx rm acme" removes the sandbox`.
   - Bind, PATH equal to `record.folder`: as no PATH.
3. **Bind**: `assertFolderAllowed`, then `planFolder(folder, { home, maxRepos:
   config.workspace.maxRepos, target })`, as today.
   **Volume**: nothing of any folder is walked, mounted or read. `workspace.target` `"host"` is
   exit 2: `config: workspace.target: "host" is for a sandbox on a folder (devc-sbx up PATH); a volume sandbox needs a path such as /workspaces`
   (same `config:` prefix as the other config errors; devc-sbx-cli-output changes all of them
   together).
4. The record is written (new sandboxes only) after the credentials are read and before the first
   Docker resource is created, so a run that fails before then leaves no sandbox behind.

Two sandboxes may mount the same folder (`up . --name acme-2` beside `acme`): no refusal.

**Volume sandboxes' local folder.** The devcontainer CLI needs a `--workspace-folder`, and
devc-core's `buildUpArgs` a `localFolder`: for a volume sandbox both are
`StatePaths.devcontainerDir` (`~/.cache/devc-sbx/<name>/devcontainer`, where
`devcontainer.json` already is). It is also `GuardContext.folder`, so `${localWorkspaceFolder}`
in `devc.jsonc` names it, and a user mount of it is refused by the existing rule against mounting
devc-sbx's state. `WorkspaceSpec.folder` becomes `localFolder: string` (the bind folder, or that
directory) with the same meaning for the devcontainer CLI.

### `[NAME]` for the other commands

`down [NAME]`, `rm [NAME] [--yes]`, `status [NAME]`, `reload [NAME]`, `exec [NAME] [-- cmd…]`.
`exec`'s first argument before `--` is the NAME.

```ts
/**
 * `arg` as given; else the bind sandbox whose folder holds `cwd` (real path; the deepest folder
 * wins); else DEFAULT_NAME. Two sandboxes on that same folder: exit 2.
 */
export function resolveName(
  home: string,
  cwd: string,
  arg?: string,
): Promise<string>;
```

- Ambiguous: exit 2,
  `the current folder is in the sandboxes acme and acme-2; name one (devc-sbx ls lists them)`.
- `Deps` gains `cwd: string` (`Deno.cwd()` in `defaultDeps`; `fakeDeps` sets it).
- **Unknown name**: no record and no labelled container, volume or network for it:
  `devc-sbx: no sandbox named <name>; "devc-sbx ls" lists them` on stderr, exit 2, for `down`, `rm`,
  `status`, `reload` and `exec`. A NAME that fails `NAME_RE` is an unknown name too.
- `rm` still removes a sandbox whose record is missing but whose labelled resources exist; it
  removes the state directory with the record.

### Resources and labels (`resources.ts`)

| Before                          | After                                                              |
| ------------------------------- | ------------------------------------------------------------------ |
| `LABEL_ID = 'devc-sbx.id'`      | `LABEL_NAME = 'devc-sbx.name'` (value: the name)                   |
| —                               | `LABEL_MODE = 'devc-sbx.mode'` (`bind` / `volume`)                 |
| `LABEL_FOLDER` on every sandbox | bind sandboxes only                                                |
| `sandboxId(realPath)`           | removed                                                            |
| `resourceNames(id)`             | `resourceNames(name)`: `devc-sbx-<name>-int`, `-proxy`, `-sandbox` |
| `workspaceVolumeName(id)`       | `workspaceVolumeName(name)`: `devc-sbx-<name>-workspace`           |
| `herdrVolumeName(id)`           | `herdrVolumeName(name)`: `devc-sbx-<name>-herdr-core`              |

```ts
export function containerLabels(
  name: string,
  role: Role,
  mode: SandboxMode,
  folder: string | null,
  profile: string,
): Record<string, string>;
```

- Containers carry `LABEL_NAME`, `LABEL_ROLE`, `LABEL_MODE`, `LABEL_PROFILE`, and `LABEL_FOLDER`
  when bind. The network and the sandbox's volumes carry `LABEL_NAME`. The devcontainer CLI's
  `--id-label`s are `devc-sbx.name=<name>` and `devc-sbx.role=sandbox`.
- `Docker.containers(name)` and `Docker.volumes(name)` filter on `label=devc-sbx.name=<name>`.
  `rm` still removes only volumes carrying the label, never `devc-sbx-proxy-cache`.
- `PROXY_CACHE_VOLUME`, `PROXY_ALIAS` and the other constants are unchanged.
- `statePaths(home, name)`: `~/.cache/devc-sbx/<name>/…`, plus `record` (`sandbox.json`).
- `buildDevcontainerConfig`: `name` is `devc-sbx <name>`; `runArgs` gain `--hostname=<name>`
  (so `exec` shows `vscode@default:/workspaces$`, as in the doc).
- Herdr: `herdrMachineName(name)` returns `devc-sbx-<name>`; `herdrLines(self, name)` and
  `herdrStatus(runner, self, name)` take the name, and the `--via` command is
  `<self> exec <name> -- sh -c` (matched in `hc machine ls --json` by its `exec <name> -- sh -c`
  tail). Today's `herdr:` line texts stay; devc-sbx-cli-output replaces them.

### `ls`

`devc-sbx ls` (no arguments). Needs Docker (exit 3 as other commands). Rows from
`listSandboxes`, sorted by name; STATE is `running` when both the proxy and sandbox containers
are running, else `stopped`; WORKSPACE is the bind folder or the workspace volume's name.

```
$ devc-sbx ls
NAME      MODE    STATE     WORKSPACE
acme      bind    running   /Users/ana/code/acme
default   volume  running   devc-sbx-default-workspace
scratch   volume  stopped   devc-sbx-scratch-workspace

$ devc-sbx ls
No sandboxes.

  devc-sbx up           start one
```

Column widths: NAME at least 10, MODE 8, STATE 10, each widened to its longest value + 2.

The empty case's hint row is the first use of the hint layout: put it in a new
`devc-sbx/cli/output.ts` as `hintLines(rows: Array<[command: string, note: string]>): string[]`
(a blank line, then each row as two spaces + the command, the note at column 24; a command longer
than 20 characters puts its note on the next line, indented to column 24). devc-sbx-cli-output
uses the same helper for every command.

### Config (`config.ts`)

```ts
workspace: {
  target: string;
  maxRepos: number;
}
```

- `workspace.mode`: removed (an unknown key, exit 2, like any other). `WorkspaceMode` leaves
  `config.ts` (`SandboxMode` in `names.ts` replaces it).
- `workspace.maxRepos`: a whole number ≥ 1, default `DEFAULT_MAX_REPOS` (500, moved to
  `config.ts` or imported from `folder.ts`). Else exit 2:
  `config: workspace.maxRepos: must be a whole number, 1 or more`.
- `workspace.target`: as today, except the `"host"`-with-volume refusal moves to `up` (above).
- `STARTER_CONFIG`'s `workspace` block: no `mode`; its comments say the target is where the folder
  given to `up` is (bind) or where the volume is (volume, the default without PATH), and that
  `"host"` is for a folder only; a commented `// "maxRepos": 500` with one line saying it caps the
  repos `up PATH` freezes in a folder. It still validates as is and equals the defaults.

### Repo limit (`folder.ts`)

`planFolder`'s refusal (exit 2), counting what the walk found as today:

```
/Users/ana/code holds 612 git repos (more than 500); mount a smaller folder or raise workspace.maxRepos in config.jsonc
```

## Concept boundaries

- **Name vs Herdr machine name.** The sandbox name is `acme`; its Herdr machine is
  `devc-sbx-acme`. Today's `herdrMachineName` (herdr-core's `clean_name` on the folder's
  basename) goes: the name rules above already keep `devc-sbx-<name>` within herdr-core's rule.
- **Sandbox mode vs config.** The mode is the sandbox's (its record), chosen by PATH at creation.
  Nothing in `config.jsonc` says bind or volume any more. `agentNoteText`, `dockerfileText` and
  `status` take the mode from the record.
- **`DEFAULT_NAME` vs `DEFAULT_PROFILE`.** Both are `'default'`. The profile (`paths.ts`,
  `LABEL_PROFILE`) is the config file in use, unchanged by this plan; the name is the sandbox.
- **The record vs `workspace.json` vs `connection.json`.** `sandbox.json`: identity, fixed.
  `workspace.json`: where the last `up` mounted the workspace. `connection.json`: how `exec`
  reaches the running container. devc-sbx-cli-output adds a fourth (`applied.json`).
- **devc's containers.** devc finds its containers by `devcontainer.local_folder`; a volume
  sandbox's local folder is under `~/.cache/devc-sbx/`, which no devc project is. Every devc-sbx
  name still starts `devc-sbx-`.

## .gitignore

Nothing.

## Tests

- `names.ts`: `checkName` accepts `default`, `acme-2`, `a.b`, 23 characters; refuses
  `my box` and `Acme` (the doc's text), `-x`, `.x`, 24 characters. `nameFromFolder`:
  `/Users/ana/code/acme` → `acme`, `My Project` → `my-project`, `.dotfiles` → `dotfiles`,
  `__x__` → `x--`, a 40-character basename cut to 23, `___` → exit 2 naming the basename.
- Record: written once at creation, not rewritten by a second `up`; damaged → exit 1 with the
  doc's message; `listSandboxes` skips a directory without one.
- `resolveName`: explicit; cwd in a bind folder (and in a repo inside it) → that sandbox; nested
  bind folders → the deepest; two sandboxes on the folder → exit 2; elsewhere → `default`.
- `up` without arguments: a volume sandbox `default`; nothing of the cwd is walked or mounted;
  `--workspace-folder` and `localFolder` are the state's `devcontainer/` dir; labels and
  resource names `devc-sbx-default-…`; `--hostname=default`.
- `up PATH`: bind, named after the folder; `up . --name acme-2`; `up --name scratch` (volume).
- Refusals, each exit 2 before Docker: PATH differing from a bind record; PATH on a volume
  record; `--name` invalid; `"host"` target for a volume sandbox; a bind record whose folder is
  gone. `up` with labelled containers but no record → exit 1; `build` the same → goes on.
- `up --name acme` (no PATH) on a bind record restarts it on `record.folder`.
- A `devc.jsonc` mount of `${localWorkspaceFolder}` in a volume sandbox is refused.
- `down`/`status`/`rm`/`exec`/`reload` resolve the name; an unknown name prints
  `devc-sbx: no sandbox named nope; "devc-sbx ls" lists them` on stderr, exit 2.
- `ls`: the doc's three-row table and the empty case, byte for byte.
- Config: `workspace.mode` → unknown key; `maxRepos` default 500, `0`, `1.5`, `"10"` refused;
  `planFolder` over the limit prints the new message; the starter config validates.
- `main_test.ts`: `--max-repos` is an unknown option; `up a b` is an unexpected argument; `ls x`
  too; `exec acme -- ls` parses the name and the command.
- `resources_test.ts`: names, labels (bind and volume), `statePaths` under `<name>`; the
  `sandboxId` test goes.
- Herdr: machine `devc-sbx-<name>`, `--via '… exec <name> -- sh -c'`.
- `e2e_test.ts` (gated): bind runs use `up <folder> --name <unique>`, volume runs
  `up --name <unique>`, cleanup `rm <unique> --yes`; it no longer writes `workspace.mode`.

## Validation

In `devc-sbx/cli`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`.

## Host checks (the user, on the host, after the plan)

- Remove old sandboxes first: `docker rm -f $(docker ps -aq --filter label=devc-sbx.id)`,
  `docker volume rm $(docker volume ls -q --filter label=devc-sbx.id)`, the old
  `devc-sbx-<12hex>-int` networks, and the `~/.cache/devc-sbx/<12hex>/` dirs; remove
  `workspace.mode` from `~/.config/devc-sbx/config.jsonc`; remove old Herdr machines
  (`hc machine ls`).
- `devc-sbx up` in any folder: a volume sandbox `default`; `docker ps` shows
  `devc-sbx-default-proxy` and `-sandbox`; `devc-sbx exec` shows `vscode@default:/workspaces$`
  and an empty `/workspaces`.
- `devc-sbx up ~/code-sbx`: bind sandbox `code-sbx`; `cd ~/code-sbx/<repo> && devc-sbx status`
  shows it; `devc-sbx up ~/elsewhere --name code-sbx` is refused.
- `devc-sbx ls` shows both; `devc-sbx down code-sbx`, then `ls` shows it stopped;
  `devc-sbx up --name code-sbx` restarts it on the same folder.
- `devc-sbx rm code-sbx` and `devc-sbx rm` (default) remove everything labelled with each name.

## Implementation notes

- **API.** `up(deps, pathArg, { name?, rebuild? })` and `build(deps, pathArg, { name? })`;
  `down`/`status`/`reload`/`exec(deps, nameArg, …)`, `rm(deps, nameArg, { yes })`, new
  `ls(deps)`. `execCaptured(deps, name, cmd)` and `sandboxConnection(deps, name)` take the name.
  `resolveFolder(path, cwd = Deno.cwd())` resolves a relative PATH against `Deps.cwd` (so
  `up .` works in tests without `chdir`). `Parsed` (main.ts) has `path` (up/build) and `name`
  (`--name`, or the other commands' NAME). `herdrMachineName(name)`, `herdrLines(self, name)`,
  `herdrStatus(runner, self, name)`.
- **names.ts** also exports `isValidName` (NAME_RE and NAME_MAX, no message: the `[NAME]`
  commands treat an invalid NAME as unknown) and `damagedStateError()` (the exit-1 text, shared
  by `readSandboxRecord`, `up` and `status`). `listSandboxes` only reads directories whose name is
  a valid sandbox name; old 12-hex state dirs pass that check but have no `sandbox.json`, so they
  are skipped. A record is "damaged" also when it is a bind record whose `folder` is not an
  absolute path.
- **Unknown vs known** (`knownSandbox` in commands.ts, after `docker.assertRunning`): a readable
  record is known; a damaged record is known too (so `down`, `rm`, `status` still work on it);
  no record: known if `docker ps`/`docker volume ls` filtered on `devc-sbx.name=<name>` find
  something or the `devc-sbx-<name>-int` network exists; else exit 2. `rm` therefore no longer
  has a "nothing to remove, exit 0" case: that is the unknown-name error.
- **`build` on a damaged record** treats it as none (a new sandbox, the record rewritten), so the
  damaged-state message's advice ("run devc-sbx build") works; `up` refuses it with exit 1.
- **Record timing.** Written right after the GitHub/Claude/Jira credentials are read and before
  the running containers are removed or any file of the state dir is written, for new
  sandboxes only (`writeSandboxRecord` creates the state dir).
- **"host" for a volume sandbox** is checked right after the config is loaded, before the user
  devcontainer file is read, the folder planned or Docker touched.
- **Messages that named the folder** now name the sandbox: `devc-sbx is up for <name>`,
  `devc-sbx: <name> is already up (…)`, `devc-sbx: stopped and removed the sandbox <name> (volumes
  kept)`, `devc-sbx: nothing was running for <name>`, `devc-sbx rm removes the sandbox <name>:`,
  `devc-sbx: removed the sandbox <name>`; `rm`'s `the folder … is not touched` line only for a
  bind sandbox. The hints that said `devc-sbx up` (reload/exec's "no running sandbox", status's
  and rm's "start it to see unpushed work") say `devc-sbx up --name <name>` for any sandbox but
  `default` (`upCommand`), since `up` alone now always means `default`. `up`'s last line is
  `Open a shell in it with "devc-sbx exec <name>".` (no name for `default`). `status` starts with
  `sandbox: <name>` and, for bind, `folder: <folder>`; a sandbox without a readable record shows
  `workspace: the sandbox's state is missing or damaged; run "devc-sbx build"`. The `sandbox id:`
  line and the "workspace mode: … the config says …" line are gone.
- **Volume sandbox target in `status`** without `workspace.json`: the config's target, or
  `/workspaces` when the config says `"host"` or does not load. `sandboxConnection`'s fallback
  workspace folder (no `connection.json`) is `/workspaces`.
- **Labels.** The sandbox container's own `--label`s (devcontainer.json `runArgs`) are
  `devc-sbx.mode`, `devc-sbx.folder` (bind) and `devc-sbx.profile`; name and role come from the
  devcontainer CLI's `--id-label`s, as before. `SandboxSpec` gained `hostname` (the name), used for
  `--hostname=<name>` and the devcontainer `name` (`devc-sbx <name>`). `WorkspaceSpec.folder` is
  now `localFolder`.
- **The `${localWorkspaceFolder}` refusal** for a volume sandbox comes from the existing "source is
  inside `~/.cache/devc-sbx`" rule; no new guard code.
- **README**: the "Upgrading an older config" / `clones` paragraphs are left for
  devc-sbx-cli-output (which removes the old-layout refusals), except that an old clones volume
  is now removed with `docker volume rm` (`rm` no longer finds unlabelled-by-name volumes).
- **Tests**: new `tests/names_test.ts` (names, record, `listSandboxes`, `resolveName`,
  `hintLines`); a "Names" section at the end of `commands_test.ts`. `fakeDeps` sets
  `cwd: home` (outside every bind folder). Most existing command tests keep `up(deps, folder)`
  (the bind sandbox `work`); the volume tests use `up(deps, undefined)` (`default`).

## Outcome

a sandbox is a name, not a
folder. `up` (no PATH) is the volume sandbox `default`, `up PATH` a bind sandbox named after the
folder, `--name` overrides (`a-z0-9.-`, at most 23); the record `~/.cache/devc-sbx/<name>/sandbox.json`
fixes mode and folder at creation (a mismatching PATH, a gone folder, `"host"` for a volume
sandbox: exit 2; labelled resources without a record: `up` exit 1, `build` goes on).
Containers, network, volumes (`devc-sbx.name`, `devc-sbx.mode` labels), state, hostname and
the Herdr machine `devc-sbx-<name>` keyed by it; a volume sandbox's devcontainer local folder
is its state's `devcontainer/` dir. `down`/`rm`/`status`/`reload`/`exec` take `[NAME]` (the
bind sandbox holding cwd, else `default`; unknown is exit 2); new `devc-sbx ls` and
`output.ts`'s `hintLines`. `workspace.mode` removed; `workspace.maxRepos` replaces
`--max-repos`. README, design doc and config contract updated. Verified: `deno fmt --check`,
`deno lint`, `deno task check`, `deno task test` (184 passed, 5 gated e2e ignored) in
`devc-sbx/cli`. Not run (host): the plan's Host checks (remove old folder-hash sandboxes and
`workspace.mode`; `up` / `up ~/code-sbx` / `ls` / `down` / `up --name` / `rm` on Docker) and the
gated e2e (`DEVC_SBX_E2E=1`), whose invocations now use unique `--name`s.
