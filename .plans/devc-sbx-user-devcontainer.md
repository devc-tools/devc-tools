---
status: done
completed: 2026-12-05
---

# devc-sbx-user-devcontainer — a user devcontainer layer in `~/.config/devc-sbx/`

devc-sbx builds the sandbox from its own defaults and `config.jsonc` only. Users want the usual
devcontainer knobs (Features such as `podman-as-docker`, extra mounts, `postCreateCommand`,
`remoteUser`, VS Code customizations) and, above all, a Claude home that persists and is shared
across sandboxes. This plan adds **one user-authored devcontainer file** in
`~/.config/devc-sbx/`, merged between devc-sbx's defaults and its sandbox layer, with guards that
refuse only the settings that would undo the sandbox. Design: `.plans/design/devc-sbx.md`. After
devc-sbx-cli (implemented).

Unchanged: devc-sbx never reads the mounted folder's `.devcontainer/` nor devc's overlays
(`~/.config/devc/…`, repo and project overlays): those are agent-writable or devc-specific. The
user file is host configuration the sandbox cannot reach (threat model 4 holds: its directory is
never mountable, see Guards).

## Running unattended

As in devc-sbx-cli: Go, git and `deno` here, no Docker, no `gh`. Everything under Validation must
pass here; "Host checks" are run later by the user. Choices the plan leaves open are made and
recorded under "Implementation notes"; stop only for something that would weaken the threat model.

Another agent may be changing `devc-sbx/` at the same time: re-read the touchpoints before editing
and keep commits to this plan's files.

## Checklist

- [x] Find the user file through a profile-ready seam; more than one candidate is exit 2
- [x] Load it: JSONC, devcontainer.json keys only, devc-only keys refused with an explanation
- [x] Guards (Contracts) on the user file, and again on the CLI's merged configuration
      (Features' declared properties)
- [x] `unsafe` in `config.jsonc`; warnings in `up` and `status`
- [x] Risky settings warned, not refused (Contracts, "Warned, not refused"): found on the user
      file and the merged configuration; the warning in `up` (also "already up") and `status`
- [x] Layering in `buildDevcontainerConfig`: defaults → user file → sandbox layer
- [x] The agent note moves to `/etc/claude-code/CLAUDE.md`
- [x] Missing bind sources from the user file reported before `up` starts anything
- [x] `devc-sbx init` also writes a starter `devc.jsonc` (never overwrites)
- [x] `status` names the user file in use
- [x] Docs: `devc-sbx/README.md` (user file, Claude home, podman-as-docker example, `unsafe`,
      the risky-settings warning)
- [x] `.plans/design/devc-sbx.md`: the user file in "Shape"/"User config"; "Reading a safe
      subset of a folder's `.devcontainer/`" stays in "Later"
- [x] Tests

## Existing touchpoints

- `devc-sbx/cli/paths.ts` — `configDir`, `cacheRoot`, `configPathForProfile` (the profile seam),
  `DEFAULT_PROFILE`, `statePaths` (`agentNote`).
- `devc-sbx/cli/config.ts` — `validateConfig` (top-level `onlyKeys` list), `loadConfig`,
  `STARTER_CONFIG`, `initConfig`.
- `devc-sbx/cli/sandbox_config.ts` — `buildDevcontainerConfig` (today `mergeConfigs([defaults,
  sandbox])`), `CLAUDE_NOTE_PATH` (`/home/vscode/.claude/CLAUDE.md`), `sandboxEnv`,
  `featuresFor`, `agentNoteText`.
- `devc-sbx/cli/commands.ts` — `up` (config load, `buildDevcontainerConfig`, `mountSpecProblems`,
  the "already up" early return), `status`, `init`.
- `devc-sbx/cli/folder.ts` — `assertFolderAllowed` and its `isWithin` overlap test against
  `configDir`/`cacheRoot`: the same overlap rule, applied to mount sources.
- `devc-core/merge.ts` — `mergeConfigs`: objects merge per key (later wins), arrays append,
  `mounts` dedupe by target with the later layer winning in place (`mountTarget`).
- `devc-core/overlay.ts` — `USER_CANDIDATES` (`devc.jsonc`, `devc.json`: the naming precedent),
  `firstExisting`, `loadOverlayFile` (JSONC parse, empty/comment-only = empty, mount shape
  check), `KNOWN_CONFIG_KEYS`, `DEVC_ONLY_KEYS` (`baselineFeatures`, `gitProtect`,
  `bridgeClientMount`, `$replace`). The last two are module-private today; export them (a small
  devc-core commit) rather than copy the lists.
- `devc-core/default_config.ts` — `substituteVars` (`${localEnv:…}`, `${localWorkspaceFolder}`…),
  used to resolve mount sources before the overlap checks; `CLAUDE_HOME_HOST_DIR` and the README
  "Claude config" section: devc mounts a host dir **as** `~/.claude`, and a same-target entry in a
  higher layer replaces it. The agents Feature (`features/agents/devcontainer-feature.json`)
  declares a volume at `/home/vscode/.claude`; a config `mounts` entry on the same target
  overrides a Feature's declared one in the devcontainer CLI. That is the whole mechanism: the
  user's bind on that target wins; nothing new is built for it.
- `devc-core/mount_check.ts` — `mountSpecProblems`, `checkableBindMounts`, `missingMountSources`.
- `devc-core/container.ts` — `buildReadConfigArgs` / `read-configuration
  --include-merged-configuration`: the CLI's own merged view, which includes Feature metadata
  (`privileged`, `capAdd`, `securityOpt`, `mounts`, `containerEnv` declared by Features).
- `features/podman-as-docker/README.md` and `devcontainer-feature.json` — what must pass: the
  Feature's `securityOpt` (`systempaths=unconfined`, `apparmor=unconfined`), its volume mount and
  `DOCKER_HOST` containerEnv, the user's `runArgs` `--security-opt seccomp=<file>` and optional
  `--device=/dev/net/tun`.

## Contracts

### The user file

- Looked for in `configDir` (`~/.config/devc-sbx/`), in this order: `devc.jsonc`, `devc.json`,
  `devcontainer.jsonc`, `devcontainer.json`. None → no user layer. **More than one present →
  `up` exits 2**: `devc-sbx: more than one user devcontainer file in ~/.config/devc-sbx: devc.jsonc,
  devcontainer.json; keep one`.
- Seam: `userDevcontainerPathForProfile(profile, home): Promise<string | null>` beside
  `configPathForProfile` in `paths.ts`; nothing else names these files. `default` →
  `configDir`'s candidates; any other profile throws the same "not supported yet" error. (Named
  profiles later decide where a profile's own user file lives.)
- Parsed as JSONC (comments, trailing commas). An empty or comment-only file is no layer (as
  devc's `loadOverlayFile`). Not an object → exit 2.
- Keys: `KNOWN_CONFIG_KEYS` only. A devc-only key (`DEVC_ONLY_KEYS`) → exit 2:
  `devc-sbx: <file>: "<key>" is a devc setting, not a devcontainer.json one; devc-sbx does not
  read devc's settings`. Any other unknown key → exit 2 `… "<key>" is not a devcontainer.json
  key`.
- `${localWorkspaceFolder}` in the file is the sandboxed folder (agent-writable). The README says
  to keep files the user file references (e.g. podman's `seccomp-podman.json`) in
  `~/.config/devc-sbx/` and to reference them with `${localEnv:HOME}/.config/devc-sbx/…`.

### Layering

`mergeConfigs([defaults, user, sandbox])`, in `buildDevcontainerConfig`:

1. **defaults** — devc-sbx's build (generated `Dockerfile`), the GitHub CLI Feature, the agents
   Feature per `agents`/`herdr`, Node when needed.
2. **user** — the file as written (after the guards).
3. **sandbox** — folder mounts and freezes, clones volume, CA, `/etc/gitconfig`, the agent note,
   the proxy env and placeholders, network, name and labels, `workspaceMount`, `workspaceFolder`.

Mounts on the same target: the later layer wins (`dedupeMounts`), so a user mount can replace a
Feature or default mount (the Claude home) but never a sandbox one (and see "owned targets").

### Guards

Run on the user file (so the message names the file and the setting), and again on the merged
configuration the devcontainer CLI reports (`read-configuration --include-merged-configuration`
on the written config, before `up`), so a Feature that declares `privileged`, `capAdd`, a socket
mount or an owned env key is caught too; that message names the Feature id. Mount sources are
resolved with `substituteVars` (and `realpath` when the source exists) before comparison. Each
refusal is exit 2, `devc-sbx: <file or Feature>: <setting>: <why>`, and names the `unsafe` value
that lifts it when there is one.

**Overridable** (lifted by the matching `unsafe` value):

| Refused                                                                                                                                                                                                                                                                     | `unsafe` value  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `runArgs` `--network` / `--net` in any form (`--network=x`, `--network x`, `--net=x`, `--net x`)                                                                                                                                                                            | `network`       |
| `runArgs` `--privileged`; `"privileged": true`                                                                                                                                                                                                                              | `privileged`    |
| `runArgs` `--cap-add` naming `SYS_ADMIN` or `ALL` (any case, with or without `CAP_`, `=` or separate); `capAdd` containing them                                                                                                                                             | `sys-admin`     |
| A mount (in `mounts`, or `runArgs` `-v`/`--volume`/`--mount`) whose source is a Docker or Podman socket (basename `docker.sock`, `docker.sock.raw`, `podman.sock`) or a directory containing `/var/run/docker.sock` or `/run/docker.sock` (`/`, `/var`, `/var/run`, `/run`) | `docker-socket` |

**Never overridable** (devc-sbx's own secrets, config and settings):

- A mount source (any form) that equals or contains `~/.config/devc-sbx` or `~/.cache/devc-sbx`,
  lies anywhere inside `~/.cache/devc-sbx`, or lies inside `~/.config/devc-sbx` at or under a name
  devc-sbx reads there: `config.jsonc`, the four user-file names, `profiles`. One constant in
  `paths.ts` lists them; a new file devc-sbx reads from `configDir` must be added to it. Other
  subdirectories (e.g. `~/.config/devc-sbx/claude`) are allowed: that is where a sandbox-only
  Claude home goes. **Decided** (the user confirmed): these are the only config-dir refusals.
- A source that cannot be resolved for the check (a `${…}` left after substitution, or a relative
  path).
- Env (`containerEnv`, `remoteEnv`, `runArgs` `-e`/`--env`): `GH_TOKEN`, `DEVC_SBX_*`,
  `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `ALL_PROXY` in any case, `NODE_EXTRA_CA_CERTS`.
  `runArgs` `--env-file` (its keys cannot be checked; use `containerEnv`).
- `workspaceMount`, `workspaceFolder`, `dockerComposeFile` (and `service`, `runServices`), `image`,
  `build`, `dockerFile`, `context` (the image is `config.jsonc`'s `image`: devc-sbx's own build
  adds the proxy CA).
- `runArgs` `--name`, and `--label` / `-l` with a `devc-sbx.` key.
- A mount target equal to a target the sandbox layer mounts (the folder `<F>`, each repo and
  worktree, the clones path: the merge would silently drop the user's), or equal to or inside a
  git metadata path of the folder's mount plan (any `.git` and the frozen files under it),
  `/etc/devc-sbx`, `/etc/gitconfig`, `/etc/claude-code`. Other targets inside `<F>` (e.g. a
  `node_modules` volume) are allowed.

**Allowed** (must pass, tested): `securityOpt` of any value (`systempaths=unconfined`,
`apparmor=unconfined`, `seccomp=<file>`, `seccomp=unconfined`); `runArgs` `--security-opt …`,
`--device=/dev/net/tun`; `capAdd` / `--cap-add` of anything but `SYS_ADMIN`/`ALL` (`NET_ADMIN`
included); Features (including `podman-as-docker` with its declared volume and `DOCKER_HOST`);
`mounts` of other host paths; lifecycle commands, `initializeCommand` included (it runs on the
host, from a file only the user writes); `remoteUser`, `containerUser`, `customizations`,
`forwardPorts`. Deliberately **not** refused, by decision: the settings under "Warned, not
refused". Do not add refusals beyond the tables without the user.

**Warned, not refused** (decided by the user): these weaken the sandbox but have real uses, so
they pass, and `up` (including the "already up" path) and `status` print a warning **every run**
naming each one found, in the same style as the `unsafe` warning (below). They are detected on the
user file and on the merged configuration (a Feature that declares one is named by its id):

| Setting                                                                                                                                                                                                             | Meaning printed                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `runArgs` `--pid=host` (any form: `--pid host`)                                                                                                                                                                     | the sandbox sees and can signal this machine's processes |
| `runArgs` `--userns=host`                                                                                                                                                                                           | the sandbox's users are this machine's users             |
| `runArgs` `--ipc=host`                                                                                                                                                                                              | the sandbox shares this machine's IPC and shared memory  |
| `runArgs` `--uts=host`                                                                                                                                                                                              | the sandbox can change this machine's hostname           |
| `runArgs` `--cgroupns=host`                                                                                                                                                                                         | the sandbox sees this machine's cgroups                  |
| `runArgs` `--volumes-from` (any value)                                                                                                                                                                              | the sandbox mounts another container's volumes           |
| `runArgs` `--device` (any form) other than `/dev/net/tun` and `/dev/fuse`; Features' `devices` likewise                                                                                                             | the sandbox has a host device                            |
| A user mount (any form) whose resolved source is inside a git work tree (it or an ancestor holds `.git`) or holds one (devc-sbx-cli's `walkGit`, stopped at the first repo; an unreadable directory counts as none) | that repo's git metadata is writable: no freezes         |

Message, to stderr, once per run, one line after the `unsafe` line when both apply:
`devc-sbx: WARNING: the user devcontainer weakens the sandbox: <setting> (<meaning>), …` where
`<setting>` is the form written (`--pid=host`, `--device=/dev/kvm`, `mount <source>`), suffixed
`[Feature <id>]` when a Feature declared it. Nothing is printed when none is found. `unsafe` does
not silence it (there is nothing to lift).

### `unsafe` in `config.jsonc`

```jsonc
"unsafe": ["docker-socket"]   // each lifts one refusal; up and status warn every run
```

- A list of `"network"`, `"privileged"`, `"sys-admin"`, `"docker-socket"`; duplicates or other
  values exit 2 naming `unsafe[i]`. Default `[]`. Not in the policy file (the proxy never sees it).
- With a non-empty list, `up` (including the "already up" path) and `status` print, to stderr,
  once per run:
  `devc-sbx: WARNING: sandbox protections are off (config "unsafe"): <value> (<what it means>), …`
  with fixed meanings: network — the sandbox can bypass the proxy; privileged — the sandbox can
  take over the Docker host; sys-admin — the sandbox can remount and escape more easily;
  docker-socket — the sandbox controls Docker on this machine and can read your credentials.
- `reload` does not re-read the user file or `unsafe` (they take `down` and `up`), and says so in
  its existing closing line.

### Claude home and the agent note

- The agent note moves from `/home/vscode/.claude/CLAUDE.md` to **`/etc/claude-code/CLAUDE.md`**
  (Claude Code's managed-policy memory file on Linux, loaded before and in addition to
  `~/.claude/CLAUDE.md`; verified against code.claude.com/docs/en/memory). Mounted read-only
  whenever `claude` is an agent. `CLAUDE_NOTE_PATH` changes; `statePaths.agentNote`'s doc comment
  follows. The user's own `~/.claude/CLAUDE.md` is never shadowed.
- A Claude home shared across sandboxes is the user's mount, e.g.

  ```jsonc
  "mounts": ["type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude"]
  ```

  It replaces the agents Feature's per-container volume on the same target (devc's mechanism; see
  touchpoints). The README recommends a **sandbox-only** Claude home like this one, not
  `~/.config/devc/.claude`: hooks, status line commands, skills and settings written there by a
  sandboxed agent would run in devc's less restricted containers.
- Missing bind sources: after the guards, `missingMountSources` over the user layer; any missing →
  exit 2 before Docker is touched: `devc-sbx: <file>: the mount source <path> does not exist;
  create it (mkdir -p <path>)`. devc-sbx does not create user mount sources.

### `devc-sbx init`

- Writes each missing file: `config.jsonc` (as today) and `devc.jsonc` (the starter below).
  Never overwrites. `devc.jsonc` is not written when any user-file candidate already exists.
  Prints a line per file, `wrote <path>` or `kept <path>`. Exit 2 only when nothing was written.
- Starter `devc.jsonc` (validates as is, contributes nothing until edited):

  ```jsonc
  // devc-sbx user devcontainer: devcontainer.json settings added to every sandbox.
  // Only devcontainer.json keys; devc's own settings are not read. Settings that would undo the
  // sandbox (network, privileged, SYS_ADMIN, the Docker socket, devc-sbx's own files and env)
  // are refused; see the README.
  {
    // A Claude home shared by every sandbox (login, sessions). Create the folder first:
    //   mkdir -p ~/.config/devc-sbx/claude
    // Keep it separate from devc's ~/.config/devc/.claude.
    // "mounts": [
    //   "type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude"
    // ]
  }
  ```

### `status`

Adds `user devcontainer: <path>` or `user devcontainer: none`, then the `unsafe` warning when set.

## Concept boundaries

- **User file** (`~/.config/devc-sbx/devc.jsonc` …) vs devc's **user overlay**
  (`~/.config/devc/devc.jsonc`): same naming, separate directories, never read across. devc-sbx
  borrows devc-core's parser, key lists and merge, not devc's files.
- **Guards** refuse settings in a trusted, user-written file because they would silently disable
  the sandbox; they are not about the user being untrusted. `unsafe` is the user saying so.
- **Agent note** (devc-sbx's, at the managed path) vs the user's **Claude home** (their mount).
- **Owned** settings: what the sandbox layer sets and the user layer may not touch. Distinct from
  `unsafe`, which only lifts guards.

## .gitignore

Nothing new.

## Tests

- Discovery: none; each single candidate; two candidates → exit 2 naming both; non-default
  profile throws.
- Loading: JSONC with comments; empty and comment-only files; a non-object; each devc-only key
  (message says it is a devc setting); an unknown key.
- podman-as-docker passes: a user file with its Feature, `runArgs` `["--security-opt",
  "seccomp=${localEnv:HOME}/.config/devc-sbx/seccomp-podman.json", "--device=/dev/net/tun"]`,
  plus a merged-configuration fixture carrying the Feature's `securityOpt` (`systempaths=unconfined`,
  `apparmor=unconfined`), volume mount and `DOCKER_HOST` → no refusal. `capAdd: ["NET_ADMIN"]`
  passes.
- Each refusal, with its message: every `--network`/`--net` form; `--privileged` and
  `"privileged": true`; `--cap-add SYS_ADMIN`, `--cap-add=cap_sys_admin`, `capAdd: ["ALL"]`; the
  socket in `mounts` (string and object forms) and in `-v`/`--mount`; `/var/run` as a source;
  sources equal to, containing, and inside `~/.config/devc-sbx` (`config.jsonc`, `devc.jsonc`,
  `profiles/x`) and `~/.cache/devc-sbx/<id>`, through `${localEnv:HOME}` and through a symlink;
  `~/.config/devc-sbx/claude` allowed; each owned env key in `containerEnv`, `remoteEnv` and `-e`
  (`https_proxy` lower case included); `--env-file`; each owned top-level key; `--name`; a
  `devc-sbx.` label; mount targets at `<F>`, the clones path, `<repo>/.git`, inside
  `<repo>/.git/hooks`, `/etc/gitconfig` refused, and a `<repo>/node_modules` volume allowed.
- Feature metadata: a merged-configuration fixture where a Feature declares `privileged: true`, and
  one declaring a socket mount → refused naming the Feature id; lifted by `unsafe`.
- Warned, not refused: each of `--pid=host`, `--pid host`, `--userns=host`, `--ipc=host`,
  `--uts=host`, `--cgroupns=host`, `--volumes-from x`, `--device=/dev/kvm`, `--device /dev/kvm`
  passes `up` and is named in the warning by `up` (also "already up") and `status`;
  `--device=/dev/net/tun` and `--device=/dev/fuse` pass with no warning; a Feature declaring a
  device is named `[Feature <id>]`; a bind mount of a repo, of a folder inside one, and of a folder
  holding one each warn `mount <source>`; a bind mount of a plain folder and a named volume do not;
  the warning is printed with `unsafe: []` and alongside the `unsafe` line when both apply; nothing
  is printed when none is found.
- `unsafe`: each value lifts only its refusal; the secrets overlap and owned env stay refused with
  every value set; bad values and duplicates exit 2; `up` (also "already up") and `status` print
  the warning naming every value; nothing printed with `[]`.
- Layering: user Features and `postCreateCommand` reach the merged config; a user mount on
  `/home/vscode/.claude` is the only mount on that target; the sandbox layer's env wins; the agent
  note is at `/etc/claude-code/CLAUDE.md` and nothing devc-sbx mounts is at
  `/home/vscode/.claude/CLAUDE.md`; still no folder `.devcontainer/` read.
- Missing bind source → exit 2 naming it, before any Docker call (fake runner records none).
- `init`: writes both; keeps an existing `config.jsonc` and writes `devc.jsonc`; does not write
  `devc.jsonc` beside an existing `devcontainer.json`; exit 2 when both exist; the starter
  validates.

## Validation

- `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sbx/cli/`.
- devc-core (for the export): `deno task check`, `deno task test` (the two failures recorded in
  devc-sbx-cli's notes may remain; nothing new fails).

## Host checks (the user, on the host, after the plan)

- `devc-sbx init` on a machine with a config: `devc.jsonc` written, `config.jsonc` kept.
- Claude home: uncomment the mount, `mkdir -p ~/.config/devc-sbx/claude`, `up`, log in to Claude
  in the sandbox, `down`, `up` on another folder: still logged in; `/etc/claude-code/CLAUDE.md`
  is the note and `~/.claude/CLAUDE.md` is the user's own (or absent).
- podman-as-docker: add the Feature and its `runArgs` (seccomp file under
  `~/.config/devc-sbx/`), `up`, `docker run --rm hello-world` works in the sandbox (images pull
  through the proxy).
- **Frozen git metadata holds against namespaces** (podman-as-docker installed): in the sandbox,
  in a repo of the folder, `unshare -Urm sh -c 'mount -o remount,rw,bind .git/config .git/config;
  echo x >> .git/config'` and `unshare -Urm sh -c 'umount .git/config; echo x >> .git/config'`
  both fail (mounts locked by the kernel when inherited into a less privileged user+mount
  namespace), and `devc-sbx audit` stays clean. Record the outcome in "Implementation notes"; a
  pass here is what allows podman-as-docker in sandboxes. A failure stops and goes to the user.
- `unsafe: ["docker-socket"]` with a socket mount: `up` starts and warns; `status` warns.
- `runArgs: ["--pid=host"]`: `up` starts and warns naming it; `status` warns.

## Resolved questions

All answered by the user; nothing is open.

- **Claude home under `~/.config/devc-sbx`:** mounts of subfolders such as
  `~/.config/devc-sbx/claude` are allowed. Refused only: `~/.config/devc-sbx` itself or anything
  containing it, anything overlapping `~/.cache/devc-sbx`, and the names devc-sbx reads in the
  config dir (`config.jsonc`, the four user-file names, `profiles`). See Guards.
- **Risky `runArgs` and repo mounts:** `--pid=host`, `--userns=host`, `--ipc=host`, `--uts=host`,
  `--cgroupns=host`, `--volumes-from`, `--device` other than `/dev/net/tun` and `/dev/fuse`, and a
  user mount whose source is or contains a git repo (which gets no freezes) are not refused; `up`
  and `status` warn every run naming each. See "Warned, not refused".
- **`initializeCommand` and `${localWorkspaceFolder}`:** kept as planned. Both are allowed; the
  README tells the user to keep files the user file references (e.g. podman's seccomp profile) in
  `~/.config/devc-sbx/`, since `${localWorkspaceFolder}` is the agent-writable sandboxed folder.

## Implementation notes

Implemented unattended (no Docker, no `gh`). Choices made where the plan left one open:

- **devc-core** (its own commit): `KNOWN_CONFIG_KEYS` and `DEVC_ONLY_KEYS` exported from
  `overlay.ts`, with tests. devc-sbx parses the user file itself (jsonc-parser, the same
  empty/comment-only rule as `loadOverlayFile`), because `loadOverlayFile` only warns on unknown
  keys and passes devc-only ones through.
- **Module.** `cli/user_devcontainer.ts`: parse, `guardUserLayer`, `guardMergedConfiguration`,
  `assertBindSourcesExist`, `riskWarning`, the `init` starter. `paths.ts` holds
  `USER_DEVCONTAINER_NAMES`, `CONFIG_DIR_READ_NAMES` (the overlap list) and
  `userDevcontainerPathForProfile` (lstat, so a dangling link counts as a candidate).
- **Order in `up`.** Config, user file, `planFolder`, the user-file guards and the missing-source
  check all run before Docker is touched (planFolder moved ahead of the Docker/`gh` checks for
  this; the owned targets come from the plan). After the "already up" check and the removal of
  leftover containers, the Dockerfile and `devcontainer.json` are written and the CLI is asked
  for `read-configuration --workspace-folder <F> --config <json> --include-merged-configuration
  --include-features-configuration --id-label devc-sbx.id=<id> --id-label devc-sbx.role=sandbox`
  (the id labels so it never picks up a devc container's metadata); its guard runs before the
  proxy image, network, volumes or proxy are touched. A non-zero exit or no
  `mergedConfiguration` in the output refuses to start (fail closed, exit 1).
- **Merged-configuration guard.** Per Feature from `featuresConfiguration.featureSets` (named by
  `sourceInformation.userFeatureId`, else its `id`): `privileged`, `capAdd`, `containerEnv`,
  `mounts` (same source/target rules), and a `devices` list if one is ever present (the Feature
  spec has none today; it is warned like `--device`). Then whatever `mergedConfiguration` holds
  beyond the written config and the Features is attributed to the base image's devcontainer
  metadata (`the image <image> (its devcontainer metadata)`): `privileged`, forbidden caps,
  owned env keys whose value differs from the sandbox layer's, and mounts whose target is neither
  a written-config nor a Feature target.
- **Mount parsing.** Sources are checked in `mounts` (string and object), `runArgs`
  `-v`/`--volume`/`--mount`, and `volume-opt=device=…` (a local volume over a host path).
  `--tmpfs` and `type=tmpfs` targets get the owned-target check. A source is a host path when the
  type is `bind`, or (untyped) it starts with `/`, `.`, `~` or holds `${`; `type=volume` sources
  are volume names. `${localEnv:HOME}` is substituted with devc-sbx's own `home` before devc-core's
  `substituteVars` (the folder for both workspace variables). Every check runs on the literal path
  and its `realpath` (when it exists), against both the literal and real config/cache dirs. A
  mount of `/` is refused as holding `~/.config/devc-sbx` (never liftable) before the socket rule.
- **`runArgs` parsing** never consumes the next argument for a flag it does not know (so
  `--init --privileged` is still seen); `--network-alias` is not `--network`;
  `--privileged=false` passes; `--cap-add` values are split on commas. Owned env keys: the proxy
  variables in any case; `GH_TOKEN`, `DEVC_SBX_*`, `NODE_EXTRA_CA_CERTS` as written (env names are
  case-sensitive on Linux).
- **Not refused, noted for the user:** `--pid=container:x` and similar non-`host` namespace
  values are not warned.
- **`--label-file` (follow-up).** `runArgs` `--label-file <f>` / `--label-file=<f>` is read on the
  host (the path substituted as mount sources are; a variable left or a relative path is refused
  as unresolvable) in Docker's format (one `key=value` per line, leading whitespace and a UTF-8
  BOM dropped, `#` comments and blank lines ignored) and refused, like `--label`, when a key
  starts with `devc-sbx.`. An unreadable file is refused too (it cannot be checked). Never lifted
  by `unsafe`.
- **Warnings in "already up" and `status`.** `up` records the risky settings it found (user file
  and Features) in `~/.cache/devc-sbx/<id>/warnings.json`; "already up" and `status` print that
  record (what the running sandbox was started with). Without a record, `status` checks the
  current user file (no Features). The `unsafe` line always comes from the current
  `config.jsonc`. `up` prints both lines just before starting the sandbox container.
- **Git-repo warning walk.** Ancestors are checked for `.git` (lstat); a directory source is then
  walked (links not followed, unreadable directories skipped) until the first `.git` or bare
  repo. A home directory that is itself a repo makes every mount under it warn, as planned.
  Follow-up: `gitRepoTouched` returns the first repo found and how the mount relates to it, and
  the warning (and the `warnings.json` record, which stores the same text) names it:
  `mount <p> (is the git repo <r>: its git metadata is writable, no freezes)`,
  `mount <p> (inside the git repo <r>: its working tree is writable)` for an ancestor, and
  `mount <p> (contains the git repo <r>: its git metadata is writable, no freezes)` for a nested
  `.git` or bare repo. A `warnings.json` written before this keeps its old wording until the
  next `up`.
- **No warning for a mount inside a repo.** The `inside` relation (an ancestor of the mount holds
  `.git`) is dropped: `gitRepoTouched` no longer walks ancestors, only checks the mount path
  itself for `.git` (`is`) before walking down for a nested `.git` or bare repo (`contains`). A
  mount inside a repo reaches only its working tree, which the threat model leaves out of scope
  (working-tree changes show in `git diff`/`git status`; only `.git` metadata matters), and the
  warning was noise for a home directory that is a dotfiles repo. A `warnings.json` with the old
  `inside` wording keeps it until the next `up`.
- **`init`** prints `wrote`/`kept` per file (every existing candidate is listed as kept), then the
  repo hint when `config.jsonc` was written; nothing written is exit 2 after the lines.
  `initConfig` now returns `{ path, wrote }` and never throws on an existing file.

Follow-up validation (`--label-file`, repo named in the warning): `deno fmt --check`,
`deno lint`, `deno task check` clean; `deno task test` 97 passed, 1 ignored.

Validation run here: in `devc-sbx/cli/`, `deno fmt --check`, `deno lint`, `deno task check`
clean; `deno task test` 94 passed, 1 ignored (the e2e). devc-core: `deno task check` clean,
`deno task test` 513 passed, 2 failed (the two pre-existing: `default_config_test` materialized
config, `git_dirs_test` cliWorktreeMounts). Smoke run of `main.ts` in a temp home: `init` (both
written, then both kept and exit 2), `up` refusing `--net=host` and a missing Claude home source
(exit 2, before Docker), then "Docker is not installed" (exit 3). Host checks not run; the
namespace check under "Host checks" (frozen git metadata against `unshare`) is still to be
recorded here by the user.

## Outcome

one user-authored devcontainer
file in `~/.config/devc-sbx/` (`devc.jsonc`, `devc.json`, `devcontainer.jsonc` or
`devcontainer.json`; more than one is exit 2), merged between devc-sbx's defaults and its
sandbox layer; devcontainer.json keys only (devc-core now exports `KNOWN_CONFIG_KEYS` /
`DEVC_ONLY_KEYS`). Guards on the file and again on the devcontainer CLI's merged configuration
(`read-configuration` with Features, named by id, and the image's metadata) before anything
starts: network, privileged, SYS_ADMIN and the Docker socket liftable by `"unsafe"` in
`config.jsonc` (warned every `up`/`status`); devc-sbx's own config/cache files, its env keys,
image/build/workspace keys, name, labels and owned mount targets never. Host namespaces,
`--volumes-from`, other devices and repo mounts warned every run. Missing bind sources exit 2
before Docker. A shared sandbox-only Claude home by a user mount on `~/.claude`; the agent note
is at `/etc/claude-code/CLAUDE.md`. `init` also writes a starter `devc.jsonc`; `status` names
the file. Deno tests 94 pass; devc-core 513 pass (2 pre-existing failures). Host checks passed 2026-12-05: the shared Claude home (login kept across sandboxes), a mount
inside a dotfiles home repo gives no warning. **Still to run by the user:** the remaining host
checks (init on an existing config, podman-as-docker
`docker run hello-world`, frozen `.git/config` against `unshare -Urm` with podman installed —
record the outcome in the plan, a failure goes back to the user — and the `unsafe` and
`--pid=host` warnings on a real `up`).
