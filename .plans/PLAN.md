# Plan Status

Next: devc-desktop-inpage-host-tiles — run its live checks in devc-desktop (the Mac apps are rebuilt).

Next (devc web on devc-sbx): designed with the user 2026-12-10 in [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md); build the plans under "devc-sbx installable, then devc web on devc-sbx" below in order: devc-sbx is installable ([devc-sbx-install](archived/devc-sbx-install.md) done, 2026-12-10; its release-side checks wait for the first release), and devc web runs on herdr-core ([devc-web-hc](archived/devc-web-hc.md) done, 2026-12-10; its host checks are the user's), and devc web keeps the Mac awake while agents work ([devc-web-host-keepawake](archived/devc-web-host-keepawake.md) done, 2026-12-10; its host check is the user's); devc-sbx ls --json and connection exist ([devc-sbx-json-surface](archived/devc-sbx-json-surface.md) done, 2026-12-11; its host checks are the user's); devc web shows and drives sandboxes ([devc-web-sandboxes](archived/devc-web-sandboxes.md) done, 2026-12-11; its host checks are the user's, and its open question 1 — sandboxes only after a first `devc-sbx up` — is for the user to confirm). That track is built; what stays is [devc-web-outbox](devc-web-outbox.md) (deferred, not designed) and, any time, [core-git-files-split](core-git-files-split.md). Open for the user: the host test cases in [devc-sbx-host-tests.md](devc-sbx-host-tests.md) (every devc-sbx plan's host checks, gathered 2026-12-08; plans add theirs there).

> Reading archived plans: they are history, not current behavior. In particular,
> plans named `devc-tui-*` describe the predecessor tool in `devc-tui/`, which
> became `devc/` — its config dir is `~/.config/devc/`, it no longer mirrors
> selections into a `.code-workspace`, and the sidebar/step wizard those plans
> built has been replaced (see `.plans/design/wizard/` for the current screens).
> Current behavior lives in `.plans/design/devc-design.md` and `devc/README.md`.

## Status

### Pending

#### devc-sbx installable, then devc web on devc-sbx

Decided with the user on 2026-12-10; see
[design/devc-web-sandboxes.md](design/devc-web-sandboxes.md). devc-sbx stays standalone and
installable; devc web uses it as a program; Herdr moves to herdr-core everywhere; devc-bridge
stays as it is for devc containers. **Order (2026-12-10): first what makes devc-sbx
installable on its own; devc web work after.**

devc web on herdr-core: done — [devc-web-hc](archived/devc-web-hc.md) (2026-12-10; see
Completed). devc web's own keep-awake: done —
[devc-web-host-keepawake](archived/devc-web-host-keepawake.md) (2026-12-10; see Completed).

devc-sbx standalone: done — [devc-sbx-install](archived/devc-sbx-install.md) (2026-12-10; see
Completed).

devc web:

1. devc-sbx-json-surface: done — [devc-sbx-json-surface](archived/devc-sbx-json-surface.md)
   (2026-12-11; see Completed).
2. devc-web-sandboxes: done — [devc-web-sandboxes](archived/devc-web-sandboxes.md)
   (2026-12-11; see Completed).

Any time (devc only, nothing waits on it): [core-git-files-split](core-git-files-split.md) — the
git-as-data helpers move out of `devc-core/bridge.ts` into `devc-core/git_files.ts`.

Deferred: [devc-web-outbox](devc-web-outbox.md) — placeholder, not designed: `task-add` and
`show` from sandboxes through an outbox in the environment. devc containers keep the bridge's.

#### Other

- [devc-web-aseprite-viewer](devc-web-aseprite-viewer.md) — after devc-web-media-tiles: a
  clean-room `.aseprite` decoder and compositor (`static/lib/aseprite.js`, from the public spec
  only) and a media view with frame playback, tags and layer toggles. Normal blend only at first;
  tilemap layers are refused.

- [git-protect-live-check](git-protect-live-check.md) — a read-only `.git/config` mount can
  vanish from a running container when the host rewrites the file (seen on Docker Desktop:
  VS Code's config writes), leaving the repo's config writable from inside while `devc status`
  still prints `protected`, because it checks `docker inspect`'s create-time mounts. Read the
  container's kernel mount table (`/proc/<pid>/mountinfo`) in `gitProtectState`'s callers:
  `devc status` reports `MISMATCH`, and the bridge refuses grants. Step 0 measures the
  mechanism on a host first. Surviving the rewrite is left to a later plan.

- [keepawake-ping-telemetry](keepawake-ping-telemetry.md) — record every keepawake ping
  and report the distribution of gaps between them, so
  `DEVC_BRIDGE_KEEPAWAKE_IDLE_MS` can be set from measurement rather than the
  inherited 300 000. Opt-in via `DEVC_BRIDGE_PING_LOG`; unset means no file is
  created and the ping path is unchanged. Prompted by `bridge-keepawake` (a second
  client pinging every 2 s, whose cadence the 300 s was never sized for) and by the
  observation that the default does not cover Claude Code's own 10-minute `Bash` cap.
  The per-ping lease model is documented as a follow-on and deliberately **not**
  built until the data exists.

- [devc-feature-lockfile](devc-feature-lockfile.md) — devc still never writes a Feature
  lockfile on its own, but `devc lock [PATH] [--dry-run]` writes one for the project's own
  `devcontainer.json` (embedded CLI `upgrade`), and project-mode starts honor an existing
  lock by rewriting pinned Feature keys in the merged config to their `resolved` digests.
  `--no-lockfile` stays unconditional: the CLI has no read-only lock mode, and its default
  and frozen modes either write devc's injected Features into the project's lock or fail on
  them. Also strips `@sha256:` digests in `declaresFeatureNamed`.

- [feature-headless-vscode](feature-headless-vscode.md) — **decisions pending: the
  implementing agent must first ask the user D1–D9 in the plan.** New `headless-vscode`
  Feature: Electron's runtime libraries (replacing the eleven-package `extraPackages` recipe
  in `xvfb`'s README), `dependsOn` `xvfb`, and a launcher that downloads VS Code at run time
  and runs it against the extension under development on an `xvfb` display with a CDP port,
  generalized from vscode-deephaven's `vscode-dev.sh`. chrome-devtools-mcp registration stays
  with the consuming project. Replaces the `feature-electron-deps` placeholder.

- [devc-port-forwarding](devc-port-forwarding.md) — `devc up --port [HOST:]PORT` (repeatable,
  also on `build`) reaches a container port from `127.0.0.1` on the host without recreating the
  container, and the merged config's `forwardPorts` works outside VS Code. A detached per-container
  forwarder (`devc __ports-serve`) listens on the host and pipes each connection through its own
  `docker exec` (via `dockerExecArgv`) into socat, nc or bash `/dev/tcp`. State in
  `~/.cache/devc/ports/<containerId>.json`; `devc ports [stop]` lists and removes forwards.
  `appPort` stays the permanent (recreate) route.

- [devc-web-host-environments](devc-web-host-environments.md) — devc web without containers:
  an `Environment` / `EnvironmentSource` seam that every `docker` call goes through, the
  devcontainer code as its first implementation and **this machine** as its second (one Herdr
  session per host project folder, files via Deno FS, a login-shell PATH probe). Both kinds run
  in one server, chosen per project (`"environment"` in `projects.json`); Docker becomes
  optional; `--live` never gets host environments. The page's PR review works on host projects
  through a `PrBackend` running the same `gh-pr-*` recipes with the host's `gh`. After
  devc-web-pr-review-depth. SSH is designed for, not built.

- [devc-show](devc-show.md) — agents show the person a file, or its PR diff, at a line range in
  devc web: `devc-bridge show [--diff] <path>[:<line>[-<end>]]` in a container (an ungated native
  built-in; a per-container token is enough), `devc show` on the host. Requests go through
  `~/.config/devc/show/`; the servers claim, and the one whose page shows the agent's pane
  (else the page focused last) opens a reused preview tile beside that pane, highlighted, without
  taking keyboard focus. Exit 5 when no page is open. Terminal links gain ranges
  (`a.ts:40-58`) and `pr:<path>:<line>` links that open the PR diff tile at the line.

- [devc-show-local-diff](devc-show-local-diff.md) — after devc-show: `show --changes [<ref>]`
  shows a file's local diff (uncommitted, or since `merge-base <ref> HEAD`) in the diff tile, as a
  third content source (`DiffRef.changes`). After devc-web-commit-diffs, which builds the tile's
  non-PR path.

- [devc-web-screenshots](devc-web-screenshots.md) — give an agent in a devc web terminal an
  image: paste it (an OS screenshot tool's clipboard copy) or drop it on the pane. A new
  `attach_image` message writes it to `~/.cache/devc/images/` in the pane's environment (`0600`,
  pruned after 7 days), and the page pastes its path, bracketed, so Claude Code attaches it. Text
  on the clipboard wins over an image. No in-page capture: it would not work in devc-desktop.

- [devc-web-herdr-workspaces](devc-web-herdr-workspaces.md) — a container's Herdr session gets
  one workspace per repo instead of one for everything: each new pane (still one Herdr tab per
  pane) goes into the workspace labeled with the repo its `cwd` is in (the card's name), found
  live with `workspace.list` and made with `workspace.create` when missing; a `cwd` in no repo
  uses the primary repo's. Creates are serialized per environment; existing panes stay put.

- [devc-web-light-mode](devc-web-light-mode.md) — light mode for devc web and devc-desktop's own
  UI, separate from the theme: every theme gets a light palette in its hue (fixed lightness per
  role, contrast-checked), the status, diff and on-accent colors become per-mode tokens, and
  container terminals and the viewer go light with a full ANSI palette. The page follows
  `prefers-color-scheme`; devc-desktop's **View → Appearance** (System / Light / Dark) sets
  `nativeTheme.themeSource`. Host terminals keep the host color.

- [herdr-app-file-editor](herdr-app-file-editor.md) — **part 1 done by hand (user devc.jsonc
  mounts); part 2 ready**, built by a sandbox agent and checked on the host. Sandbox agents can edit the Herdr desktop app's `~/.config/herdr-app/` `layouts/` and
  `mods/` through directory bind mounts (no single-file binds, the app socket kept out of reach),
  and a `file-editor` Herdr mod opens a file in an editable pane, local or in a sandbox space, and
  saves it with a conflict check.

### Git and the trusted host area

Decided with the user on 2026-10-28, in this order. Before the first: finish
`devc-web-host-environments`' manual validation on the Mac. The trusted area guards actions on
**containers**; host projects' pages already have a host shell, so nothing here depends on it
for them.

- [devc-web-git-changes](devc-web-git-changes.md) — a repo card shows `● n` changes to commit
  beside ↑/↓. `git status` runs in the project's environment (`Environment.run`: `docker exec` or
  a direct run), never on the host in a container's repo. A separate watch from `GitStatusWatch`.

- [devc-web-git-fetch](devc-web-git-fetch.md) — **Fetch** from the page. The host fetches into
  its mirror, makes a bundle of the upstream ref, and the repo's own git fetches it in its
  environment from stdin. It publishes nothing, so `--live` allows it.

- [devc-web-git-pull](devc-web-git-pull.md) — after devc-web-git-fetch: `↓n` splits into commits
  already in the repo's `origin/<branch>` (normal, a click pulls) and ones only the host's mirror
  has (faded, a click fetches), from a new `GitStatus.unfetched`. **Pull** is Fetch then
  `git merge --ff-only` in the project's environment. The server refuses it while an agent there
  is working or the branch has diverged. Allowed under `--live`.

- [devc-web-uncommitted-files](devc-web-uncommitted-files.md) — after devc-web-git-changes and
  devc-web-commit-diffs: an **Uncommitted** row at the top of a repo card's Commits section, shown
  while `● n` is, expands to the working tree's changed files (status, `+a −d`, `new`, `U` for a
  conflict), read on demand in the project's environment, never the host's mirror. A click opens
  the file's diff against `HEAD` in the diff tile, as its new `'changes'` source
  (`DiffRef.changes`), which devc-show-local-diff then extends to other refs.

- [devc-web-stage-commit](devc-web-stage-commit.md) — after devc-web-uncommitted-files: the
  Uncommitted row splits into **Staged** and **Changes** (a file staged then edited is in both),
  each file opening its own diff (index vs `HEAD`, working tree vs index; `DiffRef.stage`). Hover
  **+** / **−** and Stage all / Unstage all (`stage_files`, `unstage_files`), and a commit box with
  a message and **Commit** (`commit_staged`: `git commit -m`, staged files only, hooks run). Git
  runs in the project's environment, one operation per repo at a time; allowed under `--live`.

- [devc-desktop-host-actions](devc-desktop-host-actions.md) — the page can only _ask_
  (`request_push`, `request_project`). The HOST drawer gets an Actions column that shows the
  app's own push plan, or the start, with a 1 s armed confirm. A second **desktop token** (stdout
  only, `--desktop-channel`) unlocks `/desktop/project`, so container starts work under
  `--live`. Never under `--live-yolo`.

- [devc-desktop-containers-column](devc-desktop-containers-column.md) — the Containers pane,
  bundled into the app, sits below devc web's `/sidebar` view in the left column, with an
  app-owned rail and HOST strip and a trusted overlay menu view. A protocol version check guards
  against drift. `devc-desktop/proto/` is its reference, then deleted. Built 2026-10-29; the
  Mac check in its notes is still to do.

### Standing rules for Feature work

Not a plan group — these are the conventions every Feature plan in this file
has inherited, kept here because they still bind new ones. The
baseline-splitting plans they were written to introduce are all complete and
archived. Read [design/devc-feature-split.md](design/devc-feature-split.md)
first: it settles, once, which pieces **can** be a Feature (a Feature can
declare no `initializeCommand`, no read-only mount, and no string mount).

- **A Feature with a host-coupled half is still not devc-only.** A host bind
  mount and an `initializeCommand` belong to the **consumer's
  `devcontainer.json`**, which every devcontainer project has; devc is one
  consumer and writes those lines for you. `devc-bridge` works exactly this way
  (it declares no mounts; non-devc projects copy one line from its README).
  Hence the rule every plan proves with a scenario: **`"<feature>": {}` must
  install cleanly and do something useful**, and no option may default to a
  devc path.
- **Copy, don't move.** A plan that extracts something out of `devc-core/default/`
  leaves it running exactly as it does today. A baseline referencing an
  unpublished `ghcr.io` ref breaks every `devc up` — the failure
  [devc-bridge-feature](archived/devc-bridge-feature.md) already had to reverse
  once. The swap onto the published Features has now landed — see
  [devc-swap-baseline-features](archived/devc-swap-baseline-features.md) in
  Completed below — but the rule still holds for anything not yet swapped.
- **A new Feature starts at its own `0.1.0`**, not the repo's version —
  [feature-independent-versions](archived/feature-independent-versions.md)
  unpinned Features from the `v*` tag. Bump a Feature's `version` in the commit
  that changes it; a push to `main` under `features/` publishes it from its own
  matrix job, gated by `features/PUBLISH_ALLOWLIST.txt`.
- **Adding a Feature is just adding a directory.**
  [features-collection](archived/features-collection.md) made `features/` a real
  collection: no edit to `publish-feature.yml`, and `features/README.md` gains a
  row.
- **Break a Feature before devc consumes it, not after.** Once devc's bundled
  config declares a Feature at the floating `:0` tag and that config is baked
  into a released binary, `:0` floats forward into every already-shipped binary
  on its users' next container create — so a breaking change then needs a
  coordinated release or a deprecation window. `agents` `0.2.0` took this
  window; `feature-git-container-config-fixed-identity` above is sequenced to
  take it too.

- [bridge-task-add](bridge-task-add.md) — agents add tasks to devc web's list through a new
  host-granted devc-bridge built-in, `devc-bridge task-add [--repo <path>] <text>` (capability
  `task-add`, not part of `gh`). The task store moves to `devc-core/tasks.ts` and the bridge
  appends the task itself (its first native built-in, no script, never runs devc), routed to the
  policy line's repo, marked `source: {kind: 'agent', key}` (🤖 on the page), and capped at 20
  unsent per container. Add only: queueing and sending stay with the person. A lock file
  serializes `tasks.json` writes between devc web and the bridge.

- [devc-web-lsp-python](devc-web-lsp-python.md) — after devc-web-lsp-core: a `python-lsp`
  Feature (private Node, basedpyright 1.40.2) rooted at the **nearest** `pyproject.toml` /
  `setup.py` / `setup.cfg`, so a non-editable installed copy is never what definitions open;
  interpreter per project from devc web's settings, else the Feature's `python` default, then
  `.venv`, `$VIRTUAL_ENV`, `python3`.

- [devc-web-lsp-java](devc-web-lsp-java.md) — after the TypeScript and Python plans: a
  `java-lsp` Feature (JDT LS 1.63.0 on a private JDK 25) that writes nothing into the repo
  (autobuild off, the `-Djava.import.generatesMetadataFilesAtProjectRoot=false` JVM flag, an
  init script restoring `compileOnly` project deps and generated source folders), plus
  IntelliJ-style **Build (Gradle)** / **Reload Gradle project** actions, automatic reload when
  generated-source folders appear, and read-only `jdt:` class tiles.

- [devc-web-granted-push](devc-web-granted-push.md) — devc web's repo card gets a **Push** that
  runs `devc-bridge gh-push --repo <target>` in the container with no confirmation, offered only
  while the container's host-only policy grants `gh-push` on that repo and its pinned branch is
  checked out. It does exactly what the container's agent already can, with every agent-mode
  refusal. `push_repo` / `push_result`, `RepoView.pushGrant`. No policy, bridge, `gh-push` or
  devc-desktop changes; **Push…** (ask devc-desktop) stays for everything else.

- [devc-web-push-arrow](devc-web-push-arrow.md) — after devc-web-granted-push: one **Push**.
  The repo card's `↑N` counts what a push would publish, including on a branch with no upstream
  (commits on no remote branch, as the Commits section counts them). It is clickable exactly when
  the menu has Push, and both do the same: the container's `gh-push` grant at once, escalating an
  exit-3 refusal to a devc-desktop push request, or that request directly when there is no grant.
  Otherwise `↑N` is read-only with the reason. Push… and `↑N`-opens-Commits are removed; Push
  refreshes the mirror so `↑N` clears.

- [devc-desktop-inpage-host-tiles](devc-desktop-inpage-host-tiles.md) — host tiles drawn by
  devc web's `/main` page through a `/main`-only preload (`window.devcHost`) to the main process,
  instead of app views laid over placeholders: the overlay machinery (rectangle lines, hiding
  during drags, menus and dialogs, the input pause) goes, and host tiles move to tile windows.
  Host shell I/O never goes through devc web's server.

### Completed

- [devc-web-sandboxes](archived/devc-web-sandboxes.md) (2026-12-11): devc web's third environment
  kind, `sandbox`: devc-sbx sandboxes, found by `docker events` on `devc-sbx.role=sandbox` and
  listed by `devc-sbx ls --json` (new `devc/web/env_sbx.ts`; the events loop is now
  `containers.ts`'s shared `DockerEvents`), exec'd through `dockerExecArgv` over `devc-sbx
  connection`, terminals on machine `devc-sbx-<name>` (which devc web never manages). A home is
  the project; its repos are found and read in the sandbox in both modes (new
  `devc/web/git_env.ts`: status, fetch, pull/reset, history, `git push`; a volume workspace gets
  the synthetic folder `/.devc-sbx/<name>/workspace`), its files through `docker exec`, PR review
  runs the `gh-pr-*` recipes in the sandbox (no devc web gate: the proxy decides), and Push is the sandbox's
  own `git push` (the proxy decides). Start is `devc-sbx up --path HOME` in `devcd` (`__web-start
  … -- <argv>`), stop `devc-sbx down NAME`. devc-sbx is `$DEVC_SBX`, else on `PATH`, else the
  login shell's; none means no kind, silently. A commit's files and diffs, New / Delete worktree
  (new `devc/web/git_worktree_env.ts`: fetch and `gh` in the sandbox) and volume file tiles
  following changes (checked in the sandbox every sweep) were added the same day, and the
  `githubRepos` PR gate removed. Host checks for the user are in
  [devc-sbx-host-tests.md](devc-sbx-host-tests.md).
- [devc-sbx-json-surface](archived/devc-sbx-json-surface.md) (2026-12-11): `devc-sbx ls --json`
  and `devc-sbx connection [NAME]` print one versioned JSON document (`version: 1`) for programs
  such as devc web: the sandboxes with state and full container id, and how to exec into a
  running one plus its `githubRepos` (the applied `services.github.repos` keys, patterns as
  written). `docker ps` ids are now untruncated; README has a "For programs" section. Host
  checks for the user are in [devc-sbx-host-tests.md](devc-sbx-host-tests.md).
- [devc-web-host-keepawake](archived/devc-web-host-keepawake.md) (2026-12-10): devc web keeps
  the Mac awake while agents work, for every environment kind (sandboxes and host projects have
  no devc-bridge). New `devc/web/keepawake.ts` (`HostKeepawake`, injected clock and spawn) tracks
  working panes from herdr-core's agent status; the leader server runs
  `caffeinate -dims -w <pid>` while any pane is `working` and for 5 minutes after, and writes
  `~/.config/devc/keepawake.json`, which every server watches and sends as a new `keepawake`
  message (`on` / `off` / `unavailable`; non-darwin never spawns). The host status strip shows
  one `☕ awake` when devc-bridge or devc web holds it, naming which. devc-bridge's keep-awake is
  unchanged. Host check for the user: with devc web on the Mac, an agent turn in a sandbox or
  host project shows `caffeinate` in `pmset -g assertions` and the page on, then off 5 minutes
  after the turn ends.

- [devc-web-hc](archived/devc-web-hc.md) (2026-12-10): devc web and devc-desktop moved from the
  Herdr TUI to herdr-core. A shared client in devc-core (`hc.ts`, `hc_names.ts`); each devc
  container is a machine `devc-<folder>-<hex6>` on the Mac's default core, added by the leader
  through `devc __hc-via`, kept by `down` and swept by `prune`; the `devc-config` Feature
  (0.2.0) keeps herdr-core's state on a per-project volume and gives every login shell the
  container's environment. devc web's terminals are herdr-core terminals (`hc_terminals.ts`,
  `streams.ts`, `devc.*` labels, host projects on `devch-*` sessions, starts on `devcd`); the
  page's renderer is an emulator on raw output with its own scrollback, selection and mouse
  (protocol: `output`, `input_auto`, `focus`; `scroll`, `mouse`, `read_selection`,
  `start_session` gone). devc-desktop's host terminals use the `devca-*` session through
  `hc_host.ts`. Host checks for the user: the plan's list 1–11 (default core and `no-hc` hint;
  a container as a machine in the Herdr app; rebuild keeps terminals; down/up/prune; agent
  status per agent; container environment; devc-desktop drawer and host tiles after an
  `npm ci` + rebuild on the Mac; two servers, one machine; a long home path; and the page's
  scrollback, selection, mouse-mode programs, editor, orchestrator and `devcd` starts live).

- [herdr-core-api-survey](archived/herdr-core-api-survey.md) (2026-12-10): what herdr-core
  (0.1.23, unchanged since the devc-sbx plans) offers devc web and devc-desktop, measured in the
  devcontainer with a loopback machine and written up in
  [design/herdr-core-api.md](design/herdr-core-api.md): a documented, growth-only JSON-RPC API on
  the user's Unix socket (no auth; framed mode for attach); events for terminals on every machine
  but none for machine state; raw-output attach with many viewers; agent status only from OSC
  7501 (Claude Code and pi report it: idle, working, done, blocked with kind). Every Herdr TUI use
  in devc web and devc-desktop mapped; gaps G1–G14 (no rename, no workspaces, no focus, renderer
  rewrite, terminal environment, …) with recommendations, for the user. No host checks.
- [devc-sbx-install](archived/devc-sbx-install.md) (2026-12-10): devc-sbx as a `deno compile`
  binary released with devc-tools for the four targets (VERSION in lockstep, `--version` with
  build info); `install.sh` installs it by default (`sbx`) and the release publishes
  `install-devc-sbx.sh` (the same script stamped `DEVC_DEFAULT_TOOLS='sbx'`). The release
  builds and pushes `ghcr.io/devc-tools/devc-sbx-proxy:<version>` (amd64 and arm64, jobs
  `sandbox-proxy-image` and `sandbox-proxy-image-tag`), which a compiled devc-sbx pulls and
  never builds (`DEVC_SBX_PROXY_IMAGE` overrides); a running proxy on another image is a
  `needs build:` item. Release-side checks in [devc-sbx-host-tests.md](devc-sbx-host-tests.md).
- [shared-devcontainer-selfexec](archived/shared-devcontainer-selfexec.md) (2026-12-10): the
  embedded devcontainer CLI runner (`DevcontainerRunner` re-execing the binary with
  `__devcontainer`) moved from `devc/devcontainer_selfexec.ts` to a top-level
  `devcontainer-selfexec/devcontainer_selfexec.ts`, beside `version-info/`, with no `deno.json`
  of its own (specifiers resolve through the importer's map). Not devc-core: it is Deno-only.
  devc and devc-sbx import it from there; devc-sbx no longer imports from `devc/`. Exports
  unchanged; comments naming the old path updated. No host checks.

- [devc-sbx-github-profiles](archived/devc-sbx-github-profiles.md) (2026-12-10): named repo rule
  sets under `services.github.profiles`; a repo entry names one (`"acme/api": "work"`) or uses one
  with overrides that replace its keys (`{ "use": "work", "workflows": true }`), expanded in the
  CLI so `policy.json` never sees them. Names resolve on the merged config (a home may use a
  global profile; a home file alone is checked for syntax only); a home's profile replaces the
  global one whole and `up`/`status` print `profile "work" redefined by …`. The policy view shows
  `acme/api (profile work)` and points group `config` keys at the profile's `allow`. Then repo
  keys ending in `*` (`acme/*`, `acme/svc-*`): the proxy's `Policy.Repo()` takes the exact key,
  else the longest matching prefix, returning a copy named for the requested repo; refusals say
  `(via acme/*)`, log lines and API verdicts carry `via`. CLI `matchRepo` runs the same shared
  `repo-keys` fixture; `servicesSummary` counts patterns. README covers profiles and the cost of
  a wildcard; host checks added to devc-sbx-host-tests.md (none run).

- [devc-sbx-home-only](archived/devc-sbx-home-only.md) (2026-12-10): every sandbox is a sandbox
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

- [devc-sbx-homes](archived/devc-sbx-homes.md) (2026-12-09): sandbox homes. A folder holding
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
  [devc-sbx-host-tests.md](devc-sbx-host-tests.md).

- [devc-sbx-user-mount-freezes](archived/devc-sbx-user-mount-freezes.md) (2026-12-09): a
  writable bind mount in devc-sbx's `devc.jsonc` (`mounts`, `-v`, `--mount`) whose source is (or
  holds) a git repo is frozen like the workspace folder: `planFolder` (new `forMount` option) runs
  on the source at its target (host layout when target = source), in both workspace modes, with
  the folder's refusals naming the file and the setting (new `devc-sbx/cli/user_mounts.ts`). The
  freezes join the sandbox layer after the workspace's, become owned targets and trees for other
  user and Feature mounts, and get their missing `hooks` dirs. `up` and
  `status` print `mount ~/work/web at /workspaces/web · 1 repo frozen`. The "git repo, no
  freezes" warning is gone (an older `warnings.json`'s is dropped); a Feature's (or the image's)
  writable bind that reaches a repo is refused. README § Your mounts of git repos: frozen; design
  updated. Verified: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` (238
  passed, 5 ignored) in `devc-sbx/cli`. Not run: the host checks, gathered in
  [devc-sbx-host-tests.md](devc-sbx-host-tests.md). Follow-ups in the plan's notes (new repos under
  a user mount are not a `needs build:` item). Follow-up (same day): `up` no longer writes the
  relative-worktree keys into repos on its own; on a terminal it asks `[y/N]` (a no is remembered),
  and warns about each repo still lacking them with the by-hand commands.

- [devc-sbx-policy-cmd](archived/devc-sbx-policy-cmd.md) (2026-12-09): `devc-sbx policy
  [SERVICE] [--name NAME] [--config] [--json]` shows the rules the proxy enforces, in each API's
  own terms, printed by the proxy itself (`devc-sbx-proxy rules`, proxy/internal/ruleset): a
  running proxy's through `docker exec`, else the image's on the policy last applied (or, with
  `--config`, the policy config.jsonc would give; no credential read, Jira's `{cloudId}` kept).
  No SERVICE: every configured service's applied groups with their methods and paths, GraphQL
  fields and git rules, then egress; with one, every group it has, the applied ones marked `✓`,
  a built-in not configured with how to add it. `--json` adds each group's config key and each
  service's credential source. Catalogs gain optional `notes` (the `⚠` lines; `issue.read`,
  `repo.read`, `search.read`); the GraphQL walker's field lists are exported so the printed
  checks are its own. Replaces `devc-sbx service`; `status` unchanged. README § Seeing the
  policy, the config contract, services and CLI surface designs updated; host cases in
  devc-sbx-host-tests. Verified: `gofmt -l`, `go vet`, `go test ./...` in `devc-sbx/proxy`;
  `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sbx/cli`. Not
  run: anything against Docker.

- [devc-sbx-service-cmd](archived/devc-sbx-service-cmd.md) (2026-12-08): `devc-sbx service
  [NAME]` shows, from the config alone (the defaults with none; no Docker, no credential read),
  one service's settings and every group its `allow` can hold, one line each with what it allows,
  the allowed ones marked `✓`; no NAME lists the services. Both catalogs gain `descriptions` (one
  line per group), which the proxy's loader checks (exactly the groups, one line, at most 70
  characters, lower-case first, no final period) and matching ignores. An unknown group in
  `allow` ends with `Run "devc-sbx service jira" for each group's meaning.` (`github` for GitHub);
  the starter config points at the command beside the `allow` keys. README § Seeing a service's
  options, the config contract, the services and CLI surface designs updated. Verified:
  `gofmt -l`, `go vet`, `go test ./...` in `devc-sbx/proxy`; `deno fmt --check`, `deno lint`,
  `deno task check`, `deno task test` in `devc-sbx/cli`. Not run: the by-hand check against the
  real config, now under Credentials and `services` in
  [devc-sbx-host-tests.md](devc-sbx-host-tests.md).

- [devc-sbx-jira-groups](archived/devc-sbx-jira-groups.md) (2026-12-08): Jira's `allow` groups
  beyond `issue.read`, as `proxy/catalog/jira.json` data from a capture pass of acli
  1.3.42-stable: `issue.create` (also `create-bulk`, `clone`), `issue.edit` (also `assign`),
  `issue.transition`, `issue.delete`, `issue.archive`, `comment.add`, `comment.edit` (also
  `--edit-last`), `comment.delete`, `worklog.add`/`edit`/`delete` and `attachment.add` (REST
  only), `attachment.delete`, `watcher.delete`, `link.add`, `link.delete`. Catalog tests check
  each group's captured requests pass with it and with no other; the CLI accepts the names (its
  starter config lists them). README § Jira groups, the config contract (Gap closed) and the
  services design updated. Verified: `gofmt -l`, `go vet`, `go test ./...` in `devc-sbx/proxy`;
  `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sbx/cli`. Not
  run: the by-hand checks on a Jira machine, now under Jira in
  [devc-sbx-host-tests.md](devc-sbx-host-tests.md).

- [devc-sbx-gh-api](archived/devc-sbx-gh-api.md) (2026-12-08): `gh` and the GitHub API through
  the proxy. api.github.com and uploads.github.com are judged per request by
  `proxy/catalog/github.json`:
  - **Groups**: account-level `user.read` (identity `viewer`, `/user`) and `search.read` in
    `services.github.allow`. Per repo: `repo.read` for every read, plus PR, issue, Actions and
    release write groups.
  - **REST**: rules bound to the request's listed repo; an unlisted repo gets no API access.
  - **GraphQL**: one operation per document; nested selections walked in-repo or foreign
    (identity fields only). Node ids are resolved proxy-side with the real token, and mutations
    are grouped by the resolved type.
  - **Search** scoped by `repo:`, else `search.read`.
  - **API ref changes**: merges and auto-merge into any base are checked as a push, the
    workflow check included. `--delete-branch` and release tags need their rules. Contents and
    git-data writes are in no group.
  - **CLI**: both `allow`s validated against the catalog, written to the policy, applied live,
    shown in `status` and the `services:` line.
  - **Capture switch**: kept as a hidden dev switch.
  - **Docs**: README, proxy README and design docs updated; config contract Gap closed.

  Verified:
  - In `devc-sbx/cli`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`
    (216 passed, 5 gated e2e ignored).
  - In `devc-sbx/proxy`: `gofmt -l`, `go vet ./...`, `go test ./...` (fixtures from the
    capture's request shapes; an integration test with a fake GitHub and real check clones).

  Not run (host): the gated e2e, and real `gh` in a sandbox (the plan's Validation).

- [devc-sbx-services](archived/devc-sbx-services.md) (2026-12-08): the service model of
  [design/devc-sbx-services.md](design/devc-sbx-services.md). Every service's `credential` is
  `{ source, target? }` (the flat keys are unknown keys); any name besides `github`, `claude`,
  `jira` is a custom service with `credential.target` (env names; `"bearer"`, `{ header }` or
  `{ basic }`), `hosts` and `allow` method/path rules; Jira's `write` became `allow` groups from
  `proxy/catalog/jira.json` (`issue.read` only), none by default. The policy (version 1 only)
  replaces its `anthropic` and `jira` blocks with a `credentials` list; one proxy credentials
  handler (segment-aware path matcher, catalog groups and `public` rules, swap in the entry's
  auth form, every other placeholder stripped, the egress address check on its upstream)
  replaces the Anthropic and Jira ones; `--service-credentials-dir` replaces their flags. The CLI
  keeps a placeholder per service across `up`, writes `secrets/services/<service>` and a
  read-only `/run/devc-sbx/services/<service>` per service, applies sources, hosts and `allow`
  live and lists added/removed services and a changed `target` under `needs build:`; `up`'s
  `services:` line names each service's access (`(no access)`), `status` lists hosts, auth
  form, env names and rules. README, proxy README and design docs updated. Verified: `deno fmt
  --check`, `deno lint`, `deno task check`, `deno task test` (208 passed, 5 gated e2e ignored) in
  `devc-sbx/cli`; `gofmt -l`, `go vet ./...`, `go test ./...` in `devc-sbx/proxy` (Go 1.27 in
  the dev container). Not run (host): the gated e2e (Claude and Jira updated to the new config),
  and by hand: Claude through the proxy; Jira reads with `allow: ["issue.read"]` and everything
  refused with none; a custom bearer-token service with one GET rule passing and another path
  refused; a `target.env` change under `needs build:`. Existing `config.jsonc` files need
  `credential` moved under `source` and Jira's `write` replaced by `allow`.

- [devc-sbx-cli-output](archived/devc-sbx-cli-output.md) (2026-12-07): every command's output
  as the CLI-surface doc: `--help`/`-h`/`help [cmd]`, per-command help, `--version`, usage errors
  with the usage line; progress and build logs on stderr, results on stdout under
  `Up:`/`Already up:`/`Rebuilt:`/`Down:`/`Not running:`/`Removed:`/`Status:` with hint rows
  (column 24); short `up` summary; `up` on a running sandbox converges (policy and changed
  credentials live, one SIGHUP, acli re-login, `needs build:` items) against `applied.json`
  (`config_diff.ts`), `reload` removed; `herdr` key (`prompt`/`auto`/`off`), `hc machine
  add/update/rm`; `rm` listing with unpushed work, declined is exit 0; `status` with
  `config changed:`/`needs build:`; `config.jsonc:` error format, old-layout refusals removed;
  README and design docs updated. Verified: `deno fmt --check`, `deno lint`, `deno task check`,
  `deno task test` (200 passed, 5 ignored) in `devc-sbx/cli`. Not run (host): `hc machine --help`
  shows `rm`; `herdr: "prompt"` adds the machine and `rm` removes it; `"off"` prints the hint; a
  push-rule change applied live by `up`; a new Claude/Jira token gives `credential updated`;
  adding `services.jira` shows `needs build` and `build` applies it; `devc-sbx up | cat` shows
  only results.

- [devc-sbx-names](archived/devc-sbx-names.md) (2026-12-07): a sandbox is a name, not a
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

- [devc-sbx-jira](archived/devc-sbx-jira.md) (2026-12-07): `services.jira` (`credential`,
  `site`, `email`, `write`): Atlassian's `acli` installed in the sandbox from its apt repository
  and logged in with a placeholder API token; the proxy MITMs `api.atlassian.com` and swaps the
  placeholder inside `Authorization: Basic` only under the site's Jira paths
  (`/ex/jira/<cloudId>/`, `/cli/<cloudId>/api/v1/jira/`; the CLI reads the cloud id from the
  site's `/_edge/tenant_info`). `write: false` (default) lets through only GET/HEAD/OPTIONS and
  acli's three search POSTs. acli chosen over the Teamwork Graph CLI for now. Verified: Deno
  suite here; Go (`gofmt`, `vet`, `test`) on the Mac in Docker; reads, refused writes and the
  token's absence from the sandbox by hand with `devc-sbx2`. Not run: the automated gated e2e
  (`DEVC_SBX_E2E=1` with `DEVC_SBX_E2E_JIRA_*`; see the plan).

- [devc-sbx-herdr-auto-update](archived/devc-sbx-herdr-auto-update.md) (2026-12-07): `up` and
  `build` ask `hc machine ls --json` whether the sandbox is added (a `--via` machine of its name
  whose `target` execs this folder). Added: `up` runs `hc machine update <name>` and prints
  `herdr: updated <name> in Herdr` (on failure, the reason and the manual command). Not added: only
  the `add` line. `hc` missing or unreadable: both lines. `up`'s exit code never depends on `hc`.
  Host: a rebuild of an added sandbox updated it (the user, 2026-12-07). Not run (host): a
  sandbox not added prints only the `add` line; with `hc` off `PATH`, both lines.

- devc-sbx `build` (2026-12-07, no plan doc): `devc-sbx build [folder] [--max-repos N]` is `up`
  that replaces a running sandbox instead of stopping at "already up" (devc's `build` name and
  meaning). It reads the credentials before removing anything, so a failure there leaves the
  running sandbox; volumes and the network are kept. Every "down and up" hint in messages and the
  README now says `devc-sbx build`. Tests: build replaces a running sandbox (token read before
  `docker rm`), a credential failure removes nothing, `parseArgs`; 154 passed. **Not run
  (host):** `devc-sbx build` on a running sandbox.

- devc-sbx `safe.directory` (2026-12-07, no plan doc): the user's `git push` in a bind-mode sandbox
  on Docker Desktop failed with "detected dubious ownership" (the mount shows the host user's uid;
  devc sets `safe.directory` through the git-container-config Feature, devc-sbx had nothing).
  `gitconfigText` now writes `[safe] directory = *` into the sandbox's `/etc/gitconfig`.
  Reproduced in the dev container (a repo chowned to 501:20, global and system config off: refused
  without it, works with the generated file); unit test; 152 passed. README bullet. **Not run
  (host):** `git push` from the sandbox after `down`/`up`.

- devc-sbx placeholders upper case (2026-12-07, no plan doc): new stand-ins are `DEVCSBX_` + 40
  base62 (`sk-ant-oat01-DEVCSBX_…` for Claude), so they are told from real tokens at a glance. The
  CLI (`PLACEHOLDER_RE`, `CLAUDE_PLACEHOLDER_RE`), the proxy (`placeholderRe`,
  `anthropicPlaceholderRe`) and `policy.schema.json` accept `DEVCSBX_` or `devcsbx_`, so a
  sandbox started before still reloads; mixed case is refused. `deno task check`/`test` (152
  passed). **Not run:** `go test ./...` in devc-sbx/proxy (no Go in the dev container; the new
  `TestPlaceholderCase`); host: `up` rebuilds the proxy image and shows `DEVCSBX_` stand-ins;
  `reload` on a sandbox still holding a `devcsbx_` one. The jira capture script keeps its own
  `devcsbx_` markers.

- [devc-sbx-login-env](archived/devc-sbx-login-env.md) — the sandbox's environment in
  herdr-core terminals (2026-12-07): herdr-core starts programs with only its login-loaded
  environment (`env_clear`), so `containerEnv` (proxy, placeholders, `NODE_EXTRA_CA_CERTS`,
  `CLAUDE_CONFIG_DIR`) was missing there. `up` now writes devc-sbx's own variables as `export`
  lines to a state file bind-mounted read-only at `/etc/profile.d/devc-sbx-env.sh`, and the
  Dockerfile hooks it into zsh's `zshenv` when zsh is installed. Follow-up: the placeholders moved
  from `containerEnv` to `remoteEnv` (the devcontainer CLI writes `containerEnv` into the image as
  `ENV`, and BuildKit warned `SecretsUsedInArgOrEnv`). `deno task check` and `deno task test` (152
  passed). Host, by the user: `hc run --on <name> env` showed every variable; after the
  follow-up, `up` printed no warning and Claude Code in a Herdr-app terminal worked with no login.
  **Not run (host):** the zsh `$SHELL` case; `devc-sbx exec -- env` shows the placeholders and
  `git push` works after the `remoteEnv` move. Which shell herdr-core's login-env loader runs is
  unconfirmed (not in `unix.rs`); bash login is shown to work.

- [devc-sbx-herdr-core](archived/devc-sbx-herdr-core.md) — sandboxes as Herdr machines
  (2026-12-07). `herdr: true` no longer installs the Herdr TUI: the agents Feature drops
  `installHerdr` and is added only for a non-empty `agents`. `up` creates a labelled
  `devc-sbx-<id>-herdr-core` volume (both workspace modes) mounted at
  `/home/vscode/.local/state/herdr-core`, the Dockerfile makes that directory (and missing
  parents) owned by `/home/vscode`'s owner, mode 700, and the summary prints
  `herdr: add it to Herdr once: hc machine add --name <name> --install --via '<self> exec <folder> -- sh -c'`
  and `herdr: after a rebuild: hc machine update <name>` (name by hc's `clean_name`; `<self>` the
  compiled binary or `deno run … main.ts`). `exec` needed no change (no `-t` without a terminal,
  nothing of its own on stdout). Starter config comment, README "Herdr" section and
  devc-sbx-config.md `### herdr` updated. `deno task check` and `deno task test` (148 passed) in
  devc-sbx/cli. **Not run (host):** `up` prints the two lines, the volume is listed by label and
  `~/.local/state/herdr-core` is the remote user's, `drwx------`; pasting the `hc machine add`
  line, `hc machine ls` connected, `hc run --bg --on <name> --keep --name w sh` and
  `hc read <name>/w`, the Herdr app opening a terminal; `echo hi | devc-sbx exec <folder> -- cat |
  od -c` is exactly `h i \n`; `down`/`up` then `hc machine update <name>` reconnects, `w` comes
  back as a fresh shell, the app keeps its spaces and tabs; `rm` removes the volume; `herdr: false`
  prints no `herdr:` lines and makes no volume (moot since the follow-up). Follow-up
  (2026-12-07): the `herdr` key is removed (exit 2, "removed; every sandbox is a Herdr machine
  now"): every sandbox gets the volume, the Dockerfile step and the two `herdr:` lines. Host: remove
  `"herdr"` from `~/.config/devc-sbx/config.jsonc` before the next `up`.

- [devc-sbx-claude-credential](devc-sbx-claude-credential.md) — the Claude credential only in
  the proxy (2026-12-07). Capture pass first, in the dev container with fake tokens only (Claude
  Code 2.1.337's bundled source, pi 1.7.0, opencode 1.19.6; isolated `claude -p` runs behind a
  CONNECT logger): the credential goes to `api.anthropic.com` only (setup token as
  `Authorization: Bearer` + `anthropic-beta: oauth-2025-04-20`, API key as `x-api-key`); nothing
  refuses a value locally, but Claude Code and pi branch on `sk-ant-oat`, so the placeholder
  carries the real prefix; pi reads `ANTHROPIC_OAUTH_TOKEN`/`ANTHROPIC_API_KEY`, opencode only
  `ANTHROPIC_API_KEY`; an env setup token wins over a `.credentials.json` and is inference-only.
  Built: `services.claude.credential` (env, file or command through `credential.ts`; no default;
  kind from `sk-ant-oat01-`/`sk-ant-api03-`; needs claude, pi or opencode in `agents`; its host
  never in `egress.deny`); `up`/`reload` write `secrets/anthropic-credential` (0600) for the
  proxy's `--anthropic-credential-file`; the sandbox gets an own placeholder
  (`sk-ant-oat01-devcsbx_…`) in `CLAUDE_CODE_OAUTH_TOKEN`/`ANTHROPIC_OAUTH_TOKEN` or
  `ANTHROPIC_API_KEY`; `reload` keeps it and refuses a kind change (or adding/removing the
  block); unset, `up` prints one note line. Policy version 2 adds `anthropic { placeholder,
  header, hosts }` (written only with it; hosts `*.anthropic.com` only); the proxy decides host
  first (`CredentialFor`), MITMs `api.anthropic.com` and swaps the exact placeholder in its own
  header there only (other forms 403 in Anthropic's error shape), strips the GitHub placeholder
  there and the Claude one on GitHub hosts and plain HTTP; an allowlist admits the host. Owned env
  keys: the Claude/Anthropic names and `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR` (always
  `/home/vscode/.claude`; the agents Feature's equal value passes). Folded in: `up` on a running
  sandbox says "already up" without reading any credential. No `devc-sbx claude-token` helper
  (user, 2026-12-07). README "Claude without a login", proxy README, design doc (threat model
  item 1 has no exception), the contract's Gaps (none left). Deno tests 141 pass (4 e2e
  ignored); Go tests pass. **Still to run by the user** (plan § Host checks; "real token" ones
  only a real setup token can show): `claude setup-token` into
  `~/.config/devc-sbx/claude-token` (`chmod 600`), `"claude": { "credential": { "file": … } }`
  under `services`, `down`/`up`; claude works without `/login`, env holds only the placeholder,
  no `.credentials.json`; first-run screens, `/status` and `/usage` with a setup token; a mounted
  Claude home with an old login; `reload` after replacing the token; the e2e; and a `devc.jsonc`
  that sets `CLAUDE_CONFIG_DIR` or `ANTHROPIC_*` is now refused (mount a Claude home on
  `/home/vscode/.claude`).

- [devc-sbx-config-contract](devc-sbx-config-contract.md) — config in line with the contract
  ([design/devc-sbx-config.md](design/devc-sbx-config.md), 2026-12-07). `egress` is
  `{ allow, deny }`: `allow` defaults to `["*"]` (any public host); a list without `"*"` is an
  allowlist (GitHub stays reachable); private addresses only through an exact `host:port`;
  `deny` wins. The CLI maps it onto the unchanged policy file (`"*"` → mode `open`, else
  `allowlist`; `private` always `deny`; `read: true` for every listed repo); the proxy's only
  change is its refusal hint (no more `or set egress.private to "allow"`), shared fixtures to
  match. `egress.mode`, `egress.private` and a repo's `read` are exit 2 with the contract's
  messages (`private: "allow"` is gone). `services.github.credential`: one of `env`, `file`
  (`~` expands; refused with `chmod 600 <path>` when group/others have any bit) or `command`
  (argv, no shell); default `gh auth token` with its old messages; read at `up` and `reload`;
  one token; never printed. Shared module `devc-sbx/cli/credential.ts` for
  devc-sbx-claude-credential (whose plan now adopts `credential`, kind from the prefix). Starter
  config, README ("The GitHub credential"), design doc and the contract's Gaps updated. Deno
  tests 131 pass (3 e2e ignored); Go tests pass. **Still to run by the user:** edit
  `~/.config/devc-sbx/config.jsonc` — remove `egress.mode` and `egress.private` if present (an
  allowlist keeps `allow` without `"*"`; open egress is `"*"` in `allow` or no `allow`), and
  any repo's `"read"`; `up` in `~/code-sbx` with the defaults works (`other sites: open`, local
  network refused, a push works); `"credential": { "env": "GH_SBX_TOKEN" }` under
  `services.github`: `GH_SBX_TOKEN=$(gh auth token) devc-sbx up` works, and with the variable
  unset `up` fails naming `services.github.credential` and `GH_SBX_TOKEN` (exit 3).

- [devc-sbx-workspace-modes](devc-sbx-workspace-modes.md) — `workspace: { "mode", "target" }`:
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

- [devc-sbx-config-layout](devc-sbx-config-layout.md) — `config.jsonc` reordered: sandbox
  settings first, alphabetical (`agents`, `clones`, `egress`, `git`, `herdr`, `image`,
  `workspace`) with `unsafe` last on purpose, then `services` (`github` first; `claude`, `jira`
  later). `github` moved to `services.github` (same contents); `paths` folded into
  `workspace.target`, which now **defaults to `/workspaces`** (reversing workspace-paths' host
  default; `"host"` keeps the folder at its own path). Old top-level `github` and `paths` are
  exit 2 naming where they went; no silent migration. Absolute worktree links are refused under
  a target, naming the worktree and suggesting `git worktree repair --relative-paths` or
  `"workspace": { "target": "host" }`. Starter config rewritten with Sandbox/Services headings;
  `up`/`status` print `workspace: …`. Deno tests 113 pass (2 e2e ignored). **Still to run by
  the user:** upgrade `~/.config/devc-sbx/config.jsonc` (move `github` under `services`; rename
  `paths` to `workspace` or remove it) or regenerate it with `init`; then `up` on `~/code-sbx`
  with defaults gives `/workspaces`.

- [devc-sbx-workspace-paths](devc-sbx-workspace-paths.md) — optional `paths.target` in
  `config.jsonc` (revised 2026-12-06 from `paths.mode`/`codeRoots`): unset, the host layout
  (unchanged); set (e.g. `"/workspaces"`), the folder `up` is given mounts at the target and
  everything in it at `<target>/<path in the folder>`, so Claude session keys match devc's.
  Target validated (plain absolute path; not `/` or under /bin /boot /dev /etc /home /lib* /opt
  /proc /root /run /sbin /sys /tmp /usr /var; not overlapping `clones.path`). Exit 2: absolute
  worktree/gitdir/commondir links in the folder (`git worktree repair --relative-paths`), a git
  dir outside the folder, two sources on one target. Guards follow the mapped targets and
  substitute `${containerWorkspaceFolder}` as the CLI does; `up` and `status` print the layout
  (`status` flags a running sandbox with another). Deno tests 111 pass (2 e2e ignored; a gated
  target e2e). **Still to run by the user:** the host checks (`up` in a folder of repos with
  relative worktrees; `pwd` is `/workspaces`; repos at `/workspaces/<rel>`; `claude --resume` in
  a repo lists its devc sessions (devc's Claude home mounted); commit+push from a worktree; clean
  audit at `down`; and the e2e with `DEVC_SBX_E2E=1`).

- [devc-sbx-user-devcontainer](devc-sbx-user-devcontainer.md) — one user-authored devcontainer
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

- [devc-sbx-egress-private](devc-sbx-egress-private.md) — the proxy refuses tunnels and plain
  HTTP to the user's machine and local network by default: `egress.private` (`"deny"` default)
  classes every address a host resolves to before dialing it by IP (loopback, unspecified,
  multicast and broadcast always refused; RFC 1918, link-local and cloud metadata, CGNAT, IPv6
  ULA/link-local, embedded IPv4, the proxy's own Docker subnets refused under `"deny"`), and the
  `*.docker.internal` names, so DNS rebinding cannot bypass it. `egress.allow` and the new
  `egress.deny` take `host[:port]`; only an exact `host:port` allow entry is a private
  exception. 403 with `devc-sbx: <reason>` naming the entry to add; log lines carry `ip`.
  Schema, Go loader, CLI config, starter text, `policySummary` lines, shared fixtures
  (`fixtures/egress*`), and `up` rebuilds `devc-sbx-proxy:dev` when its source hash label
  differs. Go tests pass (also `-race`; rebinding-style integration test); Deno tests 67 pass.
  Host checks passed 2026-12-05: a host server refused then opened by a `host:port` exception
  and `reload`, the metadata address refused, the open internet still reached, and the proxy
  image rebuilt on `up`.

- [devc-sbx-push-workflows](devc-sbx-push-workflows.md) — a per-repo `"workflows"`
  switch in the proxy's policy (schema, Go loader, CLI config), default `false`: a push (branch or
  tag, force rules included; never a delete) that brings a version of a file under
  `.github/workflows/` or `.github/actions/` that is neither the default branch's nor the ref's
  current one on GitHub is refused, as `gh-push` does. Checked with plumbing tree diffs in the
  check clone; a per-push check session fetches the clone and indexes the pack into the
  quarantine once. Reason and a `"workflows"` log field name the paths. Shared fixtures in
  `devc-sbx/schema/fixtures/workflows/` (new optional `guarded` case key). Go tests pass
  (integration test through real git); Deno tests 59 pass. No new host checks.

- [devc-sbx-cli](devc-sbx-cli.md) — the Deno CLI of devc-sbx
  (`devc-sbx/cli/`, on devc-core): `init`, `up [folder]`, `down`, `status`, `audit`,
  `reload`, `exec`. One global `~/.config/devc-sbx/config.jsonc` (validated, keys named in
  errors) resolved to the proxy's `policy.json` (checked against the shared schema) with a fresh
  placeholder; the `gh auth token` in a 0600 file only the proxy mounts. Internal network, proxy
  sidecar (built from the checkout when missing), CA trusted at image build, the folder mounted at
  its own path (read-only top, each repo and worktree writable, `.git/config`, hooks and worktree
  pointers frozen; found by reading files only), clones volume, git metadata audit at `up`/`down`.
  The sandbox carries its own `--id-label`s (devc-core's `buildUpArgs` gained `idLabels`), so devc
  never sees it; exec goes through devc-core's `dockerExecArgv`. Unit tests over a fake runner (58
  pass). Host e2e passed on 2026-12-05 (`DEVC_SBX_E2E=1` against a throwaway repo: 60 pass).
  Manual `up` on a folder with a repo and worktree passed 2026-12-05 (clone into `/clones`,
  pushes per the rules, placeholder-only `env`, freezes). **Still to run by the user:** a manual
  `up` on a real folder (commit and push from a repo and a worktree, clone into `/clones`, only the
  placeholder in `env`, clean audit at `down`).

- [devc-sbx-proxy-git](devc-sbx-proxy-git.md) — the Go proxy of devc-sbx
  (`devc-sbx/proxy/`, stdlib only): MITM of github.com with a CA in its state dir, the
  sandbox's placeholder swapped for the real token only where per-repo rules allow, git push rules
  (branch/tag patterns, default branch only by `"default": true`, force/delete per rule,
  all-or-nothing) with fast-forward checks in blobless check clones and a quarantine, refusals as
  git report-status, JSON decision log, egress open/allowlist tunnels; api.github.com and
  uploads.github.com refused. Policy schema and shared fixtures in `devc-sbx/schema/`;
  Dockerfile; CI job in `release.yml`. Go tests pass (integration test: real git through the proxy
  against git-http-backend). Host check done 2026-12-05: the image was built and run by devc-sbx-cli's host e2e.

- [devc-desktop-tile-windows](archived/devc-desktop-tile-windows.md) — a tile moves to a devcd window of
  its own (**Move to New Window**, or its tab dragged out of the window), a `/main` alone; the
  sidebar stays in the primary window and works every window's tiles. The server merges several
  `/main` pages per view (extra mains' ids prefixed `<main>:`) and routes intents by tile id, or
  to the `/main` focused last. devc-desktop only (`#…&windows=1`).

- [devc-web-tile-session-restore](archived/devc-web-tile-session-restore.md) — terminal tiles store
  the agent session running in their pane (`PaneRef.session`, metadata only) and, when the pane is
  gone because the container was rebuilt or restarted, resume that session in a new pane in place.
  A new `pane_sessions` message carries each pane's session; `resume_session` gains in-flight dedupe
  so many tiles or windows converge on one pane. A pane closed while the container ran stays closed.
  Live rebuild/restart checks not run.

- [devc-web-mermaid](archived/devc-web-mermaid.md) — ✅ Done: `` ```mermaid `` blocks in rendered
  Markdown (file tiles and diff Previews) are drawn by a vendored Mermaid 12.3.0, loaded on first
  use, as `blob:` SVG images (CSP `img-src 'self' blob:`), on a light card. Live check not run.

- [devc-web-markdown-preview](archived/devc-web-markdown-preview.md) — ✅ Done: Markdown is a
  media kind beside HTML and SVG (**Preview** / **Preview to the right** / **Open as text**),
  rendered in-page through the bundled `marked`, sanitized; diff tiles get **Preview**
  (`DiffRef.view: 'media'`): the new side rendered, changed blocks barred, removals marked.
  `lib/rendered.js` is the renderer registry for further kinds. Live check not run.

- [devc-web-pr-review-worktrees](archived/devc-web-pr-review-worktrees.md) — the New worktree dialog lists
  PRs from the repo they target (`gh-resolved` base, else `upstream`, else `origin`); a PR worktree
  tracks the PR's head branch as `gh pr checkout` does (a fork's URL), so Fetch/Pull work and the
  card finds its PR; **Reset to PR** for a rebased PR (`git reset --keep`, confirmed).

- [devc-web-orchestrator](archived/devc-web-orchestrator.md) — a Pi orchestrator per running container,
  in a docked panel on the right of devc web (a button in the tiles' top-right corner,
  devc-desktop **View → Orchestrator**): it routes any prompt to one of the container's repos, asking when more than one
  fits, and starts a worker agent there in a new Herdr pane with the prompt verbatim. Started on
  first open; files copied in from devc on each open, routing notes shared from the host and reread
  every prompt. Its own pane is hidden from In use, terminal rows and Sessions. Not built on Tasks;
  no bridge changes and no Feature changes. Built as planned but for: no settle nudge (it misfired on plain
  questions), `dispatch` takes optional `notes`, the request names the container id, the button moved
  from the full sidebar header to the tiles' corner. The extension,
  launch line and a real dispatch were checked in a container; the panel in a live devc web was not.

- [bridge-pr-head-tracking](archived/bridge-pr-head-tracking.md) — the pin gains an optional PR head
  (`<owner>/<name>:<branch>`) read from the branch's tracking config (`branch.<b>.remote` /
  `.merge`) in the frozen repo config, written as an optional sixth policy field. The `gh-pr-*`
  recipes try it before `<origin>:<local branch>`, so a PR from another fork (`gh pr checkout`)
  or a local branch named differently from its remote one is found. `gh-push` is unchanged. Live check against a real PR not run.

- [devc-web-outline](archived/devc-web-outline.md) — an **Outline** section in the devc web sidebar,
  below Projects, for the most recently focused TS/JS file tile: its tests (`describe` / `it` /
  `test`, `Deno.test`, `t.step`, nested) and top-level declarations, from CodeMirror's Lezer tree
  in the page. Clicking a row moves the tile to that line; the row at the cursor is highlighted.
  Relayed in `view_state` (`outline`) with a `revealLine` intent, so `/sidebar` pages work too.

- ✅ Done — [devc-web-host-tile-tabs](archived/devc-web-host-tile-tabs.md) — without `--live`, a
  host tile's tab reads like a terminal tile's (folder, title, agent status, repo and branch, then
  `host`): devc-desktop posts each slot's facts from its own Herdr session (`POST
  /desktop/host-tiles`), never the session or a pane id. Under `--live` the tab says `host`. Not
  run: the manual checks on the Mac.

- ✅ Done — [devc-web-trusted-host-actions](archived/devc-web-trusted-host-actions.md) — without `--live`, Push on
  a repo with no `gh-push` grant (and a granted push's exit-3 waiver) runs on devc web's server
  after an in-page plan dialog instead of devc-desktop's HOST drawer, and devc-desktop opens
  Open Host Terminal… requests at once. Under `--live` nothing changes. Not run: the manual checks on the Mac.

- ✅ Done — [devc-web-git-changes-efficiency](archived/devc-web-git-changes-efficiency.md) — the `● n` reads cost
  ~100% of a container's CPU on Docker Desktop's gRPC FUSE (76 s per `git status`, piling up
  because a host-side timeout leaves git running). `core.checkStat=minimal` (76 s → 2 s), an
  in-container `timeout -k 2 10` for containers, and reads only for repos marked dirty by host
  file events, agent idle/done, devc's own git actions or a 5-minute sweep, and only while a
  page is connected. The page is unchanged. The four manual checks on the Mac (pgrep count, CPU, edit/commit
  latency, no reads with no client) were not run.

- ✅ Done — [devc-web-worktrees](archived/devc-web-worktrees.md) — a repo card's **New
  worktree…** (from an open PR, an `origin` branch, or a new branch) and **Delete worktree…**,
  using the `<repo>.worktrees/<name>` convention. Git runs in the running environment that mounts
  both folders (`--relative-paths`, git ≥ 2.48), with remote commits brought in through the host
  mirror and a bundle. The host writes `extensions.relativeWorktrees` and the upstream into
  `.git/config` in place (no rename, so protection holds); git older than 2.48 then refuses the
  repo. No project entry or container start; delete keeps the branch, and force is refused for
  the page under `--live`. Not run: the live check on the Mac in a real container, including the
  repair + retry for a worktree made on the host with absolute paths.

- ✅ Done — [devc-web-since-review](archived/devc-web-since-review.md) — a PR file's **Compare** also offers
  `Since your review <age> · <sha>`: the file at the commit of your latest Approve / Request
  changes (`gh-pr-files` gains `pr.myReview`; `COMMENTED` is left out, since replies create those).
  The newest of your last Viewed tick and your last review is the default starting point, so it
  also covers files marked Viewed on github.com.
  Accepted 2026-11-10 with Step 0 and the live checks to be tested on real PRs.

- ✅ Done — [devc-web-host-terminal-request](archived/devc-web-host-terminal-request.md) —
  **Open Host Terminal…** on a repo card. The page only asks (`request_terminal`, through the
  `request_push` queue). devc-desktop checks the folder's real path itself, warns that the
  shell's prompt and tools run what the folder holds, checks the path again on **Open**, and opens
  a host tile there. A `kinds=` filter on `GET /desktop/requests` keeps older apps working.
  Validated by both packages' checks and the new unit tests. **Not run:** every manual and
  adversarial check in the real app (marked done on the user's say-so); `devc`'s suite has one
  unrelated failure (gitignored `devc-core/dist` output).

- ✅ Done — [host-terminal-herdr](archived/host-terminal-herdr.md) — host terminals are panes of
  the app's own `devc-desktop-<12 hex>` Herdr session (Herdr required), drawn with devc web's
  `renderer.js` and shared `term_mouse.js`; one `host_terminal.ts` and one menu for the drawer and
  host tiles; Close lets go of a pane, Close terminal… ends it; panes outlive the app and
  reattach; Cmd/Ctrl+click opens URLs and project files (`open-host-file`, `locate_host_file`);
  node-pty is gone. Validated by both packages' checks and tests, the client run against real
  Herdr, and the user's look at the Mac build. **Not run:** a Linux real-app run
  (`chrome-sandbox` could not be made setuid here); Step 0 was measured on Linux, not macOS.

- ✅ Done — [host-terminal-themes](archived/host-terminal-themes.md) — View → Host Terminal Color
  is a theme choice (Same as Theme, or any theme; saved values carried over), and the drawer and
  host tiles are themed with it in the current mode exactly as devc web is, terminal palette and
  contrast included, following View → Appearance live. Validated by `npm run check`, `npm test`
  (new `hostThemeOf`/`hostTheme`/`hostTerminalOptions` tests), the plan's greps and the user's
  look at the Mac build. **Not run:** a Linux real-app run (`chrome-sandbox` could not be made
  setuid here).

- ⏭️ Superseded — [terminal-shared-surface](archived/terminal-shared-surface.md) — never built;
  replaced by host-terminal-herdr, which shares terminal code at the Herdr level once host
  terminals run on Herdr.

- ✅ Done — [devc-ui-themes](archived/devc-ui-themes.md) — **View → Theme**: Slate (default),
  Graphite, and solid tints in the six host colors' hues, for devc web (`#…&theme=`, palettes in
  `lib/themes.js`) and the app's own views and window; swatches on Theme and Host Terminal Color.
  Archived by the user with a container terminal's background on a theme not checked.

- ✅ Done — [devc-desktop-host-tiles](archived/devc-desktop-host-tiles.md) — host terminals as
  tiles in devc web's Golden Layout: **New Host Tile** adds a `host` tile to `/main`, covered by an
  app-owned `WebContentsView` placed from the rectangles the page reports; devc web draws the tab
  and controls geometry only. An ambiguous press (a slot just appeared or vanished there) mutes the
  view pressed. A user-picked host color; splits and End Shell in the tile's menu; shells move
  between the drawer and the main area. Archived by the user with the macOS adversarial checks,
  a devc web dialog over a tile, maximize and a layout reset not run.

- ✅ Done — [devc-mirror-code-roots](archived/devc-mirror-code-roots.md) — opt-in `"mirrorCodeRoots": true` in
  the global config mounts a project under a code root at `/workspaces/<path under the root>`
  (`~/code/tools/ggg` → `/workspaces/tools/ggg`) even as the primary workspace, so it matches
  its path as an extra `devc:source` row. A runtime merged-config layer (`workspaceMount` +
  `workspaceFolder`, plus the primary `.git` mount for worktrees, which the CLI stops adding
  once both keys are set); `devc init` is unchanged. `devc status` reports it.

- ✅ Done — [devc-web-commit-diffs](archived/devc-web-commit-diffs.md) — a repo card's Commits
  row expands to its changed files (a merge's against its first parent), and a click opens one in
  a read-only diff tile (`<file> · <short sha>`), read from the host's mirror: no bridge grant, a
  stopped container works. `commit_files`, `commit_diff`, `commit_file_at` (`git_commit.ts`);
  `DiffRef.sha` and `diffSource`, which devc-show-local-diff extends. Also the split view's
  separator: full height, dragged to resize, kept per browser. Marked complete by the user on
  2026-11-04 **without the manual Validation run**: automated tests and a fake-socket browser check
  only.

- ✅ Done — [devc-git-user-push](archived/devc-git-user-push.md) — `devc git push-plan <folder>`
  prints a `PushPlan` (tip, new commits, default branch, guarded workflow paths, LFS,
  fast-forward) and `devc git push <folder> --sha <sha>` pushes exactly that SHA, refusing a moved
  branch, an LFS pointer and a non-fast-forward, never forcing; `gh-push`'s own recipe in a user
  mode chosen only by `DEVC_PUSH_MODE`, which the bridge strips from every script (`clearEnv`), so
  git never runs in the repo and no agent reaches the mode. Policy under
  `~/.cache/devc/push-policy/`. Offline harness and devc tests; a real GitHub push is left to
  devc-desktop-host-actions' manual validation.

- ✅ Done — [devc-web-containers-module](archived/devc-web-containers-module.md) — the
  Containers section is `static/containers.js` (`mountContainers`), the repo cards both halves
  draw `static/cards.js`, the task dialog `static/task-dialog.js`; In use and Containers meet
  only through `InUseLink` / `ContainersIntents`, direct on `/` and `/sidebar`, relayed by the
  server to a `/containers` page (`containers_intent`, `inuse_intent`, `view_state`'s `inUse`
  and `pinned`). `/` unchanged; menus close on window blur and scroll when taller than the view.
- ✅ Done — [devc-web-lsp-typescript](archived/devc-web-lsp-typescript.md) — after devc-web-lsp-core: a
  `typescript-lsp` Feature (private Node, vtsls 0.3.0) for TypeScript, Node, Deno and Bun:
  the nearest marker picks the runtime, and the launcher runs `deno lsp` for a Deno root, the
  workspace's own TypeScript ≥ 7 (`tsc --lsp`, which `bun init` projects get), or vtsls on the
  workspace's TypeScript (bundled 5.9.3 without one), overridable per project.

- ✅ Done — [devc-web-lsp-core](archived/devc-web-lsp-core.md) — language intelligence for devc web's file editor,
  language-agnostic part: `@codemirror/lsp-client` in the viewer, `lsp_*` messages, and a host-side
  multiplexer that is the one LSP client of each server in the container (cached `initialize`,
  full-text sync, id remapping, pull→push diagnostics). Host-side `Deno.watchFs` feeds
  `workspace/didChangeWatchedFiles`. It defines the `devc-lsp-<language> describe|serve`
  launcher contract the language Features implement (`--root`/`--options`, `options`). Servers
  start on file open and stop after 30 idle minutes. Per-project root overrides and settings
  live in `~/.config/devc/repos/<key>/language-servers.json`, edited from **Language server
  settings…**; Feature options are only container-wide defaults.

- ✅ Done — [devc-web-repo-cards](archived/devc-web-repo-cards.md) — one repo card (a repo or worktree in one
  container) used by both sidebar sections: active cards (a tile, an untiled agent, or a session in
  the last 24 h) sit under their container in In use, the rest under it in Containers. A card's
  terminals always show; toggles add its past sessions, PR and file tree. The container tabs go:
  a container card keeps its header and gains a Files row.

- ✅ Done — [devc-web-open-in-jira](archived/devc-web-open-in-jira.md) — when the branch devc web shows for a
  terminal, a file tile or a repo row holds a Jira key (`feature/AB-12345-fix`), its right-click
  menu offers **Open AB-12345 in Jira** (tiles, pane rows, repo rows, In use folder rows).
  `"jira": {"pattern", "url"}` in `~/.config/devc/config.json` sets which keys match (a
  case-insensitive regex) and the browse URL (`{key}`); the server validates it, sends it as a
  `jira` message and re-sends on change. Absent: menus unchanged.

- ✅ Done — [devc-web-editable-viewer](archived/devc-web-editable-viewer.md) — the file viewer becomes the editor:
  the same CodeMirror view, editable while the file's container runs, saved with Ctrl/⌘+S through a
  new `write_file` message that writes inside the container as the remote user and refuses with
  `conflict` when the file's bytes changed since they were read (SHA-256 `hash` on reads).

- ✅ Done — [devc-web-pr-review-depth](archived/devc-web-pr-review-depth.md) — three additions to devc web's PR
  review: threads placed by diff side, with `File comment` and `Was line n` (plus the hunk) for
  outdated ones; a viewed history (every devc web mark recorded with the PR head it was made at,
  in `~/.config/devc/pr-viewed/`, since GitHub keeps no such commit) and a diff tile **Compare**
  showing the changes since a file was last viewed (`gh-pr-file-at`, `diffTexts`); and pending
  reviews — line and block comments and replies added to a review, submitted as Comment only,
  through a new `gh-pr-pending-review` capability. Posting commands take `--as agent|human`
  (default agent, `🤖`-prefixed); devc web posts `--as human`, unprefixed. Step 0 checks the
  GitHub API on a throwaway PR.
  Step 0 and the live checks were accepted on 2026-10-26 without a run; they will be tested in
  use and re-planned.

- ✅ Done — [devc-web-file-palette](archived/devc-web-file-palette.md) — **⌘P** (Mac) / **Ctrl+Alt+P** (elsewhere)
  opens a palette that fuzzy-finds a file in the focused tile's repo and opens it in a file tile
  (Enter: preview, ⌘/Ctrl+Enter: to the right). Files come from a new `find_files` message: a
  host Deno FS walk with devc's own `.gitignore` matcher (the host never runs git in a repo),
  skipping `.git` and nested repos, capped at 50 000. Empty query lists open and recent files.
  Files only, on `/` only (not the VS Code embedding's split pages); commands are a later source.
  Lint (226 existing problems) and the six browser checks were accepted on 2026-10-26 without a
  run; they will be tested in use and re-planned.

- ✅ Done — [devc-mount-preflight](archived/devc-mount-preflight.md) — a bad bind mount fails before the image
  build instead of after it: malformed specs are refused before `devcontainer up`, and devc appends
  a source-existence check to the merged config's `initializeCommand`, so a missing host path stops
  `up` right after init — before the build and before `devc build` removes the old container.
  The four Docker-host checks were accepted on 2026-10-26 without a run; they will be tested in use
  and re-planned.

- ✅ Done — [devc-web-diff-whole-file](archived/devc-web-diff-whole-file.md) — a **Whole file**
  toggle on PR diff tiles: every line of the file, the gaps between GitHub's hunks filled in from
  the file at the PR's head (no base commit needed), no `@@` bars, highlighting across the file,
  `+` only on the patch's lines. Since viewed diffs whole texts. Falls back to the condensed diff
  with a note.

- ✅ Done — [devc-web-lsp-diff-hover](archived/devc-web-lsp-diff-hover.md) — after devc-web-lsp-core: hover and
  Ctrl/Cmd+click go to definition in a pull request's diff tile, on added and context rows,
  from the PR head's text. The host gains **view documents** (`devc/openView`,
  `devc/closeView`, `devc/viewStale`) so a diff never replaces an editor's text or closes its
  document; no hover while an open tile holds unsaved edits to the file.

- ✅ Done — [devc-web-activity-tracking](archived/devc-web-activity-tracking.md) — the
  activity-tracking proposal's v1: while devc web runs, the server logs agent status, pane
  title/repo/branch, page input and page visibility (new `page_state` message) to
  `~/.config/devc/activity/` (JSONL), rolls each day up by container/repo/branch/agent into
  `rollup/YYYY-MM-DD.json`, and `devc time` reports it. No session-id hook. The cockpit dashboard
  reads the rollups when they are mounted.

- ✅ Done — [devc-web-dashboard](archived/devc-web-dashboard.md) — one pinned file marked as the
  **dashboard** (`dashboard: true` in `pinned-files.json`, so each machine has its own; new
  `set_dashboard` message): a header button opens it in a file tile (a media view for HTML), and
  devc web opens it by itself into an empty tiling area. A pin's menu also gains **Preview** /
  **Open in browser**.

- ✅ Done — [devc-web-cross-page-drag](archived/devc-web-cross-page-drag.md) — phase 4: rows dragged from a
  `/sidebar` page into a `/main` page by native drag and drop (`application/x-devc-web-tile`, a
  pane or file ref), landing right, below or in the stack of the tile under the pointer; and the
  server replays a view's last `setZen` to a reloaded `/main`.

- ✅ Done — [devc-web-vscode-embedding](archived/devc-web-vscode-embedding.md) — phase 5,
  devc-tools' half: `/sidebar` and `/main` (and their `/safe/` forms) send `frame-ancestors
  vscode-webview: vscode-file:` so devc-vscode's view and Simple Browser can frame them; every
  other response keeps `'none'`.

- ✅ Done — [devc-web-sidebar-main-routes](archived/devc-web-sidebar-main-routes.md) — phase 3:
  `/sidebar` and `/main` serve each half as its own page, paired by a view id in the URL hash
  (`#token=…&view=<id>`); the server relays `view_state`, `view_intent` and `sidebar_intent`
  between them (`web/views.ts`) and keeps each view's last state. `/` stays in-process.

- ✅ Done — [devc-web-split-entry-points](archived/devc-web-split-entry-points.md) — phase 2 of
  running the sidebar and the tiling area as separate pages: `app.js` split into `ui.js`,
  `client.js`, `menus.js`, `tiles.js` (`mountTiles`) and `sidebar.js` (`mountSidebar`); the tiling
  area reaches the sidebar only through `SidebarIntents`, and `app.js` composes both for `/`.

- [devc-config-jsonc](archived/devc-config-jsonc.md) — the global config may be
  `~/.config/devc/config.jsonc` (comments, trailing commas); it wins over `config.json` when it
  exists (never merged; one stderr notice that `config.json` is ignored). Saves to a `.jsonc`
  splice only the changed wizard arrays, keeping comments byte for byte; an invalid file loads
  empty with a notice. devc-desktop reads it by the same rule.

- [bridge-per-repo-grants](archived/bridge-per-repo-grants.md) — `"bridgeRepoAllow"` in
  `~/.config/devc/config.json` maps a repo (every checkout of it, by git common dir) to its own
  default grants (`[]` = no default). Without `--bridge-allow`, the workspace repo and each (now
  bare-allowed) `--bridge-repo` get their entry else `bridgeDefaultAllow`, and other mounted repos
  with a non-empty entry are pinned too; with the flag, only the flags count. Policy grants become
  per line: the bridge passes a built-in when any line grants it, and the script enforces the
  selected line's grants.

- [devc-web-pr-review](archived/devc-web-pr-review.md) — after bridge-pr-grant-split: a **Pull
  request** row under each repo of a running container shows the pinned branch's PR as a tree of
  changed files with Viewed checkboxes, and a click opens a `diff` tile with its review threads.
  Every read and write is a `devc-bridge` command in that container, enabled by the host-only
  policy's grants (read on every message). devc web never runs `gh`, and devc-desktop doesn't
  change. Replaces the devc-desktop panel design.

- [bridge-pr-grant-split](archived/bridge-pr-grant-split.md) — PR grants split by read/write: `gh-pr-read`
  reads (`gh-pr-comments` now lists all threads, with `--state unresolved|resolved|all` and
  `isResolved`; `gh-pr-files`), and every write requires it. `gh-pr-review` becomes `gh-pr-reply`,
  `gh-pr-resolve` resolves any thread, and the new `gh-pr-resolve-copilot` keeps today's
  Copilot-only rule for the review-loop skill. Old policies fail closed with a migration hint.

- [bridge-read-tier-defaults](archived/bridge-read-tier-defaults.md) — new capabilities `gh-pr-read`
  (`gh-pr-comments`, which `gh-pr-review` still enables too, and a new `gh-pr-files`: the pinned
  PR's changed files, patches and Viewed state) and `gh-pr-viewed` (new `gh-pr-viewed`, requires
  `gh-pr-read`). A built-in runs when any of its capabilities is granted. `"bridgeDefaultAllow"`
  in `~/.config/devc/config.json` is what `devc up`/`devc build` grant without `--bridge-allow`
  (never read from a devc config layer; a default that can't pin logs and doesn't fail);
  `--bridge-allow none` grants nothing. Refresh paths still never create a policy.

- [bridge-skip-unpinnable-repos](archived/bridge-skip-unpinnable-repos.md) — a `--bridge-allow` grant
  checks the workspace repo and each `--bridge-repo` on its own: ones failing a per-repo
  precondition (no `origin`, detached `HEAD`, not GitHub, protection not in force) are skipped
  with `devc: --bridge-allow: not pinning <label>: <reason>`, and the grant fails only when none
  pass. Container-wide checks, `--bridge-repo` eligibility errors and same-repo conflicts stay
  hard errors; refresh still revokes whole. No `--bridge-repo` → unchanged.

- [devc-web-sidebar-scale-fixes](archived/devc-web-sidebar-scale-fixes.md) — from a live review with ~20
  containers: Tasks as its own top-level section, chevrons that stay centered, In use repo rows that
  open terminals and tasks, one In use group per folder across containers (container shown on each
  row inside instead), Claude sessions already running in a pane hidden from In use and reused by
  `resume_session` (Claude's `~/.claude/sessions/<pid>.json` + `HERDR_PANE_ID`), labels that truncate
  from the right, and a collapsible Containers section.
- [devc-web-agent-sessions](archived/devc-web-agent-sessions.md) — ✅ Done: each running
  container's **Sessions** row lists its project's 20 newest Claude, Copilot and pi sessions
  (`list_sessions`: one `docker exec` reading the agent homes in the container, kept to sessions
  whose start `cwd` is in one of its repos) and resumes one in a new terminal at that folder
  (`resume_session`, the folder and title from the server's own last listing), or focuses the
  terminal it was resumed in. Copilot's resume was not run (not signed in where it was built).

- [devc-web-media-tiles](archived/devc-web-media-tiles.md) — ✅ Done: file tiles take
  `view: 'media'` (`static/lib/media.js`: `mediaKind`, `defaultView`, `fileView`; saved only
  when it differs from the default). Images open as images (fit/1:1, checkerboard, pixelated when
  enlarged, size line); HTML and SVG gain **Preview** / **Preview to the right** (HTML in a
  sandboxed iframe), media tiles **Open as text** and **Reload**, all through the existing
  `/preview/` URLs; a save reloads the file's renderings. The devc-desktop iframe check (links,
  popups) is still to be done by hand.

- [devc-web-menu-groups-reveal](archived/devc-web-menu-groups-reveal.md) — ✅ Done: context
  menus take `null` items as dividers, dropping edge and doubled ones (`trimDividers` in
  `static/lib/menu.js`), and the file, folder, file-tile, pin, terminal-tile and project menus are
  grouped with them; `pathMenuItems` split into `copyPathItems` and `hostOpenItems`. A new
  `reveal_path` message (repo or container addressing, resolved and confined by the same
  `hostPathFor` as `open_in_code`) runs `revealOnHost` from `web/reveal.ts`: `open -R` on macOS,
  `explorer /select,` on Windows, FileManager1 over D-Bus then `xdg-open` on the parent elsewhere.
  `hello` carries `hostOs`, which labels the item **Reveal in Finder**, **Reveal in File Explorer**
  or **Open containing folder**; it appears wherever **Open in Code** does.

- [devc-desktop-host-cd](archived/devc-desktop-host-cd.md) — ✅ Done: right-click in the host
  terminal offers `cd <host folder>` for devc web's focused terminal pane. The page reports its
  active pane over `/ws` (`active_pane`); devc-desktop asks `GET /desktop/active-folder`
  (Bearer token, no `Origin`), which reads the pane's `cwd` live from Herdr (`pane.get`) and maps
  it through the bind mounts. Main verifies it (realpath inside the mount, a directory, a
  printable name) before showing a label of at most 80 characters and typing `cd '<path>'`.
  Verified on Linux (Xvfb) and on macOS by the user, adversarial checks included.

- [devc-container-connection](archived/devc-container-connection.md) — ✅ Done: one way to reach a
  devcontainer: `connectionFor` (no `up`, same `remoteEnv` as `startContainer`,
  `remoteUser`/workspace folder from `devcontainer read-configuration --container-id`) and one
  `dockerExecArgv`/`loginShellArgv` builder for `exec`, `attach`, the Herdr watcher and every web
  exec. Closed after the user's check on 2026-10-19.

- [devc-desktop-electron](archived/devc-desktop-electron.md) — ✅ Done: devc-desktop runs on
  Electron, one window holding devc web and an isolated host terminal; verified on Linux under Xvfb
  and by the user on macOS. Closed after the user's check on 2026-10-19.

- [devc-web-files](archived/devc-web-files.md) — ✅ Done: a Files node browses each container's
  filesystem and opens files in the container's `$EDITOR` in a new pane; Add project… picks folders
  from `codeRoots`. Closed after the user's check on 2026-10-19.

- [devc-web-projects](archived/devc-web-projects.md) — ✅ Done: `devc web` lists projects that aren't
  running (stopped, not created) and starts, stops, pins and forgets them from the page. Closed
  after the user's check on 2026-10-19.

- [devc-web-worktree-git-marks](archived/devc-web-worktree-git-marks.md) — ✅ Done: local fetches
  into the mirror get 10 minutes, the watch broadcasts per folder, and a worktree whose status can't
  be read keeps its row with a muted `?` naming the reason. Closed after the user's check on
  2026-10-19.

- [devc-web-task-default](archived/devc-web-task-default.md) — ✅ Done: a pin in the task dialog
  makes its Project, Repo and Agent the default for new tasks (`localStorage`
  `devc-web-task-default-v1`); row sends use the default's agent. Closed after the user's check on
  2026-10-19.

- [devc-web-tasks-actions](archived/devc-web-tasks-actions.md) — ✅ Done: **New task here…** on
  folders, hover Send: plan / Send: implement / Delete… icons on task rows, and the accent focus
  border on the dialog's dropdowns. Closed after the user's check on 2026-10-19.

- [devc-web-tasks](archived/devc-web-tasks.md) — ✅ Done: a task list in `devc web`
  (`~/.config/devc/tasks.json`), optionally routed to a project and repo and sent one-way to Claude,
  Copilot or pi to plan or implement; the task file goes to `/tmp/devc-tasks/<uuid>.md` and the uuid
  is the session id, so a Sent entry reopens the pane or resumes the session. Closed after the
  user's check on 2026-10-19.

- [agents-update-tools-on-start](archived/agents-update-tools-on-start.md) — ✅ Done: `agents` option
  `updateToolsOnStart` (default `true`) updates each installed agent CLI from a `postStartCommand`,
  one log line per tool, 120 s cap, never fails the start (agents 0.8.0). Closed by the user on
  2026-10-19; the host-side Validation items and `shellcheck` were not run here.

- [devc-web-golden-layout](archived/devc-web-golden-layout.md) — ✅ Done: `devc web` tiles with
  vendored Golden Layout 2.6.0 (drag/drop onto edges and stacks, nesting, maximise/close,
  `localStorage` persistence), `layout.js` the only importer. Closed by the user on 2026-10-19; the
  remaining manual Validation items were accepted from day-to-day use, not re-run one by one.

- [devc-web](archived/devc-web.md) — ✅ Done: `devc web` serves a loopback-only, token + Host/Origin
  checked page for the Herdr sessions in running devcontainers, over `docker exec`
  (remote-api-bridge events, per-pane `terminal session control` streams), with xterm.js tiles,
  agent badges, pane management and mouse forwarding. Closed by the user on 2026-10-19; the
  remaining manual Validation items were accepted from day-to-day use, not re-run one by one.

- [devc-web-workspace-paths](archived/devc-web-workspace-paths.md) — ✅ Done: repo rows are
  named by their path under `/workspaces` (`RepoView.name` from the mount's container path);
  the window title is `<main repo>:<branch> — <pane title> — devcd` (the repo holding the
  active pane's directory or file, its branch as last read, the pane's terminal title as its
  tab shows it; devc-desktop's window follows it); a container's **Files** row lists
  `/workspaces` and the remote user's home (`containers` field `home`) first. Validated by
  `deno task check`, `deno task test`, devc-desktop `npm run check` / `npm test`, unit tests
  and headless Chromium with a fake WebSocket; the user confirmed the Files rows in a real
  container and the title in devc-desktop.

- [devc-web-tasks-grouped](archived/devc-web-tasks-grouped.md) — ✅ Done: the Tasks section
  groups tasks under one collapsible node per project + repo route (`project` /
  `project · repo`, with a count), in the order of each route's first task, with a last
  `not routed` node; task rows sit under them without their dimmed route; a routed node offers
  **New task here…**; closed nodes are kept as `taskGroupsClosed`. Validated by
  `deno task check`, `deno task test`, `deno fmt --check`, `groupTasks` unit tests and headless
  Chromium with a fake WebSocket (14 checks, including a reload); the user confirmed it in their
  tab.

- [devc-web-pinned-hide-save-primary](archived/devc-web-pinned-hide-save-primary.md) — ✅ Done:
  the sidebar has no Pinned section while nothing is pinned (so **New note…** needs one pin
  first), and the New task dialog's footer is **Cancel**, **Save** (primary) with the two sends
  as `plan` / `implement` icons in its header. Validated by `deno task check`, `deno task test`,
  `deno fmt --check` and headless Chromium with a fake WebSocket; the user confirmed the hidden
  Pinned section in their tab (the dialog's new header and footer were not mentioned).

- [devc-web-sidebar-collapse-all](archived/devc-web-sidebar-collapse-all.md) — ✅ Done: a
  **Collapse all** hover icon (VS Code's stacked squares with a minus) on the **Tasks** and
  **Containers** headings closes every row under that heading, at every level, and saves that
  (`devc-web-sidebar-v1`, already saved per browser for every collapsible row). Validated by
  `deno task check`, `deno task test`, `deno fmt --check` and headless Chromium with a fake
  WebSocket (29 checks, including a reload); the user confirmed it in their tab.

- [devc-web-pinned-files](archived/devc-web-pinned-files.md) — ✅ Done: notes as pinned files. A
  **Pinned** section at the top of the sidebar, stored server-side in
  `~/.config/devc/pinned-files.json` (tolerant read, atomic write, watched so another devc web's
  changes are broadcast); `pinned_files` on connect and after every change. `pin_file` /
  `unpin_file` / `rename_pin` manage them; `open_pinned` reuses the pin's last editor pane while
  its session's snapshot lists it, else makes one as `open_file` does. A click closes the tiles
  showing the pane (never the pane) or opens it in the focused stack; a stopped container opens
  the file read-only with a **Start** toast. **New note…** creates `.plans/notes.md` (or
  `NOTES.md`), pins and opens it; **Pin file** / **Unpin file** on repo file rows, file tiles and
  pinned editor tiles; Ctrl+Alt+N (Cmd+Alt+N on a Mac) toggles the first pin from the capture
  phase. Validated by `deno task check`, `deno task test`, `deno fmt --check`, the checkout's
  server driven by a WebSocket client (stub `docker`, scratch `HOME`), and headless Chromium with
  a fake WebSocket (New note…, toggle reusing the same pane, the shortcut from a focused terminal
  on both platforms, reload, menus, the read-only path). **Not verified:** the plan's six checks
  in the user's tab and the devc-desktop window (unsaved Helix text surviving a toggle, the
  shortcut in real browsers and on a real Mac, both windows agreeing, a real stopped
  container); the new messages need `--live-yolo` or an updated `devc`.
- [devc-web-editor](archived/devc-web-editor.md) — ✅ Done: editing files in containers,
  first-class. A new `helix` Feature (0.1.0) installs Helix's release binary and runtime under
  `/usr/local/lib/helix` (`hx` on `PATH`, `HELIX_RUNTIME` set, no language servers, no
  `EDITOR`, not in devc's baseline); the user picks it with `export EDITOR=hx`. `create_file`
  creates a file (noclobber) or folder inside the container as the remote user, confining a
  repo path's parent; folder, repo and Files rows get **New file…** / **New folder…** (an inline
  name row, `exists` shown under it, a new file opening in the editor); `open_file` names its
  pane after the file (`pane.rename`). Step 0 measured Helix through a throwaway Herdr 0.9.5
  pane driven like devc web's server: truecolor (Herdr sets `COLORTERM`), every key tried
  arrives, click and drag work, the wheel does not scroll Helix, no OSC 52 reaches the client,
  bracketed paste lands as typed, `deno lsp` attaches via `.helix/languages.toml`;
  `Ctrl+Alt+N` is free for devc-web-pinned-files. Validated by `deno task check`, `deno task
  test`, `deno fmt --check`, the Feature's offline install harness and a real install run, and
  headless Chromium with a fake WebSocket (the inline row, errors, Escape, the messages sent,
  re-listing and opening). **Not verified:** the Feature's Docker scenario test (no Docker
  here), the browser's own key handling (`Ctrl+W`, Mac `Option`), and the three checks in the
  user's tab (Helix in a tile named after the file, New file/New folder against a real
  container and its owner, `exists`); `create_file` needs `--live-yolo` or an updated `devc`.
  **Superseded since:** the `helix` Feature was removed before it was ever published, in favour
  of a non-modal `micro` Feature (0.1.0, SHA-256 verified), and `open_file`'s fallback is now
  `$EDITOR`, else the first of `micro`, `nano` and `vi` that is installed. Once
  `ghcr.io/devc-tools/features/micro:0` was published, devc's baseline
  (`devc-core/default/devcontainer.json`) declared it, so every devc container has micro from
  its next rebuild.

- [devc-desktop](archived/devc-desktop.md) — ✅ Done: `devc web` in its own window. A thin
  `deno desktop` app (CEF) in `devc-desktop/` runs `devc web --no-open …` as a child
  (`$DEVC_DESKTOP_DEVC`, else `$DEVC_BIN` as `bash_aliases.sh` exports it for `devc2`, else
  `devc` on `PATH`, else the same from the login shell), shows a status page while it starts
  or after it fails (with Restart), and navigates the window to the `#token` URL the child
  prints, so live mode works unchanged. Closing the window or Cmd+Q (a macOS app menu) stops
  the child first. The page gained **Copy page URL**. devc itself can't be the desktop binary
  (re-executing it starts another GUI instance), and children must not inherit
  `DENO_SERVE_ADDRESS`. Validated by unit tests, an Xvfb run on Linux against `devc2` with a
  stub `docker`, and on macOS: keyboard, clipboard, `--live-yolo` swaps and reloads, closing,
  a Finder launch finding `devc2` through the login shell, and the failure page. Release
  packaging is not done.

- [devc-web-preview-tiles](archived/devc-web-preview-tiles.md) — ✅ Done: VS Code-style preview
  tiles. A click on a terminal or file no tile shows opens it in the focused stack's preview
  tile (italic tab title and Layout row), switching a terminal in place or swapping the tile
  (`tiling.replace`) when the kind changes, else a new preview tile in that stack.
  Double-clicking the tab or sidebar row, typing or pasting, dragging (`itemDropped`) or **Keep
  open** pins it; Ctrl/Cmd-click and menu items that name a place open pinned tiles.
  `preview: true` rides in the component state (`tileContent`, `previewFromState`), so it
  survives a reload. Validated by `deno task check`, `deno task test` (`previewFromState`,
  `tileContent` with the flag) and `deno fmt --check`, and in a headless page with a fake
  WebSocket: pinned A, click B (italic second tab), click C (replaces B), double-click the tab
  (upright), click D (new italic), type into D (upright), a file preview replaced by a terminal
  preview and back, the italic Layout row, and previews surviving a reload. **Not verified:**
  pinning by drag and by the Keep open item, and anything in the user's tab.

- [devc-web-terminal-agents](archived/devc-web-terminal-agents.md) — ✅ Done: the Terminals
  row's **+** opens a menu (Terminal, Claude, Copilot, Pi, OpenCode). `open_tab` gained an
  optional `agent` id: the server maps it to a command through `AGENT_COMMANDS`
  (`web/agents.ts`), refuses with `not_installed` when `command -v` fails in a login shell (no
  tab made), else creates the tab and types the command without `exec`. Terminal rows and
  terminal tiles' Layout rows lead with an icon: the agent's own mark (Lobe Icons 1.95.1, MIT,
  vendored in `static/vendor/agent-icons/`, path data inlined in `static/lib/agent_icons.js`
  because the server doesn't serve `.svg`; a test keeps them identical), a generic agent glyph,
  or a terminal glyph; file tiles get a file glyph. Validated by `deno check main.ts`,
  `deno task check`, `deno task test` (agent ids, the `open_tab` parser, `commandInstalled`'s
  argv and failure, icon kinds, marks vs files) and `deno fmt --check`, and in a headless page
  with a fake WebSocket: each agent's icon on its row and in Layout, the file glyph, the menu's
  five items under the +, and Claude sending `open_tab` with `agent: 'claude'`. **Not
  verified:** an agent actually starting in a real container, the `not_installed` toast end to
  end, and the icons in the user's tab.

- [devc-web-usage-5h](archived/devc-web-usage-5h.md) — ✅ Done: the host status strip's usage
  item shows only the 5h window (picked by its `5h` label, else the source's first window) as
  used / time to reset, `33%/3h10m` (`—` once reset), and its tooltip has one row per window
  (`5h 33%/3h10m`, `7d 18%/6d4h`, the agent's name first when there are several sources); `high`
  still looks at every window not yet reset. `usageItems` in `devc/web/static/lib/host_status.js`
  rewritten, its tests and `devc/README.md` to match. Validated by `deno task check`,
  `deno task test` and `deno fmt --check`, and in headless Chromium (agent-browser, the
  checkout's `devc/web/static` over `python3 -m http.server`, a fake WebSocket and a fake clock):
  the strip read `33%/3h10m` with a two-line title, and after moving the clock past the 5h reset
  the page's one-minute re-render showed `—` with state `reset` and the `7d` row still in the
  tooltip. **Still to be done by the user:** the plan's checks in their open tab.

- [devc-web-containers-kill-closes](archived/devc-web-containers-kill-closes.md) — ✅ Done: the
  sidebar's Projects heading reads **Containers** and the tile menu's item **Reveal in
  Containers** (`revealInContainers`), with the section's comments and `devc/README.md` to match;
  the `projects` message, Add project…, Not running and the saved sidebar keys are unchanged.
  Kill pane… now awaits `pane.close` through `call` and, on success, closes every pane tile
  showing that pane; on failure it toasts `Close terminal failed: <message>` (today's text) and
  leaves the tiles. The server's `close` handler was confirmed a no-op for a pane it has no
  stream for. Validated by `deno task check`, `deno task test` (387 passed), `deno fmt --check`,
  and headless Chromium with a fake WebSocket: the Containers heading with Add project… on hover
  and right-click; Reveal in Containers flashing the pane row; Kill from the pane row menu and
  the tile menu (`ok: true`) closing both tiles showing the pane and keeping the other; the
  hover trash button with `ok: false` toasting and keeping the tiles; a cancelled `confirm`
  sending nothing. **Still to be done by the user:** the plan's checks in their open tab.

- [devc-web-terminals-group](archived/devc-web-terminals-group.md) — ✅ Done: every running
  container lists a **Terminals** group first (open by default, the agents' most urgent status
  while collapsed, kept as `terminalsClosed`; "No terminals" when empty) and a **Repos** group
  second, now on every container whatever its repo count. Herdr spaces get no rows: terminals
  are listed in Herdr's order, the space named in the tooltip when there are several.
  User-visible "pane" / "Herdr tab" / "shell" wording became "terminal" (Open / New terminal
  here, New terminal, Close terminal…, Rename terminal, Terminal closed, the split and stack
  items, the empty-tile hints), all from `LABELS` in `app.js`; code and protocol keep `pane`.
  Validated by `deno task check`, `deno task test` and `deno fmt --check`, and in a headless
  page with a fake WebSocket: row order and depths, a two-space container's tooltips, "No
  terminals", a one-repo Repos row, no Terminals row on a `no-session` container, the
  collapsed rollup badge, `terminalsClosed` written to `localStorage`, and the new menu
  wording. **Not verified:** the collapsed state surviving a real reload (the harness reseeds
  storage on load), and anything on screen in the user's tab.

- [devc-web-open-tab-here](archived/devc-web-open-tab-here.md) — ✅ Done: "Open Herdr tab here"
  / "New Herdr tab here" replace "New shell here" on repo and folder rows. A new `open_tab`
  message starts the container's Herdr session when it has none (never the container), then
  with `reuse` answers with a shell pane (no `agent`) whose `cwd` is that folder
  (`paneAtFolder`, lowest-numbered tab wins), else creates a tab there; the page focuses a tile
  already showing a reused pane, else places it in the focused stack. `startSession` waits about
  15 s and throws `no_session` with the tail of `herdr-server.log` instead of reporting success.
  Confirmed first in a throwaway Herdr session that `cwd` is the shell's directory and
  `foreground_cwd` the foreground process's (`(cd /etc && sleep 30)` from `/var`: `cwd` `/var`,
  `foreground_cwd` `/etc`), and that `tab.create` honours `cwd`. Validated by `deno check
  main.ts`, `deno task check`, `deno task test` (`paneAtFolder`, the `startSession` throw with
  `runText` stubbed, `open_tab` parsing) and `deno fmt --check`. Not exercised end to end against
  a real container from this one. **Still to be done by the user:** the plan's six checks in
  their open tab under `--live-yolo`.

- [devc-web-repos-group](archived/devc-web-repos-group.md) — ✅ Done: under an expanded
  container with several repos, a collapsible **Repos** row (collapsed by default, the
  `gitRollup` mark while collapsed, open state in `sidebarState.reposOpen`); a repo's worktrees
  then its files hide behind its chevron. Running containers without a usable Herdr stay in the
  main list, expandable, with Start Herdr / Retry; "Not running" holds only projects without a
  running container. `gitRollup` gives `•` when no repo has an upstream. Validated by
  `deno task check`, `deno task test` (`gitRollup`) and `deno fmt --check`, and in headless
  Chromium against the checkout's page with a fake WebSocket shaped like the user's sidebar dump
  (Repos at depth 1, repos at 2, a worktree at 3 before its parent's files, no Repos row for a
  single repo, the `no-session` container under Projects with Start Herdr / Retry, Retry not
  toggling the row, click and Enter toggling Repos, `reposOpen` saved). **Still to be done by
  the user:** the plan's five checks in their open tab.

- [devc-web-file-viewer](archived/devc-web-file-viewer.md) — ✅ Done: a `file` tile (second
  Golden Layout component type, state a `FileRef`) showing a file read-only in vendored
  CodeMirror 6 (one 1.3 MB bundle, `scripts/vendor-codemirror.sh`); `read_file` reads the host
  side (confined to a repo root, 2 MiB cap, NUL-sniffed binary refused). Clicking a file opens
  or focuses its tile; "Open in editor" moved to the row and tile menus. Validated by
  `deno task check`, `deno task test` (`readProjectFile`, `read_file` parsing, `fileRefFromState`
  / `tileContent`, `languageFor`) and `deno fmt --check`, and in headless Chromium against the
  checkout's page with a fake WebSocket (highlighted `.ts` / `Dockerfile` / `.md`, no duplicate
  tile, Ctrl-F, typing ignored, the `too_large` overlay, tab-menu Reload, a drag to the right
  edge, tiles restored on reload, no `open` / `resize` sent). The server's `read_file` handler
  is not tested end to end. **Still to be done by the user:** the plan's checks in their open
  tab (needs `--live-yolo` or an updated `devc` for `read_file`).

- [devc-web-repo-tree](archived/devc-web-repo-tree.md) — ✅ Done: a muted `✓` (in sync) / `•`
  (no upstream) mark and a `✓` rollup; the Files node replaced by per-repo file trees on each
  repo row (a stopped project lists its folder's files under its own row); `list_dir` /
  `open_file` take a `root` checked against the project's repo folders. Validated by
  `deno task check`, `deno task test` (marks and rollup, `root` parsing, `isProjectRepo`, a
  sibling-repo listing with escapes refused) and `deno fmt --check`, and in headless Chromium
  against the live page with a fake WebSocket (repo rows and marks, sibling-repo `list_dir` /
  `open_file` carrying `root`, the stopped project's files, `rootsOpen` saved, collapsed
  rollup). The server's `unknown repo` refusal is tested only through `isProjectRepo`, not
  end to end. **Still to be done by the user:** the plan's checks in their open tab (needs
  `--live-yolo` or an updated `devc`).

- [devc-web-usage](archived/devc-web-usage.md) — ✅ Done, validated by `deno check main.ts`,
  `deno task check`, `deno task test` (new `web_usage_test.ts`: file paths, the file contract
  and malformed files, newest-observation merge, the debounced watch with atomic replaces and a
  dir that appears later and is never created, and `scripts/devc-usage-tap` itself: output
  parsed back, silent, exit 0, never overwriting a good file; `web_host_status_test.ts` gains
  the usage items, ages and reset state) and `deno fmt --check`, and in this container against
  a throwaway `devc web` (stub `docker`, temp `HOME`): a WebSocket client saw `usage` on
  connect and ~200 ms after each tap write, the newer of the two Claude homes winning, and
  headless Chromium showed `5h 55%` in the strip, a window flip to `5h —` on the minute timer
  once its reset passed, and a `<b>` label rendered as text. **Still to be done by the user:**
  the plan's "Verify first" capture of a real status-line input (`rate_limits` shape,
  `resets_at` unit; the tap accepts epoch s, ms or ISO), copying the tap next to
  `statusline.sh` and wiring it in (devc/README.md), and on the macOS host: two containers, use
  one, the strip updates; idle past `resets_at`, it shows reset (needs `--live-yolo` or an
  updated `devc`, since the server changed). Watches `~/.config/devc/.claude/devc-usage.json`
  (every devc container's Claude home) and `${CLAUDE_CONFIG_DIR:-~/.claude}/devc-usage.json`.

- [devc-web-bridge-status](archived/devc-web-bridge-status.md) — ✅ Done, validated by
  `deno check main.ts`, `deno task check`, `deno task test` (new `web_bridge_status_test.ts`:
  paths and overrides, pidfile liveness, markers, the debounced watch, dirs that appear later
  and are never created; new `web_host_status_test.ts`: strip items) and `deno fmt --check`,
  and in this container against a throwaway `devc web` (stub `docker`, temp
  `DEVC_BRIDGE_BASE`): a WebSocket client saw `bridge_status` on connect and within ~200 ms of
  each marker and pidfile change, and headless Chromium showed the strip update live with a
  marker named `<b>odd` rendered as text. **Still to be done by the user on the macOS host:**
  the strip flips to "awake" within a second of a real keepawake ping and back after
  `DEVC_BRIDGE_KEEPAWAKE_IDLE_MS` (needs `--live-yolo` or an updated `devc`, since the server
  changed). `web/bridge_status.ts` reads devc-bridge's state dir and pidfile (no devc-bridge
  change); the sidebar's foot gains a one-line host status strip (`bridge ●` / `bridge ○ off`,
  `☕ awake`, other markers verbatim) that devc-web-usage extends.

- [devc-web-live](archived/devc-web-live.md) — ✅ Done, validated by `deno task check`,
  `deno task test` (new `web_live_test.ts`: token file, generations, snapshot, `/safe/`
  routing) and `deno fmt --check`, and by the plan's manual steps in a Linux devcontainer with a
  stub `docker` and headless Chromium. **The manual run on the macOS host with real containers
  and open panes is still to be done by the user.** `devc web --source DIR` (or
  `DEVC_WEB_SOURCE`) supervises a `deno run` child serving a checkout: page edits reload the tab
  (CSS swaps in place), server `.ts` edits restart the child after a `deno check` gate, and a
  crash falls back to the built-in server in-process. The token persists in
  `~/.config/devc/web-token` (`--new-token`); `boot.js` shows an error overlay with **Load last
  good** (`/safe/`, the last-rendered snapshot). Protocol gains `hello`, `static_changed`,
  `client_ready`.

- [bridge-worktree-extra-repos](archived/bridge-worktree-extra-repos.md) — ✅ Done, validated by
  the devc-core tests (`extensions.worktreeConfig` detection; `resolvePin` refusing it), the devc
  tests (a second worktree of the workspace's own repo pinned beside the workspace worktree; a
  worktree of another protected repo mount; each worktree refusal with its exact message; same-repo
  pins refused on the same branch or through different URLs; `worktreeConfig` refused on the
  workspace at grant and revoked at refresh; refresh on a worktree line), `gh_push_test.sh` five
  consecutive clean runs (two worktrees through one mirror, concurrent pushes, stale and held
  locks), `gh_pr_review_test.sh` three clean runs, a 2000-iteration trap-race loop on bash 5, the
  bridge-host tests and `deno fmt --check`. **The manual check in the deephaven-core worktree
  setup is still to be done by the user on the host.** `--bridge-repo` now accepts a linked
  worktree inside a bind mount whose relative `gitdir:` leads, on the host and in the container,
  to a git-protected primary; same-GitHub-repo pins are allowed on different branches; any pin
  whose frozen config enables `extensions.worktreeConfig` is refused; `gh-push` locks its
  per-remote mirror (stale after four timeouts plus a minute); and all six built-ins guard their
  EXIT trap so `run_t`'s watcher can no longer delete `$tmp`.

- [bridge-multi-repo-pins](archived/bridge-multi-repo-pins.md) — ✅ Done, validated by the devc-core,
  devc and bridge-host tests and checks (v2 round-trips and every malformed case; `--bridge-repo`
  parsing, tilde and refusal cases, the two-line grant, all-or-nothing refusals, the
  `both push to` refusal, per-line refresh, status), the client check, `gh_push_test.sh` (two-repo
  policy, `--repo` selection and refusals, per-remote mirrors, v1 refused, `gh-doctor` `target`
  lines), `gh_pr_review_test.sh` (byte-identical prelude, `--repo` on all four, `--repo` as a
  reply body) and `deno fmt --check`. **The manual devc-dev check is still to be done by the user
  on the host** (`devc up ~/code/tools/devc-dev --bridge-allow gh --bridge-repo
  ~/code/tools/devc-tools`, then `gh-doctor` and `gh-push --repo /workspaces/tools/devc-tools`
  inside). `devc up`/`devc build --bridge-allow … --bridge-repo PATH` (repeatable, at most 15,
  explicit host paths only) also pins extra git-protected repo mounts; the policy is 1–16
  five-field lines with a container `target` and shared grants (v1 files fail closed); the bridge
  commands take a leading `--repo <target>`, required once more than one repo is pinned; mirrors
  live at `git/<key>/<owner>/<name>.git`; grant and refresh are all-or-nothing across the pinned
  repos.

- [bridge-pin-hardening](archived/bridge-pin-hardening.md) — ✅ Done, validated by the devc host
  tests and check (the branch-switch case now revokes; new origin-changed and unchanged-pin
  cases), `gh_push_test.sh` (new `default branch is refused` cases, including `main` on a
  `master`-default remote still pushing, and the `gh-doctor` `default` finding),
  `gh_pr_review_test.sh` as a regression, the `pin refreshed` grep, and `deno fmt --check`.
  The devc-bridge pin changes only on an explicit `devc up`/`devc build --bridge-allow`:
  `gh-push` refuses (exit 3) when the pinned branch is the remote's default branch, read on every
  push, and `gh-doctor` reports it. Refresh on `attach`/`exec`/… re-checks the pin and revokes
  the policy instead of rewriting it when the repo, origin or branch has changed, since `HEAD`
  is agent-writable; an unchanged pin is not written or logged.

- [devc-repo-overlay](archived/devc-repo-overlay.md) — ✅ Done, validated by devc-core / devc
  host tests and checks (new `repo_test.ts`, including a real `git worktree add` case), core's
  `tsc` and portability checks, and `deno fmt --check` (devc-core's pre-existing
  `cliWorktreeMounts … pinned devcontainer CLI` failure is unrelated). `devc config --repo`'s
  error exits were checked from source with a scratch `HOME`; the three host rows (interactive
  wizard in a scratch repo, `devc status` line, two containers for two worktrees) need Docker
  and a TTY and were not run. A third overlay level between user and project,
  `~/.config/devc/repos/<name>-<hash>/devc.jsonc`, keyed on the repo's canonical common git dir
  (read from `.git` / `commondir`, no git subprocess), so one config applies to the primary
  checkout and every linked worktree with nothing written into any of them. No registry — the
  path is derived. `devc config` now rejects unknown flags.

- [feature-xvfb](archived/feature-xvfb.md) — ✅ Done, in `PUBLISH_ALLOWLIST.txt` at `0.1.0`.
  New `features/xvfb/`: Xvfb plus the libraries GUI programs need to render into it, as option
  groups (X11 libs, Mesa software OpenGL and a base font by default; Vulkan/lavapipe and
  imagemagick/xdotool opt-in; free-form `extraPackages` with a `t64` name fallback), and
  `xvfb-ensure`, which starts or reuses a persistent display and prints one `export DISPLAY`
  line. Opt-in start at container start; deliberately no `DISPLAY` in `containerEnv`.
  Validated by both offline harnesses, the collection guards and `deno fmt --check`, and in a
  real container built from it (Ubuntu 24.04): the default, start-on-start and Godot-render
  scenario scripts pass as written, Godot renders through llvmpipe and (with `vulkan`) lavapipe,
  Aseprite's GUI paints, and `devc-vscode`'s `vscode-test` suite passes with the README's
  Electron list. **`run-features-test.sh` itself was never run** (no Docker there), so the
  `debian` scenario has not run on a real bookworm base — the fallback it exists for was
  exercised on noble instead. Also bumps `godot` to `0.1.1` for its new "Rendering frames"
  README section, which carries a fix for a volume name its README, create-time warning and
  tests still spelled the old way.

- [bridge-copilot-review-gaps](archived/bridge-copilot-review-gaps.md) — ✅ Done, validated by
  `gh_pr_review_test.sh` (203/203 under both jq and gojq), devc-core / devc / devc-bridge host
  tests and checks, and `deno fmt --check`; the four live rows (B21, B22, the push poll and the
  skill re-run on PR #3) are not run yet. Fixes from a live
  `copilot-pr-reviewing` run that called a PR clean when Copilot's findings were only in
  its review body. `gh-pr-comments` gains `copilotReview.body`, and all of `copilotReview`
  comes from the issue timeline, so `pending` and `commit` can no longer disagree. Host
  grant refusals exit 2 for a malformed or unreadable policy, name the problem, and never
  suggest a lossy one-capability `--bridge-allow`. The guide documents the reply/resolve
  output lines. The skill triages body findings, checks for an open PR in preflight, and
  expects `pending:` on review-on-push repos. **Runs after bridge-gh-capabilities.**

- [bridge-gh-capabilities](archived/bridge-gh-capabilities.md) — ✅ Done, validated by
  `gh_push_test.sh` (149/149), `gh_pr_review_test.sh` (159/159), devc-core / devc / devc-bridge
  host tests and checks, a compiled client's `help` / `help guide`, and `deno fmt --check`
  (devc-core's pre-existing `cliWorktreeMounts … pinned devcontainer CLI` failure is unrelated).
  The live host check needs the new build on the macOS host and was not run. Every capability
  and built-in is now `gh-*`; `--bridge-allow gh` / `'gh-*'` expand in devc to the explicit
  list; push and doctor are GitHub-only (no SSH transport, `GIT_ALLOW_PROTOCOL=file:https`),
  refused at grant/refresh time via devc-core's `isGitHubRemote`, whose shape table the push
  harness also asserts against every script's `parse_remote` (which now also refuses a
  one-segment path such as `https://github.com/o`). The agent guide is `docs/bridge-github.md`.

- [bridge-pr-request-review](archived/bridge-pr-request-review.md) — ✅ Done,
  validated by `pr_review_test.sh`, `git_push_test.sh`, devc-core / devc / devc-bridge host
  tests and `deno fmt --check` (devc-core's pre-existing `cliWorktreeMounts … pinned
  devcontainer CLI` failure is unrelated). The live org-repo check (`devc-bridge/docs/testing.md`
  B19) needs the host on the new build and was not run. `devc-bridge pr-request-review`
  asks Copilot to review the PR's current head (REST `requested_reviewers`), idempotent
  (`pending:` / `up to date:` spend nothing), behind a new `pr-request-review` capability
  that requires `pr-review`. Unblocks an unattended review loop on repos without
  review-on-push. GitHub behaviour verified on the personal repo (the POST response
  never lists Copilot; a request while pending is a no-op; pending shows only in the
  issue timeline); also fixes `pr-comments`' `copilotReview.pending`, which was always
  `false` before.

- [devc-bridge-client-auto-mount](archived/devc-bridge-client-auto-mount.md) — ✅ Done,
  validated by devc-core / devc / devc-bridge host tests and `deno fmt --check`
  (devc-core's pre-existing `cliWorktreeMounts … pinned devcontainer CLI` failure is
  unrelated and reproduces on the untouched tree). The macOS/Docker checks are in
  `docs/maintainers/manual-verification.md` §18 and need the host. devc bind-mounts the host's
  installed container client (`~/.config/devc-bridge/client/`) read-only over the
  Feature's client dir in every bridge-enabled container, when it is a host-arch Linux
  ELF and the project is not Compose. Opt out with `"bridgeClientMount": false`.
  `devc status` and `devc-bridge status` report which client is in play.

- [core-version-bump-script](archived/core-version-bump-script.md) — ✅ Done, validated
  in a throwaway worktree (usage/format/same/already-published refusals; a 0.4.0 → 0.4.1
  bump touching exactly `devc-core/package.json`, `package-lock.json` and one `links` line
  in each of `devc/deno.lock` and `devc-bridge/host/deno.lock`, with `deno check --frozen`
  green after and red on a stale lock). The full `preflight-core-publish.sh` run, including
  its new lock guards, needs the host. `scripts/bump-core-version.sh` moves core's version
  everywhere it lives; `bump-version.sh` and preflight now point at it instead of a bare
  `npm version`.

- [devc-bridge-push-via-gh](archived/devc-bridge-push-via-gh.md) — ✅ Done,
  offline-tested (`git_push_test.sh` 115/115, `pr_review_test.sh` 118/118) and
  verified live: from a container with an empty ssh agent, `git-doctor` reported
  `via gh credentials` and `git-push` published to
  `git@github.com:bmingles/private-repo-spike.git` through `gh`. A GitHub remote is
  now always pushed over HTTPS with `gh auth git-credential` as git's only helper
  and no user/system git config, so `gh auth login` is the one host setup for push
  and PR review; other remotes are unchanged. `git-doctor` probes the same way and
  no longer has an ssh-agent section.

- [devc-bridge-agent-help](archived/devc-bridge-agent-help.md) — ✅ Done, offline-tested
  (`git_push_test.sh` 93/93, `pr_review_test.sh` 118/118) and the client validated
  from inside a bridge-enabled container. Three fixes from an agent's first cold run
  of the bridge PR loop: the client answers `help` / `--help` / `-h` / no-args
  locally and serves the embedded agent guide (`help guide`, `docs/bridge-git-push.md`
  compiled in with `--include`); `git-doctor` no longer fails on an empty ssh agent
  and instead probes the pinned remote with a read-only, BatchMode, time-bounded
  `git ls-remote`; the client no longer crashes with `BrokenPipe` when its output
  reader exits early.

- [feature-godot](archived/feature-godot.md) — ✅ Done, code complete and offline-tested;
  every Docker-needed item in the plan's own Validation list is unrun (no Docker in this
  environment), same standing as other entries below.

  New `features/godot/` installs the Godot engine at build time — by default the latest
  stable release, resolved at build time from `godotengine/godot`'s own releases via the
  `releases/latest` redirect rather than the GitHub API (which would share the much lower
  unauthenticated rate limit across every image build on a shared CI runner) — and declares
  a `${devcontainerId}`-keyed `.godot` volume for the project's Godot 4 cache directory, the
  Godot 4 equivalent of `node_modules`. Follows `node-nvmrc`'s volume shape (including its
  `projectDir`-can't-move-the-mount caveat and warn-with-mount-line recipe) and
  `devc-bridge`'s download-and-verify shape, with `sha512sum` in place of `sha256sum` since
  Godot's own release checksums are SHA-512. Four options (`version`, `installDependencies`,
  `projectDir`, `fixGodotDirOwnership`); no `installsAfter` (nothing else to order behind)
  and no `DEVC_TOOLS_RELEASE`-style pin (this Feature tracks an upstream project's own
  releases, not a devc-tools release). `installDependencies` installs only `fontconfig` —
  confirmed by this plan's own measurement to be the one shared library that matters for
  headless import/export on `mcr.microsoft.com/devcontainers/base:ubuntu`, Godot's Linux
  binary otherwise being statically linked. No devc baseline change: this is an opt-in
  Feature, not bundled.

  Verified here, offline: `features/godot/test/install_options_test.sh` (new — the real
  `install.sh` run against local `file://` release fixtures, with `apt-get` and `uname`
  stubbed on PATH and `curl`/`unzip`/`sha512sum` left real: version validation's reject
  cases, a bare version and its `-stable` tag resolving to the same asset, both
  architectures reachable from one host, `"latest"` resolving via a non-redirecting
  `file://` URL standing in for the GitHub redirect — `%{url_effective}` on a URL that
  doesn't redirect is just the URL itself, so no HTTP server was needed — a checksum
  mismatch and a missing asset/checksum-entry each aborting with nothing installed, and
  every option's bake into `post-create.sh` including the values a sed-based bake would
  corrupt), `features/godot/test/post_create_test.sh` (new — the real `post-create.sh`
  baked by hand the way `install.sh`'s own `bake()` would and run against a temp
  workspace with `sudo` stubbed: the `.godot` chown firing/not firing across
  `fixGodotDirOwnership` and existence combinations, the `projectDir` warn-with-mount-line
  path, and a `sudo`-free PATH built from named real binaries rather than a directory
  exclusion, since the real `sudo` shares a directory with coreutils the hook also needs),
  `bash tests/features_test.sh --feature godot` and the whole-collection run (9 Features in
  scope — the collection walk picked up the new directory with no edit), `deno fmt --check`.

  **Not verified here (no Docker):** every `devcontainer features test` scenario — the
  default bare `{}` case (assertions: `godot --version` and `godot --headless --version`
  succeed identically with no display server anywhere in the image, `fontconfig` installed,
  the `.godot` volume mounted and chowned) and `test/scenarios.json`'s `pinned_version`
  (`version: "4.7.2"`, asserting the _installed_ binary reports exactly that version
  independent of whatever `"latest"` resolves to that day) and `project_dir` (the volume
  staying at the workspace root rather than following `projectDir`, mirroring
  node-nvmrc's `project_subdir` scenario — the create-time warning's exact text is asserted
  offline instead, in `post_create_test.sh`, since it lands in the build log and is gone by
  the time a scenario's own assertions run inside the finished container). The offline
  harness's own unzip-self-heal case is a static source check rather than a dynamic one, for
  the same reason: this devcontainer's own PATH already has a real `unzip` on it, sharing a
  directory with every other tool `install.sh` needs, so there is no way to hide it from
  `command -v` without also hiding those.

  **`features/PUBLISH_ALLOWLIST.txt` is deliberately not touched** — the plan's own
  checklist adds it "once the Feature is ready to publish," and it is not: every
  Docker-dependent scenario above is unrun. Same reasoning `features/README.md` and
  `features/CONTRIBUTING.md` already give for holding back other Features before their own
  container scenarios were green.

- [devc-merged-config](archived/devc-merged-config.md) — ✅ Done, code
  complete and offline-tested; the nine Docker-needed items in
  [docs/maintainers/manual-verification.md §11](../docs/maintainers/manual-verification.md) are unrun
  (no Docker in this environment), same standing as other entries below.

  The `devc.json` overlay is no longer translated into `devcontainer up` flags.
  devc merges four layers — `devc → base config → user devc.json → project
  devc.json` — into one effective `devcontainer.json`, writes it to
  `~/.cache/devc/projects/<key>/`, and hands that to the CLI: as
  `--override-config` in project mode (which keeps relative paths and both
  container-identity labels anchored to the project's own config, so nothing
  churns) and as `--config` in zero-config mode. Nothing is written into the
  project; the standalone invariant is untouched.

  New `devc-core/merge.ts` (objects recurse, arrays append, `mounts` dedupe by
  target, `null` deletes, `$replace` opts out) and `devc-core/merged_config.ts`
  (`ensureMergedConfig`, atomic `0600` write, per-project stable path). An
  overlay may now set **any** `devcontainer.json` key, `readonly` mounts
  included, and can replace or delete what the base config declares.

  It deletes more than it adds: `overlayArgs`, `MOUNT_SPEC_RE`,
  `isEmptyOverlay`, `computeContainerWorkspaceFolder` (a hand-port of the CLI's
  worktree-path algorithm — the CLI resolves `${containerWorkspaceFolder}`
  itself inside a config file), `resolveOverlayRemoteEnv`,
  `loadDeclaredFeatureIds`, `injectBridgeMount` and its fence, and the
  per-project `bridge` flag on the config cache key. The devc-bridge token mount
  became a merge layer, which makes it work in **project mode** for the first
  time — those users used to copy the line into their own `devcontainer.json`.

  **No backward compatibility, by decision**: no migration for the one-time
  zero-config container recreate, no `additionalFeatures` alias (the key is
  `features`), no fallback when a base config cannot be parsed — that is a hard
  error naming the file. `devc up --print-config` is new, and is how you read
  the effective config now that it lives in a cache rather than in the project.

- [herdr-agent-sidecar](archived/herdr-agent-sidecar.md) — ✅ Done, code
  complete and offline-tested; the six Docker+Herdr-needed items in the
  plan's own Validation list are unrun (no Docker, no Herdr pane in this
  environment), same standing as other entries below.

  A `devc attach`/`devc claude` running in a [Herdr](https://herdr.dev) pane
  now shows the agent actually running _inside_ the container, with Herdr's
  own idle/working/blocked status, and shows none when the container shell
  is at a bare prompt — gated entirely on environment (`HERDR_ENV=1`,
  `HERDR_AGENT` unset, `DEVC_HERDR_AGENT` not `off`), no new CLI flag. New
  `devc/herdr.ts` holds the gate (`herdrMode`), the command-line → Herdr-kind
  mapping (`herdrAgentKindFor`, 18 kinds), `sidecarArgv` (mirrors
  `devcontainerArgv`'s self-exec shape), the watcher script builder, and the
  spawn/rotate/kill lifecycle (`startHerdrSidecar`). `main.ts` dispatches the
  hidden `__herdr-sidecar` subcommand beside `__devcontainer`; `attach.ts`
  emits the `DEVC_HERDR_WATCH` marker env var, starts the watcher + sidecar
  seeded from `options.command`, and tears both down in its existing
  `finally` alongside `resetColors()`.

  **One deliberate deviation from the plan's literal watcher script**: the
  plan's pseudocode reads the marker id via `id=$1` on a `sh -c '<script>'
  <id>` invocation, but a single trailing operand to `sh -c` becomes `$0`,
  not `$1` (verified empirically here — `sh -c 'echo $0 $1' foo` prints
  `foo` with `$1` empty). `herdrWatcherScript` bakes the id directly into
  the `grep` pattern at build time instead (it's a `crypto.randomUUID()`,
  always shell-safe to splice in unquoted), sidestepping the off-by-one
  entirely while keeping every other parsing detail — `tpgid` via
  `cut -d')' -f2-`, reading `/proc/<tpgid>/cmdline` never `ps -g`, the two
  `exit 0` self-termination arms — verbatim from the plan.

  New `devc/tests/herdr_test.ts` (22 cases): the gate's three modes, every
  `herdrAgentKindFor` case the plan's Validation section names (interpreter
  re-take, `gh copilot`, a kind whose manifest id differs from its command
  name, shell/empty/unlisted → `null`), `sidecarArgv`'s both branches with a
  test that fails if `--allow-env` is dropped, the watcher script containing
  the marker and both `exit 0` arms, the rotator's kill-before-spawn
  ordering (below), and the sidecar body actually exiting 0 on stdin EOF
  (spawns the real `__herdr-sidecar` subcommand with closed stdin — provable
  without Docker).

  **Same-day follow-up, user-reported**: "notable lag" in a real Herdr pane
  when an agent showed up or switched. Root cause was a deviation from the
  plan's own "Rotation and teardown" section — kill the current child and
  _await its status_ before spawning the new one, sequential — that the
  first pass got backwards: it spawned the new sidecar immediately and
  killed the old one asynchronously in the background, so for a brief
  window two sidecars asserted different `HERDR_AGENT` values in the same
  process group, exactly the "undefined, resolves unpredictably" double-
  assertion case the plan's own measurement #3 warns about. Fixed with
  `createSidecarRotator`, which chains every kind change onto one pending
  promise so a kill is always fully awaited before the next spawn. 5 of the
  22 test cases above are regression tests for this ordering (fake
  spawn/kill functions, an artificially slow kill, and the `stop()`-races-a-
  fresh-transition edge case). See the plan doc's own follow-up note for the
  full account.

  Verified here, offline: `cd devc && deno task check && deno task test`
  (113 passed, up from 91 — **red → green**); `deno fmt --check` (169 files,
  clean).

  **Not verified here (no Docker, no Herdr):** all six Docker+Herdr-needed
  items in the plan's own Validation list — the main case (agent appears/
  disappears with a live Claude session), rotation between two agents, the
  `HERDR_AGENT=claude` deference regression guard, the `DEVC_HERDR_AGENT=off`/
  `=<kind>` switches, no leaked `__herdr-sidecar`/watcher process after
  ctrl+c or `SIGKILL`, and the pane staying clean under a full-screen agent.
  All added to `docs/maintainers/manual-verification.md` §10 for the next Docker+Herdr
  session.

  `devc/README.md` gained a "Herdr integration" subsection under
  `## How it works`, documenting the three env vars and that state still
  comes from Herdr's own manifests.

- [devc-swap-baseline-features](archived/devc-swap-baseline-features.md) —
  ✅ Done, code complete and offline-tested; six Docker-needed items in the
  plan's own Validation list are unrun (no Docker in this environment), same
  standing as the other entries below.

  Three of `devc-core/default/scripts/`'s four remaining baseline steps are
  gone as devc's own scripts. `agents-setup.sh` and `git-setup.sh` are
  retired onto the already-published `agents`/`git-container-config`
  Features, declared statically in the bundled `devcontainer.json`
  (`agents:0` with `installCopilotCli: true`; `git-container-config:0` bare
  `{}`) — the same treatment `bash-config`/`node-nvmrc` already get.
  `bashrc-additions.sh` does **not** retire the same way: its content (the
  custom `PS1`, terminal-title trap, `DEVC_ATTACH` first-prompt clear) moved
  _into_ `devc-config`'s `post-create.sh` as a second fence
  (`devc:bashrc-additions`, project-hook fence first), since `devc-config` is
  the one Feature devc dynamically injects into every container it starts —
  this is what makes devc's prompt/title behavior reach a project-mode repo
  for the first time. `devc-config` bumped to `0.2.0` (`installsAfter`
  gained, plus the new fence), with `overlay.ts`'s `DEVC_CONFIG_FEATURE`
  moved in step. With all three scripts gone, `devc-core/default/scripts/`,
  `post-create.sh` and the bundled config's `onCreateCommand` are removed
  outright, along with the Dockerfile's Claude/Copilot CLI install steps
  (the `agents` Feature's `install.sh` does that now) — the Dockerfile
  itself survives, holding only the base image and the `ripgrep` install,
  per the plan's own explicit instruction not to remove it here.

  This reopens the ordering question `devc-inject-project-hook` deferred:
  with all three baseline steps now Features running in the same phase as
  the injected `devc-config`, the phase-level `onCreateCommand`-before-
  `postCreateCommand` trick no longer has anything to apply to.
  `devc-config`'s manifest instead gains
  `"installsAfter": ["…/agents", "…/git-container-config"]`, restoring the
  same guarantee via Feature-to-Feature ordering. The `claude-json-*` volume
  is dropped outright (not retargeted) — `agents` `0.2.0`'s fold of
  `~/.claude.json` into `~/.claude` left nothing for it to back — at the
  cost of one re-login per workspace, accepted deliberately; the orphaned
  volumes are left for `docker volume prune`. The `claude-seed` and identity
  binds retarget onto the two Features' fixed mount points.

  **"Move the content" was not "paste the file."** The `devc:bashrc-additions`
  fence differs from `bashrc-additions.sh`'s body in the four ways the plan's
  Contracts demanded: no `#!/bin/bash` shebang, the `grep -qF … && exit 0`
  short-circuit converted to an `if … ; then … fi` guard (an `exit 0` inside
  a fence that is no longer a script's own would have silently ended
  `devc-config`'s whole `post-create.sh`), `BASHRC="$HOME/.bashrc"` kept as a
  bare start-of-line assignment (the harness re-points it exactly like
  `seed_link_test.sh` re-points `SEED=`/`CLAUDE_DIR=`), and no second
  `set -e` in the new fence — `set -e` now sits once at the top of the file
  plus once more inside the pre-existing `devc:devc-config` fence (kept
  there so the fence-extraction test, which runs the block as its own
  process with nothing else providing it, keeps working unmodified — proven
  by running `devc_config_test.sh` unchanged against the edited file, still
  8/8).

  New offline harness `devc/tests/bashrc_additions_test.sh` (5 cases):
  fresh-`$HOME` append, existing-content preservation, second-run
  idempotence, the `DEVC_ATTACH` guard surviving the move, and — the one
  case fence extraction alone cannot cover — running the **whole installed**
  `post-create.sh` (via a real `install.sh` run into a temp `SHARE_DIR`,
  same shape `git_config_test.sh` uses) against a temp `$HOME` with a
  project hook that asserts the bashrc marker is _not yet_ present when it
  runs, proving the project-hook-first, bashrc-additions-last order in one
  process rather than two independently-passing fragments. **Deliberately
  broken to confirm it has teeth**: swapping the two fences' order in
  `post-create.sh` fails exactly that case (`exit 0`/`project hook ran`),
  restored to green.

  Verified here, offline: `cd devc-core && deno task check && deno task test`
  (245 passed, 19 steps — **red → green**, the pre-existing 3 `node-setup.sh`
  failures the plan's own Validation section named as not-this-plan's-fault
  are fixed for free by the same file-list edits this plan needed anyway);
  `cd devc && deno task check && deno task test` (91 passed, unaffected);
  `bash devc/tests/seed_link_test.sh features/agents/post-create.sh` (6
  cases, now the only copy — devc's own `agents-setup.sh` is deleted);
  `bash devc/tests/devc_config_test.sh features/devc-config/post-create.sh`
  (8 cases, unmoved fence, still green); `bash
  devc/tests/bashrc_additions_test.sh features/devc-config/post-create.sh`
  (new, 5 cases, all green, deliberate-break proof above);
  `bash tests/workflow_guards_test.sh` (the existing `devc_config_pin_agrees`
  guard confirms `overlay.ts` and the manifest agree at `0.2.0`, ALL PASS);
  `bash tests/features_test.sh` (6 Features in scope, ALL PASS); `deno fmt
  --check` (166 files, clean).

  **Not verified here (no Docker):** all six Docker-needed items in the
  plan's own Validation list — whether `agents` derives `~/.claude` as
  `/home/vscode/.claude` for this base image/remote user, the zero-config
  end-to-end round trip, the `installsAfter` ordering claim against a real
  daemon, `devc init` output still provisioning standalone with no `devc` on
  `PATH`, the bashrc-additions reach extension actually showing up in a
  project-mode container's interactive shell, and rebuild churn being
  one-time rather than recurring. All added to `docs/maintainers/manual-verification.md`
  §9 for the next Docker-host session, alongside a correction to that doc's
  own pre-existing baseline block (it pointed `seed_link_test.sh` and
  `shell_dirs_test.sh` at paths under `devc/default/scripts/` that never
  existed in this repo's current layout — not this plan's regression, fixed
  for the two commands this plan's own changes made current; `shell_dirs_test.sh`
  has no working copy left to run against at all, since the `shell-dirs`
  Feature it tested was superseded by `bash-config` in an earlier plan, so
  that line is dropped with a note rather than pointed at a fiction).

  Docs updated alongside the code: `devc/README.md` (Claude config / Git
  setup prose repointed at the two Features, the `~/.claude.json` fold and
  its one-re-login cost documented, the fence-harness list updated),
  `features/agents/README.md` and `features/git-container-config/README.md`
  (their "Relationship to devc" sections rewritten from "not yet swapped" to
  past tense, since this plan is what they were waiting on), and
  `.plans/design/devc-design.md` (the "Bundled default" section rewritten
  for the Feature-based baseline — this repo's own master index names it an
  authoritative current-behavior doc, so it could not be left describing a
  `post-create.sh`/`scripts/` orchestrator that no longer exists).

- [feature-git-container-config-fixed-identity](archived/feature-git-container-config-fixed-identity.md)
  — ✅ Done, code complete and offline-tested; the two Docker-needed items in
  the plan's own Validation list are unrun (no Docker in this environment),
  same standing as [devc-embedded-devcontainer-cli](archived/devc-embedded-devcontainer-cli.md)
  below.

  `git-container-config` `0.2.0` drops `identityIncludePath` for a fixed
  `identity/gitconfig` mount point, the same change `agents` `0.2.0` made to
  `seedDir`/`claudeJsonDir` and the `bash-config` `dirs/user` shape: mount onto
  a known path rather than tell the Feature where you mounted. Its four
  remaining options (`lfsFilters`, `lfsSkipSmudge`, `worktreeRelativePaths`,
  `safeDirectory`) are all behavior switches, none naming a path. Landed
  before [devc-swap-baseline-features](archived/devc-swap-baseline-features.md), as
  required — devc consumed neither Feature yet, so the breaking change was
  free. That plan's Contracts and mounts section were amended in the same
  pass to declare a bare `{}` and retarget the identity bind.

  `install.sh` now creates `identity/` empty at build time instead of baking
  the option; `post-create.sh`'s step 1 collapsed to a single `-f` test
  against the fixed path, and the named-but-missing-file warning is gone (a
  fixed mount point can't distinguish "nothing mounted" from "mounted empty").
  `test/git_config_test.sh`'s identity cases re-key onto placing a file at
  `$SHARE/identity/gitconfig` via a sed-rewritten hook copy, the same
  technique `agents`' `claude_json_test.sh` uses for `SEED`; all 42 checks
  pass. `test/test.sh` and `test/scenarios.json`/`mounted_identity.sh` (both
  Docker-only) were updated to match but not run here.

- [devc-embedded-devcontainer-cli](archived/devc-embedded-devcontainer-cli.md) —
  ✅ Done, code complete; two items in the plan's own Validation list need a
  real Docker host and are unrun, the same standing
  [devc-inject-project-hook](archived/devc-inject-project-hook.md) below is
  filed under. (It sat in **Pending** for a while on the stricter reading that
  those two items had to clear first — moved here on 2026-08-26 to match how
  every other Docker-blocked plan in this file is filed.)

  `devc` depends on `@devcontainers/cli` as a pinned npm package embedded by
  `deno compile` (`devc/deno.json` pins `0.88.0`; `devc/devcontainer_selfexec.ts`
  is the hidden `__devcontainer` subcommand that re-execs the binary, since the
  CLI ships no programmatic API) instead of shelling out to a `devcontainer` on
  `PATH` — `docker` becomes the only prerequisite. Landed in
  `27130c2 devc: embed the devcontainer CLI instead of finding one on PATH`.

  The from-source path is tested and green, and — as of 2026-08-24, in an
  environment with `deno compile` and npm registry access — so is the compiled
  one: `./devc __devcontainer --version` prints the pinned `0.88.0` from a real
  compiled binary, and a zero-config `devc up` / `devc init` round-trips through
  the embedded CLI with `node`, `npm`, `devcontainer` and `deno` all off `PATH`,
  failing only where a Docker daemon would be needed. **Still unrun:** the same
  round trip against a real Docker daemon, and one cross-compiled target.

  It also widens devc to an unscoped `--allow-run`, forced by the host
  `initializeCommand`'s `/bin/sh -c` moving inside devc's own sandbox; the plan
  argues that trade, and reverses a note in `install.sh` that had refused it.

- [devc-inject-project-hook](archived/devc-inject-project-hook.md) — ✅ Done,
  code complete and unit-tested; the Docker-host items in the plan's own
  Validation list are unrun (see below). Its blocking precondition —
  `project-hook` being published — had already cleared by the time this plan
  was picked up: confirmed with an anonymous `ghcr.io` tag-list pull returning
  `["0","0.1","0.1.0","latest"]`, and `agents`, `bash-config` and
  `git-container-config` had likewise been published and added to
  `features/PUBLISH_ALLOWLIST.txt` since [feature-project-hook](archived/feature-project-hook.md)'s
  own entry below was written — `features/README.md` is corrected accordingly.
  devc now contributes the Feature (pinned at an **exact** `0.1.0`, not the
  floating `:0` every other bundled Feature uses — guarded by a new
  `tests/workflow_guards_test.sh` check against the manifest's own `version`)
  to every `devcontainer up`, via `overlay.ts`'s new
  `withBaselineFeatures(overlay, declaredInConfig)`, called from
  `startContainer` once the in-play config is resolved. It skips injecting
  when the overlay already names a Feature of the same name
  (`declaresFeatureNamed`, generalized out of `declaresBridgeFeature`, which is
  now a one-line wrapper over it) at **any** tag, or when the in-play config's
  own `features` already does (`loadDeclaredFeatureIds`, mirroring
  `loadResolvedRemoteEnv`'s forgiving-parse-degrades-to-`[]` shape) — closing
  the double-install hazard the pinned CLI's exact-string
  `--additional-features` dedupe would otherwise open. `DevcOverlay` gains a
  fourth key, `baselineFeatures` (default `true`), the one key where
  `mergeOverlays` is a **veto** (`user.baselineFeatures && project.baselineFeatures`)
  rather than project-wins, stated in both the doc comment and
  `devc/README.md`. This is also the swap:
  `devc-core/default/scripts/project-hook.sh` is deleted, `post-create.sh`
  drops its line, and the bundled `devcontainer.json`'s `postCreateCommand`
  becomes `onCreateCommand` so devc's baseline (agents-setup, git-setup,
  bashrc-additions) still precedes the Feature-declared `postCreateCommand`
  the CLI would otherwise run first.

  **Two corrections made on user review, before this landed on `main`, both
  folded into this same entry rather than left as a separate follow-up.**
  First: the plan's own contract said the bundled `devcontainer.json` should
  _also_ declare the Feature directly in its own `features` (not redundant
  with the dynamic injection, the plan argued, because it is what keeps
  `devc init` output standalone once `devc` is uninstalled). **Reversed.** The
  bundled config does **not** declare it — injection via
  `--additional-features` is the _only_ delivery route now, deliberately,
  because what this Feature does (running a `devc-post-create.sh` a project
  committed for devc's own convention) is devc-specific to begin with, unlike
  every other Feature this repo bundles for a plain devcontainer project. The
  cost is accepted explicitly: a `devc init`-scaffolded project run later with
  `devc` uninstalled no longer runs the hook. Second: **the Feature is renamed
  `project-hook` → `devc-config`**, following the same
  directory-plus-every-reference move this collection already made twice for
  `agents` (see [feature-claude-config](archived/feature-claude-config.md)) —
  directory, manifest `id`/`name`, the `SHARE_DIR` namespace
  (`/usr/local/share/devc-features/devc-config/`), the fence marker
  (`devc:project-hook` → `devc:devc-config`), the pin constant
  (`PROJECT_HOOK_FEATURE` → `DEVC_CONFIG_FEATURE`), the shared test harness
  (`devc/tests/project_hook_test.sh` → `devc_config_test.sh`), and every doc
  reference moved together. `project-hook` was already published to ghcr.io
  at the time of the rename (unlike `agents`' earlier renames, which happened
  pre-publish) — those tags are orphaned rather than un-published, since
  nothing can retract an OCI tag; `devc-config` is the current and only
  supported id, and `features/PUBLISH_ALLOWLIST.txt` swaps the name rather
  than adding a second one.

  **The named trap has its own test, and it caught a real design gap in its
  own first draft.** `isEmptyOverlay` must be called on the user's own
  overlay, never the post-injection effective one — after injection the
  overlay is (almost) never empty, so testing the effective one would make the
  `computeContainerWorkspaceFolder` skip branch dead and pay for its git
  subprocesses on every `up`/`exec` forever, silently.
  `devc-core/tests/start_container_trap_test.ts` proves it with no Docker: a
  fake `DevcontainerRunner` stands in for `devcontainer up`, and a fake `git`
  shim on `PATH` turns "did `computeContainerWorkspaceFolder` run" into an
  observable — `--show-cdup` is the one flag only it asks for, while
  `isGitWorktree` (which always runs) never does. **The first version of the
  test silently passed for the wrong reason**: it exercised the zero-config
  path, where the bundled config (at that point) declared the Feature in its
  own `features`, so `withBaselineFeatures` always skipped injecting it there
  and `effective` never diverged from `overlay` — the trap would go
  undetected. A project config that says nothing about the Feature is the
  only case where injection actually adds something, which is what makes
  `overlay` and `effective` different enough for the test to tell apart —
  still true, and now the _only_ case that does, since the bundled config
  never declares it at all post-correction. Confirmed both directions with a
  deliberate revert (`isEmptyOverlay(effectiveOverlay)`): the test failed,
  naming the unwanted `--show-cdup` call; restored, green again.

  Verified here, offline: `cd devc-core && deno task check && deno task test`
  (242 passed — new cases cover baseline injection under a user's
  `additionalFeatures`, name-match suppression at any tag, config-declared
  suppression, the `baselineFeatures: false` veto surviving a project's
  `true`, a non-boolean warning and defaulting rather than failing, and
  `withBaselineFeatures` not mutating its argument; 3 pre-existing
  `node-setup.sh` failures unrelated to this plan, confirmed via `git stash`
  against `main` before this branch's changes); `cd devc && deno task check &&
  deno task test` (91 passed, unaffected); `bash devc/tests/devc_config_test.sh
  features/devc-config/post-create.sh` (8 cases, now the only copy — devc's
  own copy is deleted); `bash tests/workflow_guards_test.sh` (the new pin
  guard confirmed to fail, naming both values, when a deliberate break set
  `overlay.ts`'s `DEVC_CONFIG_FEATURE` to `0.2.0` while the manifest stayed
  `0.1.0`; restored, ALL PASS); `bash tests/features_test.sh`; `deno fmt
  --check`.

  **Not verified here (no Docker):** every Docker-dependent item in the
  plan's own Validation list — project mode end-to-end (a repo with its own
  `.devcontainer/devcontainer.json` and an executable
  `.devc/devc-post-create.sh`, `.devcontainer/` byte-identical afterward),
  zero-config running the hook exactly once, the ordering proof (a hook
  seeing git identity and `~/.claude` already set up), the double-install
  case (a project pinning `:0.2.0` while devc injects `:0.1.0`, hook running
  once), `baselineFeatures: false` emitting no `--additional-features` arg,
  and — **inverted from the plan's original claim by the correction above** —
  confirming `devc init` output does **not** run the hook once `devc` is
  uninstalled. Also unmeasured, per the plan's own open questions: whether an
  existing container picks up the injected Feature without `--rebuild`,
  one-time rebuild churn on first upgrade, and offline-build behavior with
  `baselineFeatures: false` as the air-gapped escape hatch. All added to
  `docs/maintainers/manual-verification.md` §8 for the next Docker-host session.

- [feature-project-hook](archived/feature-project-hook.md) — ✅ Done, split
  but not published. `features/project-hook/` runs the project's own
  `devc-post-create.sh` on every container create — `.devc/` first, then
  `.devcontainer/`, first hit wins, existence selects and executability is
  enforced. The smallest Feature in the collection: no options, no mounts, no
  host state, no network — `{}` is the entire configuration surface, and
  `install.sh` (root, build time) does nothing but `cp` + `chmod 0755` one
  file, with no `DEVC_TOOLS_RELEASE` pin since nothing is fetched. The
  `devc:project-hook` fence in `post-create.sh` is copied byte-for-byte from
  `devc-core/default/scripts/project-hook.sh` (confirmed with a real `diff`
  of the two `awk`-extracted regions — empty), and
  `devc/tests/project_hook_test.sh` runs **unmodified** against both copies:
  8 cases each, all green (`.devc/` running, `.devcontainer/` running when
  `.devc/` is absent, `.devc/` winning with no fall-through when both are
  present, a non-executable `.devc/` failing without falling through, a
  dangling symlink graded as failure not absence, neither-present as a
  silent no-op, a failing hook failing the block, and cwd = project root
  regardless of the caller's own cwd). `devc-core/` is untouched, per
  copy-don't-move; `devc/README.md`'s fence-harness list now cites both
  copies, matching how `shell_dirs_test.sh`'s two copies are listed.

  **Not added to `features/PUBLISH_ALLOWLIST.txt`, deliberately** — the
  plan's own checklist says to add it "last, once the validation below is
  green," and it is not: every container-dependent item
  (`run-features-test.sh`'s bare `{}` scenario, `with_hook`,
  `devcontainer_dir_hook`) needs Docker, which this environment does not
  have (`docker` not on `PATH`). Given the plan's own precondition is
  unmet, the allowlist addition was withheld rather than added early — the
  same reasoning `features/README.md` already gives for holding back
  `devc-bridge`, `bash-config`, `shell-dirs`, `git-container-config` and
  `agents`; `project-hook` is now a sixth name on that list, with the
  offline drift guard (the item the plan itself calls "the most important
  item here") green and recorded above.

  Verified here, offline: `bash devc/tests/project_hook_test.sh` against
  both copies (16 checks total, unmodified — the drift guard), the fence
  `diff` (empty), `bash tests/features_test.sh --feature project-hook` and
  the whole-collection run (7 Features in scope — the collection walk
  picked up the new directory with no edit), and `deno fmt --check` (166
  files, one markdown emphasis-style fix applied by `deno fmt` itself in
  the new README).

  **Not verified here (no Docker):** all three `devcontainer features test`
  scripts are written but none has run — the default `test.sh` (the bare
  `{}` inert case: install path, executable and root-owned, nothing
  appended to `~/.bashrc`, a manual re-run with `env -u PROJECT_PATH`
  staying a silent no-op) and `test/scenarios.json`'s `with_hook` and
  `devcontainer_dir_hook` (each writes an executable
  `devc-post-create.sh` at one of the two candidate paths via the
  scenario's own `onCreateCommand`, since the command generates the
  workspace folder itself and copies the test directory in only after
  create). `with_hook`/`devcontainer_dir_hook` are also what would measure
  [design/devc-feature-split.md](design/devc-feature-split.md) open
  question 1 (the cwd of a Feature-declared `postCreateCommand`) against a
  real container rather than the CLI's source — still unmeasured. What
  remains open before this can publish: running those three scenarios
  under Docker, then adding `project-hook` to
  `features/PUBLISH_ALLOWLIST.txt` once they are green.

- [feature-git-config](archived/feature-git-config.md) — ✅ Done.
  `features/git-container-config/` re-applies, on every container create, the
  user-scope git settings a devcontainer needs and cannot keep: LFS filters for
  the remote user, `worktree.useRelativePaths`, `safe.directory`, and an
  `include.path` to a mounted identity file. A bare `{}` applies the first
  three — pure container scope — and the fourth, `identityIncludePath`, is a
  dumb path option the Feature never reads or parses; `install.sh` (root,
  build time) bakes all five options into `post-create.sh`, which the
  manifest's `postCreateCommand` runs **as the remote user** at create time —
  never root, since `git config --global` writes `$HOME/.gitconfig` and the
  whole bug class here is settings landing in `/root/.gitconfig`. Copied from
  `devc-core/default/scripts/git-setup.sh` (the plan's cited
  `devc/default/scripts/git-setup.sh` had already become
  `devc-core/default/` by the time this was implemented; the Feature's README
  and this entry use the real path), which keeps running unchanged, per
  copy-don't-move. Not added to `features/PUBLISH_ALLOWLIST.txt` — this
  Feature does not publish yet.

  **A real bug was found and fixed while verifying the README's
  `initializeCommand` recipe** (the one a non-devc consumer pastes) against a
  throwaway `$HOME`: as first written, it piped `git config --get user.name`
  into `xargs -I{}`, and `xargs` applies its own quote parsing by default — a
  name containing an apostrophe (`O'Brien`, not an edge case) or a `"`
  silently lost everything from that character onward
  (`xargs: unmatched single quote`), with the recipe's own `exit 0` masking
  the failure. Fixed to `git config --null --get ... | xargs -r -0 -I{} ...`,
  which passes the value through with no shell-style interpretation at all;
  re-verified against `Jane "JD" O'Brien #1`, a bare `\`, and a `;`, each read
  back byte-for-byte, plus the plain-identity and no-identity cases, all
  exiting 0. devc's own `initialize-command.sh` never had this bug — it
  captures into a shell variable instead of piping through `xargs` — so the
  README now says "equivalent", not "identical", for the two extractions.

  Verified here, offline: `test/git_config_test.sh` (new — the real
  `install.sh` installs the real `post-create.sh` into a temp `SHARE_DIR`,
  then the installed hook runs against a temp `HOME` with `GIT_CONFIG_GLOBAL`
  isolating every read and write, plus `GIT_CONFIG_NOSYSTEM=1` and a `cd`
  away from this repo's own working tree — necessary because the hook's
  identity check deliberately has no `--global` flag and would otherwise
  resolve this repo's own local git identity instead of the case's isolated
  one). 12 cases, 40 checks: the bare hostile default (no identity, no
  git-lfs on `PATH`, both warnings on stderr, exit 0); git-lfs present via a
  stub (filters land, `--skip-smudge` on by default); `lfsSkipSmudge=false`;
  `lfsFilters=false` (git-lfs never invoked, no warning — an opt-out, not a
  misconfiguration); `worktreeRelativePaths=false` (key left unset, not set
  to `false`); `safeDirectory=""` (setting omitted entirely) and a non-default
  value passed through as-is; an identity file that exists (included first,
  the container's own settings still win, no missing-identity warning); a
  name containing `#`, `"` and `'` surviving the include verbatim; a missing
  identity file warning by name and still exiting 0; and idempotence across a
  second run and five runs (no duplicate `include.path` or `safe.directory`).
  **A deliberate break was run to prove the idempotence checks are checks, as
  this repo's convention asks**: swapping `safe.directory`'s `--replace-all`
  for a plain `--add` reintroduces duplicates across reruns and fails exactly
  those 2 checks. `tests/features_test.sh` (5 Features in scope — the
  collection walk picked the new directory up with no edit) and
  `deno fmt --check` (160 files) both pass.

  **Not verified here (no Docker):** every `devcontainer features test`
  scenario as a real container. All three are written — the default `test.sh`
  is the bare `{}` case (asserting the baked defaults and, via a manual
  second invocation of the already-run hook, both warning paths and
  `safe.directory` idempotence against the **remote user's** real
  `~/.gitconfig`), and `test/scenarios.json` adds `with_git_lfs` (the
  upstream `ghcr.io/devcontainers/features/git-lfs` Feature installed
  alongside; asserts `filter.lfs.clean`/`smudge`/`process` for the remote
  user, `--skip` present) and `mounted_identity` (an identity file written
  directly into a fixed container path by the scenario's own
  `onCreateCommand` — the same technique `shell-dirs`' `both_layers` scenario
  uses to stand in for a mount a Feature cannot declare — asserting the
  include resolves **and** that the container's own `safe.directory` wins
  over the value the identity file also sets, which is the whole reason the
  include runs first). None has been run, so what remains open is the image
  build itself (the `chown`-free root/remote-user split has never been
  exercised against a real container), whether `git-container-config` reaches
  its manifest options as documented CLI env-var names in practice, and
  whether a scenario `features` option value actually substitutes
  `${containerWorkspaceFolder}`-style expressions the way `onCreateCommand`
  strings do (side-stepped here by writing the `mounted_identity` fixture to
  a fixed absolute path instead of a workspace-relative one, so the scenario
  does not depend on the answer).

- **`agents` 0.2.0 — no path options; `~/.claude.json` folds into `~/.claude`**
  (2026-08-25). ✅ Done, no plan file — a review-driven simplification of an
  already-published Feature, small enough to implement directly. Supersedes
  much of the [feature-claude-config](archived/feature-claude-config.md) entry
  immediately below, which describes the `0.1.0` shape.

  All three path options (`claudeDir`, `seedDir`, `claudeJsonDir`) are removed.
  `~/.claude` is derived from the remote user's `$HOME` — the Claude Code CLI
  resolves its own state directory as `$CLAUDE_CONFIG_DIR` or, unset,
  `$HOME/.claude` (read out of the installed CLI's own resolver), so any other
  value pointed the Feature at a directory Claude Code never reads. The seed is
  fixed at `/usr/local/share/devc-features/agents/claude-seed`, created empty
  at build time, the `bash-config` `dirs/user` shape: a consumer mounts onto it
  rather than naming it. And `~/.claude.json` — a _sibling_ of `~/.claude` by
  the same resolver, and the one piece of state a volume mounted there would
  miss — is now unconditionally symlinked to `~/.claude/.claude.json`, so one
  volume captures everything and the second volume plus the option naming it
  are both gone. A pre-existing real file is **moved**, not deleted (the step
  is unconditional now, so an `rm` would be data loss); a symlink left by an
  older version is repointed by comparing its target, which costs one re-login.

  With no path options left, `install.sh`'s `bake()` rewriting and its
  path-option injection guard are deleted outright — nothing to bake, nothing
  to guard. Two `grep`s in `install_options_test.sh` replace the bake guard by
  asserting `install.sh` and `post-create.sh` still name the same seed path.
  The `devc:seed-link` fence is byte-identical apart from its two
  parameterizing assignments, so `devc/tests/seed_link_test.sh` runs against it
  unmodified — 20 checks, green.

  Verified here, offline: `seed_link_test.sh` (20), the rewritten
  `install_options_test.sh` (28) and `claude_json_test.sh` (27),
  `tests/features_test.sh`, `tests/workflow_guards_test.sh`, `deno fmt --check`.
  **Not verified (no Docker):** the two `devcontainer features test` scenarios,
  rewritten but unrun — `test.sh` (bare `{}`) and `with_seed` (renamed from
  `with_seed_and_json`, now passing **no** options, differing from the default
  scenario only by what its `onCreateCommand` writes into the fixed seed).

  `devc-core/default/` is deliberately untouched — devc's own `agents-setup.sh`
  still runs against its own `/usr/local/share/devc/` paths, per the
  copy-don't-move rule. Retargeting devc's seed bind and deleting its
  `claude-json-*` volume belongs to
  [devc-swap-baseline-features](archived/devc-swap-baseline-features.md), whose
  Contracts and open questions were amended in the same commit.

- [feature-claude-config](archived/feature-claude-config.md) — ✅ Done, safe
  path. **Describes `0.1.0`; see the entry above for what `0.2.0` changed.** **Renamed twice after landing, both on user feedback**: published
  first as `claude-config` per the plan's own id — the plan already installs
  a second vendor's CLI (Copilot) and says so in its own concept boundaries
  ("named for Claude specifically" vs. `agents-setup.sh`'s agents-plural
  naming) — then to `agents-config` to match `agents-setup.sh`, then
  shortened once more to plain **`agents`**. The directory, manifest `id`,
  `name`, `SHARE_DIR` namespace, and every doc/test reference moved together
  across both follow-up commits; nothing had published or depended on either
  old id. `features/agents/` installs the Claude Code CLI (and optionally
  the GitHub Copilot CLI) at build time, as the remote user into
  `~/.local/bin` — copied from `devc-core/default/Dockerfile`'s two RUN lines
  (the plan's cited `devc/default/Dockerfile` had already become
  `devc-core/default/` by the time this was implemented, same rename
  `feature-git-config` already recorded) — and at create time wires
  `~/.claude`/`~/.claude.json` to whatever persistence and seed the consumer
  has mounted. A bare `{}` installs the Claude CLI and does nothing else: no
  seed linking (`seedDir` empty), `~/.claude.json` untouched (`claudeJsonDir`
  empty), Copilot absent (`installCopilotCli` defaults false). The
  `devc:seed-link` block is copied verbatim from
  `devc-core/default/scripts/agents-setup.sh`, parameterized by SEED/CLAUDE_DIR
  exactly as it is there, so `devc/tests/seed_link_test.sh` runs against both
  copies unmodified.

  **The plan's one must-measure item could not be measured — no Docker in this
  environment either** — so the safe path it specifies for that case was
  taken rather than guessed: **no `mounts` are declared.** Whether
  `${localWorkspaceFolderBasename}` substitutes inside a Feature's own
  `mounts` (open question 2) decides whether devc's two per-workspace
  volumes (`claude-code-config-*`, `claude-json-*`) can move into the Feature
  self-sufficiently, or would instead give every project **one shared** Claude
  auth/history volume if the answer turns out to be no — worse than declaring
  nothing. The README carries the exact two-volume recipe as a paste instead
  of a default. Open question 3 (whether a first-use empty named volume
  mounted over a build-time-created, user-owned `claudeDir` inherits that
  ownership) is likewise unmeasured; `post-create.sh` keeps the
  belt-and-braces `sudo chown` regardless, per the plan's own instruction that
  this step is required independent of the answer. Both recorded as an
  explicit unmeasured note in
  [design/devc-feature-split.md](design/devc-feature-split.md) rather than
  guessed at or silently dropped.

  Verified here, offline: `devc/tests/seed_link_test.sh` against both copies
  (18 checks each, unmodified — the drift guard); new
  `test/install_options_test.sh` (40 checks: the real `install.sh` run
  repeatedly with `curl` and `runuser` stubbed on `PATH`, covering option
  baking including `claudeDir`'s empty-default resolution to
  `$_REMOTE_USER_HOME/.claude`, the path-option injection guard across all
  three path options, the already-installed idempotent skip via a real
  `command -v claude` guard — which needed the test's own `PATH` scrubbed of
  this devcontainer's real `claude`/`copilot`, since this Feature's own test
  suite runs inside a container that already has both — and that a failed
  download fails the build); new `test/claude_json_test.sh` (24 checks: the
  real, installed `post-create.sh` run against a temp `HOME` with `stat` and
  `sudo` stubbed, covering the ownership-repair step and the
  `~/.claude.json` seed/symlink/idempotence, including both with and without
  `sudo` on `PATH`). `tests/features_test.sh` (6 Features in scope — the
  collection walk picked up the new directory with no edit) and
  `deno fmt --check` (163 files) both pass. **A deliberate break was run to
  confirm the idempotence checks have teeth**: removing claude.json's
  create-only guard so every run re-seeds `{}` fails exactly the 2 checks
  that assert a prior run's own edits survive a second one.

  **Not verified here (no Docker):** every `devcontainer features test`
  scenario as a real container. All three are written — the default `test.sh`
  is the bare `{}` case (asserting the baked defaults, `claude` on `PATH`
  and executable, `~/.claude` owned by the remote user, nothing linked,
  `~/.claude.json` untouched, `copilot` absent), and `test/scenarios.json`
  adds `with_seed_and_json` (a seed and a claude.json directory written into a
  fixed container path by the scenario's own `onCreateCommand` — the same
  technique `git-container-config`'s `mounted_identity` scenario uses to
  stand in for a mount a Feature cannot declare — asserting top-level seed
  files land as symlinks, a seed subdirectory does not, and `~/.claude.json`
  becomes a symlink reading back `{}`) and `with_copilot`
  (`installCopilotCli: true` puts `copilot` on `PATH` alongside `claude`) —
  but none has been run. What that leaves unmeasured, specifically: the image
  build itself (the root/remote-user CLI-install split, and whether a real
  `su`/`runuser` behaves the way the offline harness's stub only approximates),
  the two open questions above, and — if a future measurement adds the two
  volumes — whether two containers from different workspace folders actually
  get different ones. `version` is `0.1.0` and `PUBLISH_ALLOWLIST.txt` is
  untouched, so this publishes nothing; `devc-core/default/` and
  `features/git-container-config/` are unchanged, per copy-don't-move.

- [devc-core-consumer-prep](archived/devc-core-consumer-prep.md) — ✅ Done.
  Four changes to `devc-core/`, all falling out of its first out-of-tree
  consumer (a pi coding-agent extension calling `startContainer` in-process
  inside a TUI), with `devc`'s own behavior as the bar. The real bug is closed:
  the zero-config default config is no longer `rm -rf`'d and rewritten into one
  shared `~/.cache/devc/default/` on every start, but content-addressed into
  `~/.cache/devc/default-<key>/`, keyed on a `sha256` over the bundled tree, the
  `~/.config/devc/templates` overlay and the per-project bridge flag. A hit
  writes nothing (a hash and a `stat`, cheaper than what it replaced); a miss
  stages into a sibling `.tmp-…/` and `rename`s it into place, and losing that
  `rename` to another process is treated as success. That closes the
  per-project bridge flip-flop, the version skew between two copies of core,
  and the write-under-a-reader race at once. The split the plan insisted on —
  `materializeDefaultConfig` writes unconditionally where it is told,
  `ensureDefaultConfig` is the cache — held: `tests/default_config_test.ts` is
  byte-for-byte unchanged and its 189 tests still pass, with 24 new ones
  alongside (213 in `devc-core`, 91 in `devc`). The plan's named trap was real
  and is tested directly: the `initializeCommand` path baked into the config is
  absolute, so the rewrite resolves against a new `finalDir` option naming
  where the tree will _end up_, not the staging directory it is written to —
  reverting that one expression makes exactly the trap test fail, so the test
  earns its place. The other three: a module-level `setLogger` seam (`notice` →
  `console.log`, `warning` → `console.error` by default, so the CLI sets
  nothing) replacing seven direct `console.*` sites across three modules;
  `createNodeDevcontainerRunner({ onStderr })` plus an exported
  `devcontainerJsPath()`, with `nodeDevcontainerRunner` rebound as the
  no-options instance so no importer changes, built on new optional
  `onStdout`/`onStderr` chunk callbacks in `exec.ts`'s `output()`; and the
  packaging fix — `devc-core/LICENSE` and a `repository` field with
  `"directory": "devc-core"`.

  **Byte-identical was checked the hard way**, since the stdout/stderr split is
  the whole risk in the logger change: two `deno compile` binaries (`main` and
  the branch), six invocations each (`up`, `exec`, `status`, `mounts`, `down`,
  and a second `up` for the hit path), stdout, stderr and exit code each to
  their own file, identical fresh `HOME` and project. `diff -r` is clean
  throughout once the `deno compile` VFS root and the CLI's ISO timestamp are
  normalized; the one residue is _line numbers_ inside a Deno
  uncaught-exception stack trace on `status`/`mounts`/`down`, which moved
  because `exec.ts` and `container.ts` gained lines — same frames, same
  message, same exit code. The seed-dir notice is confirmed still alone on
  stdout and the build-output dump still on stderr. The compiled binary's hash
  walk reads the bundled `default/` out of the `deno compile` VFS through
  `node:fs` and produces the same key the npm-installed tarball computes on the
  same tree, which is the cross-host stability the sorted walk exists for.
  `npm pack` + a scratch project under `env -i` confirmed `LICENSE` ships and
  that `ensureDefaultConfig` (miss, hit, and 8-way concurrent), `setLogger` and
  both runner shapes work from the installed package.

  **Two deviations from the plan, both deliberate.** The optional 30-day prune
  of stale `default-*` directories was **not** implemented, taking the plan's
  own "or do nothing; either is defensible": a hit writes nothing, so a keyed
  directory's mtime is its creation time and never advances, meaning "untouched
  for 30 days" would fire on a _live_ cache dir — and the cache dirs whose key
  differs from ours are precisely the ones belonging to the other copy of core
  this plan exists to coexist with. Pruning would `rm -rf` that copy's config
  out from under its `devcontainer up`, reintroducing the exact race the
  content-addressing removes, to reclaim ~30 KB. Second, the `setLogger`
  validation drives `overlay.ts`'s unknown-overlay-key warning and
  `default_config.ts`'s templates-`devc.json` warning (one real site per
  module) rather than the seed-dir notice, which is emitted from inside
  `startContainer` and would need a Docker daemon or surgery on a module-level
  constant to reach from a unit test; the `notice` level is covered directly,
  and the seed-dir notice's stream is proven by the byte-identical capture.

  **Not verified:** the full round trip against a real Docker daemon — this
  sandbox has none, and no `docker` binary either. Everything before the Docker
  spawn is exercised and byte-identical to `main`, but the plan's one
  user-visible claim (existing zero-config users take exactly one container
  rebuild when the cache path moves, and none on the second run) has not been
  observed against a daemon. It is documented as an upgrade note in
  `devc/README.md`.

- [devc-core-npm-library](archived/devc-core-npm-library.md) — ✅ Done.
  `devc`'s lifecycle logic (start/rebuild/stop/down, status, mounts, exec, the
  `devc.json` overlay, the config wizard's pure helpers) moved to a new
  top-level `devc-core/`, written against `node:` builtins so the exact same
  source runs on Deno and Node — verified via `deno task test` (189 tests) and
  a real `npm pack` + scratch-project `node` smoke run (`npm run smoke`), no
  Deno/`devcontainer`/`devc` on `PATH`. Publishes to npm as `@devc-tools/core`.
  `devc` itself is unchanged — same `deno compile` binary (280 tests total
  across both packages, matching the pre-split count exactly), same
  `install.sh`, same Docker-only prerequisite, consuming `devc-core` from
  source via one `@devc-tools/core/` import-map entry. The split follows the
  TTY: `main.ts`/`tui/` and the new `attach.ts` stay Deno-only CLI;
  `container.ts` was cut in half at `attachToContainer`, and the devcontainer
  CLI now runs through a `DevcontainerRunner` seam (a plain Node child process
  by default, a hidden self-exec subcommand in the CLI's compiled binary — see
  `devc/devcontainer_selfexec.ts`).

- [feature-node-nvmrc-container-wide](archived/feature-node-nvmrc-container-wide.md)
  — **not a split; a rework of a published Feature, and a breaking one.**
  `node-nvmrc` 0.1.0 selected the pinned Node in every _interactive bash_ shell,
  which is measurably the wrong audience: the `~/.bashrc` block it appended sits
  below the stock `case $- in *i*) ;; *) return;; esac` guard, so `bash -lc`,
  `sh -c`, `docker exec`, task runners and editor extension hosts got nothing
  from it, and a coding-agent CLI's tool shell is non-interactive zsh inheriting
  a PATH frozen when the CLI launched — one Node version for the whole session
  regardless of `cd`. What had been carrying the Feature was an accident:
  `nvm install` runs `nvm use` implicitly, repointing `$NVM_DIR/current`, which
  the _upstream node Feature's_ `containerEnv` happens to put on PATH. That
  symlink is container-global, so the `cd` hook actively fought the primary goal.
  0.2.0 keeps the create-time half and replaces the shell half with this
  Feature's **own** `containerEnv` PATH entry (`<share>/pin/bin`, a user-owned
  subdirectory beside a root-owned `post-create.sh`, the same split `bash-config`
  uses for `dirs/`) plus a symlink the create hook points at `$NVM_BIN` — nvm's
  own exported variable, so no version string is parsed anywhere. `autoUseOnCd`,
  the `devc:nvm-use` fence, the `cd` override and `nvm_use_test.sh` are
  **removed, not deprecated**; per-directory switching is dropped as a goal
  rather than half-served, and `projectDir` replaces it for the case that comes
  up — **one** pin, just not necessarily at the workspace root, with the whole
  hook relocating (the `.nvmrc` lookup _and_ the `node_modules` repair, one `cd`,
  both halves following one option). That makes the existing `[ -f .nvmrc ]`
  guard load-bearing rather than belt-and-braces: `nvm install` otherwise walks
  _up_ the tree and would pin the workspace root's version while appearing to
  honor the option. Two long-standing defects went with it — `nvmDir` **and**
  `projectDir` are now validated before baking (unvalidated,
  `nvmDir='/opt/n"; touch /tmp/PWNED; :"'` injected into the baked assignment
  _and passed the verify grep_, because the grep was built from the same
  unescaped value), and the bake moved from `sed` to `awk -v` + `grep -qxF`, the
  fix `shell-dirs` had already made after copying this Feature. `devc/` is
  untouched, devc's own unconditional `cd` override included.
  **One correction to the plan, recorded rather than worked around silently.**
  Its validation list claims an empty `projectDir` pins the `${VAR-}` vs
  `${VAR:-}` distinction and "fails if written the other way". It does not, and
  cannot: `projectDir`'s default is the **empty string**, and with an empty
  default the two forms are behaviorally identical — both yield `""` whether the
  variable is unset or set-but-empty. Confirmed by rewriting `install.sh` to
  `${PROJECTDIR:-}` and re-running the harness: ALL PASS. (`shell-dirs`, the
  precedent the plan cites, has a **non-empty** default, where the forms really
  do differ — that is what was carried over without re-checking.) Both forms are
  still written as specified, because the form documents the intent and survives
  someone later giving the option a default; what pins it is two checks instead
  of one — a source-form assertion that `${…-}` is literally used, plus the
  behavioral assertion that an empty value bakes as `PROJECT_DIR=""`, which is
  the one with teeth and fails the moment a non-empty default appears (confirmed:
  `${PROJECTDIR:-.}` fails 3 checks).
  Verified here, offline: the two new harnesses —
  `test/install_options_test.sh` (102 checks: every option through to the baked
  hook, the ten refusal cases across both path options, the injection case, a
  bake that cannot take, the four-file agreement on the `SHARE_DIR` literal with
  the manifest's `containerEnv` and `postCreateCommand` included, and that **no**
  startup file is created or appended to under any option combination) and
  `test/post_create_test.sh` (65 checks against a temp `SHARE_DIR`, a fake
  `nvm.sh` that exports `NVM_BIN` and logs its cwd, and a stubbed `sudo` that
  logs the cwd it was called from — the symlink and its second-run idempotency
  including the `pin/bin/bin` nesting `ln -sfn` prevents, every `projectDir`
  resolution, and the grading of all five failure paths). Plus
  `tests/features_test.sh` (18 checks, 4 Features) and `deno fmt --check` (131
  files). `bash-config`'s and `shell-dirs`' own harnesses still pass unchanged,
  which is the copy-don't-move rule holding. **Three deliberate breaks were run
  to prove the tests are tests**, as the plan demands: reverting the bake to
  `sed` + `grep -q` fails 3 checks (the `&` and `|` cases), leaving the
  `node_modules` repair at the workspace root while the `.nvmrc` lookup moves
  fails the both-directories-exist case, and — unasked for — weakening the
  `[ -f .nvmrc ]` guard so nvm could walk up fails 6.
  **Not verified here (no Docker):** every `devcontainer features test` scenario
  as a real container. All five are written — the default is the bare `{}` case
  on a base image with no nvm (the hostile one, and where the **inert** PATH
  entry is asserted), and `scenarios.json` carries `with_nvmrc` (rewritten to
  assert through `bash -c`, `sh -c`, `bash -lc` and `env -i PATH=…` rather than
  `bash -lic`), `no_nvmrc` (`pin/bin` absent, a dangling PATH entry shadowing
  nothing), `project_subdir` (`packages/app/.nvmrc` pinning 20 with **no root
  `.nvmrc`**) and `pin_outranks_current` — but none has been run. What that
  leaves unmeasured, specifically: **the image build itself** (nothing has run
  `install.sh` as root into a real `/usr/local/share`, so the `chown` of `pin/`
  to `$_REMOTE_USER` — the step that lets an unprivileged hook create a symlink
  there at all — is untested against a real remote user); **the `containerEnv`
  merge ordering**, which is the whole precedence claim and cannot be measured
  offline — whether `installsAfter` really lands this Feature's `ENV` line after
  the node Feature's, so `pin/bin` sits ahead of `…/nvm/current/bin`; and **the
  CLI's option plumbing** — that `projectDir` reaches `install.sh` as
  `PROJECTDIR`, that `""` survives as an empty string rather than being dropped,
  and that `${containerWorkspaceFolder}` substitutes inside each scenario's
  `onCreateCommand`. `pin_outranks_current` is the only scenario that can isolate
  the ordering: it moves nvm's global symlink to the other installed version
  after create and asks a fresh `bash -c 'node -v'`, because every other scenario
  would pass by accident — `nvm install` leaves `current` on the pinned version
  at create time, so both PATH entries agree until something disturbs one.
  Also still open, and still what `with_nvmrc` measures: the cwd of a
  Feature-declared `postCreateCommand` (`design/devc-feature-split.md` open
  question 1). `docs/maintainers/manual-verification.md` needs no change — nothing about
  publishing moves. **`node-nvmrc` is on `features/PUBLISH_ALLOWLIST`, so the
  push that merges this to `main` publishes 0.2.0 to ghcr.io**, breaking any
  consumer pinned to `:0` who passes `autoUseOnCd` or relies on the `cd` hook;
  `:0` is the documented license for that while the Feature is pre-1.0.
- [feature-bash-config-bashrc-only](archived/feature-bash-config-bashrc-only.md)
  — **not a split; a narrowing of an unpublished Feature, and a 0.2.0.**
  `bash-config` 0.1.0 sourced both `bashrc_*.sh` from `~/.bashrc` and
  `profile_*.sh` from the login profile, but the login-profile half was never
  reaching the audience it was meant to cover: measured in this container,
  the coding-agent tool shell is non-interactive zsh, and `bash-config`'s own
  table already said a plain `bash -c` gets neither block regardless. Real
  terminals in a devcontainer are plain interactive bash, so `bashrc_*.sh`
  was already the only pathway reached day to day. 0.2.0 deletes
  `profile_*.sh`, `_bash_config_kind`, and the
  `~/.bash_profile`/`~/.bash_login`/`~/.profile` chain-detection in
  `install.sh` — the one piece of this Feature its own comments called
  genuinely destructive to get wrong — leaving a Feature that is explicitly
  cosmetic-scope only (prompt, aliases, functions), with behavior-critical
  needs still pointed at `containerEnv`/`remoteEnv` as the README already
  said. The appended `~/.bashrc` block shrinks from two lines to one; the
  once-per-shell dedup guard's key shrinks from `kind@path` to `path` alone,
  keeping only its real remaining job (`dirs/user` and `dirs/project`
  resolving to the same physical directory). Not on
  `features/PUBLISH_ALLOWLIST`, so no external consumer existed to break, and
  `version` moved to `0.2.0` anyway, on this repo's usual rule of bumping in
  the commit that changes a Feature's shape.
  Verified here, offline: `test/init_test.sh`, `test/install_options_test.sh`
  and `test/post_create_test.sh` (rewritten to drop every profile-kind case
  and the `dash` re-run, which existed only because `~/.profile` used to be
  dash-read), plus `tests/features_test.sh` and `deno fmt --check`, all
  passing. **Not verified here (no Docker):** `test/run-features-test.sh` and
  its scenarios — `test.sh` (the default scenario) was rewritten too, and one
  bug was caught by inspection rather than by running it: a first draft
  asserted `~/.profile` does not exist, which would have failed against the
  real base image, which ships `~/.profile` regardless of this Feature;
  fixed to assert the file carries no `bash-config` block instead. The
  `login_shell` scenario is deleted outright, with no replacement — the
  ceiling it used to assert under Docker (a login shell gets nothing) is now
  asserted offline instead.
- [feature-bash-config](archived/feature-bash-config.md) — **Supersedes
  `shell-dirs`**, and the one plan here that is not a split of devc's baseline:
  `ghcr.io/devc-tools/features/bash-config` sources every `bashrc_*.sh` from
  `~/.bashrc` and every `profile_*.sh` from the login profile, out of **two fixed
  container directories**. `shell-dirs` keeps its whole sourcing loop _inside_
  `~/.bashrc`, parameterized by two assignments in the middle of it, so both halves of
  that Feature rewrite lines within the block — `bake()`, two `awk` passes, four
  verification `grep`s, marker scoping, and the empty/absolute/relative policy written
  twice. **Nothing here rewrites anything.** The block is four static lines naming one
  fixed path, identical in every container the Feature is ever installed into, and all
  configuration lives in files the Feature owns outright: `config.sh` for the option
  (written by `install.sh`, sourced by the hook — not a `sed` bake, so there is no
  rewrite that can silently stop matching and no replacement-side `&`/`|` hazard),
  a **symlink** for the workspace, `env.sh` for the environment. The symlink is
  load-bearing rather than tidy: a symlinked directory globs live, which is what lets a
  constant block keep `shell-dirs`' liveness property with no path baked anywhere.
  `dirs/user/` is created empty and **never written to again** — a mount target the
  Feature never learns the origin of, so this Feature has no devc awareness at all and
  no option defaults to a devc path. Deliberately **not** pinned to
  `devc/tests/shell_dirs_test.sh`: that shared harness is precisely what forced
  `shell-dirs`' shape, so `bash-config` gets its own tests and shares none.
  Three things the plan measured rather than assumed, all of which shaped the code.
  **The login profile is whichever file bash will actually read** — the first existing
  of `~/.bash_profile`, `~/.bash_login`, `~/.profile`, with `~/.profile` created only
  when none exists. Creating `~/.bash_profile` is destructive, not additive: bash reads
  only the first of the three, so inventing it shadows the `~/.profile` the image ships
  and takes `~/.bashrc` down with it (`~/.profile:14` is what sources `~/.bashrc`). All
  four states of that chain are covered by a test. **`~/.profile` is read by dash**, so
  `init.sh` is POSIX `sh` and the offline harness runs every case a second time under
  `dash`. And **a login profile does not "fix the non-interactive case"**: it widens
  coverage to `bash -lc`/`bash -ilc` and nothing more, since plain `bash -c` reads no
  startup file at all. The README states that ceiling as a table with three
  **neither** rows and points at `containerEnv`, and both the offline harness and the
  `login_shell` scenario assert it, so the docs cannot quietly overclaim it.
  **One correction to the plan, made deliberately rather than silently.** Its contract
  for the once-per-shell guard says "keyed on the resolved path"; the implementation
  keys on **kind + resolved path**. Path alone is wrong here: in an interactive login
  shell `~/.profile` sources `~/.bashrc` partway through, so the `bashrc` pass runs
  first over these same two directories, marks them done, and would silently disable
  every `profile_*.sh` in the container — the exact
  two-audiences-not-two-ordered-layers property the plan's own measurement 4 records.
  The guard still does what the plan wanted it to do (a re-sourced `~/.bashrc`, or a
  second block over the same directory, sources each file once), and the correction is
  pinned by a test that fails when the kind is removed from the key. The path is
  resolved physically (`cd -P`), so the same directory reached through the symlink and
  by name counts once.
  One test seam beyond the plan: `init.sh` cannot discover its own location (a sourced
  file has no `$0`), so it names `dirs/` outright with a `_BASH_CONFIG_DIRS` override,
  the same shape `SHARE_DIR` is for `install.sh`. Because three files then have to
  agree on one literal path, `install_options_test.sh` asserts that agreement across
  `install.sh`, `post-create.sh`, `init.sh` and the manifest's `postCreateCommand` —
  nothing else would catch a rename.
  Verified here: `test/init_test.sh` (40 checks, the second half of them under `dash`),
  `test/install_options_test.sh` (56 checks), `test/post_create_test.sh` (42 checks),
  `tests/features_test.sh` (18 checks, 4 Features in scope — the collection walk picked
  the new directory up with no edit), `tests/workflow_guards_test.sh` (9 checks) and
  `deno fmt --check` (129 files). `shell-dirs`' and `node-nvmrc`'s own harnesses still
  pass unchanged, which is the copy-don't-move rule holding. Beyond the plan, **all
  five `devcontainer features test` scripts were executed offline** — the real
  `install.sh` run as root into the real `/usr/local/share/devc-features/bash-config`
  against a throwaway `$HOME` seeded from `/etc/skel`, the real hook run as the remote
  user with the workspace as its cwd, the test lib stubbed, and the share directory
  removed afterwards. That covers their `bash -ic`, `bash -lc`, `bash -ilc` and
  `bash -c` probes, which is what turns "the block is in the file" into "a new shell
  actually has it", and it exercised the `chown` of `dirs/` to `$_REMOTE_USER` — the
  step **open question 2** is about — by having an unprivileged hook create the symlink
  under a root-owned `/usr/local/share`.
  **Not verified here (no Docker):** every `devcontainer features test` scenario as a
  real container. All five are written — the default is the bare `{}` case, and
  `scenarios.json` adds `bare_no_env` (no `remoteEnv`, a committed fixture),
  `login_shell` (all four shell shapes), `both_dirs` (user-then-project ordering, with
  the user fixture written straight into the fixed path) and `live_edit` (a non-default
  `projectDir`, plus add/delete through the symlink) — but none has been run under
  Docker. What that leaves unmeasured is the image build itself, the CLI's `PROJECTDIR`
  option plumbing, `${containerWorkspaceFolder}` substitution inside each scenario's
  `onCreateCommand`, and the cwd a Feature-declared `postCreateCommand` is actually
  given — the assumption the create-time symlink rests on, guarded rather than assumed
  (an unset `PROJECT_PATH` plus a cwd equal to the home folder is the CLI's
  `|| homeFolder` branch, and there the hook declines, names the two things that would
  fix it, and exits 0). **Open question 1 is still open and deliberately undocumented:**
  whether `userEnvProbe` picks `dirs/env.sh` up on a _first_ create. `bare_no_env.sh`
  clears `PROJECT_PATH` before every probe rather than asserting either answer.
  `version` is `0.1.0` and `PUBLISH_ALLOWLIST` is untouched, so this publishes nothing;
  `features/shell-dirs/`, `devc/` and `devc/default/scripts/bashrc-additions.sh` are
  unchanged, per copy-don't-move. Retiring `shell-dirs` and swapping devc onto this
  Feature are later plans.
- [feature-shell-dirs](archived/feature-shell-dirs.md) — Publish
  `ghcr.io/devc-tools/features/shell-dirs`: every `*.sh` in one or two directories
  sourced by every interactive shell, in a defined order, **live** — sourced from
  `~/.bashrc` rather than appended into it, so a file added after the build is
  picked up by the next shell. A bare `{}` is the project layer (the repo's own
  `.devcontainer/shell/`), which is the layer most consumers want; the optional
  personal layer needs a read-only bind the Feature cannot declare, so `userDir` is
  a slot the consumer fills and the README ships the three lines with **no devc
  path in them**. `devc/default/` is untouched, per the copy-don't-move rule.
  The plan's real contract is the **test**: `devc/tests/shell_dirs_test.sh` now runs
  against `features/shell-dirs/install.sh` **unmodified**, so the fence markers, the
  two `*_SHELL_DIR` assignment names, the helper's name and the no-leaks property are
  all pinned in both copies at once — the only thing keeping them from drifting.
  Everything the two copies **do not** share went into siblings, because that harness
  has to keep passing against devc's copy: `test/shell_dirs_guard_test.sh` for the
  `_DEVC_SHELL_DIRS_DONE` skip-guard (confirmed to fail when the skip is neutered,
  which the mere presence of the variable would not have caught), and
  `test/install_options_test.sh` for the half neither block harness reaches — both
  options through to both assignments, the marker guard against a double-append, and
  the refusal path. Two decisions worth the words. `${VAR-default}`, not
  `${VAR:-default}`: an explicitly empty option **disables** its layer, and falling
  back to the default there would be invisible until someone set `projectDir` to `""`
  and got `.devcontainer/shell` anyway. And an option containing `"`, `` ` ``, `$` or
  `\` **fails the build** naming the option, rather than being escaped — the values
  are pasted into a shell assignment, and a silently mangled block sources something
  other than what was asked for. Substitution goes through `awk -v` rather than `sed`
  so a `&` in a path is data, and it is verified with `grep -qxF` afterwards, the same
  fail-loudly shape `node-nvmrc` uses.
  **The ordering hazard is recorded, not papered over.** Features install after the
  Dockerfile, so this block lands _after_ devc's `DEVC_ATTACH` `PROMPT_COMMAND`
  snapshot — a layer that assigns `PROMPT_COMMAND` would clobber `devc attach`'s
  first-prompt clear, where today it is merely overwritten before the snapshot. Not
  fixable from a Feature and not a regression for anyone without a `DEVC_ATTACH`
  block; **the swap plan must move that block after the Feature's append, or make it
  re-assert at the first prompt.** The interim guard is one-sided by construction and
  happens to work (devc runs first and sources; this copy skips), so the README says
  plainly not to enable this Feature in a devc container until devc's own block is
  gone.
  Verified here: both harness invocations (12 checks each, the Feature's copy and
  devc's), the guard harness (10 checks), the options harness (35 checks),
  `tests/features_test.sh` (12 checks, 3 Features in scope — the collection walk
  picked the new directory up with no edit), `tests/workflow_guards_test.sh` (8
  checks) and `deno fmt --check` (125 files). Beyond the plan, **all four
  `devcontainer features test` scripts were executed offline** — against a real
  `~/.bashrc` written by `install.sh` into a temp `HOME`, with the test lib stubbed —
  including their `bash -ic` interactive-shell checks, which is what turns "the block
  is in the file" into "a new shell actually has the alias".
  **Not verified here (no Docker):** every `devcontainer features test` scenario as a
  container. All four are written — the default is the bare `{}` case, and
  `scenarios.json` adds `project_layer` (`remoteEnv.PROJECT_PATH` + a real workspace),
  `both_layers` (user-then-project ordering) and `no_project_layer` (`""` disables) —
  but none has been run under Docker. What that leaves unmeasured is the image build,
  the CLI's `PROJECTDIR`/`USERDIR` option plumbing, and `${containerWorkspaceFolder}`
  substitution inside each scenario's `onCreateCommand`.
  **One decision was reversed immediately after it landed** (see the archived plan's
  Superseded section): "no lifecycle command" became "no mounts". The plan treated
  `PROJECT_PATH` as an unavoidable prerequisite — its own concept boundaries called it
  "the Feature's sharpest usability edge" — and then shipped the edge: a bare `{}`
  with no `remoteEnv` sourced **nothing**, failing the collection's rule that
  `"<feature>": {}` must install cleanly _and do something useful_. The reasoning
  conflated two times. `install.sh` runs at image **build** time, where the workspace
  is genuinely unmounted and its path unknowable — that half was right. A **lifecycle
  hook** runs at create time, where the CLI hands every hook
  `remoteWorkspaceFolder || homeFolder` as its cwd, so the path is simply there; the
  plan never weighed it because it had already ruled out a lifecycle command. So
  `post-create.sh` (the same install-copies-a-script-into-`/usr/local/share` pattern
  `node-nvmrc` uses) resolves a workspace-relative `projectDir` at create time and
  rewrites the block's `PROJECT_SHELL_DIR=` line; `PROJECT_PATH` remains an override,
  preferred when set, so devc and anyone who already wrote the `remoteEnv` line are
  unaffected. **The drift contract survives** — those two assignment lines were
  already the defined parameterization slot, so the block is still verbatim devc's and
  `shell_dirs_test.sh` still passes unmodified against both. Liveness survives too:
  only the path is resolved, contents are still read per shell. The rewrite is scoped
  between this Feature's own markers, because devc's block carries an identically
  named assignment and an unscoped rewrite would edit it. The assumption it rests on
  is **still open question 1** — guarded rather than assumed, since an unset
  `PROJECT_PATH` plus a cwd equal to the home folder is exactly the `|| homeFolder`
  branch, and there the hook declines, names the two things that would fix it, and
  exits 0. The default scenario now **measures** that cwd. Added with it:
  `test/post_create_test.sh` (33 checks, offline) and a `bare_no_env` scenario — one
  line, no `remoteEnv`, a real committed fixture. `version` stays `0.1.0`; nothing had
  been pushed, so nothing had published.
- [feature-independent-versions](archived/feature-independent-versions.md) — **Reversed a
  stated decision**, `design/devc-feature-split.md`'s "One repo, one tag" (now
  struck through there, with a pointer here): every Feature republished at the
  repo's version on every `v*` tag. The
  decision that was borrowed from ([release-and-installer](archived/release-and-installer.md)
  decision 8) is about the **installer** resolving one version across the eight
  tarballs it fetches, and it never mentions Features — nothing in the repo
  needs the coupling, since `devc` detects devc-bridge by Feature name at any tag
  (`default_config_test.ts:857-860` pins bare, `:0`, `:1` and `:0.1.0` all
  matching). What it costs is churn (a byte-identical `node-nvmrc` gets a new
  digest because devc's tmux handling changed), misleading semver (`:0.1` freezes
  forever when devc goes 0.2.0, so anyone pinned to it silently stops getting
  fixes), and a one-line Feature fix needing a full four-runner binary release.
  Each Feature gets its own `version`, and publishing moves to a push on `main`
  under `features/` — measured safe: `@devcontainers/cli@0.88.0` skips a version
  already in the registry and only advances the floating tags when the new
  version is the max satisfying one, so a run that changes nothing publishes
  nothing. **Nothing is published yet, so there is no migration** — both Features
  keep `0.1.0` and stop moving in lockstep from here. The 40-line inline version
  guard leaves YAML for `tests/features_test.sh`, which takes most of
  `tests/workflow_guards_test.sh` with it: the `awk` that scrapes the guard's
  `run:` block out of the workflow by indentation, and the checks asserting the
  extracted bash iterates a glob and names no Feature, exist only because the
  guard was not callable. `guards_both` stays — whether a publish step is gated
  on both the ref and `!inputs.dry_run` can only be read off the YAML, and it
  guards the one mistake here that cannot be walked back. One guard is **added**,
  covering a hazard the tag trigger was accidentally handling: `devc-bridge`'s
  `FEATURE_VERSION` becomes `DEVC_TOOLS_RELEASE` (it names a release to download
  from, not a Feature version — the two were only ever equal because the rule
  forced it), and publishing checks that release exists. That guard is **why the
  workflow publishes one Feature per matrix job** rather than the collection in
  one command: `features publish ./features` is all-or-nothing, so devc-bridge's
  unmet pin would block `node-nvmrc` — which downloads nothing and pins nothing —
  until a devc release was tagged, reintroducing in CI the exact coupling this
  plan removes. Measured to make that possible: `features publish` accepts a
  single Feature directory and lands on the identical `ghcr.io/<ns>/<id>` ref.
  The cost is recorded, not hidden — every run also pushes a
  `devcontainer-collection.json` describing only what that run packaged, which
  nothing here reads. Explicitly **not** adopted from
  `devcontainers/feature-starter`: `generate-docs` and its documentation PR — its
  table would be generated from the manifest `description` paragraphs and read
  worse than the hand-written ones, and it commits docs _after_ publishing, so
  the README in the published artifact would sit permanently one release behind.
  Verified here: `tests/features_test.sh` (8 checks on this tree, plus a
  synthesized collection covering an empty glob, an `id`/directory mismatch, a
  non-semver `version` and a missing `name` — **all three offenders reported in
  one run**, not just the first), `tests/workflow_guards_test.sh` (5 checks, and
  confirmed to fail when the `Publish` gate is edited down to the ref alone), the
  installer harness (ALL PASS), `install_download_test.sh` against the renamed
  constant, both other Feature harnesses, and `deno fmt --check` (122 files). The
  workflow was parsed as real YAML and its `Discover Features` step **executed**
  against this tree, emitting `["devc-bridge","node-nvmrc"]`; a throwaway
  `features/zz-throwaway/` appeared in both the matrix and the guard with no edit
  to either, which is the walk-don't-enumerate property. Both Features were
  packaged **individually** — the CLI logs `Packaging single feature...` — which
  is the single-Feature mode the per-Feature matrix rests on, and the resulting
  `devcontainer-collection.json` listed only `["node-nvmrc"]`, confirming the
  recorded cost rather than assuming it. **The decoupling itself is pinned by a
  test:** with a `gh` stub reporting _every_ release missing,
  `--feature node-nvmrc --check-release-pins` passes while `--feature devc-bridge`
  fails naming `v0.1.0` — a Feature that fetches nothing cannot be blocked by one
  that does.
  **Not verified here (no Actions):** the workflow has never run. Two things need
  a real dispatch, both in `docs/maintainers/manual-verification.md` §1 and §3 — a dry run
  from `main` showing `node-nvmrc`'s matrix job green beside `devc-bridge`'s
  failing pin guard with `fail-fast: false` holding, and a real publish of
  `node-nvmrc` **with no devc release tagged**, followed by a no-change re-run
  that must print `Version 0.1.0 already exists, skipping` and push nothing.
  Until a stable `v0.1.0` exists, `devc-bridge`'s job is expected to be red; that
  is the pin guard working, and it no longer holds `node-nvmrc` back.
- [feature-node-nvmrc](archived/feature-node-nvmrc.md) — Publish
  `ghcr.io/devc-tools/features/node-nvmrc`: the Node version a workspace pins in
  `.nvmrc`, installed at create time and selected in every interactive shell,
  including on `cd`. The first of the four splits and the only one with **no host
  coupling at all** — it reads the workspace, writes the container, declares no
  mounts — so a bare `{}` is the whole Feature rather than half of it. Copied out of
  `devc/default/scripts/node-setup.sh` and the nvm lines in `bashrc-additions.sh`;
  **both devc copies are untouched and still running**, per the copy-don't-move rule.
  The generalizations that mattered were the ones about not owning the image:
  hardcoded `vscode` becomes `id -u`/`id -g` (whoever the hook runs as), `sudo`
  becomes `command -v sudo` plus `sudo -n` so an image whose sudo wants a password
  fails instantly instead of hanging create on a prompt nobody can answer, and every
  failure mode is graded — **no `.nvmrc` is silent success** (the Feature has to be
  safe to leave enabled in a repo that pins nothing, or the one-line opt-in is
  worthless), **missing nvm warns and exits 0** (failing create over a documented
  prerequisite turns a one-line misconfiguration into a container you cannot open to
  fix it), and **`nvm install` failing is fatal** (a container quietly on the wrong
  Node is worse than one that fails while you are watching). `installsAfter`, not
  `dependsOn`: `dependsOn` would install the upstream node Feature with _this_
  Feature choosing its `version`/`pnpmVersion`/`nvmVersion`, which are exactly what a
  consumer wants to choose, so the prerequisite is documented and only the ordering
  is declared. The manifest's `postCreateCommand` takes no arguments, so `install.sh`
  bakes the four options into the copies it places by rewriting their
  `VAR="${VAR:-default}"` lines and **failing the build if a rewrite does not take** —
  a rename upstream would otherwise leave an option silently unwired with the default
  standing in for whatever the consumer asked for.
  **Three deviations from devc's copy, not two.** The plan specifies two, both
  implemented: the `cd()` override is conditional on nvm having actually loaded (devc
  redefines `cd` unconditionally, which in an image with no nvm leaves every directory
  change calling a missing command), and the block cannot leave a non-zero `$?` at the
  first prompt. The third is the plan being wrong: it copies devc's `cd` one-liner
  verbatim, and that one-liner returns **1 from every `cd` into a directory without a
  `.nvmrc`**, so `cd somewhere && make` silently stops before `make`. That is the same
  wart as the `$?` one the plan does fix, for the same reason (devc's PS1 only colors
  the status), so `cd` now preserves the builtin's status on failure and returns 0 on
  success. Recorded and pinned by tests rather than done quietly.
  Verified here: the offline `nvm_use_test.sh` (31 checks over the `devc:nvm-use`
  block **extracted from the real `install.sh`**, so the test cannot drift from what
  lands in `~/.bashrc`), `tests/workflow_guards_test.sh` (10 checks, now covering the
  new Feature's id/version), `deno fmt --check` (121 files), and — beyond the plan —
  `install.sh` and the installed `post-create.sh` run offline with `SHARE_DIR` and
  `_REMOTE_USER_HOME` in temp dirs, covering all four options, append idempotency and
  all four create-time paths, plus the appended block sourced against the **real** nvm
  in this devcontainer.
  **Not verified here (no Docker):** every `devcontainer features test` scenario. All
  three are written — the autogenerated default is `{}` on a base image with no nvm
  (which is both the hostile case and the design doc's bare-`{}` case), and
  `test/scenarios.json` adds `with_nvmrc` (pinning `20` while the node Feature installs
  `lts`, so "the pinned version won" is observable) and `no_nvmrc` — but none has been
  run. **The plan's one must-measure item is still unmeasured:** the cwd of a
  Feature-declared `postCreateCommand`. What is recorded in
  [design/devc-feature-split.md](design/devc-feature-split.md) open question 1 is a
  **source read**, not a measurement — the CLI computes
  `remoteCwd = remoteWorkspaceFolder || homeFolder` once and passes it to every
  lifecycle hook, Feature-contributed ones included — so `${PROJECT_PATH:-$PWD}` stays
  and the `with_nvmrc` scenario is what will actually settle it, since its first check
  fails if the hook did not find a `.nvmrc` written at the workspace root.
  One change outside this Feature: `test/run-features-test.sh` now stages the whole
  `test/` directory minus itself instead of only `test.sh`, or a `scenarios.json`
  would never reach the command; `devc-bridge`'s copy was updated identically, because
  that file is meant to be byte-identical in every Feature, and `features/README.md`
  documents both the widened staging and the scenario conventions.
- [features-collection](archived/features-collection.md) — Make `features/` a
  real collection before four more Features arrive, rather than a directory that
  happens to contain one. `features publish ./features` already walked the whole
  tree while the version guard read `features/devc-bridge/` literally, so the
  second Feature would have published **unguarded** — the kind of failure nobody
  sees until they pull a Feature whose version disagrees with the tag it shipped
  under. The guard is now one loop over `features/*/devcontainer-feature.json`
  that checks three things per Feature — `id` equals the directory basename
  (`features package` names the artifact from it, and a mismatch otherwise
  surfaces as a baffling packaging error), `version` equals the tag minus its
  `v`, and the baked `FEATURE_VERSION` **only where one exists**, since only
  `devc-bridge` names a release asset to download and a Feature that fetches
  nothing must not be made to invent a version. It reports every offender with
  its directory before exiting, because "which of the five?" is the only question
  a failed release run has to answer, and it **fails on an empty glob**: a guard
  that finds nothing to check must not pass, which is the exact failure mode the
  plan existed to prevent. What deliberately did **not** change is what fires it:
  `on:` is untouched, publishing stays tag-triggered with `dry_run` defaulting
  true, and the version guard stays gated on the ref alone — a dry run against a
  tag should still check. Widening the guard's coverage was the work; widening
  its trigger was not. The staging wrapper for `devcontainer features test` now
  copies the whole Feature directory minus `test/` instead of a per-Feature file
  list, so a Feature shipping `scripts/*.sh` cannot stage an incomplete copy that
  fails deep inside a container build; it is byte-identical between Features and
  meant to be copied unchanged. New `features/README.md` carries the collection
  layout, the one-repo-one-version rule, the published-refs table and the
  no-shared-code / no-host-mounts constraints; the root README's Releasing
  section and `docs/maintainers/manual-verification.md` §3 stop saying "all four" versions
  and say "every Feature under `features/`". `tests/workflow_guards_test.sh`
  gained two offline sections: the guard's `run:` block must name **no** Feature
  id literally and must iterate the collection glob, and every Feature's `id`
  must match its directory with all versions equal — the one-repo-one-version
  rule, checkable without a tag and the thing most likely to rot between
  releases. Nothing about the published `devc-bridge` artifact changes.
  **Not verified here (no Docker):** `bash features/devc-bridge/test/run-features-test.sh`
  against the widened staging copy, left unchecked in the archived plan — what
  was checked is the staged tree itself, via a stub CLI. Everything else was run:
  the harness (10 checks, plus both new sections confirmed to fail when the guard
  is hardcoded or a Feature's version drifts), and the guard's `run:` block
  extracted through a real YAML parse and executed against this tree (passes on
  `v0.1.0`, fails naming `features/devc-bridge` on `v9.9.9`) and against
  synthetic collections covering the empty glob, two Features with and without
  `FEATURE_VERSION`, and all three per-Feature failures at once.
- [devc-bridge-client-download](archived/devc-bridge-client-download.md) — Stop
  resting the devc-bridge Feature's security on `readonly` surviving into
  `docker run --mount`, which the published Feature schema cannot express and the
  CLI honors only as an accident of string passthrough (`generateMountCommand`
  passes a string verbatim but rebuilds an object as `type=,src=,dst=`). Verified
  both ways: the old manifest is **invalid** against the published schema, the new
  one validates. The client mount goes away entirely — the binary is already a
  release asset, so the Feature downloads and checksum-verifies it at build time
  and owns it root-owned in an image layer, which _ends_ the cross-container
  tamper vector instead of blocking it, and drops the host-bridge prerequisite for
  the `devcontainer features test`. The token stays a mount, but not the
  Feature's: `devcontainer.json`'s schema takes `anyOf: [Mount, string]` and defers
  to Docker's `--mount` syntax, so `readonly` is specified there rather than
  accidental — and the Feature now declares **no mounts at all**, retiring the last
  unspecified thing it leaned on (`${localEnv:HOME}` inside a Feature mount).
  **Who declares that mount for devc was the plan's one real error** and stopped
  implementation for a call: the plan assumed an `initialize-command.sh` mkdir that
  `0d46b51` had deliberately deleted, so putting the mount in devc's bundled
  default would have failed _every_ devc create on a bridge-less host. Resolved a
  third way — devc injects it into the config it **materializes**, in zero-config
  mode only, and only when a devc.json opts into the Feature; the bundled default
  and `initialize-command.sh` stay untouched, so `0d46b51` stands and
  `default_config_test.ts:336` passes unchanged. Project-mode users declare the
  mount themselves, like any non-devc project — the one documented asymmetry. The
  devc.json overlay could never carry it (`MOUNT_SPEC_RE` rejects `readonly` for
  the same re-serialization reason), which is what makes injection the only route
  rather than the tidiest. Host-side, `ensureToken` → `resetToken` regenerates
  instead of adopting, closing the token-pinning escalation; since that makes the
  host a _writer_ into a possibly-writable directory and a container can plant a
  symlink there (measured), every token write goes through a same-dir temp +
  `rename`. Host permissions are **not** an alternative: Docker Desktop shares
  through `fakeowner`, where an unprivileged container user overwrites a
  `root:root 0400` file, while the `ro` flag stops even root. Lifts the Docker
  Compose exclusion to a caveat.
  **Not verified here (no Docker, no macOS host):** `devcontainer features test`,
  both devc modes end to end, the compose devcontainer, the live symlink check and
  the dev-override shadowing — all left unchecked in the plan.
- [release-and-installer](archived/release-and-installer.md) — Publish prebuilt
  binaries from a tagged GitHub release and install them with one `curl | sh`, so
  nobody needs Deno to _use_ these tools. Covers `devc` (4 targets), the
  devc-bridge host CLI (macOS) and the Linux container client — the destination
  [devc-bridge-client-mount](archived/devc-bridge-client-mount.md) already fixed.
  Eight plain-binary archives named by Deno's own target triples (one vocabulary
  between the workflow and the installer, not two mappings to keep in step),
  built natively on a runner of each architecture, verified against a
  `checksums.txt`, and installed without `sudo` into `~/.local/bin`. The Linux
  client is arch-matched to the **host**, not the installer's own platform — the
  one selection here that is easy to get backwards, so it is what the installer
  tests lead with. Both `devc-bridge` binaries gained a `VERSION` and
  `version`/`--version`/`-V`, which is what makes each build job's smoke test an
  assertion rather than a formality; the version guard requires all three
  `VERSION` consts to agree and, on a tag, to equal it — **strict equality, so a
  `v0.1.0-rc.1` tag needs `VERSION` to read `0.1.0-rc.1`**, documented in the
  root README's new Releasing section. `install.sh` ships as a release asset with
  the tag stamped in, not from `main`, so the `latest/download` URL always serves
  the script that release was tested with.
  **The release workflow has never been run against a real tag — or at all.**
  There is no Actions access, no macOS host and no Docker here, so what was
  verified is the workflow's own `run:` steps, extracted from the parsed YAML and
  executed against the real tree: the version guard (passing on `v0.1.0`, failing
  on `v9.9.9`, and synthesizing a version on a branch ref for `dry_run`), the
  smoke test, the archive step, and the publish job's collect/checksums and
  install.sh stamping. All four targets were cross-built locally through the new
  `build:release` tasks, yielding exactly the eight expected archives with the
  right architecture in each (ELF `e_machine`, Mach-O `cputype`) and mode 0755
  surviving tar; `sha256sum -c` passed on the generated `checksums.txt`, and a
  missing or extra asset each fails the collect step. Then the **stamped**
  `install.sh` was run end to end against those archives over `file://` and
  installed working binaries. A new `tests/install_test.sh` (34 cases, offline,
  `uname` stubbed on PATH so the real detection code runs) pins the triple→asset
  mapping for all four platforms, the four failure paths, all three
  version-resolution sources, the `DEVC_TOOLS` knobs, the PATH warning and
  upgrade-in-place; it also greps the workflow's spelled-out asset list, so the
  installer and the workflow cannot drift apart on a name silently. Left for a
  human, in the order that answers the most: a `workflow_dispatch` **dry run**
  (the only thing that can tell us whether `ubuntu-24.04-arm` is available to
  this repo, and the first time the macOS signing and the `macos-14` arm64 smoke
  test run at all), then a prerelease tag, then installing it on a Mac to confirm
  `devc-bridge start` from the installed binary with no `deno` on PATH and a
  container `ping` through the host-matched client.

- [devc-bridge-tray-decouple](archived/devc-bridge-tray-decouple.md) — Make
  `devc-bridge start` run the bridge as a plain detached background process: no
  `.app`, no `deno desktop`, no LaunchServices, with the menu-bar tray demoted to
  an opt-in extra behind `run --tray`. This is what makes the host binary
  shippable — a compiled binary's `start` used to shell out to
  `deno desktop … main.ts` with a cwd derived from `Deno.mainModule`, which in a
  compiled binary is a virtual `/tmp/deno-compile-*` path, and it needed a `deno`
  on PATH that a released binary must not assume. `start` now relaunches _the
  program it was invoked as_ with the `run` subcommand, detached; one helper
  returns that argv for both modes, keyed off `Deno.build.standalone` — **not** a
  path probe, because a compiled binary can stat its own virtual `main.ts` even
  though nothing it spawns can reach it. Nothing of substance is lost: `core.ts`
  owns the server, dispatch and keepawake, and `tray.ts` already degraded
  headless when `Deno.Tray` is absent. `serve.ts` is deleted — bare `run` is what
  it was — and its opt-in keepawake resolves toward `Config`, which always
  configures it. The settings file goes too: it existed only because `open -g`
  started the tray under launchd without the shell's environment, and a detached
  child inherits that environment directly.
  Verified here, all on Linux with no GUI, which is itself the result: the
  compiled binary's `start`/`status`/`restart`/`stop` on a PATH with **no
  `deno`** (the case that blocked shipping), a `ping` from the client arming and
  expiring a stub keepalive with `status` reporting `active: caffeinate`,
  `DEVC_BRIDGE_KEEPAWAKE_IDLE_MS` taking effect through the inherited environment
  with no `settings.json` written, `run --tray` coming up (headless, as it must
  without `Deno.Tray`), and a new 10-test host suite covering the relaunch argv
  in both modes plus `start`'s detach-and-wait contract. **One real bug was found
  by validating rather than assuming:** `nohup`'s SIG_IGN does not survive Deno's
  own signal setup, so the daemon died when the terminal that started it closed —
  fixed with an explicit SIGHUP listener and pinned by a test. Left for a human,
  all macOS-only: the real `caffeinate(8)`/`pmset` assertions, a container→host
  `ping`, and whether a menu-bar icon actually appears under `deno task dev`
  (this container's `deno desktop` never executes the bundle it builds). Also
  updated [release-and-installer](archived/release-and-installer.md) in the same change,
  as planned: its first checklist item and both `.app` assets are gone (ten
  archives → eight) and its decisions 5 and 6 are marked withdrawn.

- [devc-bridge-feature](archived/devc-bridge-feature.md) — Repackage the container half
  of devc-bridge as a published devcontainer Feature, so any project (devc or
  not) opts in with one line, and devc's bundled config consumes the same
  Feature instead of carrying its own mounts — one mechanism, not two. Two
  assumptions were tested rather than assumed, with a throwaway Feature under
  `test/`: `${localEnv:HOME}` **is** substituted in Feature mounts, and a mount
  written as a **string** is passed through verbatim so `readonly` survives
  (`RW=false`), while the object form is re-serialized and drops it. The string
  form is unspecified by the published schema, so the probe is kept as a
  regression harness. Features cannot declare `initializeCommand`, so the
  Feature cannot create its own mount sources: standalone users must install the
  host bridge first (documented), while devc keeps its own host-side hook and
  stays inert-when-absent. Docker Compose is out of scope — the string form
  emits the wrong syntax there — which is why the pidfile also moves out of
  `run/`, making a writable token mount harmless rather than a way to feed
  `devc-bridge stop` an arbitrary PID.
  Merged. Verified here: `deno task check`/`test` (269/269) and repo-wide
  `deno fmt --check` clean, the Feature's `install.sh` symlink harness (moved
  from devc's tests and retargeted) passing all five cases, devc's other four
  shell harnesses unchanged, and a new unit test pinning the two mounts to the
  **string** form with `readonly`. Left for a human, all needing Docker or a
  real host: the `devcontainer features test` scenario (written, not run), a
  standalone non-devc project reaching `pong`, a devc project with no
  duplicate-mount error, the two failed `touch`es, the never-installed-bridge
  difference between the devc and standalone paths, live client healing, and
  `stop` against the moved pidfile. **The Feature must be published before
  devc's bundled config is used**, this repo's own container included: that
  config is materialized into a cache dir, so it can only reference a published
  ref. Deviations recorded in the archived plan: `:0` rather than `:1` (a 0.1.0
  publish has no `1` tag), and a staging wrapper for `devcontainer features
  test`, which insists on a `src/`+`test/` collection layout that
  `features publish` does not.
  **Partly superseded — two of this plan's decisions were reversed after it
  landed** (`b513800`, `0d46b51`), so read the paragraphs above as history:
  1. **devc's bundled config does _not_ consume the Feature.** Putting a Feature
     ref in the bundled default made every `devc up` anywhere depend on that ref
     resolving — so an unpublished (or renamed, or yanked) Feature breaks devc
     for everyone, and it broke it immediately, since nothing was published.
     devc-bridge is now opt-in via `additionalFeatures` in a user-level
     `~/.config/devc/devc.json` or a project-level `devc.json`, which the
     overlay already supported. `devc/tests/default_config_test.ts` asserts the
     **absence** of the Feature from the default; the test covering the
     Feature's own readonly string mounts is unchanged.
  2. **devc no longer pre-creates the mount sources.** The
     `devc:bridge-placeholder` fence in `initialize-command.sh` (and
     `devc/tests/initialize_command_test.sh` with it) is deleted: a host that
     never uses the bridge should not carry directories for it, and the host
     bridge seeds `~/.config/devc-bridge/` itself on `start`
     (`devc-bridge/host/config.ts`). So the "devc stays inert / standalone
     fails" asymmetry above is gone — installing the host bridge first is now
     the same prerequisite for everyone, which is what "one mechanism" should
     have meant in the first place.

     Unchanged by this: the Feature itself, its mounts, and the requirement to
     publish it before any `ghcr.io/...` ref resolves. Pre-publish testing goes
     through a project whose own `.devcontainer/devcontainer.json` references
     `./features/devc-bridge` — a relative local path resolves against that
     file's folder, and needs no overlay and no registry.

- [devc-bridge-client-mount](archived/devc-bridge-client-mount.md) — Ship the devc-bridge
  container client by **read-only bind mount** from devc's bundled
  `devcontainer.json`, so every devc container gets it with no per-project
  wiring — the current `.devc/devc-post-create.sh` builds from source that only
  exists in this repo, so it cannot be the distribution mechanism. The mounts
  must live in `devcontainer.json` rather than a `devc.json` overlay because
  only verbatim string mounts there can carry `readonly`. Mounts the client's
  _directory_ (a file mount pins the inode, so a rebuilt client would go stale)
  into devc's namespace, plus an unconditional PATH symlink that heals the
  moment the host builds the client — shell-init healing does not work, since
  devc's `~/.bashrc` additions sit after Ubuntu's non-interactive guard and
  `devc claude` runs `bash -lc`. A host-side placeholder keeps the dangling link
  self-explanatory. Nothing is built on the fly: the mount source is a
  destination that the release installer (typical user) or `deno task build:client`
  (dev) writes to, so `start` needs no embedded source, arch derivation or
  build-failure handling. Also hardens the existing `run/` mount to `readonly`,
  which closes a live issue: it is writable today, and `stop` `Deno.kill`s
  whatever PID a container can write into `run/tray.pid`. **Requires migration**
  — this repo's overlay mounts the same target (Docker fails on duplicate mount
  points) and its `.devc/devc-post-create.sh` is deleted, leaving devc-tools
  consuming the bridge like any other project.
  Merged and in use; its remaining end-to-end checks were deliberately not run
  standalone, because [devc-bridge-feature](archived/devc-bridge-feature.md) replaces
  this mechanism and re-tests the same behaviors more thoroughly.

- [devc-project-post-create-hook](archived/devc-project-post-create-hook.md) —
  Restore the project create-time hook as `devc-post-create.sh`, found at
  `.devc/` then `.devcontainer/` (first-hit-wins, the overlay's own order) and
  run last by `post-create.sh` via a new `scripts/project-hook.sh` step.
  `devc-container-feature` dropped the old hook because the top-level
  `postCreateCommand` was then free; `devc-drop-feature` gave that slot back to
  devc's own baseline and its `post-create.user.sh` replacement never shipped,
  leaving **zero-config projects with no create-time extension point at all** —
  the overlay cannot express a command, since only three keys have a
  `devcontainer up` flag and adding one would mean rewriting the project's
  `devcontainer.json`. A script the baseline _calls_ composes additively by
  construction, so the "does this override `devcontainer.json`?" question never
  arises. Deliberate change from the old behavior: **existence selects,
  executability is enforced** — a present-but-non-executable hook (or a dangling
  symlink) fails the create naming the path instead of being silently skipped,
  and never falls through to the other location. The fence the shell test
  extracts encloses the whole body including `set -e` and the `cd`; putting them
  outside it let the block pass without them, which the tests caught. Verified
  end-to-end without a rebuild: the step discovered this repo's own hook, built
  and installed the `devc-bridge` client, and `devc-bridge ping test` returned
  `pong` on the client's built-in defaults — which also confirms the `containerEnv`
  key deleted from `.devc/devc.json` was pure redundancy (the overlay never
  supported it; it warned and dropped it). Then confirmed on a **real rebuild**:
  the client is installed by `postCreateCommand` → `post-create.sh` →
  `project-hook.sh` → `.devc/devc-post-create.sh` (its mtime falls after PID 1's
  start, so it is the hook's work, not the earlier direct run), `ping` returns
  `pong`, and the project still has no `.devcontainer/` — zero-config extension
  works end to end. One pre-existing unrelated test failure
  (`jsonc_edit_test.ts:111`) is unchanged.

- [devc-mounts-to-overlay](archived/devc-mounts-to-overlay.md) — The wizard's
  two managed mount fences (`devc:source`, `devc:skills`) now live in the
  project's `devc.json` overlay instead of the tracked `devcontainer.json`.
  `devc config` writes an existing overlay in place, else creates
  `.devcontainer/devc.jsonc` (or `.devc/devc.jsonc` when the project has no
  `.devcontainer/`) — and no longer writes or scaffolds `.devcontainer/` at all,
  so the standalone invariant is structural rather than conventional. Mount
  specs are re-serialized to the exact form `devcontainer up --mount` accepts
  and validated against the CLI's own regex at load, which drops `readonly` and
  `consistency`: neither is expressible, and every workaround costs `SYS_ADMIN`
  (Docker's default seccomp profile fixes the `mount` allowance at create time,
  so even `docker exec --privileged` cannot restore it) — the archived plan
  records the full investigation. Verified live: `devcontainer up` accepted the
  emitted spec, `devc mounts` listed it `rw`, and a hand-written `readonly`
  overlay mount fails the command naming the file, index and field. No
  migration by design — **the old fences in this repo's
  `.devcontainer/devcontainer.json` still need deleting by hand** (until then
  `~/code/thirdparty/agent-tools` is mounted twice, at two different targets).
  Two pre-existing test failures (`default_config_test.ts:654`,
  `jsonc_edit_test.ts:111`) are unrelated and unchanged.

- [devc-attach-exit-code](archived/devc-attach-exit-code.md) — Stop crashing
  on detach: `attachToContainer` now resolves to the attached shell/command's
  own `docker exec` exit code (e.g. 130, an ordinary signal-driven shell exit)
  instead of throwing on any non-zero code, mirroring `execInContainer`'s
  existing contract; `main.ts`'s `attach()` wraps the call in try/catch,
  exiting with that code on success or printing `devc: …` + exit 125 on a
  real infra failure, matching `exec`'s pattern exactly. `devc/README.md`'s
  `attach`/`claude` bullet documents the same contract the `exec` bullet
  already did. `deno check`/`deno fmt --check`/`deno lint` are clean (30
  pre-existing, unrelated `no-import-prefix` lint findings elsewhere in the
  repo are unchanged by this work). The plan's live-Docker validation steps
  (attaching to a real container and observing `exit`/`exit 130`/a non-zero
  `devc claude` exit/an infra-failure `PATH` case/`--build`+`--no-clear`
  regression) were **not run** — no Docker available in this environment —
  and are left unchecked in the archived plan for a human to verify.

- [devc-bridge-keepawake](archived/devc-bridge-keepawake.md) — Activity-driven
  caffeinate: a reserved `ping` builtin in the bridge server starts the
  allowlisted `caffeinate` script on the first ping and stops it after a
  configurable idle timeout (default 5 min — must exceed the longest ping gap
  from long tool runs and permission prompts). Deliberately minimal: a
  re-armed `setTimeout` in a new `host/keepawake.ts` is the whole reaper, the
  existing state-dir marker still drives the tray ○/●, and `main.ts` and the
  client are unchanged. The tray's only change is an async `shutdown` that
  awaits `server.close()` so quitting never leaks a started `caffeinate`.
  Config (`DEVC_BRIDGE_KEEPAWAKE_COMMAND`/`_IDLE_MS`) is always-on for the
  tray; the headless `serve.ts` keeps `ping` opt-in (only enabled when one of
  those vars is set) so §A can test the unconfigured fall-through too.
  §A (in-container) validation fully passes: ping round-trip, start/no-double-
  start/expiry/re-arm/gap-reset, unauthorized-doesn't-arm, `close()` awaits
  stop, fall-through when unconfigured, and the full existing regression
  table. §B (macOS/GUI: real `pmset` assertions, tray icon, a real Claude
  session) was **not run** — no macOS host available in this environment —
  and is left unchecked in the archived plan for a human to verify.

- [devc-config-overlay](archived/devc-config-overlay.md) — Reintroduce a
  `devc.json` overlay (`mounts`/`additionalFeatures`/`remoteEnv` →
  `--mount`/`--additional-features`/`--remote-env`) that merges onto whichever
  base config is in play, in project mode as well as zero-config — the reference
  implementation only ever consulted it when the project had no
  `devcontainer.json`. Adds a user-level `~/.config/devc/devc.json` applying to
  every project, and a sparse `~/.config/devc/templates/` that overrides bundled
  assets per file and is re-applied every run, so a devc upgrade keeps shipping
  its new defaults.

- [devc-init-command](archived/devc-init-command.md) — Add a non-interactive
  `devc init [PATH]` that scaffolds the bundled default `.devcontainer/` into a
  project verbatim — the same files `devc config` writes on first creation,
  minus the wizard and minus the two managed mount fences. Refuses to clobber an
  existing config, and never triggers the first-run global-config wizard.

- [devc-picker-free-navigation](archived/devc-picker-free-navigation.md) — Make
  the configured roots a shortcut list rather than a boundary: `←` walks to the
  real parent everywhere and wraps to the shortcut list at `/`, so any folder
  can be picked. Roots stay unselectable. Because that makes out-of-root
  worktrees reachable, `resolveWorktree` stops calling them invalid and instead
  mirrors both the worktree's and the primary `.git`'s container targets from a
  shared base — the configured root when it holds the primary, else their common
  ancestor (what the devcontainer CLI does for a worktree project).

- [devc-picker-derived-mounts](archived/devc-picker-derived-mounts.md) — Show
  the auto-added primary repo `.git` mount in the source picker's
  `Source Folders` list the moment its worktree is picked, marked `◎` and inert
  (the picks cursor skips it) so it cannot be unticked while a worktree
  requiring it is picked. One shared helper backs both the picker display and
  the written fence, so they cannot disagree (introduced here as
  `impliedPrimaryMounts`; since replaced by `resolvePickedMounts` — see
  [devc-picker-free-navigation](archived/devc-picker-free-navigation.md)).
  Display-only: the fence contents are unchanged.

- [devc-wizard-modernize](archived/devc-wizard-modernize.md) — Replace the
  full-screen sidebar wizard (mnemonic `N`/`B`/`A` keys) with a modern inline
  sequential flow plus a multi-select, type-to-filter folder picker, zero new
  dependencies, on the existing `tui/term.ts`+`tui/keys.ts`.

- [devc-wizard-screens](archived/devc-wizard-screens.md) — Re-skin the
  folder-picker screens to the mockups in `.plans/design/wizard/` (screen
  banner, Title Case section headings, no mid divider, `>` filter line, `◎`
  pinned marker), and retire the superseded sidebar/step-table wizard
  description in the design doc.

- [devc-build-command](archived/devc-build-command.md) — Add a top-level
  `devc build` (recreate the container, `--no-cache` to drop the layer cache)
  and make `devc config` change-aware: it prompts for a rebuild only when the
  apply actually altered `devcontainer.json`, so toggling folders back to their
  original state prints "no changes" instead.

- [devc-drop-feature](archived/devc-drop-feature.md) — Remove the local
  devcontainer Feature entirely; deliver the baseline via the bundled Dockerfile
  (build-time) + a top-level `postCreateCommand` running
  `scripts/post-create.sh` (create-time), so zero-config and `devc config`
  projects share one transform-free `.devcontainer/` shape. Composition is
  preserved by the developer editing the project's own `post-create.sh` — the
  `post-create.user.sh` hook that plan proposed was dropped before it shipped,
  and no such file exists. Publishing a standalone OCI feature is explicitly
  dropped as a goal.

- [devc-worktree-mounts](archived/devc-worktree-mounts.md) — Worktree-aware
  `devc config` bind mounts: keep the source target's sub-path relative to the
  configured code root, and for a picked git worktree also mount the primary
  repo's `.git` at the mirror location (only when the worktree uses relative
  paths and the primary lives under the same root). Invalid worktrees are
  flagged live in the folder picker and skip the primary mount.

- [devc-container-feature-fix](archived/devc-container-feature-fix.md) — Fix
  zero-config `devc up`: a local Feature can't load from devc's out-of-tree
  bundled config, so the bundled default carries its baseline itself (Dockerfile
  build-time + top-level postCreateCommand runtime) while `devc config` projects
  keep the composable Feature. Also drops in-container tmux.

- [devc-help-output](archived/devc-help-output.md) — Clap-style
  `--help`/`--version`: structured top-level help with a `Commands:` list,
  `-V`/`--version`, and per-command `devc <cmd> --help` blocks (verbatim from
  the design doc), in a new pure `help.ts` module.

- [devc-config-wizard](archived/devc-config-wizard.md) — The four-step
  `devc config` project wizard writing `.devcontainer/` via two comment-fenced
  mount blocks (`devc:source`/`devc:skills`) over the kept `jsonc_edit.ts`;
  opt-in per-folder skills with a remembered last-selection seed.
- [devc-global-config](archived/devc-global-config.md) — Global user config
  (`codeRoots`/`skillsRoots` at `~/.config/devc/config.json`), first-run flow,
  and the reusable step-based wizard TUI shell (reusing
  `tui/term.ts`+`tui/keys.ts`) with the Global config step.
- [devc-container-feature](archived/devc-container-feature.md) — Repackage the
  baseline setup (Claude CLI, `.claude` volume/symlink, shell additions) as a
  custom devcontainer Feature so a project's own top-level `postCreateCommand`
  composes instead of clobbering it; make skills opt-in in the zero-config
  default.
- [devc-lifecycle-core](archived/devc-lifecycle-core.md) — Replace the
  fence-based tool with the container-lifecycle CLI
  (`up`/`attach`/`claude`/`exec`/`mounts`/`stop`/`down`/`status`) + bundled
  default, ported from the reference `@devcontainers/cli`+`docker`
  implementation (tmux-attach and `.devc` overlay dropped).
- [devc-tui-home-paths](archived/devc-tui-home-paths.md) — Home directory
  support: expand `~`/`$HOME` in host-side config values, and write mount
  `source=` paths under home as `${localEnv:HOME}/...`.
- [devc-tui-host-folder-paths](archived/devc-tui-host-folder-paths.md) — Fix the
  `devc-tui:folders` fence, which writes container paths into a workspace file
  VS Code opens on the host: write host paths relative to the workspace file,
  and move the selection read-back with them.
- [devc-tui-folder-tree](archived/devc-tui-folder-tree.md) — Make the
  interactive tree mirror the scanned directory layout: worktree groups shown in
  place instead of re-parented under their primary, collapsed by default, and
  the fold column reserved for fold state.
- [devc-tui-ui](archived/devc-tui-ui.md) — The interactive checkbox folder tree
  on top of the core: scrollable tri-state tree, filter, skills section, writing
  through the same apply path as the CLI.
- [devc-tui-core](archived/devc-tui-core.md) — New `devc-tui/` tool: scan a
  configured root for repos and worktrees, and toggle them as bind mounts in
  `.devcontainer/devcontainer.json` plus folders in the `.code-workspace`, via
  comment-fenced managed blocks. Headless CLI + tests.
- [host-command-bridge](archived/host-command-bridge.md) — Loopback-TCP + token
  bridge letting a devcontainer invoke allowlisted host scripts (e.g.
  `caffeinate`), with a Deno Desktop menu-bar tray showing idle/active state.
- [host-lifecycle-cli](archived/host-lifecycle-cli.md) — Single self-contained
  `devc-bridge` executable with `start`/`stop`/`status`/`restart` background
  lifecycle and zero-setup config/command seeding.

## Development Phases

| Phase                                                                                                               | Plan                                                                               | Status      |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------- |
| Host command bridge (socket server + client + tray)                                                                 | [host-command-bridge](archived/host-command-bridge.md)                             | complete    |
| Host `devc-bridge` lifecycle CLI + zero-setup seeding                                                               | [host-lifecycle-cli](archived/host-lifecycle-cli.md)                               | complete    |
| devc-tui core — scan, model, fenced-region file surgery                                                             | [devc-tui-core](archived/devc-tui-core.md)                                         | complete    |
| devc-tui interactive UI — checkbox project tree                                                                     | [devc-tui-ui](archived/devc-tui-ui.md)                                             | complete    |
| devc-tui tree reshape — folder tree, collapsed by default                                                           | [devc-tui-folder-tree](archived/devc-tui-folder-tree.md)                           | complete    |
| devc-tui workspace folders — host paths, not container paths                                                        | [devc-tui-host-folder-paths](archived/devc-tui-host-folder-paths.md)               | complete    |
| devc-tui home directory support — `$HOME` in config, `${localEnv:HOME}` in mounts                                   | [devc-tui-home-paths](archived/devc-tui-home-paths.md)                             | complete    |
| devc lifecycle core — container commands + bundled default (ported)                                                 | [devc-lifecycle-core](archived/devc-lifecycle-core.md)                             | complete    |
| devc baseline as a devcontainer Feature — composable postCreate                                                     | [devc-container-feature](archived/devc-container-feature.md)                       | complete    |
| devc global config + wizard TUI foundation                                                                          | [devc-global-config](archived/devc-global-config.md)                               | complete    |
| devc config wizard — project `.devcontainer/` via managed fences                                                    | [devc-config-wizard](archived/devc-config-wizard.md)                               | complete    |
| devc help output — clap-style `--help`/`--version` + per-command help                                               | [devc-help-output](archived/devc-help-output.md)                                   | complete    |
| devc container baseline fix — out-of-tree Feature + drop in-container tmux                                          | [devc-container-feature-fix](archived/devc-container-feature-fix.md)               | complete    |
| devc wizard modernize — inline sequential flow + multi-select folder picker                                         | [devc-wizard-modernize](archived/devc-wizard-modernize.md)                         | complete    |
| devc worktree-aware mounts — root-relative source targets + primary `.git` mount                                    | [devc-worktree-mounts](archived/devc-worktree-mounts.md)                           | complete    |
| devc `~/.claude` seed dir — one read-only directory bind, symlinked in postCreate                                   | [devc-claude-seed-dir](archived/devc-claude-seed-dir.md)                           | complete    |
| devc `init` command — scaffold the bundled default `.devcontainer/` into a project                                  | [devc-init-command](archived/devc-init-command.md)                                 | complete    |
| devc drop Feature — Dockerfile + top-level `postCreateCommand`; `scripts/` + user hook                              | [devc-drop-feature](archived/devc-drop-feature.md)                                 | complete    |
| devc `build` command + change-aware `config` rebuild prompt                                                         | [devc-build-command](archived/devc-build-command.md)                               | complete    |
| devc wizard screens — picker chrome per `.plans/design/wizard/` mockups                                             | [devc-wizard-screens](archived/devc-wizard-screens.md)                             | complete    |
| devc picker derived mounts — implied primary `.git` shown in the picks list                                         | [devc-picker-derived-mounts](archived/devc-picker-derived-mounts.md)               | complete    |
| devc picker free navigation — roots as shortcuts + worktree mirror base                                             | [devc-picker-free-navigation](archived/devc-picker-free-navigation.md)             | complete    |
| devc config overlay — `devc.json` in both modes + user template layer                                               | [devc-config-overlay](archived/devc-config-overlay.md)                             | complete    |
| devc-bridge keepalive — `ping` builtin + idle-timeout caffeinate                                                    | [devc-bridge-keepawake](archived/devc-bridge-keepawake.md)                         | complete    |
| devc attach exit-code handling — stop crashing on non-zero `docker exec`                                            | [devc-attach-exit-code](archived/devc-attach-exit-code.md)                         | complete    |
| devc mounts to overlay — wizard fences move into `devc.json`, out of `devcontainer.json`                            | [devc-mounts-to-overlay](archived/devc-mounts-to-overlay.md)                       | complete    |
| devc project post-create hook — restore `devc-post-create.sh` for zero-config projects                              | [devc-project-post-create-hook](archived/devc-project-post-create-hook.md)         | complete    |
| devc-bridge client by read-only mount — every container, no per-repo build                                          | [devc-bridge-client-mount](archived/devc-bridge-client-mount.md)                   | complete    |
| devc-bridge as a devcontainer Feature — one opt-in line, one mechanism                                              | [devc-bridge-feature](archived/devc-bridge-feature.md)                             | complete    |
| devc-bridge tray decoupling — headless by default, tray as an add-on                                                | [devc-bridge-tray-decouple](archived/devc-bridge-tray-decouple.md)                 | complete    |
| releases + installer — GH Action builds every binary; `curl \| sh` installs them                                    | [release-and-installer](archived/release-and-installer.md)                         | complete    |
| `features/` as a real collection — guard and test every Feature, not just the bridge                                | [features-collection](archived/features-collection.md)                             | complete    |
| `node-nvmrc` Feature — `.nvmrc` install at create, `nvm use` on `cd`                                                | [feature-node-nvmrc](archived/feature-node-nvmrc.md)                               | complete    |
| Features version independently — unpin the collection from the repo tag                                             | [feature-independent-versions](archived/feature-independent-versions.md)           | complete    |
| `shell-dirs` Feature — sourced `*.sh` layers; devc keeps the read-only user layer                                   | [feature-shell-dirs](archived/feature-shell-dirs.md)                               | complete    |
| `bash-config` Feature — two fixed dirs, static blocks; supersedes `shell-dirs`                                      | [feature-bash-config](archived/feature-bash-config.md)                             | complete    |
| `bash-config` 0.2.0 — `~/.bashrc` only; the login profile half dropped entirely                                     | [feature-bash-config-bashrc-only](archived/feature-bash-config-bashrc-only.md)     | complete    |
| `git-container-config` Feature — container-scope git settings; identity stays devc's                                | [feature-git-config](archived/feature-git-config.md)                               | complete    |
| `agents` Feature — agent CLIs + `~/.claude` wiring; seed stays devc's (renamed from `claude-config`)                | [feature-claude-config](archived/feature-claude-config.md)                         | complete    |
| `project-hook` Feature — runs the project's own `devc-post-create.sh` at create                                     | [feature-project-hook](archived/feature-project-hook.md)                           | complete    |
| devc injects `devc-config` — the baseline reaches project-mode containers too (renamed from `project-hook`)         | [devc-inject-project-hook](archived/devc-inject-project-hook.md)                   | complete    |
| `node-nvmrc` 0.2.0 — `containerEnv` PATH pin for every process; drop the `cd` hook                                  | [feature-node-nvmrc-container-wide](archived/feature-node-nvmrc-container-wide.md) | complete    |
| devc surfaces the container's agent to Herdr — rotating `HERDR_AGENT` sidecar                                       | [herdr-agent-sidecar](archived/herdr-agent-sidecar.md)                             | complete    |
| Keepawake ping telemetry — measure inter-ping gaps before touching the idle timeout                                 | [keepawake-ping-telemetry](keepawake-ping-telemetry.md)                            |             |
| devc auto-mounts the host's devc-bridge client read-only into bridge-enabled containers                             | [devc-bridge-client-auto-mount](archived/devc-bridge-client-auto-mount.md)         | complete    |
| devc-bridge agent help — local `help`/guide, real `git-doctor` transport probe, BrokenPipe-safe client              | [devc-bridge-agent-help](archived/devc-bridge-agent-help.md)                       | complete    |
| devc-bridge `git-push` over HTTPS with gh's credential — one host setup                                             | [devc-bridge-push-via-gh](archived/devc-bridge-push-via-gh.md)                     | complete    |
| `@devc-tools/core` version bump script — keeps the consumer deno.lock files in step                                 | [core-version-bump-script](archived/core-version-bump-script.md)                   | complete    |
| devc-bridge `pr-request-review` — ask Copilot to re-review the current head                                         | [bridge-pr-request-review](archived/bridge-pr-request-review.md)                   | complete    |
| devc-bridge `gh-*` capability and command names, `--bridge-allow gh`, GitHub-only push                              | [bridge-gh-capabilities](archived/bridge-gh-capabilities.md)                       | complete    |
| devc-bridge Copilot review-loop gaps — review body, timeline-sourced `pending`, policy refusal exit codes           | [bridge-copilot-review-gaps](archived/bridge-copilot-review-gaps.md)               | complete    |
| devc Feature lockfile — `devc lock` on demand; project-mode starts honor an existing lock                           | [devc-feature-lockfile](devc-feature-lockfile.md)                                  |             |
| `headless-vscode` Feature — Electron libraries + headless VS Code launcher over `xvfb`                              | [feature-headless-vscode](feature-headless-vscode.md)                              |             |
| `agents` `updateToolsOnStart` — update installed agent CLIs at container start                                      | [agents-update-tools-on-start](archived/agents-update-tools-on-start.md)           | complete    |
| devc repo overlay — one `devc.jsonc` per git repo, shared by its worktrees                                          | [devc-repo-overlay](archived/devc-repo-overlay.md)                                 | complete    |
| devc-bridge pin hardening — refuse the default branch; refresh revokes instead of moving the pin                    | [bridge-pin-hardening](archived/bridge-pin-hardening.md)                           | complete    |
| devc-bridge multi-repo pins — `--bridge-repo PATH`, v2 policy, `--repo` selector                                    | [bridge-multi-repo-pins](archived/bridge-multi-repo-pins.md)                       | complete    |
| devc-bridge worktree extra repos — linked worktrees in `--bridge-repo`, same-repo pins, mirror lock, trap race fix  | [bridge-worktree-extra-repos](archived/bridge-worktree-extra-repos.md)             | complete    |
| `devc web` — browser UI for in-container Herdr sessions over `docker exec`                                          | [devc-web](archived/devc-web.md)                                                   | complete    |
| `devc web` Golden Layout tiling — drag/drop, stacks, nesting                                                        | [devc-web-golden-layout](archived/devc-web-golden-layout.md)                       | complete    |
| `devc web` sidebar — resizable and hideable                                                                         | [devc-web-sidebar-resize](archived/devc-web-sidebar-resize.md)                     | complete    |
| `devc web` copy on select — plain drag copies via `pane.selection.read`                                             | [devc-web-copy-on-select](archived/devc-web-copy-on-select.md)                     | complete    |
| `devc web` tasks — a host-side task list, sent one-way to an agent with a known session id                          | [devc-web-tasks](archived/devc-web-tasks.md)                                       | complete    |
| `devc web` task actions — new task from a folder, send/delete icons on task rows, dialog focus ring                 | [devc-web-tasks-actions](archived/devc-web-tasks-actions.md)                       | complete    |
| `devc web` worktree git marks — local fetch timeout, per-folder broadcast, `?` with the reason                      | [devc-web-worktree-git-marks](archived/devc-web-worktree-git-marks.md)             | complete    |
| `devc web` empty Pinned hidden; task dialog: Save primary, send icons in header                                     | [devc-web-pinned-hide-save-primary](archived/devc-web-pinned-hide-save-primary.md) | complete    |
| `devc web` task default — a pin in the task dialog sets the default project, repo and agent                         | [devc-web-task-default](archived/devc-web-task-default.md)                         | complete    |
| `devc web` grouped tasks — one collapsible node per project + repo route, `not routed` last                         | [devc-web-tasks-grouped](archived/devc-web-tasks-grouped.md)                       | complete    |
| `devc web` sidebar Collapse all — on the Tasks and Containers headings, at every level                              | [devc-web-sidebar-collapse-all](archived/devc-web-sidebar-collapse-all.md)         | complete    |
| `devc web` workspace paths — repo rows under `/workspaces`, window title, Files shortcuts                           | [devc-web-workspace-paths](archived/devc-web-workspace-paths.md)                   | complete    |
| `devc web` projects — list stopped projects; start, stop, pin from the page                                         | [devc-web-projects](archived/devc-web-projects.md)                                 | complete    |
| `devc web` files — a Files node browses each container's filesystem and opens files in `$EDITOR`                    | [devc-web-files](archived/devc-web-files.md)                                       | complete    |
| devc container connection — one `docker exec` path with `remoteEnv` for the CLI and devc web                        | [devc-container-connection](archived/devc-container-connection.md)                 | complete    |
| devc-desktop on Electron — one window with devc web and a host terminal                                             | [devc-desktop-electron](archived/devc-desktop-electron.md)                         | complete    |
| git-protect live check — `devc status` and the bridge read the container's mountinfo                                | [git-protect-live-check](git-protect-live-check.md)                                |             |
| `devc web` editable viewer — file tiles edit and save through `write_file`                                          | [devc-web-editable-viewer](archived/devc-web-editable-viewer.md)                   | complete    |
| devc-desktop host cd — the host terminal's right-click `cd`s to devc web's active pane folder                       | [devc-desktop-host-cd](archived/devc-desktop-host-cd.md)                           | complete    |
| bridge skip unpinnable repos — pin the candidates that pass, error only when none do                                | [bridge-skip-unpinnable-repos](archived/bridge-skip-unpinnable-repos.md)           | complete    |
| `devc web` agent sessions — a Sessions node per container lists and resumes recent agent sessions                   | [devc-web-agent-sessions](archived/devc-web-agent-sessions.md)                     | complete    |
| devc-bridge read tier — `gh-pr-read`/`gh-pr-files`, `gh-pr-viewed`, `bridgeDefaultAllow` in config.json             | [bridge-read-tier-defaults](archived/bridge-read-tier-defaults.md)                 | complete    |
| devc-bridge PR grant split — read vs write, `gh-pr-reply`, any-thread resolve + `gh-pr-resolve-copilot`             | [bridge-pr-grant-split](archived/bridge-pr-grant-split.md)                         | complete    |
| devc web PR review — sidebar PR tree + Viewed, diff tiles with threads, all through the container's bridge          | [devc-web-pr-review](archived/devc-web-pr-review.md)                               | complete    |
| devc web sidebar scale fixes — Tasks section, In use merged by folder, running sessions not resumed twice           | [devc-web-sidebar-scale-fixes](archived/devc-web-sidebar-scale-fixes.md)           | complete    |
| `devc web` open in Jira — a branch's Jira key opens from terminal, file and repo menus, `"jira"` in config.json     | [devc-web-open-in-jira](archived/devc-web-open-in-jira.md)                         | complete    |
| devc-bridge per-repo default grants — `bridgeRepoAllow` map, per-line policy grants                                 | [bridge-per-repo-grants](archived/bridge-per-repo-grants.md)                       | complete    |
| devc global config as JSONC — `config.jsonc` before `config.json`, comment-keeping saves                            | [devc-config-jsonc](archived/devc-config-jsonc.md)                                 | complete    |
| devc web repo cards — one card per repo per container, in In use when active, else in Containers; tabs removed      | [devc-web-repo-cards](archived/devc-web-repo-cards.md)                             | complete    |
| devc mount preflight — bind mounts checked before the image build, right after `initializeCommand`                  | [devc-mount-preflight](archived/devc-mount-preflight.md)                           | complete    |
| devc web cross-page drag — `/sidebar` rows dragged natively into `/main`; zen replayed to a reloaded `/main`        | [devc-web-cross-page-drag](archived/devc-web-cross-page-drag.md)                   | complete    |
| devc web PR review depth — side placement, viewed history + changes since viewed, pending reviews                   | [devc-web-pr-review-depth](archived/devc-web-pr-review-depth.md)                   | complete    |
| devc web host environments — an environment seam; projects on this machine beside devcontainers, Docker optional    | [devc-web-host-environments](devc-web-host-environments.md)                        | in progress |
| Bridge task-add — agents add (never queue or send) devc web tasks via a granted `task-add` built-in                 | [bridge-task-add](bridge-task-add.md)                                              | in progress |
| devc web language servers — core: lsp-client, host multiplexer, file watching, launcher contract                    | [devc-web-lsp-core](archived/devc-web-lsp-core.md)                                 | complete    |
| devc web language servers — TypeScript: `typescript-lsp` Feature (deno lsp / TS 7 / vtsls by repo)                  | [devc-web-lsp-typescript](archived/devc-web-lsp-typescript.md)                     | complete    |
| devc web language servers — Python: `python-lsp` Feature (basedpyright, nearest-project root)                       | [devc-web-lsp-python](devc-web-lsp-python.md)                                      |             |
| devc web language servers — Java: `java-lsp` Feature (JDT LS, no repo writes, Gradle build/reload actions)          | [devc-web-lsp-java](devc-web-lsp-java.md)                                          |             |
| devc web language servers — diff hover: hover + go to definition in PR diff tiles (view documents)                  | [devc-web-lsp-diff-hover](archived/devc-web-lsp-diff-hover.md)                     | complete    |
| devc web file palette — ⌘P / Ctrl+Alt+P fuzzy-finds a file in the focused repo (`find_files`, gitignore-aware walk) | [devc-web-file-palette](archived/devc-web-file-palette.md)                         | complete    |
| devc web diff whole file — a PR diff tile shows every line, filled from the head; `+` only on patch lines           | [devc-web-diff-whole-file](archived/devc-web-diff-whole-file.md)                   | complete    |
| devc show — agents show a file or its PR diff at a line range beside their terminal in devc web                     | [devc-show](devc-show.md)                                                          |             |
| devc show local diff — `show --changes [<ref>]`: a local diff tile for uncommitted or branch changes                | [devc-show-local-diff](devc-show-local-diff.md)                                    |             |
| devc web git pull — fast-forward Pull, and a faded ↓ for commits only the host has fetched                          | [devc-web-git-pull](devc-web-git-pull.md)                                          | in progress |
| devc web screenshots — paste or drop an image into a terminal; its path is pasted for the agent                     | [devc-web-screenshots](devc-web-screenshots.md)                                    | in progress |
| devc web commit diffs — a Commits row expands to its files, each opening a read-only diff tile from the mirror      | [devc-web-commit-diffs](archived/devc-web-commit-diffs.md)                         | complete    |
| devc web uncommitted files — an Uncommitted row in Commits lists working-tree changes; each opens a diff vs HEAD    | [devc-web-uncommitted-files](devc-web-uncommitted-files.md)                        | in progress |
| devc web stage and commit — Staged and Changes groups, stage/unstage per file or all, commit with a message         | [devc-web-stage-commit](devc-web-stage-commit.md)                                  | in progress |
| devc web granted push — Push runs the container's own `gh-push` grant with no confirmation                          | [devc-web-granted-push](devc-web-granted-push.md)                                  | in progress |
| devc web push arrow — ↑N and Push are one action; ↑N counts what a push publishes, read-only when none can          | [devc-web-push-arrow](devc-web-push-arrow.md)                                      | in progress |
| devc desktop host tiles — host terminals as Golden Layout tiles over devc web's slots; a host color                 | [devc-desktop-host-tiles](archived/devc-desktop-host-tiles.md)                     | complete    |
| devc web Herdr workspaces — one Herdr workspace per repo; new panes land in their repo's workspace                  | [devc-web-herdr-workspaces](devc-web-herdr-workspaces.md)                          | in progress |
| devc UI themes — Slate, Graphite and the host colors' hues for devc web and the app, picked under View → Theme      | [devc-ui-themes](archived/devc-ui-themes.md)                                       | complete    |
| devc web light mode — light palettes for every theme; follows the OS, View → Appearance in the app                  | [devc-web-light-mode](devc-web-light-mode.md)                                      | in progress |
| Terminal shared surface — superseded by host-terminal-herdr                                                         | [terminal-shared-surface](archived/terminal-shared-surface.md)                     | superseded  |
| Host terminal themes — Host Terminal Color picks a theme; light and dark like devc web                              | [host-terminal-themes](archived/host-terminal-themes.md)                           | complete    |
| Host terminals on Herdr — a devc-desktop session, one terminal for both apps, host file links                       | [host-terminal-herdr](archived/host-terminal-herdr.md)                             | complete    |
| Host terminal request — Open Host Terminal… on a repo card, confirmed in devc-desktop                               | [devc-web-host-terminal-request](archived/devc-web-host-terminal-request.md)       | complete    |
| devc web since review — Compare from your latest review's commit; the newest of tick and review wins                | [devc-web-since-review](archived/devc-web-since-review.md)                         | complete    |
| devc web worktrees — New/Delete worktree on a repo card: from a PR, an origin branch or a new branch                | [devc-web-worktrees](archived/devc-web-worktrees.md)                               | complete    |
| devc web git changes efficiency — cheap `● n` reads: checkStat, in-container timeout, dirty-only reads              | [devc-web-git-changes-efficiency](archived/devc-web-git-changes-efficiency.md)     | complete    |
| devc web trusted host actions — no HOST drawer confirm for Push and host terminals when not `--live`                | [devc-web-trusted-host-actions](archived/devc-web-trusted-host-actions.md)         | complete    |
| devc web host tile tabs — a host tile's tab reads like a terminal tile's when not `--live`                          | [devc-web-host-tile-tabs](archived/devc-web-host-tile-tabs.md)                     | complete    |
| devc web outline — sidebar Outline of a TS/JS file's tests and declarations, click to jump                          | [devc-web-outline](archived/devc-web-outline.md)                                   | complete    |
| Bridge PR head from tracking config — gh-pr-* find another fork's PR or a renamed branch's                          | [bridge-pr-head-tracking](archived/bridge-pr-head-tracking.md)                     | complete    |
| devc web orchestrator — a per-container Pi router in a docked panel that starts agents in the right repo            | [devc-web-orchestrator](archived/devc-web-orchestrator.md)                         | complete    |
| devc web PR review worktrees — PRs from upstream, Pull and Reset to PR for review branches                          | [devc-web-pr-review-worktrees](archived/devc-web-pr-review-worktrees.md)           | complete    |
| devc web Markdown preview — rendered Markdown in file and diff tiles, a general renderer registry                   | [devc-web-markdown-preview](archived/devc-web-markdown-preview.md)                 | complete    |
| devc web Mermaid — Mermaid diagrams in rendered Markdown                                                            | [devc-web-mermaid](archived/devc-web-mermaid.md)                                   | complete    |
| devc web tile session restore — tiles resume their agent session after a container rebuild                          | [devc-web-tile-session-restore](archived/devc-web-tile-session-restore.md)         | complete    |
| devc-desktop tile windows — tiles moved or dragged into windows of their own, one sidebar for all                   | [devc-desktop-tile-windows](archived/devc-desktop-tile-windows.md)                 | complete    |
| devc-desktop in-page host tiles — host terminals drawn in devc web's page, no overlay views                         | [devc-desktop-inpage-host-tiles](devc-desktop-inpage-host-tiles.md)                |             |
| devc-sbx on herdr-core — sandboxes as Herdr machines over `devc-sbx exec`, state on a volume                        | [devc-sbx-herdr-core](archived/devc-sbx-herdr-core.md)                             | complete    |
| devc-sbx login env — the sandbox environment for herdr-core terminals via /etc/profile.d                            | [devc-sbx-login-env](archived/devc-sbx-login-env.md)                               | complete    |
| devc-sbx Herdr auto-update — `up` runs `hc machine update` for an added sandbox                                     | [devc-sbx-herdr-auto-update](archived/devc-sbx-herdr-auto-update.md)               | complete    |
| devc-sbx Jira — `services.jira`: acli with a placeholder token swapped on `api.atlassian.com`; read-only by default | [devc-sbx-jira](archived/devc-sbx-jira.md)                                         | complete    |
| devc-sbx services — `credential.source`/`target`, custom services, catalog groups, one credentials handler          | [devc-sbx-services](archived/devc-sbx-services.md)                                 | complete    |
| devc-sbx GitHub API — `gh` through the proxy under account-level and per-repo `allow` groups                        | [devc-sbx-gh-api](archived/devc-sbx-gh-api.md)                                     | complete    |
| devc-sbx Jira groups — the rest of Jira's `allow` groups as `catalog/jira.json` data                                | [devc-sbx-jira-groups](archived/devc-sbx-jira-groups.md)                           | complete    |
| devc-sbx `service` command — a service's settings and the groups it may be allowed                                  | [devc-sbx-service-cmd](archived/devc-sbx-service-cmd.md)                           | complete    |
| devc-sbx `policy` command — the rules the proxy enforces, every group with its rules (replaces `service`)           | [devc-sbx-policy-cmd](archived/devc-sbx-policy-cmd.md)                             | complete    |
