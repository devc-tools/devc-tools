# devc

`devc` is a thin orchestrator over
[`@devcontainers/cli`](https://github.com/devcontainers/cli), `docker`, and
`git` for managing the dev container of a project directory. It ships a bundled
default `devcontainer.json` + `Dockerfile` embedded in the binary, so a project
needs no `.devcontainer/` of its own to get a working container.

Every command operates on the current working directory by default; an optional
`[PATH]` positional overrides it. The resolved path identifies the project and
its container.

## Install

```sh
curl -fsSL https://github.com/devc-tools/devc-tools/releases/latest/download/install.sh | sh
```

That drops a prebuilt `devc` into `~/.local/bin` (macOS and Linux, Intel and
ARM), beside [`devc-sbx`](../devc-sbx/README.md) (and `devc-bridge` on macOS),
which it installs too — **Deno is not needed to use it**, only to develop it. See the
[install guide](../docs/install.md) for the env knobs and the `PATH` note.

**`docker` is the only thing `devc` needs on your `PATH`.** The
[`devcontainer` CLI](https://github.com/devcontainers/cli) is embedded in the
binary — see [The embedded devcontainer CLI](#the-embedded-devcontainer-cli).

To build it from a clone instead, see [Development](#development).

## Commands

```text
devc init    [PATH]                                   Scaffold the default `.devcontainer/` into the project
devc config  [PATH] [--global | --repo]               Configure the project's (or with --repo, the repo's) source/skills mounts (TUI)
devc up      [PATH] [--json] [--bridge-allow LIST [--bridge-repo PATH]...] Create/start the container; print its status
devc build   [PATH] [--no-cache] [--json] [--bridge-allow LIST [--bridge-repo PATH]...] Recreate the container from scratch
devc attach  [PATH] [--build] [--no-clear] [--cwd DIR] Start (creating if needed) and attach a login shell
devc claude  [PATH] [--cwd DIR] [-- ARGS...]          Start and run `claude` (+ forwarded args) in a login shell
devc copilot [PATH] [--cwd DIR] [-- ARGS...]          Start and run `copilot` (+ forwarded args) in a login shell
devc pi      [PATH] [--cwd DIR] [-- ARGS...]          Start and run `pi` (+ forwarded args) in a login shell
devc herdr   [PATH] [--cwd DIR] [-- ARGS...]          Start and run `herdr` (+ forwarded args) in a login shell
devc exec    [PATH] [--cwd DIR] [--env K=V]... -- CMD Start and run CMD directly (no shell)
devc mounts  [PATH] [--json]                          List the container's mounts
devc stop    [PATH]                                   Stop the container
devc down    [PATH]                                   Stop and remove the container (and its devc-bridge files)
devc prune   [--dry-run]                              Remove devc-bridge key dirs/policies no container uses
devc status  [PATH]                                   Print `running` / `stopped` / `missing`, then protection and bridge lines
devc web     [--port N] [--no-open] [--live] [--live-yolo] [--source DIR] [--desktop-channel] Serve a browser UI for the herdr-core terminals in every running devcontainer and on this machine
devc time    [--days N] [--by repo|branch|agent] [--json] Show time spent by you and by agents, as devc web recorded it
devc git     push-plan FOLDER | push FOLDER --sha SHA Push a repo's branch from the host, after seeing what goes out
```

Run `devc --help` for the full command list, `devc <COMMAND> --help` for a
command's options, and `devc --version` to print the version.

Notes:

- `init` writes the bundled default into the project's `.devcontainer/` —
  `devcontainer.json` verbatim (comments kept, no mount fences) plus
  `Dockerfile` and `initialize-command.sh`, with the shell script executable.
  It is the same scaffolding `config` does on first creation, without the TUI:
  use it when you want the baseline on disk to hand-edit. Non-interactive — it
  never prompts, never builds, and never triggers the first-run roots wizard.
  It writes only into a **missing or completely empty** `.devcontainer/`: any
  existing content — a file, a subdirectory, a dotfile — makes it write
  nothing and exit 1, naming what it found. So does an existing config in
  either location (`.devcontainer/devcontainer.json` or a root
  `.devcontainer.json`), with a message pointing at `devc config`. The strict
  rule means what `init` leaves behind is exactly the bundle: it cannot
  silently overwrite a hand-written `Dockerfile`, and cannot strand unrelated
  files that the bundle does not replace.
- `up` prints `<containerId> running — workspace <remoteWorkspaceFolder>`, or
  the `ContainerInfo` JSON with `--json`.
- `build` recreates the container (`up --remove-existing-container`) without
  attaching, and prints the same line as `up`. Mounts are bound when the
  container is _created_, so this — not an image-only build — is what makes a
  `devcontainer.json` change take effect. `--no-cache` also rebuilds the image
  without the Docker layer cache. Mounts are checked before the image build —
  malformed specs before anything runs, missing bind sources right after
  `initializeCommand` — so a bad mount fails in seconds and `build` leaves the
  existing container in place.
- `attach --build` forces the same rebuild before attaching; `--no-clear` keeps
  the shell-init output on screen instead of clearing on the first prompt.
  `attach`/`claude`/`copilot`/`pi`/`herdr` exit with the attached shell/command's own
  exit code (e.g. 130 on a signal-driven detach); `devc`/`docker` infra
  failures exit 125.
- `claude`/`copilot`/`pi`/`herdr` forward everything after `--` to the command
  verbatim (passed as argv, never re-parsed by a shell): `devc claude -- --resume`,
  `devc herdr . -- session list`. Before `--`, only devc's own flags
  (`--build`, `--no-clear`, `--cwd`) and one PATH are accepted — anything else
  is an error rather than a guess, so a flag both devc and the command define
  always goes to devc before `--` and to the command after it. `--help` before
  `--` is devc's; `devc herdr -- --help` is herdr's. `attach` launches nothing,
  so it refuses args after `--`.
- `herdr` runs in a named session, `devc`, rather than Herdr's default one:
  `devc herdr` is `herdr --session devc`. A named session can be deleted
  outright (`herdr session stop devc && herdr session delete devc`) to recreate
  it from scratch; the default session cannot. Pass `--session NAME` to pick
  another one (`devc herdr -- --session NAME`); `--remote` or a subcommand
  (`devc herdr -- session list`) also suppress the default.
- `--cwd DIR` on `attach`/`claude`/`copilot`/`pi`/`herdr` starts in `DIR` instead of the
  container's workspace folder — how you attach into a git worktree under a
  `.worktrees` mount. It takes either a **container** path or a **host** one: a
  host path is translated through the container's own mount table
  (`docker inspect`, the same table `devc mounts` prints). When a value could be
  read either way, the host reading wins, because that is the one you cannot
  express any other way; a host path that no mount covers is refused before the
  attach starts rather than silently landing somewhere else. Both `--cwd DIR`
  and `--cwd=DIR` are accepted. Note `devc exec --cwd` is the older, narrower
  flag: it is a container path only, and does not translate.
- `exec` runs the command after `--` directly (no shell) and exits with the
  command's own exit code; `devc`/`docker` infra failures exit 125. `--env` is
  repeatable and a value without `=` is an error (exit 125).
- `mounts` prints `type\tsource -> destination\trw|ro` rows, or the
  `ContainerMount[]` JSON with `--json`. With no container it prints
  `No container for <path>` (text) / `[]` (json).
- `stop` prints `Stopped container for <path>`, or `No running container for
  <path>` when nothing was running. `down` prints `Removed container for
  <path>`, or `No container for <path>` when there was nothing to remove. Both
  exit 0 either way — neither is an error.
- `--bridge-allow LIST` on `up`/`build` grants the container devc-bridge
  capabilities — a comma-separated subset of `gh-push`, `gh-pr-read`,
  `gh-pr-reply`, `gh-pr-viewed`, `gh-pr-resolve`, `gh-pr-resolve-copilot`,
  `gh-pr-request-review` (every `gh-pr-` write requires `gh-pr-read`) and
  `task-add`, or `gh` / `'gh-*'` for all the `gh-` ones — on its current branch, whose `origin` must be a github.com
  remote. `--bridge-allow none` revokes any earlier grant. **Flags given: exactly
  what you typed. No flags: the defaults.** `up`/`build` **without** the flag
  grant the defaults from the [global config](#the-global-config) — each repo's
  `bridgeRepoAllow` entry, else `bridgeDefaultAllow` — when either is set, and
  otherwise revoke; with it, neither key is read — see
  [A default grant](#a-default-grant-bridgedefaultallow) and
  [Per-repo defaults](#per-repo-defaults-bridgerepoallow). `--bridge-repo PATH`
  (repeatable, not with `--bridge-allow none`) pins an extra git-protected repo
  mount alongside the workspace repo, with the flag's LIST or, without it, the
  defaults; a repo that fails its checks is skipped with a notice, and an
  explicit grant fails only when none pass. No other command accepts either flag, and the old
  `--bridge-git-push` is refused with a pointer to `--bridge-allow gh-push` — see
  [Per-container identity](#per-container-identity-and-github-capabilities).
- `prune` removes every `~/.config/devc-bridge/keys/<key>/` and
  `policy/<key>.conf` that no container (running or stopped) maps to, printing
  `removed <path>` per entry (`would remove` with `--dry-run`, which removes
  nothing). It removes nothing and exits 1 if `docker ps` fails.
- Lookup commands (`status`/`stop`/`down`/`mounts`) locate the container by its
  `devcontainer.local_folder` label and never start anything. With `docker`
  itself missing from `PATH` they fail hard — `devc: docker not found on PATH`,
  exit 1 — rather than reporting the container as absent.
- `web` — see [`devc web`](#devc-web-browser-ui-for-devcontainer-terminals).
- `time` — see [Time tracking](#time-tracking).
- `git` — see [Pushing a branch yourself: `devc git`](#pushing-a-branch-yourself-devc-git).

## How it works

- **Create / start** shells out to `devcontainer up --workspace-folder <PATH>`;
  the final line of its JSON output carries the `containerId`, `remoteUser`, and
  `remoteWorkspaceFolder`.
- **One effective config.** devc merges the layers into a single
  `devcontainer.json`, writes it to `~/.cache/devc/projects/<key>/`, and hands
  that to `devcontainer up`. The layers, lowest to highest, are
  `devc → base config → user devc.json → project devc.json` — see
  [the overlay](#optional-overlay-devcjson) for the merge rules. Nothing is ever
  written into the project.
- **The base config** is the project's own `.devcontainer/devcontainer.json` (or
  `.devcontainer.json`) when it has one, else the bundled default. A config that
  cannot be parsed fails the command naming the file, rather than building a
  container from something other than what the project asked for.
- **How the merged file is delivered** depends on which base won, and the
  difference matters:
  - **Project mode** → `--override-config`. The CLI reads the config's
    _content_ from the merged file but still records the project's own config as
    its path, so relative `build.dockerfile`/`context`/`dockerComposeFile` and
    local Features resolve where the project meant them to, and the container
    keeps the identity labels it has always had (VS Code still matches it).
  - **Zero-config** → `--config`, and the merged file is the config path for
    every purpose. `build.dockerfile` and `build.context` are rewritten to
    absolute paths into the materialized default tree, since a relative value
    would otherwise resolve into the cache directory beside the merged file.
- The **bundled default** is still materialized to a **content-addressed** cache
  dir, `~/.cache/devc/default-<key>/`, where the key is a hash of the bundled
  config tree and your
  [`templates/`](#default-overrides-configdevctemplates) overlay. Same inputs,
  same directory, and nothing is rewritten. Different inputs get their own
  directory, so two `devc` versions (or a `devc` and a program embedding the same
  library) cannot rewrite each other's config out from under it. A first write
  for a given key is staged in a sibling `.tmp-…/` and renamed into place, so a
  concurrent `devcontainer up` reading that config never sees a half-written
  tree.
- **The merged file's path is stable per project**, and that is load-bearing
  rather than tidy. The devcontainer CLI keys a container on
  `devcontainer.local_folder` + `devcontainer.config_file` and will not reuse one
  whose `config_file` differs — without removing it, even under
  `--remove-existing-container`. A config path that moved would strand a
  container per move, permanently.
- devc adds its own baseline Features (the
  [`devc-config` hook](#project-post-create-hook-devc-post-createsh) today) as
  the lowest layer, skipping any that your overlay or the base config already
  declares by name — so `:0` and a devc-pinned exact version never both install.
  Turn all of it off with the overlay's `"baselineFeatures": false`.
- **`devc up --print-config`** prints the merged config and starts nothing.
  Since the effective config lives in a cache rather than in the project, this
  is how you read what devc will actually run — including before the project has
  ever been started.
- **exec / attach** run via `docker exec` under `remoteUser` in
  `remoteWorkspaceFolder`. `remoteEnv` is not stored on the container — it is
  applied by the _client_ per connection (VS Code to its terminals,
  `devcontainer exec` to its child), so `docker exec` never sees it. `devc`
  therefore re-derives it from the merged config (one object; the overlay's own
  `remoteEnv` is already folded in) and passes `-e K=V` per entry. Values
  resolve `${containerWorkspaceFolder}`, `${localWorkspaceFolder}`,
  `${localWorkspaceFolderBasename}` and `${localEnv:VAR}`; other variables can't
  be resolved host-side and pass through literally. This is the one place devc
  substitutes variables itself — inside the merged config they are the
  devcontainer CLI's to resolve, which is why `${devcontainerId}` and
  `${containerEnv:…}` work there.
- **Every exec reaches the container the same way.** CLI commands and
  `devc web` alike carry `-u remoteUser`, the full `remoteEnv` and
  `-w remoteWorkspaceFolder`, built by one function (`dockerExecArgv` in
  `devc-core/container.ts`; a test fails on any other `docker exec` argv).
  `devc web` doesn't start containers, so it can't take these from
  `devcontainer up`. It gets them from `connectionFor` instead: the same
  merged config and `remoteEnv` derivation, with the workspace folder and
  `remoteUser` from `devcontainer read-configuration --container-id`. Its
  terminals are herdr-core's, login shells that read the environment devc writes for the
  container at start (`/etc/profile.d/devc-env.sh`, see the `devc-config` Feature), so they get
  the same `TZ`, `LANG` and `PROJECT_PATH` a `devc herdr` attach does.
- **The workspace mount is the git root, not `<PATH>`.** The CLI's
  `--mount-workspace-git-root` (on by default) mounts the nearest ancestor
  holding a `.git`. When that is an ancestor of `<PATH>` (a fresh project nobody
  has `git init`ed under a `~/code` that is itself a repo, say), every command
  that would _create_ the container (`up`, `build`, `attach`, `exec`, …) warns
  first and asks `Mount <root> anyway? [y/N]`. It asks only on create or
  rebuild: once the container exists, it is what you chose. Without a terminal
  it only warns. A config that sets `workspaceMount` (or uses Compose) is never
  asked about.
- **Git worktrees**: `up` passes `--mount-git-worktree-common-dir`. devc used to
  reimplement the CLI's own container-workspace-path algorithm to substitute
  `${containerWorkspaceFolder}` into `--mount` args; inside a config file the CLI
  resolves it itself, so that port is gone.
- After a successful `up`, the container is renamed to `devc-<basename>-<hash>`
  and its image is given a `<name>:latest` alias tag (both best-effort, never
  fatal).

`attach`/`claude`/`copilot`/`pi`/`herdr` also propagate the host terminal identity (`TERM`,
`TERM_PROGRAM`, `TERM_PROGRAM_VERSION`, `$TMUX`) and tint the terminal for the
duration of the attach so a container shell reads as visually distinct from a
local one.

### Herdr integration

A `devc attach`/`devc claude`/`devc copilot`/`devc pi`/`devc herdr` running in a
[Herdr](https://herdr.dev) pane shows the agent that is actually running
**inside** the container — `claude`, `copilot`, `pi`, `codex`, … — with
Herdr's own idle/working/blocked status, and
shows no agent at all when the container shell is sitting at a bare prompt.
No flag, no per-project config: it is driven entirely by environment,
gated on all of:

- **`HERDR_ENV=1`** — set by Herdr itself; devc does nothing outside a Herdr
  pane.
- **`HERDR_AGENT` unset** in devc's own environment. If you already run
  `HERDR_AGENT=claude devc attach` yourself, that keeps working unchanged and
  devc adds nothing — asserting a second identity in the same pane is
  undefined behavior in Herdr, so devc always defers to yours.
- **`DEVC_HERDR_AGENT` is not `off`** — the explicit opt-out.

When active, devc spawns two silent children beside the attach: a watcher
(`docker exec` polling the attach shell's `/proc/<pid>/stat` once a second for
its foreground process group) and a disposable **sidecar** process
(`devc __herdr-sidecar`) carrying `HERDR_AGENT=<kind>`, killed and respawned
as the container's foreground command changes. `DEVC_HERDR_AGENT=<kind>`
pins that kind for the whole attach instead — the sidecar is spawned once and
no watcher runs — the escape hatch for an agent devc's own mapping table
(`herdrAgentKindFor` in `herdr.ts`) doesn't know.

Herdr's own detection manifests keep deciding **state** (idle/working/blocked)
from the pane's terminal output, exactly as they do for an agent run on the
host — devc only ever asserts **identity**. Nothing here writes to Herdr's
config.

### `devc web`: browser UI for devcontainer terminals

`devc web` serves one page, on `127.0.0.1` only, for the terminals running
**inside** every running devcontainer. It prints exactly one line,
`devc web: http://127.0.0.1:48228/#token=…`, opens the page in the default
browser, and runs until Ctrl-C. To open it elsewhere, use that URL (the
`#token=` part included). The browser is opened through a one-time
`/open/<nonce>` link that redirects to the URL, so the token never appears in
the opener's command line; without a display (Linux with no `DISPLAY` or
`WAYLAND_DISPLAY`) nothing is opened. `--no-open` skips it. Every run mints a new token and keeps it only in
memory, so a URL printed by an earlier run never works again; restarting
`devc web` is how to revoke one. Nothing
is published from any container: the host server finds devcontainers with
`docker ps` + `docker events`, and the terminals are
[herdr-core](https://herdr.dev)'s. **devc web needs `herdr-core` on this machine** (on your
login shell's `PATH` or in `~/.local/bin`; install it with
`curl -fsSL https://releases.herdr.dev/core/install.sh | sh`) and the `devc-config` Feature in
each container (devc adds it). Each running container is a **machine** of this machine's
default herdr-core core, named `devc-<folder>-<hex6>` (one per project folder, so it survives
rebuilds), which devc web adds when it first sees the container; the core reaches it through
`devc __hc-via` (`docker exec`, argv only). A container's terminals are herdr-core terminals on
that machine, so the Herdr app (or `herdr-core` itself) lists and attaches the same ones: they
keep running when devc web stops. `devc down` keeps the machine for the next start; `devc
prune` removes the machines of containers that are gone. devc web follows the core's events,
and polls its machines every 5 s. Every terminal devc web starts carries `devc.*` labels (its
environment, its repo, its title), so the Herdr app can group them.

- **Sidebar:** each repo or worktree of a container is a **repo card**: its
  name, branch and git mark on top (**● N** changes to commit in its working
  tree, staged, unstaged and untracked together, red while any are in conflict;
  **↑N** commits to push and **↓N** to pull against its upstream (with no
  upstream, **↑N** counts the commits on no remote branch: what a push would
  publish, so a `gh-push` branch shows it too), or nothing when there is
  nothing to commit, push or pull; the tooltip has each count). The ● count comes from `git
  status` run inside the running container (never on the host, which would run
  the repo's own config), or directly for a project on this machine. A repo is
  read again only when it may have changed: a file under its folder changes
  (watched on the host, so edits made in the container count), an agent there
  finishes a turn, devc stages, commits or pulls in it (read at once), or every
  5 minutes as a sweep. Reads wait 2 s after the last change and at least 15 s
  (or 5× the last read's time) after the repo's previous read, run only while a
  page or devc-desktop is connected, and stop git in a container after 10 s.
  **↑N** and **↓N** are counted on the host every 15 s (a stopped project's
  repos every 2 minutes), and at once, ahead of the others, for a repo devc
  just committed, fetched, pulled or pushed in. Only the repos a page shows
  are kept current: In use's cards, and every repo while a Projects section is
  open (the page's own, or devc-desktop's Containers pane). With Projects
  folded, a repo not in In use has its ↑/↓ counted every 2 minutes and its ●
  not read at all (a change only marks it), and both are read at once when it
  comes into view. **↓N** is what the repo's
  own `origin/<branch>` has and the branch doesn't, ready to pull. A **faded
  ↓N** (or **+N** after it) is what only the host has seen on the remote so far,
  from its own fetch every 5 minutes. **Fetch** (the card's right-click menu, or
  a click on the faded mark while Pull isn't offered), offered only while there is such a mark, moves the
  repo's `origin/<branch>` to what the remote has now: the host fetches the
  remote into its own mirror with its credentials, and the repo's git fetches
  that from a bundle inside its environment, so the host never runs git in the
  repo. It merges nothing and leaves the working tree alone. **Pull** (the menu,
  or a click on **↓N** or, while Pull is offered, on the faded mark too: one
  click brings the commits in), offered only while the branch is behind and has nothing
  to push, is a Fetch and then `git merge --ff-only` in the project's
  environment: never a merge commit, rebase or stash, and git refuses one that
  would overwrite an uncommitted change. It is refused while an agent in the
  project is working, and when the branch has diverged (**↑N ↓N**: merge or
  rebase in the project). A branch that tracks anything but `origin/<branch>`
  (another remote, a fork's URL as `gh pr checkout` writes it, or another
  name: a PR under review) also offers **Reset to `<upstream>`** while there is
  something new there, such as after the PR's author rebased: it asks first,
  saying how many of the branch's commits it drops (git's reflog keeps them),
  then fetches and runs `git reset --keep`, which keeps uncommitted changes and
  stops when one is in a file it changes. A page served with `--live` or
  `--live-yolo` may not reset (devc-desktop may). For a branch that tracks a
  fork's URL, the repo has no remote-tracking ref: Fetch is the host's alone,
  and Pull and Reset hand the repo the commits with `git bundle unbundle`, which
  moves no ref. **Push** (the menu) and a click on **↑N** are one
  action, offered together or not at all. With the container's own `gh-push`
  grant (the container running, `devc up --bridge-allow gh-push` on that repo,
  its pinned branch checked out) it runs `devc-bridge gh-push --repo <path>`
  inside the container with no confirmation, because it is exactly what the
  container's agent can already run: the same grant, and every refusal (the
  default branch, a change under `.github/workflows` or `.github/actions`, an
  LFS pointer, a push that is not a fast-forward). The server re-reads the
  policy for every push and never takes the page's word, so it works under
  `--live` and `--live-yolo` too. A toast shows `gh-push`'s `pushed: …` or
  `up to date: …` line, and **↑N** clears once devc web has looked at the
  remote again. Without `--live` (the built-in page), every other Push is
  devc web's own: Push with no grant that applies (none, the container
  stopped, another branch checked out, or a project on this machine) shows the
  repo's spinner while it reads the remote, then a push dialog with what `devc git push-plan` reports (branch → remote, the
  commits, and warnings for the default branch, workflow changes, a
  non-fast-forward and an LFS pointer, the last two leaving **Push** greyed
  out), and its **Push** pushes that plan's SHA from the host as `devc git
  push --sha` does (`push_plan`, `push_user`); a commit made since fails with
  the branch moved. When `gh-push` refuses something only you may waive (exit
  3), the same dialog opens, its first line saying what `gh-push` refused.
  Under `--live` the page can't do that: the refusal goes to devc-desktop when
  it is connected (the toast reads `needs your confirmation in devc-desktop:
  <reason>`, and you confirm the push in its HOST drawer), and Push with no
  grant asks devc-desktop directly. With neither, or when the branch tracks
  something other than `origin/<branch>` (Push publishes `origin/<branch>`),
  **↑N** is read-only and its tooltip says why. A spinner shows over the mark (the counts fade
  under it, so nothing on the row moves) while a fetch, pull or push
  runs, and a toast if it can't. A card's **Commits** button (never **↑N**)
  shows the branch's history on a colored rail: hollow dots to pull, solid dots
  local only, and small muted dots for what is pushed, each group under its own
  heading (**To pull**, **Local only**, **Pushed**) that a click opens or closes
  (**Pushed** starts closed; the card remembers each). The Commits section shows
  above the pull request's. The rule between two open sections drags to size
  the one above it, as a split pane does, even past its content (a
  double-click resets it); a plain rule separates the
  card's terminals from its first open section. It needs no bridge
  grant, and works for a stopped container: it reads the host's mirror, with the
  ↑↓ counts' upstream when the branch has one. With none, pushed means on a
  remote branch the repo tracks, or on `origin/<branch>` as the host finds it
  (checked every 5 minutes while open), so a `gh-push` shows, though it moves no
  ref in the repo. A click on a commit lists the files it changed (a merge's
  against its first parent), and a click on a file opens its diff in a
  read-only diff tile (`<file> · <short sha>`), also read from the mirror:
  Whole file, Hide whitespace, split view, Find, and hover and go to definition
  (see **Language servers**) work there, and there are no
  review threads, comments, Viewed or Ask agent. While the git mark shows
  **● N**, the section opens with a commit message box, then the working tree's
  changed files in two more such groups, beside the history's: **Staged** (the
  index against `HEAD`) and **Changes** (the working tree against the index;
  `new` for an untracked file, **U** for a conflict). A click on **● N** itself
  opens the **Commits** section with both groups open (and, with all that open,
  closes the section). A
  file staged and then edited again is in both. A click on a file opens its
  diff in the same tile (`<file> · staged` or `<file> · changes`), which reads
  itself again every 15 s while the page shows. A file's **+** / **−** (or its
  right-click **Stage** / **Unstage**) moves it between the groups, and each
  group's header stages or unstages them all; staging a conflict marks it
  resolved. **Commit (n)** commits what is
  staged, never the rest, with the repo's own hooks: when one refuses, its
  output shows under the box and the message stays. Unlike the history, these
  are read and run by git in the project's container or host session, never in
  the host's mirror, so they need the project running. Below the header are its
  terminals (its tiles, then every
  pane in it no tile shows, shells too); terminals outside every repo get a
  card named after the container. A card's header buttons show its past agent
  sessions (a repo in several containers lists the same ones on each container's
  card, resumed in that container; a session open in a terminal is on none of
  them, its terminal's row stands for it), its pull request and its files under its terminals, and open a new
  terminal or task there; those open under the card until you click their
  button again or click the header, which closes them all; each scrolls in a
  box of capped height, so a long one doesn't stretch the sidebar. While **In
  use** holds one container, its open sections are uncapped instead: they grow
  until **In use** is full, then shrink alike, each scrolling on its own. Under
  **Projects**, a worktree's card is indented under its repo's, joined by a
  rail, and hidden until shown; with nothing open, a click on that repo's header
  hides or shows them (its chevron, on the left, points down while they show).
  The heading's **Collapse all** hides them again. **Create Worktree…** (a repo
  card's right-click) makes `<repo>.worktrees/<folder>` beside the repo. Its
  **Branch** tab lists the repo's local branches and `origin`'s (the default
  branch's first; _checked out_ marks those in a worktree): pick one to start
  from, and **Branch** takes its name (`feature/x` for `origin/feature/x`), the
  folder following it, `/` as `-`. Type another name there for a new local
  branch from it. **Pull request** lists the open PRs (`gh pr list` on the host)
  of the repo they are opened against: the remote `gh repo set-default` chose
  (`remote.<name>.gh-resolved = base`), else `upstream`, else `origin`, so a
  fork checked out as `origin` with the real repo as `upstream` lists the real
  repo's PRs. A PR's branch defaults to `pr-<n>`, except a same-repo PR on
  `origin`, which takes its own name. The note under the form says what
  **Create** will do: check a branch that exists locally out as is (never
  reset), create a remote branch (or a same-repo PR's on `origin`) under its own
  name tracking `origin/<branch>`, create a PR's branch tracking its head (a
  same-repo PR on another remote as `<remote>/<branch>`; a fork's as
  `<owner>:<branch>`, at the fork's URL, as `gh pr checkout` sets it up), so
  **Pull** and **Reset** bring in what its author pushes next, or create a new
  branch with no upstream; or what
  stops it, such as a branch checked out in another worktree (give it another
  name). It is on every main checkout's card and on each of its worktrees'
  cards, where it makes a sibling (the main repo must be listed in the same
  container), and on their **In use** stand-ins' right-click (as **Delete
  Worktree…** is on a worktree's). It works while the repo's environment runs
  and has `<repo>.worktrees` beside `<repo>` (the same names, side by side, in
  the container too: mount the `.worktrees` folder as its own row); otherwise it
  is greyed out, and its tooltip says which
  of those is missing. The host fetches
  the commits into its mirror and hands them over as a bundle, and the repo's
  git runs `git worktree add --relative-paths` in its environment (git 2.48 or
  newer there), so the `.git` pointers resolve on the host and in the container
  alike. Relative worktrees need `extensions.relativeWorktrees` (and
  `core.repositoryformatversion = 1`) in the repo's config, which the host sets
  in place before the first one, as git would but without its rename; from then
  on **git older than 2.48 refuses the repo** (`unknown repository extension`),
  so the host's own git must be 2.48 or newer too (Apple's bundled git is not:
  use Homebrew's). A tracking branch's upstream is written by the host into
  the repo's `.git/config` in place (not by rename, so git protection's
  read-only mount keeps covering it). The new card shows under its repo's in every running environment that
  mounts the folder; nothing is added to the projects list and no container
  starts. **Delete Worktree…** on a worktree's card runs `git worktree remove`
  there and never deletes its branch. It is refused while the worktree is a
  project of its own or an agent in it is working; with uncommitted changes it
  asks you to tick **Discard N uncommitted changes** (`--force`), which a page
  served with `--live` or `--live-yolo` may not do (devc-desktop may).
  Anywhere else, with nothing open, the
  header's click does nothing. A card is **active** while it has a tile or an agent no tile
  shows (past sessions don't count): active cards are under **In use**, each container's in a
  card under its name, most urgent agent first (blocked, done, working, then idle; cards with no
  agent last, ties in layout order) and re-sorted as statuses change; the rest are under **Projects**, in their container's
  card, after its header and before its **Files** row (the container's own
  filesystem from `/`). There, an active card keeps its place as a dashed,
  muted stand-in with an **In use** link: a click scrolls to its card in
  **In use** and flashes it. A repo's worktrees stay indented under its
  stand-in, whose click hides or shows them as its card's header does (its
  **In use** link still scrolls). **Pin to In use** on a card's (or its
  stand-in's) right-click keeps it active with nothing open in it, marked with
  a pin after its name; **Unpin from In use**, or a click on the pin, lets it
  go. Pins are saved with the sidebar's state in this browser, and a pinned
  card shows while its container is listed. **Tag…** on a card's right-click
  (in a page with **In use**, so not devc-desktop's Containers pane) gives it
  one tag, shown as a chip after its name; the menu also offers the tags
  other cards have, and **Change tag…** / **Remove tag**. Tags are saved with
  the sidebar's state in this browser, by card. A repo mounted in two containers has a card in each,
  each listing its past sessions. Click a tile or pane row to bring it
  forward. Click a container to collapse it; a collapsed one shows its most
  urgent agent status. A repo is named by its path under `/workspaces` in the
  container (`tools/devc-tools`), else by its folder's name. The window title follows the
  active tile: `<repo>:<branch> — <title> — devcd`, where `<repo>` is the
  folder name of the repo its terminal's current directory or its file is in (a
  worktree's main repo; the project's name outside every repo), `<branch>` is
  that folder's branch as last read, and `<title>` is the title the terminal's
  program sets (an agent's, as it works), as the tile's tab shows it. Which rows are open is remembered per browser; hover the **Tasks** or
  **Containers** heading for **Collapse all**, which closes every row under it,
  at every level; a click on either heading folds the whole section. The rules
  between Tasks, In use and Containers drag to resize them (double-click one to
  reset); the sizes are remembered per browser. Containers devc web cannot reach are grouped
  under **Not running** at the bottom, saying why (`no herdr-core`, `herdr-core too old`,
  `unreachable` or `error`, the details on hover); hover one for its play button and **Retry**,
  which asks the core again, adds the container's machine again and reconnects. The same group
  lists **projects** whose container is stopped or was never created: every
  folder you added with **+** or a devc command started, kept in
  `~/.config/devc/projects.json` until you remove it. Hover one for its play button, **Start container** (the same start as `devc attach`,
  with its output under **Show output**; when this machine has `herdr-core`, the start runs in a
  terminal of its herdr-core session `devcd`, started if need be, so it carries on if devc web
  restarts, and a devc web started again while it runs shows it as starting, its output from the
  top, and follows it rather than starting another; a page opened mid-start gets the output so
  far; without `herdr-core` it runs inside devc web); right-click any project for **Stop
  container**, **Remove container** (as `devc down`: stopped, then deleted)
  and **Remove project** (it leaves the list; offered once it has no container
  and isn't running, and nothing is kept about it); hovering a running container's row shows a
  trash button for **Remove container** left of its stop button, the **+** on the Containers
  heading adds a folder, and its refresh button lists the containers,
  projects and running containers' repos again (after cloning a repo in a sandbox, or for a
  change devc web missed). A devcontainer's repos are its project folder and those mounted
  into it: one cloned elsewhere in it is not listed. A tile whose project is down offers **Start
  container**. While a Stop or Remove container is on its way, the row says
  `stopping…`, `removing…` or `starting…` with a spinner and its buttons wait; the refresh button
  spins until the lists are read again. An action from a menu (a new terminal, **Open in
  editor**, **Open in Code**, **Reveal**) shows the progress pointer until it answers, and the
  same one again meanwhile does nothing.
- **Menus:** every right-click menu puts its items in the same groups, in the
  same order, a divider between them: **Preview**; every **Open …** (in this
  page, then a terminal: **Open terminal here**, **Open Host Terminal…** (for a
  [remote sandbox](#sandboxes-on-another-machine), on its machine), then
  **Open in Code**, **Reveal in Finder**, **Open in browser**, **Open on
  GitHub**, **Open KEY in Jira**); what acts on the thing (**Save**,
  **Reload**, **Stage**, **Push**, **Start**/**Stop**, **Ask agent…**); a
  repo card's worktrees (**Create Worktree…**, **Delete Worktree…**); what
  makes something new (**New task here…**, **New file…**, **Split**); **Copy …**; this page's own state (**Pin file**, **Tag…**, **Pin
  to In use**, **Keep open**, **Reveal in …**, **Zen mode**); **Rename…**;
  and last, closing and removing (**Close**, **Close terminal…**,
  **Delete…**, **Remove container**, **Unpin file**). Text menus (in a file,
  a diff or a terminal) put the clipboard first. Right-click a tile (its tab,
  or its row in a repo card) for **Split vertically** (a new terminal to its
  right), **Split horizontally** (below), **Open terminal in this stack** (with
  the **Open …** items), **Rename…**, **Close** (the tile only) and **Close terminal…** (ends the
  process and closes every tile showing it); a terminal's also has **Open in
  Code**, on the repo its current directory is in (none outside every repo).
  Stacks, rows and columns offer a new shell inside them; a pane row in In use
  offers **Open in new tile**, **Reveal in Layout**, **Rename…** and **Close
  terminal…**. A project's row, in Projects or Containers, has its folder's
  items too. A new shell is
  its own herdr-core terminal, labeled with the repo its folder is in (the deepest one; a
  folder in no repo uses the project's own repo), so the Herdr app can group terminals by repo.
  The focused tile's terminal is told it has focus (and the one before it that it lost it) over
  its stream, as the Herdr app does.
  Hovering a tile's row shows **×** to close the
  tile (and, on a terminal's, a trash button left of it to kill the pane);
  hovering a pane's row shows a trash button to kill it.
- **Open in Jira:** with `"jira"` in the [global config](#the-global-config),
  a branch that holds an issue key (`feature/AB-12345-fix`) offers **Open
  AB-12345 in Jira** wherever devc web shows that branch: a terminal (right-click
  inside it, its tab or its row in a repo card — the branch of the repo it is
  in), a file tile (its file's repo) and a repo card's header. Up to three
  keys per branch, each its own item; it opens in your browser.

  ```json
  {
    "jira": {
      "pattern": "AB-\\d+",
      "url": "https://acme.atlassian.net/browse/{key}"
    }
  }
  ```

  `pattern` is a JavaScript regular expression for one key (`"(?:AB|CD)-\\d+"`
  for several projects), matched case-insensitively where no letter or digit
  adjoins it; the key is upper-cased. `url` is an http(s) URL in which `{key}`
  is replaced. Edits apply without a restart; a bad value prints a
  `devc web:` message and turns the items off.
- **Tiles:** click a pane to show it (bringing its tile forward if one already
  shows it, else opening it in the focused tile; Ctrl/⌘-click always opens a
  new tile), or drag it from the sidebar onto any tile's edge (a new split) or
  tab strip (a new tab in that stack). Drag a tile's tab to move it; rows,
  columns and tab stacks nest to any depth, the dividers resize, and each tab
  can be maximised or closed. A stack's tabs that don't fit scroll sideways
  (the wheel or a trackpad swipe over them), and the active one is scrolled
  into view; holding a dragged tab near either end scrolls them that way. The same pane may be open in several tiles. Tiles
  are the browser's own layout
  ([Golden Layout](https://github.com/golden-layout/golden-layout), vendored)
  and never change herdr-core's. The layout is kept in the browser's
  `localStorage`; a tile whose pane has since closed shows "Pane gone".
- **Filter:** the box under the sidebar header filters what the sidebar shows:
  a row whose text has every word typed (in any order and case) shows with
  everything under it, and the rows above it; section headings always show.
  A folded container (or **Not running**, or a repo's hidden worktrees) opens
  while one of its repo cards (or projects) matches; past repo cards, only
  what is open is searched. It filters the Projects section too, also where it
  is drawn apart from the sidebar: devc-desktop's Containers pane, or a
  `/containers` page with the same view id as the `/sidebar` page.
  **Escape** empties the box, **↓** steps into the rows.
- **Zen mode:** the corners button at the tiling area's top right (over the
  top-right tile's header; in zen mode, shown on hover), a tile's menu, or
  **Ctrl+Alt+Z** (**⌘⌥Z** on a Mac, even while a terminal has focus) turns it
  on or off. It shows the focused tile alone, filling the tiling area with no
  tab header or frame; it follows the focus. The layout under it is kept, and
  comes back when zen mode is turned off. Zen mode is the tiling area's alone:
  the sidebar is left as it is. It is off by default, except on `/main` alone
  (as in a VS Code webview), and kept across reloads, separately for `/main`;
  `?zen=on` or `?zen=off` in the page URL starts the page that way without
  saving it.
- **Connection:** the dot at the right end of the status strip across the foot
  of the page (the sidebar header on `/sidebar`) is green while the page is
  connected to the server, red while it is disconnected (it reconnects by
  itself) and grey while connecting; its tooltip says which.
- **Split pages:** besides `/` (the whole page), `/sidebar` is the sidebar
  alone, `/main` the tiles alone and `/containers` the sidebar's
  **Projects** section alone (each also under `/safe/`). Pages with the same
  `view=` in the URL hash (`#token=…&view=<id>`) work as one: what a sidebar or
  Containers page opens shows in `/main`, **Reveal in Projects** reaches
  `/sidebar` and `/containers`, and a `/containers` page shows the cards
  `/sidebar`'s **In use** has as links to them there, pinning and unpinning
  through it. `/sidebar#…&containers=external` leaves its own Projects
  section out (devc-desktop shows its own below it). `#…&sidebar=shown` (on
  `/sidebar`) or `hidden` (on `/main`) draws the corner toggle that hides or
  shows devc-desktop's left column, in the top-left corner as on `/`; the app
  does the hiding. `/main#…&host-slot=<id>` (devc-desktop's **New Host Tile**)
  adds a `host` tile: inside devc-desktop the page draws the host terminal
  itself, through `/main`'s preload (`window.devcHost`), never through the
  server, and the app checks every call. Without `--live`, its tab
  reads like a terminal tile's: its folder (or the agent's name for it), the
  terminal's title, the agent's status, and its repo and branch with `host`
  where a terminal tile names its container. devc-desktop posts those facts
  (`POST /desktop/host-tiles`, the desktop token) and the server hands them to
  the page (`host_tiles`), keyed by slot id: never the app's herdr-core session or a
  terminal address, and nothing under `--live`, where the tab just says `host`. In a
  browser (no `window.devcHost`) the tile shows _Host terminal — not running
  here_; close its tab. A shell that is over says so in the tile. Inside devc-desktop the tab has a trash button,
  and In use lists the host tiles under **Host terminals**, each with a trash
  and a ×: the × closes the tile only (the shell keeps running), the trash asks
  the app, which confirms before it ends the shell. `/main#…&open-host-file=<path>[&open-line=<n>[&open-column=<n>]]`
  (devc-desktop's Cmd/Ctrl+click on a file path in a host terminal) opens that
  host file in the viewer when it is in one of the projects' repos
  (`locate_host_file`), and says _Can't open <path>: … outside every project's
  repos_ otherwise. Several `/main` pages can share a view: each but the
  first names itself with `#…&main=<id>` (devc-desktop's tile windows). The
  sidebar then lists every page's tiles, opens what it opens in the `/main`
  focused last, and reaches a tile in whichever page shows it.
  `/main#…&windows=1` (devc-desktop only) adds **Move to New Window** to a
  tile's tab menu and moves a tab let go outside the page to another window;
  `#…&open-tile=<payload>` opens a tile moved from another window. `#…&theme=<name>` (devc-desktop's **View → Theme**: `slate`, `graphite`,
  `green`, `teal`, `blue`, `purple`, `amber` or `red`, from `lib/themes.js`) colors any page; without
  it, the page keeps its own colors (Slate). Every theme has a dark and a light
  palette, chosen by `prefers-color-scheme` and switched live: the OS's setting
  in a browser, **View → Appearance** in devc-desktop. Container terminals and
  the file viewer follow it. A right-click menu closes
  when another page or view takes the focus, and scrolls when it is taller than
  the window.
- **Sidebar scope:** the pill in the sidebar header picks what the sidebar
  shows: **all** (lines), everything; **container** (cube), **Tasks** and the
  focused tile's container box with its in-use repo cards; **repo** (card),
  **Tasks** and the focused tile's repo card alone; or **agents** (sparkle),
  **Tasks** and every repo card with an agent in it, whatever its status, across
  containers, most urgent first (host tiles are left out). Click one, or use the
  arrow keys while it has focus. Scoped, the Projects section, the **In use**
  heading and pinned files are hidden; the box follows the focused tile (or, for
  **agents**, the agents as they start and stop), and is as tall as what it
  holds, up to the bottom of the sidebar; past that, its cards' open sections
  (files, pull request, past sessions) shrink alike, each scrolling on its own.
  Clicking a pane in the card switches the tile shown. The scope is kept across
  reloads; `?scope=all`, `container`, `repo` or `agents` in the page URL starts
  the sidebar that way without saving it.
- **Grouping:** the pill after the scope pill picks how **In use** groups its
  repo cards, one option lit at a time (click one, or use the arrow keys while
  it has focus). **None** (one box with lines): every card shares one box, most
  urgent agent first whatever its container, each card naming its container
  after its branch. **Container** (two stacked boxes): a box per container
  under its name, as at first. **Tag** (a tag): a box per tag, in order of its
  most urgent card, with untagged cards last under **Untagged** (cards there
  show no tag chip, and name their container). **Repo** (a branch): a box per
  repo under its name, holding its card and its linked worktrees' cards,
  whatever container each is in (a card outside every repo goes in its
  container's box). By container, a click on a box's name hides its cards
  with nothing running in them (no tile, terminal or agent: pinned ones, say),
  or shows them again; the rest always show, by the same rule as a card's color.
  The name then has how many are hidden (`+2`) and their git marks, and a hidden
  card shows while the filter matches it. A box with no such card has no
  chevron, and scoped to **container** or **repo** the box never folds. A
  container's box name has the container's right-click
  menu, as its Containers row does: **Open terminal here**, **Open Host
  Terminal…**, **Open in Code**, **Reveal in Finder**, **New task here…**,
  **Copy path** and **Stop**, for the folder it mounts as its workspace. Kept
  across reloads, in every scope.
- **Input:** keys go through as typed. A multi-line paste is sent as one
  bracketed paste, so a shell or agent prompt does not submit each line. The page's terminal
  is a full emulator fed the program's own output: when the app tracks the mouse, clicks,
  drags and the wheel go to it in its own mouse mode, except a right-click, which opens the
  tile's menu (the same one as its tab), and **Shift+drag**, which selects locally and copies.
  Otherwise a drag selects and copies, and the wheel scrolls the terminal's scrollback (1000
  lines; attaching replays it). The emulator's own answers to the program's queries go back
  marked as such, not as typing. A program that turns on the kitty keyboard protocol (Claude
  Code does) gets **Shift+Enter** and **Ctrl+Enter** as the protocol encodes them
  (`CSI 13;2u`, `CSI 13;5u`), so Shift+Enter makes a new line in Claude Code rather than
  submitting. The rest of the protocol is not implemented: other keys send their usual bytes.
- **Copying a wrapped command:** a plain drag copies the text under it (a
  shell's shows as selected while you drag; an app that draws its own
  selection, Claude Code included, shows its own), with a
  line break wherever the app wrapped it: agent TUIs, Claude Code included,
  wrap text themselves, so a long command they print pastes as several lines
  (a line the terminal wrapped at its edge copies as one). After such a drag,
  the terminal's right-click menu has **Copy as one line**, which copies it
  again with each row trimmed and the rows joined by a space, or by nothing
  where a row ran to the terminal's last column (a long word cut there).
- **Copying a quote:** Claude often puts a snippet or a message to pass on in a
  Markdown quote, which Claude Code draws with a bar (`│`) down its left side,
  so a drag would copy the bar on every line. In an agent's terminal, a drag
  whose every line has the same bar (`|`, `│`, `┃`, `▎` and the like) in the
  same column copies without the indent before the bar, the bar, and one space
  after it (the rest of each line's indent stays); its right-click menu then
  has **Copy with quote bars** for the text as drawn, and **Copy as one line**
  joins the lines without their bars. In other terminals the drag copies the
  bars, and the menu has **Copy without quote bars**. Lines Claude Code wrapped
  stay separate lines.
- **Images for agents:** paste an image into a terminal (a screenshot copied
  with ⌘⌃⇧4 on a Mac or Win+Shift+S on Windows), or drop image files on it, and
  devc web writes each one to `~/.cache/devc/images/` where the terminal runs
  (the container, or this machine), readable only by you, then pastes the
  paths into the terminal. Claude Code attaches a pasted image path as an
  image. PNG, JPEG, GIF and WebP up to 20 MB; images older than 7 days are
  removed at the next one. When the clipboard has text too (a spreadsheet's
  copy does), the text is pasted.
- **Files and editing:** click a file to open it in a file tile, with syntax
  highlighting, search (Ctrl/⌘+F) and folding. While the project's container
  runs, the tile is an editor too: type, and **Ctrl+S** (**⌘S** or **Ctrl+S** on
  a Mac) saves, with a "Saved" toast. Its tab shows **●** until then, and editing a preview tile keeps it open. A save is
  written inside the container as its remote user, in place (owner and mode
  are kept). If the file changed on disk since the tile read it, you are asked
  before it is overwritten. A file tile follows its file: when it changes on
  disk (an agent's or your editor's edit, in the container or on this machine)
  the tile shows the new text in place, keeping where you were; a repo file is
  watched on this machine (edits in the container reach it through the bind
  mount), a container's own file is checked when its tile is shown or focused
  or the window comes back. With unsaved edits the tile shows **Changed on
  disk** with **Reload** and **Keep mine** instead. **Reload** is also on the
  tab's menu and when you right-click the text. Reloading or closing a tile
  with unsaved edits (its tab's ×, or **Close**) asks first, and so does
  leaving the page. While
  the container is stopped, the tile is read-only. Right-click a file for **Open in editor**, which runs
  `$EDITOR` on it in a new terminal named after the file (unset, the first of
  `micro`, `nano` and `vi` that the container has). Right-click a
  folder, a repo or a container's **Files** row for **New file…** or **New
  folder…**: type the name in the row that opens under it, Enter creates it
  (Escape cancels), and a new file opens in the editor. Entries are created
  inside the container as its remote user, so they have the owner the editor's
  saves will have; a name that is already taken is reported under the row. The
  container must be running. **Rename…** (the name is edited in place) and
  **Delete…** (after a confirmation; a folder goes with everything in it) are on
  every file and folder below a root, and run in the container the same way. An
  editor's terminal is named after its file, in the sidebar and on its tab. A
  container's **Files** row lists `/workspaces` and the remote user's home first,
  each a folder of its own, then everything under `/`. Every file and folder
  under a repo or **Files**, and the repo and **Files** rows themselves, offer
  **Copy path** (the host path), **Copy container path**, **Open in Code**,
  which runs VS Code's `code` on the host path (on macOS without `code` on
  `PATH`, the app itself), and **Reveal in Finder**, which shows the entry
  selected in the host's file manager (**Reveal in File Explorer** on Windows;
  **Open containing folder** on Linux, which tries the desktop's file manager
  over D-Bus and falls back to `xdg-open` on the folder). Each is there when its
  path is known: a container file has a host path only under a bind mount, and
  opens in Code or reveals only inside one of the project's repos. Menus group
  their items with dividers. Hovering shows the host path (a container file
  also shows its container path). See
  [Editing in a terminal](#editing-in-a-terminal) for the editor.
- **New file:** **⌘N** on a Mac opens an untitled draft in the focused stack.
  A browser tab keeps ⌘N and Ctrl+N for itself, so **Alt+Shift+N** does the same
  anywhere; so does **New untitled file** on a tile's or stack's right-click
  menu. A draft's text survives a reload (it waits in this browser's
  `localStorage`), and closing one that holds text asks first. **⌘S** (**Ctrl+S**)
  asks for a running project, a repo and a path, then writes the file and turns
  the tile into an ordinary file tile, with its language's highlighting. The
  folder must exist; an existing file is overwritten only if you confirm.
- **Find a file:** **⌘P** on a Mac (**Ctrl+Alt+P** elsewhere; Ctrl+P stays the
  terminals' previous-history) opens a palette over the page that finds a file
  in the focused tile's repo by fuzzy name: basenames that match best come
  first, with the matched letters highlighted. **↑/↓** move, **Enter** opens the
  file in the preview tile and **⌘Enter** (**Ctrl+Enter** elsewhere) to the
  right; **Escape** (or the shortcut again) closes it. With nothing typed it
  lists the repo's open files, then the ones you last opened from it. Files come
  from the repo folder on the host, without `.git` and what the repo's
  `.gitignore` files and `.git/info/exclude` ignore, and without nested repos
  and worktrees; a stopped project's repo works too. Only the page at `/` (and
  devc-desktop) has it, not the VS Code embedding.
- **Language servers:** while a file tile can edit its file (the container is
  connected), a `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`,
  `.py`, `.pyi` or `.java` file gets completion, hover, signature help,
  diagnostics (underlined as you type; as in VS Code, a use of a deprecated
  symbol is struck through and unused code is faded, when the server marks
  them), **F12** (go to definition, opening the
  file in a tile), **Shift+F12** (references, listed for the files open in the
  page) and **Shift+Alt+F** (format), from a language server running **inside
  the file's container**. Rename is not offered. A container serves a language
  only when it has that language's launcher, `devc-lsp-<language>`, on the
  remote user's `PATH` (a language Feature installs it: the
  [`typescript-lsp`](../features/typescript-lsp/README.md) Feature for
  TypeScript and JavaScript); without one the tile is a plain editor and
  nothing is shown. The server starts on the first such tile
  and is shared by every tile, page and browser on the same project root (two
  worktrees are two roots); a second tile of the same file in one page stays a
  plain editor. A small status line at the tile's bottom right shows
  `<Language>: starting…`, progress (`Java: Importing projects… 70%`), or
  `<Language> language server stopped: <reason>`, and is hidden while the server
  is ready and idle; hovering it shows the server and its root. Files changed
  outside the editor (by an agent, say) are watched from the host and sent to
  the server. The tile menu has **Restart language server** and **Language
  server settings…**, which shows the detected root and server, and for a repo
  file sets its project's **Root** (detected, or a folder from the checkout
  down to the file's) and the launcher's options. They are saved on the host in
  `~/.config/devc/repos/<name>-<hash>/language-servers.json`, shared by every
  worktree of the repo (nothing is written into the repo or the container), and
  a change restarts the servers it affects; **Reset to detected** removes the
  project's entry. A server stops 30 minutes after its last tile closes
  (`DEVC_WEB_LSP_IDLE_MS`, read when devc web starts, overrides that in
  milliseconds), and when its container stops. A diff tile (a pull request's,
  a commit's from the history, or an uncommitted change's) also gets hover (its
  code highlighted as a file tile's is), **Ctrl/Cmd+click** go to definition
  and the struck-through deprecated uses and faded unused code (no other
  diagnostics) on its added and unchanged lines, from the same server, given the file as it
  is on the diff's new side (the PR's head, the commit, or the index or working
  tree), so the diff's lines match whatever the checkout holds; deleted lines
  get nothing. The project's other files are read as the checkout has them, so
  in an older commit's diff a type or definition from another file can be off.
  While a tile holds the file with other text (edits, saved or not, or a
  checkout not at the PR head), the diff works against that text on the lines
  it has unchanged; a line changed there says so instead. The marks are left
  out then (until a hover opens the diff's own text again). After a go
  to definition (either kind), **Go back** returns to where it was asked from
  (the file at its cursor, or the diff at its scroll, reopened in the preview
  tile if it has since been closed or replaced) and **Go forward** returns to
  where Go back left: **Ctrl+-** and **Ctrl+Shift+-** on a Mac, **Alt+←** and
  **Alt+→** elsewhere (as in VS Code), or a mouse's back and forward buttons,
  while a file or diff tile has focus. The page keeps the last 50 places, until
  it reloads. See
  [Language server launchers](#language-server-launchers) for the contract a
  launcher implements.
- **Asking an agent about a file:** a file tile or a pull request's diff tile
  in one of a project's repos (a container file inside a repo too) has an
  **Ask agent** button on its tab, also **Ask agent…** in its menu and in the
  menu a right-click on its text opens (which also has Copy, with Cut and
  Paste while a file tile is editable and Select all in a file tile;
  **Shift**+right-click gets the browser's own menu). It asks
  for a question and where it goes: an agent already running in a terminal
  at the repo, one of the repo's past sessions (resumed on the question, or
  prompted where it is still running), or a new Claude, Copilot or Pi session
  started at the repo. The picker starts on the one last asked from that repo.
  What is selected in the tile goes with the question, after it, with where
  it is: its line numbers and, unless it spans whole lines, the columns of
  its first and last characters (`line 14, columns 2–4`; `from line 3,
  column 5 to line 5, column 2`). In a diff tile a line is the new file's;
  a deleted line is named as the old file's (`old line 11`), and so is the
  other end of a selection with one (`from old line 11, column 5 to new line
  13, column 13`). **Include selection** leaves the selection and where it is
  out; with nothing selected the question is about the whole file. The
  file's path always goes with it. A
  running agent is sent the text as a prompt, as if typed and submitted
  (refused while it waits at an approval or question); a new or resumed
  session gets it in a file under `/tmp/devc-tasks/`, as a sent task does.
  The agent's terminal then opens to the right of the tile, or comes forward
  where it is already shown. **Ctrl+Enter** (**⌘Enter** on a Mac) asks. The
  container must be running.
- **Images and HTML pages:** an image (`.png`, `.jpg`, `.gif`, `.webp`,
  `.avif`, `.bmp`, `.ico`) opens as an image rather than as text: scaled down
  to fit the tile, never up, over a checkerboard where it is transparent, with
  its size in the corner. Click it to toggle between fit and 1:1 (which
  scrolls); pixels stay crisp whenever it is drawn larger than it is. An HTML
  file or an SVG opens as text, and its menu adds **Preview** and **Preview to
  the right**, which render it in a tile (an HTML page in a sandboxed frame,
  with the files beside it); an HTML file also has **Open in browser**, which
  opens it in a browser tab instead. The source and its rendering can sit side
  by side: a rendering's tab menu has **Open as text**, a source's has
  **Preview**, and saving the source reloads its renderings. A rendering is
  read-only; its **Reload** reads the file again. A container file's rendering
  needs the container running.
- **Markdown:** a Markdown file (`.md`, `.markdown`) opens as text, and like an
  HTML file its menu adds **Preview** and **Preview to the right**, which render
  it in the tile: GitHub's flavour (tables, task lists, strikethrough), code
  blocks coloured, raw HTML kept to plain formatting (no scripts, styles or
  frames). Images beside the file load; remote images (badges) don't, and show
  as a link with their alt text instead. A `` ```mermaid `` code block is drawn as a
  diagram (Mermaid's light theme, on a light card, honouring the block's own
  `%%{init}%%`); one Mermaid can't draw shows why above its code. Diagrams are
  drawn as images, so they run no script and their text can't be selected. A
  Mermaid file (`.mmd`, `.mermaid`) has the same **Preview** (and its diffs
  too), which draws it as one diagram. A link to a heading scrolls to it, a
  relative link opens that repo file (Markdown rendered), and a web link opens
  a browser tab. A Markdown file's diff (Uncommitted, a commit's files, a pull
  request's tree, or a diff tile's own menu) has **Preview** too: the new
  version rendered in a tile of its own, a green bar beside each block with
  added or changed lines and a red line where lines were removed (hover it for
  how many); a deleted file shows its old version, barred red. Its menu's
  **Open as diff** goes back. A diff's rendering has none of the diff's tools
  or threads, and its images are the working tree's, whatever revision it
  shows.
- **Dashboard:** make any repo file your dashboard (right-click it in a repo
  tree, a file tile or **Pinned** → **Use as dashboard**), such as a generated
  `dashboard.html` or a `focus.md`. The four-panel button in the sidebar
  header opens it in a file tile (rendered, for HTML and Markdown), or brings it forward and
  reads it again when it is open; right-click the button to stop using it.
  devc web also opens it by itself into an empty tiling area: when the page
  loads, and when you close the last tile (except the dashboard itself). It is
  kept in `~/.config/devc/dashboard.json`, apart from the pins, so each machine
  has its own and unpinning never loses it. A pinned HTML file's menu also has
  **Preview** and **Open in browser**.
- **Pinned files and notes:** the **Pinned** section at the top of the sidebar
  keeps repo files one click away. It appears once something is pinned:
  right-click a repo file (or a file tile) for **Pin file** / **Unpin file**.
  The section's **+** is **New note…** (so the first note needs one pin), which
  creates a file in a project's repo (`.plans/notes.md` when the repo has a
  `.plans/` folder, else `NOTES.md`; an existing file is pinned as it is, and a
  missing folder is reported, not created), pins it and opens it. Clicking a
  pin opens its file in the editor, or closes its tile again (a dot marks it
  open). Closing hides the tile only: the editor keeps running in herdr-core, so the
  next click brings back the same buffer, unsaved edits included.
  **Ctrl+Alt+N** (**⌘⌥N** on a Mac) toggles the first pin, even while a
  terminal has focus. While the container is stopped a pin opens read-only in
  the file viewer, with a **Start** offer. A pin's menu has **Open** (the
  read-only viewer), **Open in editor**, **Open in editor to the right**,
  **Open in Code**, **Reveal in Finder**, **Copy path**, **Copy container
  path**, **Use as dashboard**, **Rename…** and **Unpin file**.
  Pins are kept in `~/.config/devc/pinned-files.json`, so a browser tab and the
  devc-desktop window show the same ones. They are not a repo card pinned to
  **In use**, and not a preview tile's **Keep open**.
- **Outline:** the **Outline** section, at the bottom of the sidebar (below
  **Projects**), lists the tests and top-level declarations of the JavaScript
  or TypeScript file or diff tile focused last (a diff's new side: a pull
  request's head, a commit's or the working tree's file, or an added file): `describe` / `it` / `test` (and
  `suite`, `context`, `bench`), `Deno.test` and `t.step`, nested as written,
  with modifiers such as `skip`, `only`, `todo` and `each` as tags; and
  functions (and `const`s holding one), classes with their methods,
  interfaces, types and enums, in source order. Click a row to move that tile's cursor to it; the
  row holding the cursor is highlighted as it moves, and the list follows edits
  as you type. In a diff tile a click shows that line's row (or, for an item
  whose first line is unchanged, its first changed row), marked a moment; the
  item at the middle of the diff's view is highlighted as you scroll; an item
  with nothing in the diff says so, with **Open file** to see it in the file.
  Right-click a row for **Copy name**. It is read from the file's own parse
  tree, so it needs no language server and works on read-only tiles.
  Focusing a terminal keeps the last file's outline. Drag the rule above it to
  resize it; its size and fold are kept with the sidebar's. In devc-desktop it
  is in the Containers pane, below Projects there.
- **Tasks:** the **Tasks** section, at the top of the sidebar,
  is a to-do list for agents. Its **+** opens a dialog: write the task (the
  first line is its title), optionally choose a project and repo, then **Save**
  it for later or send it straight away with the two icons at the dialog's top,
  **Send: plan** and **Send: implement**. **New task here…** on a folder (its
  hover button beside the new-terminal **+**, or its menu) opens the same
  dialog routed to that folder's project and repo. **Send: plan** asks the agent for an implementation plan (a
  `.plans/` doc if the repo has a `.plans/` folder); **Send: implement** asks
  it to do the task. The agent is Claude, Copilot or pi (opencode can't be
  given a session id), and the container must be running. Sending writes the
  text to `/tmp/devc-tasks/<id>.md` in the container, opens a new terminal in
  the repo named after the task, and starts the agent there with `<id>` as
  its session id. The **Tasks** section folds, leaving the room to the agent's
  pane (click its heading to open it again). The task then moves under
  **Sent**: clicking it shows it
  read-only (its text, route, agent and when it was sent), and the dialog's
  **Open session** shows that terminal while it is still open, or resumes the
  session in a new one (`claude --resume <id>`, `copilot --resume <id>`,
  `pi --session-id <id>`).
  Tasks are grouped under a node per project and repo (ones with no project
  under **not routed**, last); a node's **New task here…** opens the dialog
  routed there. The pin beside the dialog's Agent makes its project, repo and
  agent the default for new tasks (click it again to clear it). The default is
  kept per window, so a browser tab and devc-desktop each have their own.
  Without one, a new task starts on the focused tile's project. Clicking a
  task edits it. Its hover icons send a routed task for a plan or to
  implement, to the default's agent (else the agent last chosen in the
  dialog), and the trash can deletes it.
  Each task's checkbox selects it (a node's menu selects all of its tasks);
  with any selected, a row under the heading queues the routed ones, in list
  order, for a plan or to implement, to that same agent, and folds the
  **Tasks** section, as a send does. Each repo has its own
  queue and sends one task at a time: the next once the agent on the one
  before it (or on a task sent by hand there) has worked and stopped, or its
  terminal was closed. Different repos' queues run side by side, and a queue
  waits while its container is stopped. A queued task shows its place
  (`queued #n`); its hover **×** takes it out of the queue. A queued task's
  agent is told to finish it on its own: verify it with the project's checks,
  commit only the changes it made (for a plan, the plan files) when it
  succeeded, and write its outcome (`ok`, or `failed: <why>`) to
  `/tmp/devc-tasks/<session id>.result`. Once it stops, anything but `ok`
  (or no outcome) stops its queue: the next task shows `failed`, saying why.
  One that fails to send shows `failed` too. Either way its queue waits on it
  until it is queued again (its hover ↻) or taken out. Only a task this run of
  `devc web` sent is checked: after a restart, the queue moves on without it. An agent whose status herdr-core can't follow never counts
  as done: close its terminal to move its queue on.
  With several `devc web` servers on the host (the CLI or devc-desktop, and
  each VS Code window's on its own port), one runs the queues for all of them:
  the one holding a lock on `~/.config/devc/web-leader.lock`. When it stops,
  another takes over within a few seconds, as after a restart. Any of them can
  queue, send or edit a task.
  A sent task's menu also has **Open session**, **Back to tasks** and
  **Remove**. Sending is
  one-way. The one thing a container can do is _add_ a task: an agent granted
  `task-add` runs `devc-bridge task-add <text>` (see
  [devc-bridge § Adding a task](../devc-bridge/README.md#adding-a-task-task-add)),
  and the task shows with 🤖, routed to its repo and unqueued; it never queues or
  sends one. Tasks are kept in
  `~/.config/devc/tasks/tasks.json` (the 50 newest sent ones), shared by every
  devc web window.
- **Orchestrator:** the speech-bubble button in the tiles' top-right corner,
  beside the zen button (devc-desktop's **View → Orchestrator** too), opens a
  panel docked on the right of the tiles, outside their layout, with a Pi
  session that routes what you ask to one of the container's repos and starts
  an agent there. Ask it for anything ("add a retry to the bridge client");
  it picks the repo from the repos' READMEs, their `AGENTS.md`/`CLAUDE.md`
  headings, recent commits and your routing notes, looking in the repos only
  when those don't decide it, and asks you to choose when more than one repo
  fits. It then opens a new terminal in that repo, labeled with the repo and named after the
  work, and starts Claude there (or Copilot or Pi,
  if you name one) with your request word for word, plus a short
  `## Routing notes` section when it has something to add. It never does the
  work itself: it has Pi's own tools (read, bash, edit, write) to look around
  and for small one-off tasks, with scratch files in its own folder, but it is
  told to hand work that belongs in a repo to an agent there. It keeps track
  of the agents it starts (in `workers.json` beside its files): when one
  waits on you (a question or a permission prompt), the orchestrator reads
  its screen and tells you what it asks and in which pane, and you answer
  there or tell the orchestrator, which presses the keys for you (it never
  answers on its own); it says when one finishes; and on request it reports how they
  are doing or sends one a follow-up. Each running
  container has its own orchestrator; with more than one, a picker in the
  panel's header switches between them. Nothing starts until the panel is
  first opened for a container: devc web then writes the orchestrator's files
  into `~/.local/share/devc-orchestrator/` there and starts
  `pi -e ./orchestrator.ts …` in a terminal of its own. The terminal never shows in In use, a container's
  terminals or Sessions; the panel draws it. Closing the panel leaves it
  running, and reopening it shows the same conversation, as does quitting Pi
  (a fixed session id per container, kept in `session-id` there). The
  header's **Restart** starts Pi again on the same conversation (after a devc
  update, say); **New session** starts an empty one. While the panel is closed,
  the button shows a dot when an orchestrator is waiting on you (in zen mode,
  where the corner buttons show on hover, it stays shown while it has one). The panel's
  left edge drags to resize it (double-click resets it); in a window too
  narrow for both, it lies over the tiles. Whether it is open, its width and
  its container are kept per browser (`orchestratorOpen`,
  `orchestratorWidth`, `orchestratorContainer`). **Routing notes:**
  `~/.config/devc/orchestrator/routing.md` on the host, made from a template
  the first time, is shared by every container's orchestrator and read again
  on every prompt, so an edit applies to your next message. The container
  needs the `agents` Feature's `installPiCli`; without Pi,
  the panel says so.
- **Sessions:** each running container's **Sessions** row (between Terminals
  and its repos, closed until opened) lists the 20 most recent Claude, Copilot
  and pi sessions of each of the project's repos (those that started in it),
  newest first:
  the agent's icon, the session's title (its name, else Claude's own title or
  your last prompt, pi's first message) and how long ago it was used. Opening
  the row, or its refresh button, reads them again from the agents' folders in
  the container (`~/.claude/projects`, `~/.copilot/session-state`,
  `~/.pi/agent/sessions`). Clicking one resumes it in a new terminal in the
  folder it started in, named after it (the same commands as **Sent**); a
  session already resumed this way is shown in its terminal instead while that
  is still open. Its menu also copies the session id. devc web can't tell when
  a session is already open in some other terminal.
- **Tiles after a rebuild:** a terminal tile remembers, with the saved layout,
  the agent session running in its terminal: one devc web started or resumed
  (a sent task, **Ask agent…**, a Sessions row), or any live Claude session.
  When the container is rebuilt, or restarted while the page is open, the tile
  resumes that session in a new terminal in the same place (**Resuming …
  session…**). Tiles, windows and devc-desktop showing the same session all
  get one terminal, never a second agent on the session. If the resume fails,
  the tile says why and offers **Resume session**. A terminal closed while the
  container kept running stays closed. Copilot and pi sessions started by hand
  have no known id, so their tiles show **Terminal closed** as before.
- **Pull requests:** under each repo of a running container, a **Pull request**
  row (its first child, closed until opened) shows the open PR of the repo's
  pinned branch: `#<n> <title>`, how many files you've marked Viewed, and the
  changed files as a tree with GitHub's own **Viewed** checkboxes (a spinner
  stands in for a checkbox, here and in a diff tile's header, until GitHub has
  the mark; a listing read meanwhile keeps it). Clicking a
  file opens its diff in a tile (as a Files click opens a file), with
  the PR's review threads after their lines, by the side GitHub records: a
  thread on a deleted line sits on that deleted row (its old-file number), one
  on an added or unchanged line by its new-file number. File comments, and
  threads whose lines the patch doesn't show, are under **File threads**. A bar
  marks the rows each thread is on, one row for a line and the whole block for
  a multi-line comment; its card says `Line n`, `Lines a–b` or `File comment`,
  and hovering the card tints its rows. An outdated thread (its code changed
  since) says where it was, `Was line n`, over the last rows of the code it was
  written against. Resolved threads fold under `Resolved (n)` (**Show
  resolved** opens them all). Rows are syntax-highlighted as the file viewer
  highlights the file, and a changed line's changed words are marked against
  the line it replaces. **Unified | Split** picks one column or old and new
  side by side (an added or removed file shows its one side either way);
  **Hide whitespace** shows lines that changed only whitespace as
  unchanged (`git diff -w`, worked out from the patch in the page); **Whole
  file** shows every line of the file rather than only the changed ones and
  the lines around them, filled in from the file at the PR's head (its extra
  lines take a `+` comment too, as GitHub's expanded unchanged lines do,
  where GitHub has turned that on for the repository; an added or removed
  file is whole already); an added or removed file's **Tint rows** (on by default) turns off
  its rows' green or red. All five toggles are remembered per browser. A file's right-click menu opens its diff
  (here or to the right), the file itself (as Files does; not for a deleted
  file), GitHub's page for it, copies its paths and pins it; a folder's marks
  every file under it Viewed (or, when all are, not), opens it in Code or the
  file manager and copies its paths. The PR header's eye (**Hide viewed
  files**) leaves out the files marked Viewed and the folders left holding none
  (a file changed since it was viewed stays), remembered per browser; a PR with
  every file viewed then shows `All n files viewed`. The header counts the files
  marked Viewed and how much of the change that is, by changed lines
  (`3/12 · 41%`: additions plus deletions, rounded down; by files when no file
  has changed lines). Its bars list every file in one list, its folder after
  its name: one click **most changed lines first**, a second **fewest changed
  lines first** (the bars flip; for clearing small files first), a third back
  to the tree, remembered per browser. Its flask (**List test files apart**)
  splits the files into a **Files** row and a **Tests** row after it, each
  listed the same way (tree or flat) with its own count and percent and opened
  or closed as a folder is, remembered per browser:
  a file in a `test/`, `tests/`, `__tests__/` or `testdata/` folder, or named
  `*.test.*`, `*.spec.*`, `*_test.*`, `*_spec.*`, `test_*.py`, `conftest.py`,
  or `*Test`, `*Tests` or `*Spec` in Java, Kotlin, Scala, C#, Swift or Groovy. A diff tile's header has the file's own
  **Viewed** checkbox, kept in step with the tree's, and its menu (its tab, or
  a right-click off the code, or on it when the code's own menu would be empty) has **Open file** and **Open file to the right**
  for the file itself (not for a deleted file). In a container with a
  language server for the file, its added and unchanged lines have hover and
  **Ctrl/Cmd+click** go to definition (see **Language servers** above).
  **Ctrl/Cmd+F** in a diff tile opens its find bar over the diff's code (not
  its threads), seeded with a one-line selection: case is ignored unless the
  query has a capital, **Enter**/**Shift+Enter** (or **Ctrl/Cmd+G**, **F3**)
  step through the matches, **Escape** closes it. Selecting text on one line
  highlights its other occurrences, as a file tile does: only whole words for
  a whole word, anywhere for part of one. In both, a mark over the
  scrollbar's track shows where each one is in the whole file or diff, as
  VS Code's overview ruler does, so matches off screen show too. A diff
  tile's track also marks its changes: deleted lines in its left half (red),
  added lines in its right (green), so a modified chunk shows both (not for
  an added or removed file).
  - **Changes since viewed.** GitHub records only whether a file is Viewed
    (or changed since), never the commit it was viewed at, so devc web keeps
    its own record: every mark it makes is added, with the PR's head at that
    moment, to `~/.config/devc/pr-viewed/<owner>/<name>/<number>.jsonl` (one
    file per PR, shared by its worktrees and containers; the last 5000 marks
    kept). Only devc web's marks are recorded — not GitHub's own page's, nor an
    agent's `devc-bridge gh-pr-viewed`. A diff tile's **Compare** then offers,
    besides `PR changes`, `Since viewed <age> · <sha>` for each head the file
    was marked Viewed at, and `Since your review <age> · <sha>` for the head
    your latest review was submitted at (on every file, ticked or not): the
    file at that commit against the file now, compared in the page, with the
    same rows, highlighting, **Split** and **Hide whitespace**. Reviews that
    count are Approve, Request changes and a dismissed one of those; Comment
    reviews don't, since a thread reply or a submitted pending review makes
    one. A file changed since you viewed it says so in the tile's header
    (**Show changes**), and its sidebar menu has **Open changes since
    viewed**. Both start from the latest point, whichever came later of your
    last Viewed tick here and your latest review, so a file you ticked on
    github.com still opens on what changed since you signed off. The choice
    is the tile's own, not kept across a reload. A file the commit doesn't
    have (added since, or removed) compares as empty on that side.
    The PR header's clock (**Show only changes since viewed**) does the same
    for the whole list: only files changed since that latest point are
    listed, their `+a −d` and the header's counts are lines changed since
    then, and a click opens the file on that comparison. Each file is
    compared in the page (from the host mirror where it can), a note counting
    those still being compared; a file that can't be (binary, too large)
    stays listed with `?`, and files never marked Viewed in devc web nor
    covered by a review are left out, with a note saying how many. Ticking
    one Viewed drops it from the list. Off, the list is the PR's changes as
    before; the toggle is kept per browser, like the others.
  - **Pending reviews.** With `gh-pr-pending-review`, hovering a line number
    in `PR changes` shows a `+`: a comment on that line, or with Shift after
    another `+` in the same hunk and side, on the lines between — with
    **Whole file**, lines outside the diff too, as on GitHub. A Since
    comparison takes them on its new side only: those are the head's lines,
    as in the PR's diff, while its old side is the commit you viewed, which
    GitHub has no place for. A line there that the PR's diff doesn't show (or
    a range across two of its hunks) is outside the diff, as above. Its
    threads on the base side, which its old side isn't, are listed with the
    file's threads instead of on a line. A reply's
    **Add to review** holds it the same way. A comment or reply on its way
    stays in its box, disabled with a spinner, until it shows in the tile.
    Held comments show as `pending`
    (only to you, on GitHub too), with **Edit** and **Delete…**, and the tile's
    tool row and the PR header show `Review · n pending` with **Submit
    review…** (an optional summary; submitted as a Comment) and **Discard
    review…**. devc web never approves or requests changes — the submit dialog
    links to the PR on GitHub for that. While a submit, discard or **Delete…**
    is on its way, its button shows a spinner and the others wait.

  What works follows the grants of the repo's own line in the
  host-only policy, read on every message: reading needs `gh-pr-read`, the
  checkboxes `gh-pr-viewed`, **Reply** `gh-pr-reply` (posted as you, as
  written: devc web passes the bridge `--as human`, so no `🤖`), pending
  reviews `gh-pr-pending-review`, and **Resolve** `gh-pr-resolve` (any thread) or
  `gh-pr-resolve-copilot` (Copilot's only). Without `gh-pr-read` the row says
  which grant to add (`devc up --bridge-allow gh-pr-read`, or
  `"bridgeDefaultAllow"`). Everything goes through that container's
  devc-bridge (`gh-pr-files`, `gh-pr-comments`, `gh-pr-file-at`,
  `gh-pr-viewed`, `gh-pr-reply`, `gh-pr-pending-review`, `gh-pr-resolve`), so
  the PR is always that pinned branch's — at the head its tracking config names
  when that is another fork's or another name (the policy's `<PR head>`), else
  origin's. One exception: a file at a commit
  (for **Whole file**, hover and the Since comparisons) is read first from
  the host-owned mirror the Commits section uses, when that commit is in it
  (milliseconds, where `gh-pr-file-at` is several GitHub calls); a commit
  the mirror hasn't fetched, or a symlink, goes to the bridge. A
  [project on this machine](#projects-on-this-machine) runs the same recipes
  with the host's own `gh` instead, with every PR capability (`gh-pr-read`, `gh-pr-reply`,
  `gh-pr-pending-review`, `gh-pr-viewed`, `gh-pr-resolve`,
  `gh-pr-request-review`) and no grant to add: grants exist to limit what an
  agent inside a container can make the host do, and that project's page
  already has a host shell with your `gh`. Its PR is the one of the branch its
  folder has checked out, read on every message. The row lists on opening and
  on its ⟳, a diff tile on opening, on its ⟳ and after each write; an open row
  and the open diff tiles also read again when the repo's push/pull state
  changes (a push, a fetch, a branch switch), every 60 s while the page shows
  and when it shows again, so a pushed head shows without a reload (a recheck
  that finds the same head draws nothing). Reads within 5 s of each other share
  one `gh-pr-files`. Needs a server with the `pr_*` messages
  (`--live-yolo`, or a `devc` built from this version).
- `--port N` picks another port (default 48228). A port already in use
  exits 1 with a `devc web:` message. `--session NAME` is still accepted and has no effect
  (it named the Herdr TUI session devc web used before herdr-core).
- `--live` serves the **page** of the devc-tools checkout named by
  `"webSource"` in the [global config](#the-global-config) live (`~` and `$VAR` expand; it
  must be absolute); `--live-yolo` runs its server code as well; `--source DIR`
  names a checkout for this run. Both imply `--live`. Neither: the built-in
  copy. See below.
- `--desktop-channel` is devc-desktop's (it always passes it). devc web mints a
  second token, prints it on stdout only, after the URL line, as
  `devc web: desktop <64 hex>`, and keeps it out of every URL, page and
  environment (projects on this machine inherit devc web's environment; under
  `--live-yolo` the supervisor hands it to its child on stdin). The page can
  then **ask** the app: under `--live`, **Push** on a repo card (the menu or
  **↑N**: `request_push`) when no `gh-push` grant applies, or when `gh-push`
  refused what only you may waive (the server queues it then), and **Start**
  on a stopped project (`request_project`); and **Open Host Terminal…** on a
  repo card, on a container (its Containers row, and its header in In use
  grouped by container: the folder it mounts as its workspace), on a file or diff tile (its tab, its body and its sidebar row) in
  its file's repo, or on a terminal or agent tile (its tab, its body and its sidebar
  row) in the repo its pane's folder is in (`request_terminal`; under `--live` and `--live-yolo` too: the app
  checks the folder itself). The item shows only in the app, never in a plain
  browser. When the app runs devc web without `--live`, it opens the terminal
  as soon as its folder check passes, with no confirmation. The request waits on devc web's
  server until the app reads it (`GET /desktop/requests`, whose `kinds=` names
  the kinds the app understands; without it, push, start, stop and down); the
  app works out the push (`devc git push-plan`), the start or the folder
  itself and you confirm it in its HOST drawer. The page is told `asked devc-desktop: confirm in the HOST
  drawer`, or why not: `needs devc-desktop` (no flag), `unknown folder`, or a
  limit (one pending request per kind and folder, 20 in all, 10 asks per 10 s,
  each dropped after 10 minutes). The same token opens `/ws` in the **desktop
  role** (`/ws?desktop_token=<hex>`), which devc-desktop's own Containers pane
  uses: everything a page may do, plus, under `--live` too, starting, stopping
  and removing containers, adding projects and browsing host folders for it,
  and moving a project's environment (none of it under `--live-yolo`).

Security: terminals are shells, so `/ws` only accepts requests whose `Host`
is `127.0.0.1:<port>`, `localhost:<port>` or `host.docker.internal:<port>`,
whose `Origin` is that page or absent (a non-browser client), and that carry
the token. With `?desktop_token=` instead (the desktop role, above), the
`Origin` must be absent, `null` or `file://` (devc-desktop's bundled pane) and
the token the desktop token; a connection never has both. The server's first
message, `hello`, carries `protocol`, the version of the messages the
Containers section uses (`web/static/lib/protocol_version.js`): devc-desktop's
bundled copy draws nothing but a "Rebuild devc-desktop" note when it differs.
There is no remote access by default; [`webHost` and `webLan`](#the-phone-page)
each let in one more name, with a token of its own. Routes under `/desktop/` are
for devc-desktop's main process: they need `Authorization: Bearer <token>`
(never `?token=`) and refuse any request that has an `Origin`.
`GET /desktop/active-folder`, the host folder behind the terminal pane a page
last reported as focused, and that pane's container's own folder, for
devc-desktop's right-click `cd`, takes the page token. The others take only the
**desktop** token (`--desktop-channel`), never the page token, since anything
holding the page token counts as the page: `GET /desktop/requests?after=<seq>`
(a long poll, at most 25 s, of what the page asked), `POST
/desktop/requests/<id>/dismiss`, and `POST /desktop/project {action,
localFolder}`, a start, stop or removal the app's user confirmed, answered as
NDJSON progress lines. It works under `--live`, where the page's own
`start_project` is refused (projects on this machine stay off there), and is
refused with 409 under `--live-yolo`, whose server code a container may have
written. For a container, devc web runs no `gh`: its
pull request reads and writes are devc-bridge commands run in the container
(`docker exec`, argv only), so the page can do only what that container's
bridge grant already allows from its own terminals. (A project on this machine
runs them with the host's `gh`: its page is a host shell already.) Their output passes through the container, so
it is parsed with caps and shown as text only, with bidi and zero-width
characters as visible markers.

#### Projects on this machine

devc web also runs projects with no container at all, Docker or not. A project
**on this machine** is its folder with its own herdr-core session on the host,
named `devch-<hex10>`: 10 hex characters of the folder path's SHA-256. Everything a container's card does works there too:
terminals, agent status, the Files row (this machine's files), Past sessions,
task queues, git status and the pull request.

- **Where a project runs.** A folder a devcontainer carries (running or
  stopped) runs in it. Otherwise its entry in `projects.json` says
  (`"environment": "host"` or `"container"`). When this server can do both,
  **Add project** asks (a container for a folder with a dev container config,
  else this machine, until you pick), and a project's right-click offers **Start
  on this machine** / **Start in a container** (or, while it runs, **Run on this
  machine** / **Run in a container** for its next start); an icon after a
  project's name, running or not, says where it runs (a laptop for this
  machine, a cube for a container). Unset, a container
  when Docker is on `PATH`, else this machine. A
  herdr-core session left running on the host for a folder that now has a
  container is not shown: the container wins.
- **Docker is optional.** Without it, `devc web` prints `devc web: docker not
  found on PATH; devcontainers are off` and serves projects on this machine
  only. `devc web --live` never runs them (its page comes from a checkout
  agents can write to, and must not get a host shell), so without Docker it
  still exits with `docker not found on PATH`.
- **Start session** runs `herdr-core server start` for its session in the folder, left
  running after devc web stops, as a container's is; **Stop session…** runs
  `herdr-core server stop`, closing every terminal in it. There is no
  **Remove**. devc web checks every 5 s which of its projects' cores answer, so one you start
  yourself (`HC_SESSION=devch-… herdr-core server start`) shows up within that. Its card shows the laptop icon after its name, and has no **Copy
  container path** (the path is the host path).
- **The PATH** every command gets is your login shell's (`$SHELL -lc`, or
  `/bin/sh` when `$SHELL` is not `sh`, `bash`, `zsh`, `dash` or `ksh`), read at
  start and again on each start or Retry: devc-desktop opened from Finder has a
  bare environment, and `herdr-core`, `gh` and the agents are where your terminal
  finds them.
- **The pull request** needs `bash` and an authenticated `gh` (`gh auth
  login`); without them the row shows the recipe's own message. devc web writes
  the recipes' pinned line to `~/.cache/devc/web-pr-policy/` before each call,
  and the compiled `devc` unpacks the recipes into `~/.cache/devc/web-builtin/`.

**From a container:** on Docker Desktop, a container reaches the server at
`host.docker.internal:<port>`. Give an agent the printed URL with the host
swapped, and it can connect any WebSocket client to
`ws://host.docker.internal:<port>/ws?token=<token>`. Anything in any container
that has the token can drive every pane, so restart `devc web` for a fresh
token when the agent is done. On Linux Docker, `host.docker.internal` is the
bridge gateway rather than the host's loopback, so this needs Docker Desktop.

#### devc-sbx sandboxes

When [`devc-sbx`](../devc-sbx/README.md) can be found (`$DEVC_SBX`, an argv
prefix such as `deno run -A /path/devc-sbx/cli/main.ts`; else `devc-sbx` on
`PATH`; else on your login shell's `PATH`), devc web also shows its
**sandboxes**: every sandbox `devc-sbx ls --json` lists (so one `devc-sbx up`
has made), as a project whose folder is the sandbox's home, with a cube marked
"Runs in a devc-sbx sandbox". Without devc-sbx there is no sandbox kind and
nothing is printed; a devc-sbx whose JSON `version` this devc does not read
prints one `devc web:` line and shows none.

- **Start sandbox** runs `devc-sbx up --path <home>` (in herdr-core session
  `devcd`, as a container start); **Stop sandbox…** runs `devc-sbx down <name>`.
  There is no **Remove**: `devc-sbx rm` asks, in a terminal. A sandbox shows as
  running once its `up` has finished, not as soon as its container runs.
- Terminals are on devc-sbx's own herdr-core machine `devc-sbx-<name>`;
  commands run through `docker exec` as `devc-sbx connection` says, as
  `devc-sbx exec` does.
- The repos are found **in the sandbox** (its workspace, and `/host` in volume
  mode), and everything git — status, changes, commits and their diffs, Fetch,
  Pull, Push, **New worktree…** and **Delete worktree…** — is the sandbox's own
  git. A new worktree goes to `<repo>.worktrees/<name>` in the sandbox (made on
  the first one), offered when that is on the workspace mount. A volume workspace has no host path: its repos show
  under `/.devc-sbx/<name>/workspace`, a path that exists only in devc web.
- The **home's own card** is the exception: it is the host folder, on the machine
  it is on, so its Files, changes and commits are read there by that machine's
  git, and staging and committing work there too, whether the sandbox runs or
  not (not under `--live`: the repo's hooks run on the host). While the sandbox
  runs, its files are saved and new ones created there too (not under `--live`),
  except in `mount/`, which is written in the sandbox. The sandbox has the
  home read-only, with `.devc-sbx/` and `mount/` hidden, so it can't do any of this;
  terminals opened from the card are still in the sandbox. Git there leaves out
  `mount/`, which agents can write.
- GitHub only through the sandbox's proxy: the pull request runs the same
  recipes (`gh api` calls) in the sandbox with its `gh`, the New worktree
  dialog's PRs and branches come from its `gh` and `git ls-remote`, and **Push**
  is `git push` there. devc web grants and gates nothing: the proxy's rules
  alone decide, and a refusal shows as the error.
- An open file in a volume workspace is checked for changes every 5 s in the
  sandbox (a host-mode one is watched on the host, as any folder).
- A sandbox repo's files are opened, saved, created, renamed, deleted and pinned
  in the sandbox. Those in a volume workspace have no **Copy path**, **Open in
  Code**, reveal or **Open Host Terminal…** item: they are not on the host.

##### Sandboxes on another machine

devc web can also show and drive the sandboxes of another machine, over your own
`ssh`: terminals, files, git, pull requests, Push, start and stop. Nothing of
devc's runs or listens there. The machine needs Docker, `devc-sbx`, and an SSH
login that asks for nothing (a key in your agent or keychain, its host key
already accepted: run `ssh <host>` once). Name it in the
[global config](#the-global-config), then restart `devc web`:

```jsonc
"sandboxHosts": [
  // "name": 1 to 20 of a-z, 0-9 and -; shown on the page.
  // "ssh": what ssh takes, a Host from ~/.ssh/config or user@host. Default: the name.
  // "devcSbx": how to run devc-sbx there. Default: ["devc-sbx"].
  { "name": "m16", "devcSbx": ["/home/me/.local/bin/devc-sbx"] }
]
```

- Give `devcSbx` the full path (no `~`) when `ssh <host> devc-sbx version` does
  not find it: a command over ssh runs without your login shell's `PATH`.
- Each sandbox shows the machine's name beside its cube. Same-named sandboxes on
  two machines are two projects. Docker need not run, or be installed, on this
  machine.
- Terminals are on machines `sbxr-<name>-<hash>`, which devc web adds to this
  machine's herdr-core itself. After removing a sandbox or a host for good,
  `hc machine rm` removes its.
- **Open Host Terminal** gives you a terminal on the machine itself, in
  the sandbox's home folder: in a sandbox's **+** menu, its row's and its repo
  cards' menus, any of its terminals' menus, and the phone page's **+**. It is
  your login shell there, over an `ssh` of its own, with all your access to that
  machine: nothing of the sandbox's limits applies. It is listed with the
  sandbox's terminals, outside any repo, and runs on in this machine's
  herdr-core when its tile is closed; while the sandbox is stopped or
  unreachable it isn't shown. Splitting it opens another one there. Its file
  links don't open, and it takes no images. Not under `--live`, whose page
  agents can write.
- A machine that can't be reached (asleep, off the network) is **unreachable**,
  with the reason in the row's tooltip: its sandboxes stay listed, and what you
  ask of them fails with `cannot reach <host>: …`. devc web tries again after
  2 s, then ever longer up to a minute, or at once with **Retry** or
  **Refresh**. A connection that is silently lost takes up to a minute to
  notice.
- Commands share one connection, kept for a minute after the last one, through a
  socket in `~/.cache/devc/ssh`.
- Folders there are shown as `m16:/home/me/…`.
- Not supported: plain devcontainers there, making a sandbox (run
  `devc-sbx init` and the first `devc-sbx up` there), installing or updating
  `devc-sbx` there, `appPort` ports (they open on that machine), and language
  servers.

#### The phone page

`/phone` is a small page for driving agents from a phone: each repo's agents and
terminals, the ones that need you first; starting or resuming an agent in any
repo; a terminal with a message box, photos and the keys a phone lacks; and
commit, push and pull. It shows what runs on the machine `devc web` runs on,
and that machine's `sandboxHosts`. The refresh button at the top looks for
containers and repos again (after cloning one in a terminal). The page is light
or dark as the phone is; the sun or moon button beside it switches, and the
choice is kept on that phone until you switch back.

Each running sandbox has a card of its own too, with its name and its workspace
folder (`/workspaces`): its **+** opens a terminal or an agent there, before
anything is cloned too, and its terminals outside every repo are listed on it.
The **+** of a sandbox's repo has **Terminal in /workspaces** as well.

A card with the machine's name has its host terminals: those of its default
herdr-core session, the ones its Herdr app shows. Its **+** opens a new one there,
your login shell in your home folder, with all your access to the machine. Not
under `--live`, whose page agents can write.

`devc web` listens on 127.0.0.1 only, unless you give it an address on
[your own network](#the-phone-page-on-your-own-network), so something has to
bring the phone to it over HTTPS. With [Tailscale](https://tailscale.com) on both, on the machine:

1. Name the machine in the [global config](#the-global-config), as
   `tailscale status` and the admin console do:

   ```json
   { "webHost": "mybox.tail1234.ts.net" }
   ```

2. `tailscale serve --bg 48228` (once: it stays across restarts; the first time,
   it may give a link for turning on HTTPS).
3. `devc web --no-open`, and open the `devc web: phone …` link it prints on the
   phone. Add it to the home screen to keep it.

`devc web` has to keep running for the page to connect; the agents and terminals
of containers and sandboxes go on without it. On Linux with systemd, a user
service keeps it up:

```sh
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/devc-web.service <<EOF
[Unit]
Description=devc web

[Service]
ExecStart=$(command -v devc) web --no-open
Environment=PATH=$PATH
Restart=on-failure
KillMode=process

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now devc-web
sudo loginctl enable-linger $USER   # from boot, and while logged out
```

`KillMode=process` leaves the terminals of projects on this machine running when
the service restarts. `journalctl --user -u devc-web` shows its output, the
phone links included. Restart it (`systemctl --user restart devc-web`) after
updating devc or changing `webHost` or `webLan`.

Unlike the page's own token, new every run, the one in that link lasts: it is in
`~/.config/devc/web-remote-token`, which only you can read. It gives whoever has
it a shell, as the page does. Delete the file and restart `devc web` for a new
one.

Requests for `webHost` are held to the same rules as the page's own, with that
name as the `Host` and an `Origin` of `https://` and that name, always present.
They need this token, never the run's own, and devc-desktop's routes and role
are refused there. Use `tailscale serve`, not `tailscale funnel`, which puts the
machine on the internet.

##### The phone page on your own network

For a phone on the same network, with no Tailscale, name the machine's address
there in the [global config](#the-global-config), alone or beside `webHost`, and
restart `devc web`:

```json
{ "webLan": "192.168.1.10" }
```

`devc web` then listens on that address too, at the same port, and prints a
`devc web: phone on this network …` link. **It is plain HTTP**: anyone who can
read this network's traffic can read the link's token, which gives a shell on the
machine, and all that the page shows. Use it only on a network whose every device
you trust, never a shared or guest one, and don't forward the port on the router.

- It must be a private IPv4 address (`10.…`, `172.16.…` to `172.31.…`,
  `192.168.…`); reserve it for the machine in the router. While the machine
  doesn't have it, `devc web` says so and keeps trying.
- A firewall on the machine has to let the port in, from that network only:
  `sudo ufw allow from 192.168.1.0/24 to any port 48228 proto tcp`.
- The token is its own, in `~/.config/devc/web-lan-token`: it doesn't work at
  `webHost`, nor that one's here. Delete the file and restart `devc web` for a
  new one.
- To the phone this is another site than `webHost`, so it takes its own home
  screen icon.
- That address is answered to only there, with an `Origin` of `http://`, it and
  the port; devc-desktop's routes and role are refused.

#### The host status strip and usage limits

The sidebar's foot is a one-line strip of host-level indicators: the
account-wide agent usage limits (Claude's 5h window as used / time to reset,
`33%/3h10m`), then devc-bridge (`bridge ●` / `bridge ○ off`, `☕ awake` while
keepawake holds the host awake). Hover the usage for every window on its own
row (`5h 33%/3h10m`, `7d 18%/6d4h`). Usage is shown once for every session,
from whichever one reported last; once a window's reset time passes with no
newer report it shows as `—` rather than the old percentage. An observation
over 15 minutes old is dimmed, and the item is highlighted when any window,
shown or not, is at 90% or more.

Claude Code hands its usage limits only to the status line, so the status line
has to write them down. [`scripts/devc-usage-tap`](../scripts/devc-usage-tap)
(needs `jq`) reads one status-line input on stdin and replaces
`${CLAUDE_CONFIG_DIR:-~/.claude}/devc-usage.json`; it never prints, never fails,
and skips inputs without `rate_limits` (early in a session, or API-key auth).
`devc web` watches that file in the Claude home devc mounts into every container
(`~/.config/devc/.claude`), in the one sandboxes share if you mount it
(`~/.config/devc-sbx/claude`) and in the host's own (`$CLAUDE_CONFIG_DIR`,
default `~/.claude`). It reads the same three on every connected sandbox host
(`sandboxHosts`), over ssh, every 30 seconds. The newest observation wins, so
all of them should be on one Claude account. To wire it up, copy the script next to
your `statusline.sh` in each Claude home whose sessions should report:

```sh
cp scripts/devc-usage-tap ~/.config/devc/.claude/   # every devc container
cp scripts/devc-usage-tap ~/.config/devc-sbx/claude/ # sandboxes that share this home
cp scripts/devc-usage-tap ~/.claude/                # sessions on the host
```

and add the tap to `statusline.sh` straight after it reads its input:

```bash
input=$(cat)
tap="$(dirname "$0")/devc-usage-tap"
[ -x "$tap" ] && printf '%s' "$input" | "$tap" >/dev/null 2>&1 &
```

Until a session reports, the strip shows no usage. Seeing usage needs a server
with the `usage` message (`--live-yolo`, or a `devc` built from this version).

#### Time tracking

While it runs, `devc web` keeps a log of how time is spent, by you and by
agents, per terminal, attributed to the container (its project folder), the
repo the pane's folder is in, that repo's branch, the agent and the pane's
title. A pane started by **Send task** also carries its task's session id.

- **Your time** is input (keys, mouse, scroll) through a devc web page (a
  browser tab, devc-desktop, `/main` in VS Code), counted only while that page
  is visible and its window focused. Five minutes without input is idle, and a
  hidden or unfocused page is idle at once. Typing in VS Code's own editor or
  in the Herdr app is not counted.
- **Agent time** is herdr-core's agent status: `working` and `blocked` (waiting on
  you) count; `idle`, `done` and `unknown` don't.
- **Only while devc web runs.** Agents keep working when it is stopped, and
  that time is a gap in the log.
- **Local only.** Titles can hold task text, so nothing is sent anywhere.

The raw log is `~/.config/devc/activity/YYYY-MM-DD.jsonl`: state changes, one
JSON object per line. With several `devc web` servers on the host, each logs
its own pages' input and focus, and only the one running the task queues (see
**Tasks**) logs the containers' panes and agents and writes the rollups. That
server rolls each day up into
`~/.config/devc/activity/rollup/YYYY-MM-DD.json`
(`{version: 1, date, complete, rows}`, a row per container, repo, branch and
agent with `userActiveMs`, `agentWorkingMs` and `agentBlockedMs`), today's
every 5 minutes and when it stops. At startup it completes any past day's
rollup, then deletes raw logs older than 90 days whose rollup is complete.
Rollups are kept, and are what other tools should read.

`devc time` prints the last 7 days as a table, grouped by repo, with your time,
agent working and agent blocked time, and a total. `--days N` changes the
range, `--by branch` or `--by agent` the grouping, and `--json` prints the
rows themselves. It reads the files only, so it works whether or not
`devc web` is running. Recording needs a server with the `page_state` message
(`--live-yolo`, or a `devc` built from this version); the page sends it either
way, and an older server ignores it.

#### Live mode: `devc web --live` and `--live-yolo`

Live mode serves a devc-tools checkout's `devc/` directory on the **host** (the
one holding `main.ts`), e.g. `~/code/tools/devc-tools/devc`, instead of the
built-in copy. It is the same checkout that containers with the `devc:source`
mount see read-write at `/workspaces/tools/devc-tools`: two names for one
directory, from either side. Name it once in the
[global config](#the-global-config) (`~/.config/devc/config.jsonc`, or
`config.json`):

```json
{ "webSource": "~/code/tools/devc-tools/devc" }
```

`devc config --global` keeps the key when it rewrites the file. `--source DIR`
names a checkout for one run instead. Without `--live`, `--live-yolo` or
`--source`, `devc web` serves the built-in copy, whatever the config says: any
agent that can write to the checkout can change what live mode runs, so it is
only ever on when asked for, run by run.

- **`devc web --live`: the page only.** The server is the built-in one; it
  serves and watches the checkout's `web/static/`. The page is the only
  checkout code that runs, in your browser tab, and the server will not act on
  its behalf beyond the containers already running: it starts no containers,
  adds no projects and pins none (the page hides those controls; start a
  project from a terminal). A page change that needs a server change the
  installed `devc` doesn't have needs `--live-yolo`, or a newer `devc`.
- **`devc web --live-yolo`: the page and the server code.** The `devc` you started
  becomes a supervisor: it runs `deno run … main.ts web` in `DIR` as a child,
  which serves the checkout's own server code, and restarts it on every change
  that passes `deno check`. That code runs on the host as you, so use it only
  while working on the server. Needs `deno` on the host `PATH`; a missing
  `DIR/main.ts` or `deno` exits 1 with a `devc web:` message.

Edits reach the open tab without a new URL:

- **Page** (`web/static/**`, both modes): a tab that loaded the changed file
  reloads (tile layout is in `localStorage`, terminal contents in herdr-core, the
  tile that had the keyboard gets it back, and file and diff tiles keep their
  scroll positions), or for a CSS-only change swaps
  the stylesheet in place; a tab that didn't load it
  (`/sidebar` for a `tiles.js` edit) is left alone. A reload waits, with a
  toast and **Reload now**, while a dialog is open, a focused field has text,
  a file tile has unsaved edits, or a key or click came in the last 2 s.
- **Pausing** (both modes): **live**, beside the connection dot at the right
  end of the status strip across the foot of the page, pauses live reload for
  every devc web tab of that browser (**live ⏸ paused**; it stays paused across
  their reloads).
  Page edits then wait: the button reads **live ⏸ UI changed**, and clicking it
  resumes and reloads.
- **Server** (`.ts` under `devc/` or `devc-core/`, not `tests/`;
  `--live-yolo` only): the supervisor runs `deno check main.ts` while the old
  server keeps serving. If it fails, it prints
  `devc web: not restarting: deno check failed` and the errors, and keeps the
  old server. If it passes, it restarts the child; the page reconnects by itself
  within a few seconds.
- **A crash** (`--live-yolo` only): if the child exits on its own, the
  supervisor serves the built-in copy on the same port and token
  (`devc web: server exited (…); serving the built-in copy until the next
  change`) until a change passes `deno check` again.
- **A broken page** (both modes): an error before the page has rendered (or
  5 s without rendering) shows an overlay with **Reload** and **Load last
  good**. The latter opens `/safe/`, a snapshot of the last page a browser
  rendered (`~/.cache/devc/web/last-good/`), with a "Safe mode" banner and a
  link back.

Running `deno task run web` directly in a checkout (no `--live`) is not live:
it serves the files from disk, so a browser refresh shows page edits, but
nothing is watched.

#### Changing devc web while using it

For an agent in a pane of `devc web` asked to change the UI:

- **Where the code is:** the page is `devc/web/static/` (`app.js`, `layout.js`,
  `renderer.js`, `lib/`, `style.css`, `index.html`, `boot.js`); the server is
  `devc/web/*.ts`. From a container with the `devc:source` mount, that is
  `/workspaces/tools/devc-tools/devc/…`.
- **What happens on save:** a page file reloads each tab that loaded it, once
  the user is idle (a `.css` file swaps in place); a server `.ts` file restarts
  the server, but only once `deno check main.ts` passes. Your own pane reconnects too.
- **How to verify:** `deno task check` and `deno task test` in `devc/`.
- **If the UI breaks:** the user can click **Load last good** (or open
  `/safe/`), or fall back to `devc herdr` in a terminal. Fix forward, or
  `git checkout` the file. Keep page URLs relative (`./x.js`), so the page also
  works under `/safe/`. **Never edit `boot.js` together with other page
  files**: it is what shows the way out of a broken page.

Known limitations:

- **A terminal open in several places has one size.** herdr-core sizes a terminal's pty to the
  viewer that resized it last, so a tile and the Herdr app showing the same terminal take
  turns.

#### Editing in a terminal

**Open in editor** runs `$EDITOR`. When that is unset, it runs the first of
`micro`, `nano` and `vi` that is installed in the container. The non-modal
editors come first, so you never land in `vi` without asking for it. The
[`micro`](../features/micro/README.md) Feature installs micro: typing inserts
text, Ctrl+S saves, Ctrl+Q quits (which closes the pane), and Ctrl+G shows the
help. To use another editor, set `EDITOR` in your shell prefs
(`~/.config/devc/shell/10-prefs.sh`, see
[Shell setup](#shell-setup-shell-folders)).

What reaches an editor through devc web (measured with Helix under Herdr 0.9.5, before devc web
moved to herdr-core; not measured again since):

- **Colors** are truecolor: Herdr set `COLORTERM=truecolor` in every pane.
- **Keys** reach the editor, except what the browser keeps for itself: off a
  Mac, `Ctrl+W` closes the browser tab. On a Mac, `Option+key` types a character, not `Alt+key`.
- **Mouse:** a click places the cursor and a drag selects; the wheel scrolls the editor when it
  tracks the mouse, else the terminal's scrollback.
- **Copying:** an editor's own copy (micro's Ctrl+C) stays inside the
  container. It cannot reach your clipboard: devc web's terminal does not act on OSC 52. A plain drag copies the screen text under it to your clipboard.
  **Shift+drag** selects without the editor seeing it. Pasting from the page
  inserts the text as it was copied.

### The library: `@devc-tools/core`

Everything above except attaching an interactive shell — start/rebuild/stop/down,
status, mounts, exec, the `devc.json` overlay, the config wizard's pure helpers —
lives in the sibling [`devc-core/`](../devc-core/README.md) package and is
consumed from source here. `devc` compiles unchanged into the same `deno compile`
binary described below; `devc-core` additionally publishes to npm as
`@devc-tools/core`, for a programmatic consumer (a coding-agent extension, a
script) that wants `ContainerInfo` back as a value instead of parsing a CLI's
stdout. See [`.plans/archived/devc-core-npm-library.md`](../.plans/archived/devc-core-npm-library.md)
for the design.

### The embedded devcontainer CLI

`devc` does not look for a `devcontainer` on your `PATH`. It depends on
`@devcontainers/cli` as a pinned npm package, which `deno compile` embeds in the
binary — so `devc up` works on a machine with only Docker installed, and can
never disagree with a differently-versioned CLI someone happened to install.

`@devcontainers/cli` publishes no programmatic API — its `package.json` declares
only `bin`, and importing its bundle _runs_ the CLI against `process.argv` and
then calls `process.exit()`. So `devc` re-execs **itself** with a hidden
`__devcontainer` subcommand: that child sets `process.argv` and imports the
bundle, becoming a devcontainer CLI, and the parent pipes its stdout exactly as
it piped the old PATH binary's. Nothing about the argv `devc` builds changed.

Two consequences worth knowing:

- **`devc` runs with an unscoped `--allow-run`**, where it used to allowlist
  `docker,devcontainer,git,tmux,tty`. A `devcontainer.json` may declare an
  `initializeCommand`, which the CLI runs on the **host** through `/bin/sh -c`
  (devc's own bundled default declares one), and an allowlist containing
  `/bin/sh` permits every host command anyway. It also gains `--allow-sys` and
  `--allow-net`, both the CLI's: `osRelease` at startup, and its own HTTPS
  fetches of Features from OCI registries during `up`. The
  `Info Failed to resolve '<name>' for allow-run` line Deno used to print for
  each missing allowlisted binary goes away with the allowlist.
- **Upgrading the CLI is a `devc` release.** The version is pinned in
  `devc/deno.json`'s `imports`, alongside the identical pin in
  `.github/workflows/publish-feature.yml`; bump both together.

## Optional overlay: `devc.json`

Whatever lands in `.devcontainer/` runs **without `devc` installed at all** —
that is the rule the whole tool is built around. `devc.json` does not weaken it:
the overlay is merged into an effective config written to `~/.cache/devc/`, and
_never_ into the project's own `devcontainer.json`. A checkout without `devc`
still builds and runs from the standard config; it just does not get the
overlay's contributions. Un-augmented, not broken.

**An overlay may set any `devcontainer.json` key**, plus devc's own keys:

```jsonc
{
  // Any devcontainer.json key. `mounts` takes the full spec vocabulary — including
  // `readonly`, which the old flag-based overlay could not express.
  "mounts": [
    "type=bind,source=${localEnv:HOME}/notes,target=${containerWorkspaceFolder}/../notes",
    "type=bind,source=${localEnv:HOME}/reference,target=/reference,readonly"
  ],
  "features": {
    "ghcr.io/devcontainers/features/rust:1": { "version": "latest" }
  },
  "remoteEnv": { "MY_VAR": "value" },
  "runArgs": ["--cap-add", "SYS_PTRACE"],
  "forwardPorts": [3000],

  // null deletes what the layers below set.
  "initializeCommand": null,

  // devc-only. false disables every Feature devc contributes on its own (devc-config
  // today — see "Project post-create hook" below). Default true. Unlike everything
  // else, this one is a *veto*: a user-level `false` wins even when a project sets it
  // back to `true` — see below.
  "baselineFeatures": true,

  // devc-only. false stops devc mounting the host's devc-bridge client into
  // bridge-enabled containers — see "The client mount" below. Default true; the
  // highest layer wins. Any non-boolean fails the command.
  "bridgeClientMount": true
}
```

Where it can live — **first hit wins per level, and the losers are not merged**:

```text
~/.config/devc/devc.jsonc               your own, applied to every project   (lowest precedence)
~/.config/devc/devc.json
~/.config/devc/repos/<key>/devc.jsonc   every checkout of one git repo
~/.config/devc/repos/<key>/devc.json
<project>/.devc/devc.jsonc              this project                         (highest precedence)
<project>/.devc/devc.json
<project>/.devcontainer/devc.jsonc
<project>/.devcontainer/devc.json
```

- **Both project locations are first-class**, and behave identically.
  `.devcontainer/devc.json` is often the better fit for a **gitignored local
  override** — one file to `.gitignore`, sitting beside the config it overlays —
  while `.devc/` suits a repo that wants `devc`'s files grouped in one place.
- **Committed or gitignored, both are valid.** Committed, it says the repo has
  adopted `devc` as a tool it depends on. Gitignored, it is a purely local
  override: you add bind mounts for your own machine in a repo that need not
  know `devc` exists, and the `.devcontainer/` your teammates check out is
  untouched by definition.
- **Applies in both modes** — a project with its own
  `.devcontainer/devcontainer.json` gets the overlay just like the zero-config
  path does.
- `.json` vs `.jsonc` is naming convention only; both are parsed as JSONC
  (comments, trailing commas).
- **`devc up --print-config`** prints the merged result, and starts nothing.
  That is the answer to "what did my overlay actually do".
- Container config is bound at create time, so run `devc build` after editing an
  overlay.
- `devc config` writes the `mounts` key's two managed fences here — see
  [which file it writes](#which-file-it-writes). The other keys are yours; the
  wizard never touches them.
- `devc init` is unaffected and still requires a **missing or empty**
  `.devcontainer/`: a lone `devc.json` in there counts as content. Move it
  aside, run `init`, move it back.

### Repo overlay: one file for every worktree

A **repo overlay** applies to a git repository's primary checkout and every
linked worktree of it, wherever those live, and is written into none of them:

```sh
cd ~/code/app                  # the primary, any worktree, or a subfolder of either
devc config --repo             # the usual wizard, writing the repo overlay
git worktree add ../app.worktrees/feat
devc up ../app.worktrees/feat  # picks the repo overlay up automatically
```

- **Which repo.** devc follows the checkout's `.git` (a directory, or a
  worktree's `gitdir:` file and the `commondir` beside it) to the git directory
  every checkout shares, e.g. `~/code/app/.git`, with symlinks resolved. It
  reads files only and runs no `git`. A submodule is its own repo, a worktree of a
  bare repo belongs to the bare repo, and two clones of the same remote are two
  repos.
- **Where.** `~/.config/devc/repos/<name>-<hash>/devc.jsonc`: `<name>` is the
  repo's folder name, `<hash>` the first 8 hex of the SHA-256 of that git
  directory's path. `devc status` prints the path for the current checkout —
  `repo overlay: ~/.config/devc/repos/app-1a2b3c4d/devc.jsonc`, or `none` and
  where it would go.
- **Same keys, same paths as the user overlay.** Relative paths are not
  resolved against `~/.config/devc/repos/<key>/`; use absolute paths,
  `${localEnv:HOME}`, or `${localWorkspaceFolder}`, which is the checkout being
  started, not the primary.
- **Config is shared, containers are not.** Every worktree keeps its own
  container, merged config and devc-bridge key. After editing the repo overlay,
  run `devc build` in each checkout whose container should pick it up.
- **To stop using it**, delete or rename its directory.
- **After moving the repo** the hash changes, so the old overlay no longer
  applies: run `devc status` in the moved repo and `mv` the old directory to the
  path it prints.
- A git directory devc cannot read (a dangling `gitdir:`, say) means no repo
  overlay, and one warning on start once `~/.config/devc/repos/` exists. An
  overlay file that exists but is invalid fails the start, as a broken user
  overlay does.

### How the layers merge

Lowest to highest: **devc → base config → user `devc.json` → repo `devc.json`
→ project `devc.json`**. Per key of each layer in turn:

| Kind                                              | Rule                          |
| ------------------------------------------------- | ----------------------------- |
| `null`                                            | Deletes the key, at any depth |
| A key named in that layer's `"$replace": ["key"]` | Set outright, no merging      |
| Two objects                                       | Merge recursively, per key    |
| Two arrays                                        | Append, lower layer first     |
| Anything else                                     | The higher layer wins         |

Then, once over the result: **`mounts` dedupe by target** — a later entry
sharing an earlier one's target replaces it in place, so the base's ordering
survives and the highest layer's value wins — and
`customizations.vscode.extensions` dedupe by id.

One deliberate exception:

- **`baselineFeatures` is a veto, not "project wins".** It is
  `user && repo && project`: a machine owner's `false` cannot be talked back on
  by a repo's `devc.json`. Any one layer can still turn it off on its own.

Target dedupe is what turns "append" into "override": pointing an overlay mount
at a target the base config already mounts replaces that mount rather than
colliding with it (two entries on one target used to reach Docker and fail the
create with `Duplicate mount point`). `$replace` is for the case none of that
covers — "throw away everything the layers under me said about this key" — and
is rarely the answer.

**Nothing is substituted by devc on the way in.** `${localEnv:HOME}`,
`${containerWorkspaceFolder}` and friends are written through verbatim and
resolved by the devcontainer CLI, so `${devcontainerId}` and
`${containerEnv:…}` work in an overlay value too.

### What an overlay can and cannot get away with

- **Errors are loud, with one exception.** A `devc.json` that doesn't parse
  fails the command, naming the file — this file exists only for `devc`, and
  silently starting a container without its contributions is worse. A key that
  is not a `devcontainer.json` key warns on stderr naming the key (so a typo like
  `"mount"` is visible) and is passed through, where the CLI ignores it. The one
  exception is a non-boolean `baselineFeatures`, which warns and falls back to
  the default (`true`) rather than failing the command — there is no
  container-missing-your-mounts asymmetry to justify a hard error either way.
- **`mounts` is shape-checked only.** An entry must be a string with a `target=`
  (or `dst=`) field, or an object with a `target` property; that check exists to
  give a better error than Docker's, not to constrain the vocabulary. Field
  order, `readonly`, `consistency` and the object form are all fine.
- **An overlay can replace the base config's shape.** Setting `image`, `build`
  or `dockerComposeFile` drops the other two (they are mutually exclusive in the
  spec) and warns naming what it replaced. So does replacing a lifecycle command
  — those are single-valued, so only the highest layer's runs. To _add_ a
  create-time step rather than replace one, use the
  [project post-create hook](#project-post-create-hook-devc-post-createsh).
- **`readonly` still does not survive on Docker Compose projects.** The CLI
  rewrites `mounts` into its generated compose file and drops the field on the
  way. That is a CLI limitation, not devc's.
- **`additionalFeatures` is gone.** The key is `features`, merged into the base
  config's own. An overlay still using the old name gets the unknown-key warning
  above.

## Project post-create hook: `devc-post-create.sh`

The overlay covers **declarative** extension — mounts, features, env. This is the
**imperative** half: a script that runs at container-create time, after devc's
own baseline setup. Together they let a project extend its container without
owning (or even being aware of) a `.devcontainer/` devc controls.

Drop an executable script at either location — first hit wins, same order and
same both-are-first-class rule as the overlay itself:

```
.devc/devc-post-create.sh
.devcontainer/devc-post-create.sh
```

It runs via the
[`devc-config` Feature](https://github.com/devc-tools/devc-tools/tree/main/features/devc-config),
which devc contributes to **every** container it starts — it is the lowest layer
of the merge that produces the effective config, with no configuration from you. That reaches every project devc starts, including one
with its own hand-written `.devcontainer/devcontainer.json` that devc has never
touched. devc's own baseline (the `agents` and `git-container-config`
Features) is ordered ahead of it via `installsAfter` in `devc-config`'s own
manifest, so `.claude` + seed links and git identity are already in place by
the time the hook runs — the same guarantee a prior version of this Feature
got from a top-level `onCreateCommand`, now expressed as Feature-to-Feature
ordering instead, since all three are Features competing in the same phase.
The same fence also carries devc's own prompt/title/`devc attach` first-prompt
clear `~/.bashrc` block, appended right after the hook — so a genuinely
project-owned `.devcontainer/devcontainer.json` gets that shell behavior too,
not just a zero-config or `devc init` one.

**The contribution is dynamic only — devc's own bundled `devcontainer.json` does
not declare this Feature.** That means it reaches every container `devc up`
starts, but not a `devc init`-scaffolded project run later with `devc`
uninstalled: what this Feature does (running a script
you wrote specifically for devc's own convention) is devc-specific, so it is
fine — deliberately — for that one case to lose it. Declare
`"devc-config": {}` yourself if you want it without devc.

Turn it off with `"baselineFeatures": false` in a `devc.json` overlay — see
[Optional overlay: `devc.json`](#optional-overlay-devcjson) — which also
disables any other Feature devc contributes on its own. If your own
`devcontainer.json` (or an overlay's `features`) already declares `devc-config`
under any tag, devc's contribution steps aside rather than installing a second
copy.

```bash
#!/bin/bash
set -e
# cwd is the project root, so relative paths work
cd tools/mycli && cargo install --path .
```

The contract:

- **cwd is the project root** (`$PROJECT_PATH`), so relative paths resolve
  against the repo. The Feature's own `post-create.sh` establishes this itself
  rather than inheriting it from anything devc runs.
- **It must be executable.** A hook that exists but is not executable — or is a
  dangling symlink — **fails the create** naming the path, rather than being
  skipped. A hook that never runs is the failure mode this is designed to
  prevent, so it is never silent.
- **No fall-through.** Existence selects the hook; if `.devc/`'s copy exists but
  cannot run, devc does not quietly fall back to `.devcontainer/`'s.
- **A nonzero exit fails the create.** The hook is invoked directly under
  `set -e`.
- **devc never writes or reads it.** The Feature it runs through gets installed
  by the devcontainer CLI, not by devc; the hook is yours. Like the overlay, it
  is equally at home committed (the repo depends on devc) or gitignored (one
  developer's local setup).
- Changes take effect on the next container **create**, so run `devc build` after
  editing one.

## Default overrides: `~/.config/devc/templates/`

A **sparse** per-file overlay on the bundled default. Any file you put here
replaces the same-named bundled one — everywhere the bundle is used:

```text
~/.config/devc/templates/Dockerfile           your build, for zero-config projects and
~/.config/devc/templates/devcontainer.json    what `devc init` scaffolds
```

- **Never created by `devc`.** It stays absent until you make it, and holds only
  the files you want to change.
- **Re-applied every run**, so a `devc` upgrade keeps shipping its new defaults
  for every file you have _not_ overridden. Delete a file from here and the
  bundled version is back on the next run.
- **Reaches project mode too.** `devc init` scaffolds from the same layered set,
  so a `Dockerfile` customization reaches a project's own `.devcontainer/` and
  not just the zero-config path. (`devc config` scaffolds nothing — it only
  writes the overlay — so nothing it does can disturb a template.)
- A template `devcontainer.json` still gets the zero-config path rewrite
  (`initializeCommand` → the cache dir), so keeping the standard in-project
  reference in it is fine.
- The one lifecycle entry script left (`initialize-command.sh`) gets its exec
  bit restored on scaffold.
- **`devc.json` does not belong here** — it is skipped, with a warning on
  stderr. The two are adjacent paths meaning opposite things: `templates/` holds
  files _copied into_ a project's `.devcontainer/`, which run without `devc`
  installed, while the [overlay](#optional-overlay-devcjson) is a devc-only
  layer applied as flags at launch. A `devc.json` left here would be copied to
  `<project>/.devcontainer/devc.json` and read back as that _project's own_
  overlay — the highest-precedence slot — putting your machine's bind mounts
  into every repo you scaffold. For mounts that apply to every project, the file
  goes one level up, at `~/.config/devc/devc.jsonc`.

## Claude config: `~/.config/devc/.claude` and `~/.config/devc/claude-seed`

devc creates two host directories and mounts both. They do very different
things, and only the first is the one you normally use:

| Host directory               | Where it lands in the container                          | What it is                                                                    |
| ---------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `~/.config/devc/.claude`     | `~/.claude` — bind, read-write                           | **Your Claude home.** Whatever is here _is_ `~/.claude` in every container.   |
| `~/.config/devc/claude-seed` | the `agents` Feature's fixed seed path — bind, read-only | Inert unless you set that Feature's `"claudeSeed": true`. Usually left empty. |

### The normal shape: one Claude home, shared

`~/.config/devc/.claude` is bind-mounted **as** the container's `~/.claude`.
Nothing is linked, nothing is copied, nothing runs at create time:

```text
~/.config/devc/.claude/CLAUDE.md      is  /home/vscode/.claude/CLAUDE.md
~/.config/devc/.claude/settings.json  is  /home/vscode/.claude/settings.json
~/.config/devc/.claude/statusline.sh  is  /home/vscode/.claude/statusline.sh
```

- **Every file, not just the top level**, and writable rather than read-only —
  Claude Code writes its own state back into it, including your login, so **one
  login covers every container on the machine**.
- **Live.** Host edits show up immediately; no rebuild, no recreate. File modes
  carry over, so `statusline.sh` keeps its exec bit.
- **Missing is fine.** `devc` creates the directory if absent, and says so the
  once. An empty one is valid.
- **Nothing is copied in for you**, and in particular your host `~/.claude` is
  never read. Whether your personal `CLAUDE.md`, `settings.json` or
  `statusline.sh` should reach every container is a decision only you can make,
  so making it means copying (or symlinking) the file in yourself:

  ```sh
  cp ~/.claude/CLAUDE.md ~/.config/devc/.claude/
  ```

What you give up, so it is a decision and not a surprise: `.claude.json`'s
`projects` entries are keyed on the container path, and devc lands every project
at `/workspaces/<folder basename>` — so two host projects sharing a basename
share one entry, and with it `hasTrustDialogAccepted`, `allowedTools` and
`mcpServers`. `docker volume rm` no longer resets one container's Claude state
either. If either matters to you, take the isolated shape below.

### The four shapes

| `~/.claude` mount       | `claudeSeed`          | Result                                                                                           |
| ----------------------- | --------------------- | ------------------------------------------------------------------------------------------------ |
| bind — **devc default** | `false` — **default** | One shared `~/.claude` across every container. Host files appear directly; no seed, no symlinks. |
| bind                    | `true`                | Shared `~/.claude` **plus** seed links written into it. Legal, rarely wanted.                    |
| volume — one added line | `false`               | Isolated per-container state, no shared config. This is the bare `agents` Feature's own shape.   |
| volume                  | `true`                | Isolated state, shared config via read-only links — what devc did before `devc-core` `0.2.0`.    |

Rows 3 and 4 are reached by adding **one** `mounts` entry to the project's
`devc.jsonc` naming the **same target** as devc's bundled bind:

```jsonc
"type=volume,source=claude-code-config-${devcontainerId},target=/home/vscode/.claude"
```

Same-target mount entries collapse keeping the later layer, so your overlay's
volume **replaces** the bundled bind. Add the line; do not try to delete the
inherited one.

Row 2 is legal but rarely wanted. The seed never overwrites a real file, so with
a bind in place it can only supply names that are _not_ already in your Claude
home — and since the bind _is_ your Claude home, a seed `CLAUDE.md` is skipped
every time. The links it does create point at a container path, so they read as
broken symlinks when you open the host directory.

### Migrating

**No files move.** `~/.config/devc/.claude` used to be the read-only seed source
and is now the container's real `~/.claude`, at the same path, and its contents
(`CLAUDE.md`, `settings.json`, `statusline.sh`) are already the right ones.
`~/.config/devc/claude-seed` is created empty. A `statusLine.command` pointing at
`"$HOME/.claude/statusline.sh"` resolves to a real file at the same container
path instead of a symlink into the seed.

**What is left behind:** the old per-devcontainer `claude-code-config-*` volume,
and with it `.credentials.json`, `.claude.json`, `projects/` and
`history.jsonl`. That means **one re-login per machine**, and the loss of
in-container prompt history. The volume is orphaned rather than deleted, so
anything you want back can be copied out by hand; `docker volume prune` reclaims
the rest.

Projects whose `.devcontainer/devcontainer.json` was written by an earlier `devc`
carry the old mount line — `devc` writes infra mounts once at creation and never
re-asserts them, so replace it by hand with:

```jsonc
"initializeCommand": "mkdir -p \"$HOME/.config/devc/.claude\" \"$HOME/.config/devc/claude-seed\"",
// …and in "mounts":
"type=bind,source=${localEnv:HOME}/.config/devc/.claude,target=/home/vscode/.claude,consistency=cached",
"type=bind,source=${localEnv:HOME}/.config/devc/claude-seed,target=/usr/local/share/devc-features/agents/claude-seed,consistency=cached,readonly",
```

The `initializeCommand` is what creates the mount sources on a machine without
`devc` installed (a bind mount with a missing source is a hard error, not an
auto-created directory). It has to be top-level — it is the only host-side
lifecycle hook — so a project that needs its own `initializeCommand` should keep
the `mkdir -p` in it.

`devc` appends its own check to the command — in the merged config under
`~/.cache/devc/`, never in the project's file — that every bind mount source
exists once your command has run; a missing one stops `devcontainer up` there,
naming the path, before the image build. An object-form `initializeCommand`
(whose entries run in parallel) gets no check, nor does any command on Windows;
a failed `up` still names a missing source in its error.

## Shell setup: `shell/` folders

Every interactive container shell sources two optional layers of `*.sh`, after
devc's own additions (prompt, terminal title, `nvm` auto-use) and before the
`devc attach` first-prompt clear:

```text
~/.config/devc/shell/*.sh          your preferences, every project   (host, read-only mount)
<project>/.devcontainer/shell/*.sh this project's settings           (workspace)
```

```sh
# ~/.config/devc/shell/10-prefs.sh
alias ll='ls -alF'
export EDITOR=vim

# .devcontainer/shell/10-project.sh
alias t='deno task test'
export DATABASE_URL=postgres://localhost/dev
```

- **User first, then project**, so a project's committed settings win on
  conflict — the same `system → global → local` order git uses. A project that
  _assigns_ rather than appends to a shared variable (`PS1`, `PATH`) will
  therefore override your personal one.
- **Order within a layer** is glob (name) order. Prefix with `10-`, `20-`, … to
  control it.
- **Optional.** Missing or empty directories do nothing. Neither is created or
  written by `devc config`, and neither is ever overwritten, so both are yours —
  commit the project one or `.gitignore` it. Only `*.sh` is sourced; a
  `README.md` alongside is ignored.
- **Live.** Both layers are _sourced_ from `~/.bashrc`, not appended into it —
  edits apply to the next new shell, with no rebuild and no recreate. Deleting a
  file stops it being read. The user layer is a read-only bind mount, so host
  edits are picked up the same way.
- **Both modes.** The project layer works in the zero-config path too: a project
  can have only `.devcontainer/shell/` and no `devcontainer.json` and still get
  it, since it is found through the workspace mount at `$PROJECT_PATH`.
- **Interactive shells only.** The project layer additionally needs
  `PROJECT_PATH` — the workspace root devc sets as `remoteEnv` and re-passes on
  `exec`/`attach`; a raw `docker exec … bash` without it deliberately sources
  nothing. The user layer is at a fixed container path and does not depend on
  it.
- Avoid setting `PROMPT_COMMAND` outright (append to it instead) — replacing it
  drops the first-prompt clear that `devc attach` installs after these layers
  run.

`~/.config/devc/shell` is created by `initialize-command.sh`, because a bind
mount errors on a missing source rather than creating it. Projects whose
`.devcontainer/devcontainer.json` was written by an earlier `devc` predate the
mount — `devc` writes infra mounts once at creation and never re-asserts them —
so add it by hand to pick up the user layer:

```jsonc
"type=bind,source=${localEnv:HOME}/.config/devc/shell,target=/usr/local/share/devc/shell,consistency=cached,readonly",
```

## Git protection: frozen `.git/config` and `.git/hooks`

A devcontainer bind-mounts your repo, `.git` included — so everything in
`.git/config` and `.git/hooks` is writable by whatever runs in the container.
Both are **code**: they name programs git runs. A `pre-push` hook or a
`core.fsmonitor` written from inside executes **on your host, as you**, the next
time you or your editor runs git in that repo.

devc closes that by default. For every bind-mounted repo it can see, three
mounts are merged into the effective config:

```
type=bind,source=<repo>/.git,target=<target>/.git
type=bind,source=<repo>/.git/config,target=<target>/.git/config,readonly
type=bind,source=<repo>/.git/hooks,target=<target>/.git/hooks,readonly
```

This covers the **project itself** (whose repo the devcontainer CLI mounts on its
own, not as a `devc:source` row) and every `devc:source` row whose `.git` is a
real directory.

A row whose source **is** a git dir gets two mounts instead, because the row
itself is already the mountpoint that stops a rename:

```
type=bind,source=<gitdir>/config,target=<target>/config,readonly
type=bind,source=<gitdir>/hooks,target=<target>/hooks,readonly
```

That shape comes up three ways, two of them automatic:

- **A worktree as the project folder.** The devcontainer CLI mounts the primary
  repo's `.git` itself (`--mount-git-worktree-common-dir`), at a target it
  computes; devc computes the same target and freezes it. Without this, a
  worktree container's primary `config` and `hooks` were writable.
- **A worktree picked in `devc config` without its primary.** The wizard adds a
  row for the primary's `.git` alone.
- **A bare repo** you mount by hand.

A row is skipped when it has no `.git` and is not a git dir, when its `.git` is
a _file_ (a linked worktree — covered by its primary), or when the row is
already `readonly`. A git dir with no `hooks` directory is skipped too (a bind
mount with a missing source fails the whole `up`) and reported as
`UNPROTECTED`.

The first mount is read-write on purpose. `config` + `hooks` is the **maximum**
that can be frozen: git rewrites config by `config.lock` + rename and takes
`*.lock` files all over `.git/`, so `.git/`, `refs/`, `objects/` and `logs/`
must stay writable. Making `.git` itself a mountpoint is what stops
`mv .git .git-old` — a mountpoint cannot be renamed or unlinked (`EBUSY`), while
its non-mount parent can. `chmod` is no defence for either file: git only needs
the _directory_ write bit to replace them.

Everything still works. `commit`, `checkout -b`, `tag`, `stash`, `merge`,
`cherry-pick`, `rebase`, `reflog`, `pack-refs`, `gc` and `worktree add` were all
measured green with both files frozen. One pair on the primary repo covers every
**linked worktree**, including ones created after the container starts: worktree
`git config` writes the _common_ `.git/config` and worktree hooks resolve from
the common `.git/hooks`. (`git config --worktree` would escape that, but it is
refused without `extensions.worktreeConfig`, which lives in the frozen config
and so cannot be bootstrapped from inside.)

Check it with `devc status`, which reads the container's live mount table rather
than trusting the config:

```
$ devc status
running
git protection:
  /workspaces/proj: protected
  /workspaces/extra: MISMATCH
    /workspaces/extra/.git/config is mounted read-write
```

`UNSUPPORTED` marks an umbrella mount (see caveat 4) and `UNPROTECTED` a git
dir with no `hooks` directory; neither is ever protected. `MISMATCH` means devc
believes the repo is protected and the container disagrees — a mount you declared on the same target (which legitimately wins,
see below), or a container created before the mounts existed. `devc build`
recreates it.

### The operating rule: configure on the host, run in the container

Repo config is now **read-only from inside**. Anything that writes it is a
_setup_ step, so do it on the host and let the container inherit it — a frozen
config faithfully carries whatever the host already set. The ones that will bite
you, because the failure is a bare `EROFS`/`EBUSY` that a wrapping tool buries:

| Command                   | Why it fails, and what to do                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `git submodule init`      | writes `submodule.<path>.url` and `.active`. Run it on the host.                                                                                  |
| `git lfs install --local` | unnecessary — `git-container-config` puts the LFS filters in the container's **global** config.                                                   |
| `git config user.email …` | per-repo identity. Set it on the host; the container's identity comes from `~/.config/devc/git-identity/gitconfig` (see [Git setup](#git-setup)). |
| `gh repo set-default`     | writes a remote config key. Run it on the host.                                                                                                   |
| pre-commit's `install`    | writes `core.hooksPath` and a hook file. Run it on the host.                                                                                      |
| husky's `prepare` script  | writes `core.hooksPath`. `HUSKY=0` disables it.                                                                                                   |

Freezing `hooks/` does **not** disable the hooks already there — devc-tools' own
`prepare-commit-msg` keeps running, for agent commits too. Only _installing_ a
new one is blocked.

Note also that the container's **global** `~/.gitconfig` stays fully writable.
That is deliberate: it is container-local and wiped on every rebuild, so nothing
written there reaches your host.

### Turning it off

`gitProtect` is a top-level key in any `devc.json` overlay, read from the merged
config, so a project can override the user level:

```jsonc
"gitProtect": true                                  // the default
"gitProtect": false                                 // off entirely
"gitProtect": { "exclude": ["/workspaces/foo"] }    // off for one row, by container path
```

An unrecognized value is an **error**, not a silent `true` — a security control
that reads as enabled while doing nothing is the one failure worth refusing to
start over. A single derived mount can also be replaced by declaring your own on
the same target, which wins through the overlay's normal `mounts` dedupe;
`devc status` then reports `MISMATCH` so the replacement is never silent.

### Docker Compose is refused, not degraded

The devcontainer CLI **drops `readonly`** when it generates the compose file, so
the mounts would come up writable while appearing frozen. devc fails the run
instead, and `"gitProtect": false` is the acknowledgement that unblocks it.

### Four things that will surprise you

1. **Submodules are unsupported.** Each submodule's config lives at
   `.git/modules/<name>/config` — inside the writable `.git`, created
   dynamically, so no static mount can cover it. Host git entering a submodule
   reads an agent-writable config. Three corollaries:

   - **Leave `gitProtect` on for such a repo; do not add it to `exclude`.**
     Excluding unfreezes the superproject's `config` and `hooks` too, which is
     strictly worse. Partial protection beats none.
   - **devc never auto-detects submodules from `.gitmodules`.** That is an
     ordinary worktree file and is not frozen, so a rule that skipped protection
     for repos containing one would hand the container a one-command opt-out of
     the whole control. The only trustworthy signal is the host-authored
     `exclude` list.
   - **The residual is the human-push path only**, and it is the same risk you
     have today without any of this: an agent edits a submodule's config, and
     _you_ run git in it. Don't use submodules, or accept that.

2. **Changing repo config needs a container restart.** A single-file bind mount
   binds an _inode_, and `git config` on the host writes by rename — so a host
   edit to `.git/config` leaves the running container bound to the old,
   now-deleted inode. `devc build` to pick it up. (`findmnt` shows it: the
   source reads `…//deleted`. The identity mount used to do the same, which is
   why it now binds a directory — see [Git setup](#git-setup).)

3. **On macOS, `.git` gains a `deny delete` ACL.** Docker Desktop puts
   `user:<you> deny delete` on a bind-mount source nested inside another bind
   mount, which is exactly this shape — so `rm -rf <repo>` on the host starts
   failing with `Permission denied` on `.git`. Clear it with
   `chmod -N <repo>/.git` (or `chmod -RN <repo>`) first. Measured on Docker
   Desktop 29.7.2; a lone, un-nested mount source does not get one.

4. **Umbrella mounts are unsupported.** Mounting a folder _of_ repos
   (`source=~/code`) protects none of them — only a row's own `.git` is looked
   at. devc detects the shape from the folder's immediate children and warns on
   every start, naming the repos:

   ```
   devc: git protection does not cover repos inside /workspaces/code (from ~/code): app, lib — bind each repo as its own mount
   ```

   It warns rather than refuses, so an umbrella you mount on purpose keeps
   working. Bind each repo (and its `.worktrees` folder) as its own row instead,
   which is what `devc config` writes anyway. Unlike submodules, this is
   detected: it needs only a stat of each child, nothing read from inside a
   repo.

## Git setup

`~/.gitconfig` is container-local and wiped on every rebuild, while the working
tree and `.git` are host bind mounts. The
[`git-container-config`](https://github.com/devc-tools/devc-tools/tree/main/features/git-container-config)
Feature re-applies the user-scope settings git needs each create:

- **Your identity.** `initialize-command.sh` extracts `user.name` / `user.email`
  from the host into `~/.config/devc/git-identity/gitconfig`; that directory
  binds in read-only and the file is picked up via `include.path`. It is
  rewritten on every `devc up` of any project, and a running container sees
  the new file — so a host identity change reaches it without a restart. Only those two keys cross the
  boundary — binding the whole host `~/.gitconfig` would drag in host-absolute
  paths, credential helpers and signing config that do not work in here. A host
  with no identity configured is a warning at create time, not a failure.
- **LFS filters,** because the `git-lfs` feature installs them as root, where
  the `remoteUser` never sees them; without them every LFS asset shows as
  modified. Installed with `--skip-smudge`, so **LFS objects are not
  materialized on checkout** — run `git lfs pull`, or
  `git lfs checkout --
  <path>`, when you need the real bytes.
- **`worktree.useRelativePaths`,** so a `git worktree add` run in here does not
  write container-absolute paths into a `.git` the host also reads.
- **`safe.directory=*`,** since the workspace mount can present a foreign owner
  and git otherwise refuses to operate on it.

Projects whose `.devcontainer/` was written by an earlier `devc` carry their own
copy of `initialize-command.sh` and their own mounts — `devc` writes infra
mounts once at creation and never re-asserts them — so they either predate the
identity mount or still bind the **file** `~/.config/devc/gitconfig-identity`.
That older shape breaks in a running container the moment any other project
runs `devc up`: a single-file bind pins the inode the host then replaces, and
on a native Linux daemon the container is left with no identity at all. The
create hook warns about it (`the identity file is bind-mounted on its own`). To
migrate, copy the identity block of the current
[`initialize-command.sh`](../devc-core/default/initialize-command.sh) over your
project's, and use this mount line in place of any `gitconfig-identity` one:

```jsonc
"type=bind,source=${localEnv:HOME}/.config/devc/git-identity,target=/usr/local/share/devc-features/git-container-config/identity,consistency=cached,readonly",
```

Then `devc build`. Both halves are needed: the new mount's source directory is
created by the new script, and Docker fails a bind whose source is missing.
The old `~/.config/devc/gitconfig-identity` file is left alone, since projects
not yet migrated still mount it.

## Pushing a branch yourself: `devc git`

An agent publishes through `devc-bridge gh-push`, under its policy: never the default branch,
never a change to `.github/workflows` or `.github/actions`. `devc git` is the push for **you**,
from a host terminal (or an app built on it), of what that policy refuses or never granted, after
seeing exactly what goes out:

```sh
devc git push-plan ~/code/widget                    # JSON: what a push would send
devc git push ~/code/widget --sha <the plan's sha>  # push exactly that
```

`FOLDER` is the repo's folder on this machine — a container's bind-mounted repo or a host
project, a linked worktree included. Its branch is the one checked out, and the remote is that
branch's upstream, or `origin` when it tracks nothing yet; both are read from `.git` as files. A
branch that tracks one of another name is refused (the push publishes a branch under its own
name), and so is a remote that is not GitHub: the push goes over HTTPS with `gh`'s login, as
`gh-push`'s does, so `gh auth login` is the whole setup.

`push-plan` prints one JSON object and exits 0, even when it is a refusal:

```ts
type PushPlan =
  | {
    ok: true;
    folder: string; // as given, realpath'd
    remote: string; // the URL
    branch: string;
    sha: string; // the branch tip, full: what push --sha takes
    remoteSha: string | null; // the remote branch's tip, null when it doesn't exist yet
    commits: { sha: string; subject: string; author: string }[]; // newest first, at most 50
    totalCommits: number; // commits on neither the default branch nor the remote branch
    defaultBranch: boolean; // allowed, warn
    guarded: string[]; // changed paths under .github/workflows|actions: allowed, warn
    lfs: boolean; // refused at push time
    fastForward: boolean; // false: refused at push time
    upToDate: boolean;
  }
  | { ok: false; problem: string };
```

`subject`, `author` and `guarded` are the repo's text, written by whoever wrote the commits —
an agent, often. Show them as text only.

`push` pushes `--sha` — the full SHA the plan printed, never a branch name — to
`refs/heads/<branch>`, and prints `gh-push`'s `pushed: …` or `up to date: …` line. Its exit codes
are `gh-push`'s: `0` pushed or up to date; `2` the branch moved since the plan
(`the branch moved: <branch> is now <sha>, not <sha>` — run `push-plan` again) or another
argument or pin problem; `3` an LFS pointer, which cannot be published from the mirror; `4` not a
fast-forward of the remote branch (**nothing is ever force-pushed**: pull or rebase first), or a
transport failure.

**git never runs in the repo.** Its hooks, `core.fsmonitor`, `core.sshCommand` and `insteadOf`
rewrites would run as you if it did. `devc git` runs devc-bridge's own `gh-push` recipe on this
machine, in its user mode, which only fetches _from_ the repo into a host-owned bare mirror
(`~/.local/state/devc-bridge/git/push-<hash>/<owner>/<name>.git`) and does everything else there
— see [devc-bridge § Publishing a branch](../devc-bridge/README.md#publishing-a-branch-gh-push).
The recipe reads its pinned line from a one-line policy that `devc git` writes before each run,
`~/.cache/devc/push-policy/push-<hash>.conf` (`0600`, granting `gh-push`), apart from the
bridge's policies and devc web's `web-pr-policy/`. The user mode is selected by the
`DEVC_PUSH_MODE` environment variable alone, which only `devc git` sets and the bridge strips
from every script it runs, so no agent's `devc-bridge gh-push` can reach it.

## devc-bridge: the opt-in Feature

[devc-bridge](../devc-bridge/README.md) lets a container run an allowlisted
command on the host. Its container half is a **devcontainer Feature**, and it is
**opt-in** — devc's bundled config does not reference it, and a devc container
comes up fine on a host that has never heard of the bridge. That is deliberate:
a Feature ref in the bundled default would make every `devc up` anywhere depend
on that ref resolving.

Opt in for **every project** (user level, `~/.config/devc/devc.json`) or for
**one project** (`.devc/devc.json`, or `.devcontainer/devc.jsonc`):

```jsonc
{
  "features": {
    "ghcr.io/devc-tools/features/devc-bridge:0": {}
  }
}
```

Project level wins per feature id. A project that does not use devc at all opts
in with the same reference in its own `devcontainer.json` `features` block.

The Feature installs the client: it downloads the arch-matched Linux binary from
the matching release, verifies it, and symlinks `/usr/local/bin/devc-bridge` at
it. Nothing is compiled in the container. devc then mounts the **host's**
installed client over that download when it can — see
[The client mount](#the-client-mount). See
[the Feature's README](../features/devc-bridge/README.md) for what the Feature
does and why.

### The token mount

The bridge also needs a token, which does have to cross as a bind mount — and it
must be **read-only**, or a container can pin a token for the next restart. devc
contributes that mount itself whenever anything opts into the Feature, in
**both** modes, and it is **per workspace**:

```jsonc
"type=bind,source=${localEnv:HOME}/.config/devc-bridge/keys/<key>,target=/run/devc-bridge,readonly"
```

`<key>` is the same `<basename>-<8 hex>` that names the project's cache
directory (and, with a `devc-` prefix, its container), so every workspace
folder — every worktree — has its own. devc creates `keys/<key>/` before
`devcontainer up`, empty; the bridge mints a token into it. `devc status` prints
the key.

A **Feature** cannot declare the mount — the Feature schema's `Mount` has no
`readonly` field, and the CLI re-serializes object mounts without one — so a
`devcontainer.json` `mounts` array is the only place a read-only bind can be
expressed. It reaches one because devc contributes it as the lowest layer of the
merge, and the merged config is written to devc's own cache. **devc still does
not write into a project's `.devcontainer/` — not here, not anywhere.** Under
`~/.config/devc-bridge/` it writes only `keys/<key>/` and `policy/<key>.conf`,
and it never runs `devc-bridge`: the two tools share that directory and the
policy line's format, and nothing else.

A project that does not use devc at all declares the reference and the shared
`run/` mount in its own `devcontainer.json`, exactly as before — see the
[bridge README](../devc-bridge/README.md#the-container-client). That container
gets the **shared** token: `caffeinate` and `ping` work, and nothing that needs
an identity does.

**The host bridge need not be installed first** any more: devc creates the
mount's source itself, so a devc container comes up on a host that has never
run `devc-bridge`, minus bridge commands (the client's error names the cause).
Start the bridge whenever you like — it mints into every key directory it finds,
including ones created while it runs, and running containers pick the token up
with nothing restarted.

**If you already wired the bridge yourself** — a `run` mount you wrote in
`devc.json` or copied into `devcontainer.json` — it still wins, because the
merge dedupes `mounts` by target and devc's contribution is the lowest layer.
It still works for `caffeinate`, but it is the shared token, so
`--bridge-allow` refuses that container. Delete the hand-written line and
`devc build` to move to the per-workspace mount. A `devc-post-create.sh` that
builds the client should still be removed before opting in, since the Feature
installs its own.

A container created by an older devc also still mounts all of `run/`, and gets
the shared token until it is recreated.

### The client mount

The installer puts the Linux container client in
`~/.config/devc-bridge/client/`, and devc bind-mounts that directory
**read-only** over the Feature's client directory in every bridge-enabled
container it starts, after the token mount:

```jsonc
"type=bind,source=${localEnv:HOME}/.config/devc-bridge/client,target=/usr/local/share/devc-bridge/client,readonly"
```

So a devc container runs the client that matches your host bridge, not the one
the image was built with, and developing the client is just
`deno task build:client` on the host: every devc container sees the new binary
live, with no image rebuild. The directory is mounted, not the file, because
both `build:client` and `install.sh` replace the binary by rename (a new inode a
file mount would never show); the Feature's `/usr/local/bin/devc-bridge` symlink
follows it.

The mount is contributed only when all of these hold, checked on the host at
merge time. The first one that fails is the reason `devc status` prints:

| Condition                                                               | Reason when it fails                                         |
| ----------------------------------------------------------------------- | ------------------------------------------------------------ |
| `bridgeClientMount` is not `false`                                      | `bridgeClientMount is false`                                 |
| Not a Docker Compose project (Compose drops `readonly`)                 | `Docker Compose project — readonly would be dropped`         |
| `~/.config/devc-bridge/client/devc-bridge` exists and is a regular file | `no host client at ~/.config/devc-bridge/client/devc-bridge` |
| It is a Linux ELF binary (a leftover placeholder is not)                | `host client is not a Linux binary`                          |
| Its ELF arch matches the host's (`x86_64` / `aarch64`)                  | `host client is <elf-arch>, host is <host-arch>`             |

When any fails, the container keeps the client the Feature downloaded. Only the
default directory is ever mounted: a client installed with
`DEVC_BRIDGE_CLIENT_DIR` pointing elsewhere is not. Non-devc consumers are
unaffected: they always run the Feature's downloaded client.

- **Opt out** with `"bridgeClientMount": false` in any `devc.json` overlay, then
  `devc build`. It is a pure opt-out: `true` does not bypass the other
  conditions.
- **Override** with a mount of your own on target
  `/usr/local/share/devc-bridge/client`. It wins through the `mounts` target
  dedupe, like any other devc contribution.
- `devc status` prints either
  `client:    host copy, mounted read-only (~/.config/devc-bridge/client)` or
  `client:    Feature's copy — <reason>`. Mounts are fixed when a container is
  created, so a container that existed before you installed the client says
  `— not in this container yet; run \`devc build\``.
- **Deleting the host client after a container was created with the mount**
  leaves `/usr/local/bin/devc-bridge` dangling in that container, because the
  mount hides the downloaded copy. Reinstall it, or `devc build` (the merge then
  skips the mount).

### Per-container identity and GitHub capabilities

**One container, one branch per pinned repo.** The token identifies the
container; `~/.config/devc-bridge/policy/<key>.conf` names each repo its
capabilities act on — the workspace repo, plus any you named with
`--bridge-repo` — with its remote and branch, and which capabilities it has. One
line per pinned repo, the workspace repo first when it is pinned, at most 16:

```text
<host path of the repo><TAB><remote.origin.url><TAB><branch><TAB><grants><TAB><container path>[<TAB><PR head>]
```

`<PR head>`, `<owner>/<name>:<branch>`, is written only when the branch's
tracking config (`branch.<branch>.remote` and `.merge`, read from the same
frozen config) names a GitHub repo and branch other than origin's and
`<branch>` itself: a branch `gh pr checkout` made from another fork's PR, or a
local branch named apart from its remote one. The PR commands look for the PR
at that head first (see
[devc-bridge's Which PR](../devc-bridge/README.md#which-pr)); `gh-push` never
reads it, and still pushes `<branch>` to origin under its own name. A tracking
`refs/pull/<n>/head` (what `gh pr checkout` writes when the PR's author does not
allow maintainer edits), a local tracking branch, or a non-GitHub remote writes
none.

`<grants>` is comma-separated in canonical order, e.g. `gh-push,gh-pr-read`,
and each line's own: a repo's capabilities are the ones its line grants. An
explicit `--bridge-allow` writes the same list on every line; the defaults
([below](#per-repo-defaults-bridgerepoallow)) may give each repo its own.
`<container path>` is where the repo is mounted in the container (absolute, no
trailing `/`); it is what the bridge commands' `--repo <path>` selects. That
file is the whole grant, and no container can write it — `policy/` is never
mounted. A three- or four-field file from an older devc grants nothing: the next
refresh removes it and says so, and `devc up --bridge-allow …` writes a new
one.

| Capability              | Lets the container run                                         |
| ----------------------- | -------------------------------------------------------------- |
| `gh-push`               | `gh-push`, `gh-doctor`                                         |
| `gh-pr-read`            | `gh-pr-comments`, `gh-pr-files` (read only)                    |
| `gh-pr-reply`           | `gh-pr-reply` (needs `gh-pr-read`)                             |
| `gh-pr-viewed`          | `gh-pr-viewed` (needs `gh-pr-read`)                            |
| `gh-pr-resolve`         | `gh-pr-resolve` on any thread (needs `gh-pr-read`)             |
| `gh-pr-resolve-copilot` | `gh-pr-resolve` on Copilot's threads only (needs `gh-pr-read`) |
| `gh-pr-request-review`  | `gh-pr-request-review` (needs `gh-pr-read`)                    |
| `task-add`              | `task-add`: add a task to devc web's task list                 |

`gh-pr-review` no longer exists: it was split into `gh-pr-read,gh-pr-reply`,
and an old `gh-pr-resolve` (Copilot-only then) is `gh-pr-resolve-copilot` now.
A policy holding the old name, or a PR write without `gh-pr-read`, is malformed:
the next refresh removes it, and `--bridge-allow gh-pr-review` is refused with
`gh-pr-review was split — grant gh-pr-read,gh-pr-reply instead`. See
[devc-bridge § Migrating](../devc-bridge/README.md#migrating-from-gh-pr-review).

**`gh` and `gh-*` mean all of them.** In a `--bridge-allow` list, the exact
entries `gh` and `gh-*` each expand to every capability whose name starts with
`gh-` — `task-add` is not one of them — and mix freely with explicit names. No other pattern
is accepted (`*`, `gh-pr-*` and `GH` are unknown capabilities). devc expands
them when it parses the flag, so the policy always stores the explicit list: a
capability a later release adds is **not** granted to an existing container
until you re-run `devc up --bridge-allow gh`, which matters when one spends
quota the way `gh-pr-request-review` does. Quote the starred form — zsh (the
macOS default) aborts an unquoted `gh-*` with `zsh: no matches found: gh-*`
before devc runs:

```sh
devc up --bridge-allow gh        # every gh- capability
devc up --bridge-allow 'gh-*'    # the same
```

Old names (`git-push`, `pr-review`, …) are unknown capabilities, and a policy
file holding one is malformed: the next refresh removes it and says so.

The bridge ships all of them and checks the grant on every call — see the
[bridge README](../devc-bridge/README.md#capabilities).

**Extra repos are pinned by name, never by discovery.** The workspace repo is
always tried. To let the same grant act on another repo the container mounts —
a `devc:source` sibling, say — name it on the same command:

```sh
devc up ~/code/tools/devc-dev --bridge-allow gh --bridge-repo ~/code/tools/devc-tools
```

- `--bridge-repo PATH` is accepted by `up` and `build` only, never with
  `--bridge-allow none` (`devc: --bridge-repo requires --bridge-allow with
  capabilities`, exit 2), and repeats, one path each, at most 15 times. Without
  `--bridge-allow` it takes the defaults — its repo's `bridgeRepoAllow` entry,
  else `bridgeDefaultAllow` — and with neither key set it is refused before
  anything starts (`devc: --bridge-repo requires --bridge-allow,
  "bridgeDefaultAllow" or "bridgeRepoAllow"`, exit 2). Both `--bridge-repo PATH` and
  `--bridge-repo=PATH` work; the same repo twice is a usage error.
- `PATH` is a **host** path, as you wrote it in `devc:source`: a leading `~` or
  `~/` expands to `$HOME` (devc does this, so `--bridge-repo=~/x` and a quoted
  `'~/x'` work too; `~user` does not expand), a relative path resolves against
  the current directory, and symlinks are resolved.
- It must name a **git-protected repo mount** of this workspace — a bind-mounted
  row whose `.git` is a directory and that git protection froze — or a **linked
  worktree** (below). devc refuses, and grants nothing, for a path that does not
  exist, the workspace repo itself (`this is the workspace repo, which devc
  always tries to pin`), and anything else — that message lists the repo mounts you can pin.
- A **linked worktree** (its `.git` is a file) has no config or hooks of its
  own: git uses its primary's, so it is as protected as that primary. It can be
  pinned — another worktree of the workspace's own repo too — when each of these
  holds, or devc names the one that does not:
  1. it is inside a bind mount, such as a `<repo>.worktrees` row (`a linked
     worktree that is not inside any bind mount of this workspace`);
  2. its `gitdir:` pointer is relative (`its .git uses an absolute gitdir:
     path, …` — run `git worktree repair --relative-paths`);
  3. that pointer leads to `<primary>/.git/worktrees/<name>`, which points back
     at it, in a primary whose git dir is git-protected here: an extra repo
     mount, or the workspace's own primary when the workspace is a worktree
     (`its .git points at <dir>, which is not the worktrees/ dir of a
     git-protected repo here`);
  4. from the worktree's container path, the same pointer reaches that
     primary's git dir in the container too (`its gitdir: pointer resolves to
     <path> inside the container, not <path>`) — mount `<repo>.worktrees` beside
     `<repo>` as `devc:source` does.

  It is pinned on its own branch, with the primary's frozen `origin`.
- Every pinned repo passes the same checks as the workspace repo (below). Two
  pinned repos on the same GitHub `<owner>/<name>` — two worktrees of one repo —
  are fine on different branches; they are refused on the same branch
  (`<PATH-a> and <PATH-b> both push branch <branch> to github.com/<owner>/<name>`)
  or through two different URLs for the repo (`… reach github.com/<owner>/<name>
  through different URLs (…)`).
- A repo whose config turns on `extensions.worktreeConfig` is never pinned,
  the workspace repo included: git would then also read a per-worktree
  `config.worktree`, which is not frozen. Unset it on the host to pin the repo.
- **Each repo on its own.** The grant considers the workspace repo, then each
  `--bridge-repo` in order, and pins each one that passes its own checks
  (below: a branch `HEAD`, one GitHub `origin`, protection in force). One that
  fails is skipped, and `up` says so before the grant lines:

  ```
  devc: --bridge-allow: not pinning the workspace repo: the repo has no remote.origin.url
  devc: devc-bridge capabilities granted: gh-push, gh-pr-read, gh-pr-reply, gh-pr-resolve-copilot, gh-pr-request-review
  devc:   /workspaces/extra: feat/x → git@github.com:acme/extra.git (/Users/me/code/extra)
  ```

  So a workspace that is not itself pushable — no `origin`, a local-path
  remote — can still grant its `--bridge-repo`s. These still fail the whole
  grant (no policy is written, any earlier one is removed):
  - **no repo passing.** Without `--bridge-repo` that is the workspace repo's
    own reason, as before; with it, `no repo can be pinned — the workspace
    repo: <reason>; <PATH>: <reason>; …`;
  - a **container-wide** check (1, 2 and the key-directory half of 5 below);
  - a `--bridge-repo` that names **nothing pinnable** (the refusals above —
    a typo is never silently dropped);
  - two pinned repos that **conflict** on one GitHub repo (above).

| Command                                              | With `--bridge-allow LIST [--bridge-repo PATH]...`                      | Without it                                                                                                                                                                                             |
| ---------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `up`, `build`                                        | write the policy with exactly LIST and the repos that pass (no merging) | grant the defaults when `bridgeDefaultAllow` or `bridgeRepoAllow` is set ([below](#a-default-grant-bridgedefaultallow)); otherwise, and with `--bridge-allow none`, **delete** this workspace's policy |
| `attach`, `claude`, `copilot`, `pi`, `herdr`, `exec` | refused — not accepted                                                  | re-check an existing policy; revoke it if any pinned repo's repo, origin or branch changed                                                                                                             |

Both are **flags, deliberately not devc config keys**: every `devc.jsonc` layer
with the priority to set them lives inside the bind-mounted workspace, where an
agent could grant itself the capability, or widen it to another repo, before
your next `up`. A flag is typed per invocation and never persisted.

#### A default grant (`bridgeDefaultAllow`)

To stop typing the same grant on every `up`, name it once in the
[global config](#the-global-config), `~/.config/devc/config.jsonc` (or
`config.json`):

```jsonc
{
  // Every container I `devc up` may read PRs and mark files Viewed.
  "bridgeDefaultAllow": ["gh-pr-read", "gh-pr-viewed"]
}
```

or, for an agent's review loop on every container:

```jsonc
{
  // Push, read, reply, resolve Copilot's threads, and re-request its review.
  "bridgeDefaultAllow": [
    "gh-push",
    "gh-pr-read",
    "gh-pr-reply",
    "gh-pr-resolve-copilot",
    "gh-pr-request-review"
  ]
}
```

`devc up` and `devc build` grant that list whenever `--bridge-allow` is not
given — to the workspace repo and each `--bridge-repo`, unless its repo has a
[`bridgeRepoAllow`](#per-repo-defaults-bridgerepoallow) entry; the flag still
replaces it, and `--bridge-allow none` grants nothing.
Every other start path — `attach`, `herdr`, devc web's **Start container**, the
TUI — still only re-checks an existing policy and never creates one.

- **Only this file.** The key is never read from `devc.jsonc` or any repo
  overlay. No container mounts `config.jsonc` or `config.json` (devc mounts only
  `~/.config/devc/.claude`, `shell/` and `git-identity/`), and only `devc config`
  writes it — keeping it verbatim. **devc web never writes it**, and must not:
  an agent can drive devc web's page.
- **`gh` and `gh-*` mean all of them**, as on the flag, here and in
  `bridgeRepoAllow`. Unlike the flag, the config is expanded again on **every**
  `up`, so a `gh-*` capability a later release adds is granted at the next `up`
  without your editing anything. List names instead to keep a fixed set.
  Entries are trimmed, duplicates dropped, and the list put in canonical order;
  absent, `null` or `[]` is no default.
- **Any capability can be a default — your call.** A write capability in it
  (`gh-push`, `gh-pr-reply`, `gh-pr-pending-review`, `gh-pr-viewed`, `gh-pr-resolve`,
  `gh-pr-resolve-copilot`, `gh-pr-request-review`) is granted to **every** container you `devc up`,
  on whatever branch it has checked out. The read tier (`gh-pr-read`, plus
  `gh-pr-viewed`, which only marks files Viewed for you) is what devc web needs
  to show a PR.
- **It never fails the start for a repo's preconditions.** A value that is not
  valid exits 2 before anything starts, as `devc: ~/.config/devc/config.jsonc:
  bridgeDefaultAllow: <reason>` (naming the file in use) (`must be an array of capability names`, `unknown capability <name> —
  valid: …`, `gh-pr-review was split — grant gh-pr-read,gh-pr-reply instead`,
  or `<cap> requires <needed>`). A repo that cannot be pinned — no GitHub
  origin, a detached `HEAD`, protection not in force — is skipped with
  `devc: defaults: not pinning <repo>: <reason>`; a container-wide failure (git
  protection off, the token mount) removes any earlier policy and logs
  `devc: defaults: not granted: <reason>`; either way the start succeeds. When
  nothing at all is pinned, any earlier policy is removed. A workspace without
  the devc-bridge Feature gets no line at all. When it pins, `up` logs the skips,
  then one line per pinned repo with its own grants:

  ```
  devc: devc-bridge capabilities granted (defaults):
  devc:   /workspaces/app: feat/x → git@github.com:acme/app.git (/Users/me/code/app): gh-pr-read
  devc:   /workspaces/shared-lib: main → git@github.com:acme/shared-lib.git (/Users/me/code/shared-lib): gh-pr-read, gh-pr-reply
  ```

  A `--bridge-repo` typo (or anything else that names nothing pinnable) still
  fails the command, before `up` and after.
- The policy file does not record whether a grant came from the flag or the
  default.

#### Per-repo defaults (`bridgeRepoAllow`)

`bridgeDefaultAllow` is one list for every container. To trust one repo more —
or less — than the rest, map it to its own list:

```json
{
  "bridgeDefaultAllow": ["gh-pr-read"],
  "bridgeRepoAllow": {
    "~/code/shared-lib": ["gh-pr-read", "gh-pr-reply"],
    "~/code/secrets": []
  }
}
```

- **A key names a repo, not a checkout.** Any host path of one of its checkouts
  works (`~` and `$VAR` expand); devc resolves it to the repo's git common dir,
  so the entry applies to the primary checkout and every linked worktree of it.
  `[]` means "no default for this repo" — not even `bridgeDefaultAllow`. There
  is no per-worktree entry: use the flags for that.
- **One key can list several repos**, separated by `;`, to give them all the
  same list: `"~/code/app; ~/code/app-docs": ["gh-pr-read", "gh-pr-reply"]`.
  Spaces around each path are dropped. Each path is resolved, ignored or
  refused on its own, and messages name the one path they are about. A path
  that itself contains `;` can't be written as a key.
- **Who gets what**, without `--bridge-allow`: the workspace repo, then each
  `--bridge-repo` in order, then every other git-protected repo mount of the
  workspace whose repo has a **non-empty** entry — pinned without being named.
  Each gets its repo's entry, else `bridgeDefaultAllow`, else nothing; a repo
  with nothing is not pinned (silently for the workspace; a `--bridge-repo`
  logs `devc: not pinning <PATH>: no default grants for it — pass
  --bridge-allow`). Then, for each such repo, every linked worktree of it
  that sits inside a bind mount of the workspace — a `<repo>.worktrees`
  mirror, say — gets the same entry, also unnamed; a worktree that fails a
  check is skipped with `devc: defaults: not pinning <path>: <reason>`. A
  worktree created after `up` is pinned at the next `up`. Past 16 repos, the
  rest are skipped with `devc: defaults: not pinning <repo>: a policy pins at
  most 16 repos`; a worktree counts as its repo, so the worktrees of a pinned
  repo are never skipped for the cap. Two pins that conflict on
  one GitHub repo fail the command when a `--bridge-repo` was given, and are
  logged as `devc: defaults: not granted: <reason>` otherwise.
- **With `--bridge-allow`, only the flags count.** Every pin gets the LIST and
  neither key is read — so a flagged `up` drops the mapped repos' pins until the
  next unflagged `up`, since every `up` rewrites the whole policy.
- **The entry follows the frozen config.** A pin's repo is the one whose frozen
  `config` its remote is read from — the host source of the container's
  read-only `config` mount — never a container-writable `.git` file or
  `commondir`, so an agent cannot repoint a worktree at a repo whose entry
  grants more.
- **Nothing checks who wrote a repo's `.git/config`.** The remote is read from
  the repo's own config on the host. A repo the agent created and got mounted —
  a sibling it cloned, say, then named by `--bridge-repo` or added to
  `bridgeRepoAllow` — carries a remote the agent chose. Map and name only repos
  you made.
- **When it is invalid** — not an object, a key that is not absolute after
  expansion, an unset `$VAR`, a value that is not an array of capability
  names, a bad capability (`bridgeDefaultAllow`'s reasons), or two keys naming
  one repo — `up`/`build` exit 2 before anything starts, as
  `devc: ~/.config/devc/config.jsonc: bridgeRepoAllow: <key>: <reason>`, naming
  the file in use (or
  `<key1> and <key2> name the same repo`). A key whose folder is gone, or is not
  in a git repo, is ignored with `devc: bridgeRepoAllow: ignoring <key>:
  <reason>`: the list is global, and repos move. Like `bridgeDefaultAllow` it is
  read only by `up`/`build` without the flag, only from this file, and the
  config wizard keeps it verbatim.

Before writing (or refreshing) a policy devc checks the following — 1, 2 and
the key-directory half of 5 once for the container, first, failing the grant;
the rest for every candidate repo, where a failure skips that repo (see above):

1. a `devc-bridge` Feature is declared;
2. `gitProtect` is not off;
3. the repo is a bind-mounted repo whose `HEAD` names a branch (a detached
   `HEAD` fails) and whose config has exactly one `remote.origin.url` (none,
   two, or any `[include]` fails);
4. that `remote.origin.url` is a github.com remote — `git@github.com:<owner>/<name>`,
   `ssh://git@github.com/<owner>/<name>` or `https://github.com/<owner>/<name>`
   (optionally `.git`, and `github.com-<alias>` for an ssh host alias), refused
   as `origin <url> is not a github.com remote`. Every capability acts through
   the host's `gh` login, so a local-path or other-host remote cannot be granted;
5. **the running container** has that repo's `.git/config` and `.git/hooks`
   mounted read-only, and its own `keys/<key>/` at `/run/devc-bridge`.

The last one is checked against the container's live mount table, not against
the `gitProtect` setting: `devc up` reuses an existing container, whose mounts
were fixed when it was created, and the setting can be edited from inside the
workspace. The remote URL is read from the host file behind the container's read-only
`config` mount — the one actually frozen — so it is trustworthy. For a **linked
worktree** that is the primary repo's git dir, as the devcontainer CLI mounts
it; a worktree with an absolute `gitdir:` (which the CLI does not mount) is
refused.

devc reads `HEAD`, the worktree `gitdir:` pointer, the remote and the branch's
tracking config as **files**;
it never runs `git` in the repo, since `git -C <repo>` on the host fires a
planted `core.fsmonitor`.

**Refresh** re-checks an existing policy on each `attach`/`claude`/… and never
rewrites it. `HEAD` is writable from inside the container, so a pin that
followed it would let an agent choose the branch it publishes to. Every line is
re-derived — the line at the workspace's container path as the workspace repo,
any other by finding its mount again at the stored host path and container path.
A grant that skipped the workspace repo has no line for it, and refresh never
adds one: re-run `devc up --bridge-allow …` once the workspace is pushable. Lines
with different grants are re-derived the same way; their hint is a plain
`devc up`, which re-applies the defaults. When any pin derived now differs from the stored one — the
workspace repo, the origin or the branch changed — or can no longer be derived
at all — a detached `HEAD`, protection gone, an origin that stopped being
GitHub, the mount gone, a malformed file — the refresh **removes** the whole
policy and says so:

```
devc: devc-bridge capabilities revoked — the branch is now feat/next, but they were granted for feat/x. Run `devc up --bridge-allow gh-push,gh-pr-read` to grant it.
```

With more than one repo pinned, the message starts with the repo's host path; the
hint carries `--bridge-repo …` whenever an extra repo is pinned:

```
devc: devc-bridge capabilities revoked — /Users/me/code/tools/devc-tools: the branch is now main, but they were granted for feat/x. Run `devc up --bridge-allow gh --bridge-repo …` to grant it.
```

To publish another branch, check it out on the host and run
`devc up --bridge-allow …` again; `up` reuses the running container. An
unchanged pin is left exactly as it is, with nothing logged.

**Revocation needs no restart.** The policy is read per request, not cached, so
removing the file stops the next call from a running container. That is also a
panic button that involves no devc at all:

```sh
rm ~/.config/devc-bridge/policy/<key>.conf
```

This is **bearer** identity, not attestation: a process that obtained another
container's token could act as that container. Each container mounts only its
own key directory, so there is no ambient channel between them — but that is
the whole of the guarantee.

`devc down` removes the workspace's `keys/<key>/` and policy; `devc prune`
removes the ones that leaked. `devc status` reports the key, whether its token
is present, and the pins in force — `absent` when there are none. A grant logs,
and `devc status` shows, the capabilities and then one line per pinned repo:

```
devc: devc-bridge capabilities granted: gh-push, gh-pr-read, gh-pr-reply, gh-pr-resolve-copilot, gh-pr-request-review
devc:   /workspaces/devc-dev: feat/x → git@github.com:acme/devc-dev.git (/Users/me/code/tools/devc-dev)
devc:   /workspaces/tools/devc-tools: feat/y → git@github.com:acme/devc-tools.git (/Users/me/code/tools/devc-tools)
```

When the lines hold different grants, `devc status` has no single grants line;
each repo line ends with its own:

```
bridge:
  /workspaces/app: feat/x → git@github.com:acme/app.git (/Users/me/code/app): gh-pr-read
  /workspaces/shared-lib: main → git@github.com:acme/shared-lib.git (/Users/me/code/shared-lib): gh-pr-read, gh-pr-reply
```

On **Docker Compose** devcontainers the CLI drops `readonly` when it rewrites
mounts into the generated compose file, so the token mount ends up writable
whichever way it is declared. The bridge is hardened against that — it
regenerates the token on every start and never writes through a symlink — so this
is a caveat, not an exclusion.

## Development

Requires Deno 2.9+. This is the from-a-clone path; users install the prebuilt
binary instead (see [Install](#install)).

```sh
deno task run    -- <command> [args]   # run from source
deno task test                         # unit tests
deno task check                        # type-check
deno task build                        # compile the `devc` binary (embeds ../devc-core/default)

# `--version` on a non-release build appends its `git describe` distance from the release tag:
#   devc 0.3.0+6.g0222e50.dirty (source)   from `deno task run`
#   devc 0.3.0+6.g0222e50 (local build)    from `deno task build`

# What the release workflow calls: same flags, cross-compiled, into the repo-root dist/.
DEVC_TARGET=aarch64-apple-darwin deno task build:release

# The lifecycle logic devc compiles from — startContainer, the devc.json overlay, the config
# wizard's pure helpers — lives in the sibling `devc-core/` package (see its own README and
# .plans/archived/devc-core-npm-library.md), checked and tested the same way:
cd ../devc-core && deno task check && deno task test

# The devc-core baseline no longer has any bash scripts of its own — agents-setup.sh,
# git-setup.sh and bashrc-additions.sh all retired onto Features (agents,
# git-container-config, devc-config). What is left is covered by shell harnesses rather than
# `deno task test`. Each extracts a fenced block from the real script and runs it against temp
# dirs, so the tests cannot drift from the implementation:

# shell_dirs_test.sh takes the script path so it can run against the shell-dirs Feature's
# devc:shell-dirs block (devc's own copy is gone, per copy-don't-move having nothing left to
# copy from):
bash tests/shell_dirs_test.sh ../features/shell-dirs/install.sh             # devc:shell-dirs

# devc no longer carries its own copy of the devc-config block — devc contributes the
# devc-config Feature to every container it starts instead (see devc-core/overlay.ts's
# DEVC_CONFIG_FEATURE and devcContributions), so this is the only copy left to test:
bash tests/devc_config_test.sh ../features/devc-config/post-create.sh       # devc:devc-config

# devc's own scripts/bashrc-additions.sh is gone too — its content moved into devc-config's
# post-create.sh as a second fence, run right after the one above:
bash tests/bashrc_additions_test.sh ../features/devc-config/post-create.sh  # devc:bashrc-additions

# seed_link_test.sh takes the script path too — devc's own agents-setup.sh is gone, so the
# agents Feature's post-create.sh is the only copy left to test:
bash tests/seed_link_test.sh ../features/agents/post-create.sh         # devc:seed-link

# The seed fence is wrapped by the agents Feature's claudeSeed guard, and the cleanup that
# runs whether or not the guard is true sits outside it — that half has its own harness:
bash ../features/agents/test/post_create_test.sh       # devc:seed-cleanup + the guard

# The bridge's PATH symlink is no longer devc's — it lives in the devc-bridge Feature:
bash ../features/devc-bridge/test/install_link_test.sh   # devc:bridge-client-link

# The release installer has its own harness at the repo root (offline, no network):
bash ../tests/install_test.sh ../install.sh
```

`deno task test` spawns the runtime: `tests/devcontainer_cli_test.ts` runs the
[embedded devcontainer CLI](#the-embedded-devcontainer-cli) for real — a
`--version` and an `up` against a Docker path that cannot exist — because
nothing else would notice if the pin, the argv shim or the embedding broke. It
needs no Docker, and on a cold cache it fetches the pinned npm package like any
other dependency.

### Language server launchers

devc web's language servers (see **Language servers** under
[`devc web`](#devc-web-browser-ui-for-devcontainer-terminals)) come from one
executable per language in the container, `devc-lsp-<language>` (`java`,
`typescript` or `python`) on the remote user's login `PATH`. devc web runs it
with `docker exec` as the remote user, through a login shell
(`/bin/bash -lc 'exec "devc-lsp-$0" "$@"' <language> …`), from `/`:

- **`describe <file> [--root <dir>] [--options <b64>]`**: `<file>` is an
  absolute container path. `--root` replaces root detection (it must be the
  file's folder or an ancestor, else exit 3 with `root does not contain the
  file`); `--options` is the project's options from
  `language-servers.json`, base64 of a JSON object, each key replacing the
  Feature's baked default (a `settings` object is then deep-merged over the
  launcher's computed settings). On success it prints exactly one JSON object,
  `{"protocol": 1, "root", "languageId", "server", "initializationOptions",
  "settings"}`, and exits 0: `root` is the server's workspace folder and part of
  the session key, `server` is shown in the tile, `settings` answers
  `workspace/configuration`. Exit 3 means the file is not served (a plain
  editor), 127 that the launcher is missing, anything else an error whose first
  stderr line the tile shows. Bad options exit 1 with a one-line reason. It runs
  on every attach, so it must be fast (no network, no build); devc web gives up
  after 15 s.
- **`serve --root <root> [--options <b64>]`**: `exec`s the language server on
  stdio (LSP's `Content-Length` framing). Nothing else may go to stdout; stderr
  is free (its last line is the `stopped` reason when the server exits).
- **`options`**: prints `{"protocol": 1, "options": [...]}` for the settings
  dialog, each `{key, type, default, description}` with `type` one of `string`,
  `path`, `command` (text fields), `enum` (with `enum`, a select) or `json` (an
  object). `default` is the Feature's baked value.

devc web is the only LSP client a server sees: it initializes the server once
per session (`processId: null`, the session's root as the workspace folder),
answers the server's requests to the client itself (`workspace/configuration`
from `settings`, file-watcher registrations, progress), keeps one open document
per file with its own version numbers, turns pulled diagnostics into pushed ones
(asking for the Deprecated and Unnecessary tags either way, which the page
draws), and stops a server with `shutdown`, `exit`, then a closed stdin.
`tests/fixtures/devc-lsp-typescript-deno` is a stub launcher that serves every
TypeScript or JavaScript file with `deno lsp`, for trying this without a
language Feature:

```sh
devc exec -- sudo install -m 755 devc/tests/fixtures/devc-lsp-typescript-deno \
  /usr/local/bin/devc-lsp-typescript
```

### `devc config`

`devc config [PATH]` is a picker-driven flow for the project's
[`devc.json` overlay](#optional-overlay-devcjson). You _select_ folders — no
typing paths:

- **Source folders** and **skills folders** are each chosen with a multi-select,
  type-to-filter picker: `↑/↓` move, `→` open a folder, `←` (or backspace on an
  empty filter) go up, `space` ticks/unticks (selection persists across
  folders), `⏎` confirms, `esc` cancels. Type any characters to filter the
  current folder.
- Each picker screen (see `.plans/design/wizard/` for the reference frames) is a
  banner naming the screen — `WORKSPACE CONFIG` or `GLOBAL CONFIG` — over two
  labelled lists: what is picked so far (`Source Folders`, `Skills`,
  `Source Folder Roots`, `Skills Folder Roots`) and the browser you add from
  (`Add Source Folders`, `Add Skills`, `Add Roots`), with the key legend under a
  rule at the foot.
- The **project folder is pinned** in the source picker (`◎` — a `◉` you cannot
  untick — labelled "this project (always mounted)"): the dev container binds it
  on its own, so it heads the picked list and picking nothing still mounts it.
  It also appears in the review, above the `devc:source` rows.
- Markers: `◯` not picked · `◉` picked · `◎` mounted regardless (the project
  folder, or a mount another pick drags in — such as a picked worktree's primary
  repo `.git`).
- Your configured roots are **shortcuts, not boundaries**: the picker opens on
  the list of roots, but `←` walks above a root like any other folder, and at
  the filesystem root it wraps back to the shortcut list — so you can mount a
  folder from anywhere on the machine. The roots themselves aren't selectable;
  tick one from its parent folder.
- A **review** summary then a single `Apply?` confirm writes the two managed
  mount blocks (`devc:source`, `devc:skills`); everything else in the file —
  hand-written mounts, `features`, `remoteEnv`, comments — is left untouched.
- Afterwards, `devc config` compares what it wrote to what was already on disk
  and only then offers a rebuild, since mounts take effect at container-create
  time:
  - **Changed**, container exists → `Rebuild now? [Y/n]`, which runs the same
    recreate as `devc build`.
  - **Changed**, no container yet → `Build it now? [Y/n]`.
  - **Unchanged** → `No config changes — no rebuild needed.` and no prompt.
    Ticking a folder off and back on ends at the same bytes, so it counts as no
    change and the file is not even rewritten. Declining a rebuild prints a
    reminder to run `devc build` later.

**Roots** (where the pickers are scoped) live in the
[global config](#the-global-config), stored folded to `~/…`. On first run — or
any time roots are missing — `devc config` collects them first with a
free-navigation picker. Run **`devc config --global`** to reconfigure them at
any time.

#### The global config

devc's own settings — the roots above, and `mirrorCodeRoots`
([mirroring code roots](#mirroring-code-roots-in-the-workspace-path)),
`bridgeDefaultAllow`,
`bridgeRepoAllow`, `webSource`, `jira` (devc web's
[Open in Jira](#devc-web-browser-ui-for-devcontainer-terminals)), `sandboxHosts`
([sandboxes on another machine](#sandboxes-on-another-machine)), `webHost` and `webLan`
([the phone page](#the-phone-page)), devc-desktop's
`desktopWebArgs` and `desktopDevc` — live in one host-only file that no container mounts:
`~/.config/devc/config.json`, which the first run creates, or
**`~/.config/devc/config.jsonc`**. Rename it to `config.jsonc` to keep comments
(`//`, `/* */`) and trailing commas in it:

- **`config.jsonc` wins.** When it exists it is the config and `config.json` is
  ignored — the two are never merged — with one notice:
  `devc: ~/.config/devc/config.json is ignored because ~/.config/devc/config.jsonc exists`.
- **Saves keep your edits.** `devc config` changes only the arrays it owns
  (`codeRoots`, `skillsRoots`, `recentSkills`) and only when their values
  change; every other byte of a `config.jsonc` — comments, formatting, the keys
  devc does not know — stays exactly as you wrote it. A `config.json` is
  rewritten as pretty JSON, its unknown keys kept.
- **A file that does not parse** loads as empty, with
  `devc: <file>: not valid JSONC (<reason>), ignored`, so a typo never drops
  every key silently. Messages about a key name the file in use.

#### Mirroring code roots in the workspace path

The devcontainer CLI mounts a project at `/workspaces/<its folder name>`, while
a `devc:source` row for the same folder lands at `/workspaces/<path under its
code root>`. So `~/code/tools/ggg` is `/workspaces/ggg` in its own container and
`/workspaces/tools/ggg` wherever it is an extra mount. To give it the same path
everywhere, add to the [global config](#the-global-config):

```jsonc
"mirrorCodeRoots": true
```

devc then adds `workspaceMount` and `workspaceFolder` to the merged config (in
`~/.cache/devc/`, never your `.devcontainer/`), so the project mounts at
`/workspaces/tools/ggg`. A project in a repo subfolder mounts its whole repo
there and opens in the subfolder, as the CLI does. A linked worktree such as
`~/code/tools/ggg.worktrees/feat` mounts at
`/workspaces/tools/ggg.worktrees/feat`, and devc mounts the primary repo's
`.git` at `/workspaces/tools/ggg/.git` itself, because the CLI stops adding that
mount once both keys are set. Git protection covers both.

It is skipped, and the CLI default used, when:

- the config already sets `workspaceMount` or `workspaceFolder` (this is how one
  project opts out);
- it is a Docker Compose project;
- the project is not under a code root, or is one;
- it is a worktree with an absolute `gitdir:`, or whose primary repo is not
  under the same code root;
- a path contains a comma;
- another mount already uses the target from a different source. A
  `devc:source` row for the project itself is not a conflict: it is dropped from
  the merged config, since it is the same mount.

`devc status` prints `workspace: <target> (mirrored from code root <root>)`, or
`workspace: CLI default (<reason>)` when it is skipped. Mounts are set when a
container is created, so an existing container keeps its old path until
`devc build`; `devc status` says `container predates this` when that is the
case. Only a literal `true` turns it on; any other value is ignored with a
notice. `devc init` does not write these keys: a committed
`devcontainer.json` is shared by every worktree, and no devcontainer variable
can express a per-worktree target.

#### Which file it writes

Extra bind mounts are **machine-specific**: another checkout of the same repo
will not have your sibling repos at the same host paths, so the mount cannot be
committed and be correct for anyone else. That is why they go in the overlay and
not in `devcontainer.json`.

`devc config` **never writes `.devcontainer/`** — not the config, not the
scaffold. Creating `.devcontainer/` is `devc init`'s job, so recording one mount
on a zero-config project does not saddle it with a `Dockerfile` and lifecycle
scripts to maintain. The target is picked like this:

```text
an existing overlay, in the usual first-hit order   → written in place
  .devc/devc.jsonc · .devc/devc.json
  .devcontainer/devc.jsonc · .devcontainer/devc.json
otherwise, the project has a .devcontainer/         → .devcontainer/devc.jsonc
otherwise                                           → .devc/devc.jsonc
```

An existing overlay always wins, and a second one is never created beside it —
only the first hit is ever read, so the loser would silently do nothing.

**`devc config --repo`** writes the [repo overlay](#repo-overlay-one-file-for-every-worktree)
instead — `~/.config/devc/repos/<key>/devc.jsonc`, created on first use — and
nothing in the checkout. The wizard is the same; its header names the repo, the
rebuild offer covers the current checkout only, and a changed overlay ends with
a reminder that other checkouts pick it up on their next `devc build`. Outside a
git repository it exits 1 and writes nothing.

Upgrading from a `devc` that wrote fences into `devcontainer.json`: **delete the
`devc:source` and `devc:skills` blocks there by hand**, then run `devc config`.
There is no automatic migration. Left in place, those mounts are applied
_as well as_ the overlay's — same target fails container creation with Docker's
`Duplicate mount point`, a different target just mounts the folder twice.
