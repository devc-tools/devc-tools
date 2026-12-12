---
status: done
completed: 2026-12-10
---

# herdr-core-api-survey — what herdr-core offers a program like devc web

devc web and devc-desktop drive the **Herdr TUI's server** today: devc web finds `herdr` in each
environment, starts `herdr server` there and speaks its JSON API through
`herdr remote-api-bridge` over `docker exec` (`devc/web/herdr_bridge.ts`); devc-desktop drives
host terminals the same way (`devc-desktop/src/main/herdr.ts`). The decision (design decision 5)
is to move everything to **herdr-core**: the Mac's own core, with every environment added as an
`hc` machine, as devc-sbx already does for sandboxes.

**Machines are settled** (see "Already established"): how the Mac's core reaches a container,
installs itself there and keeps its state, and that the Herdr app works with such machines. What
is not known is the **client side**: what herdr-core offers a program other than the Herdr app
(devc web's Deno server, devc-desktop) for listing, watching, reading, typing into and starting
terminals, and for agent status. This survey answers that, maps every Herdr use in devc web and
devc-desktop onto it, and writes the result down so [devc-web-hc](devc-web-hc.md) can be planned.

It runs in the devcontainer: install herdr-core's Linux build into `~/.local/bin` (never
system-wide) and add a loopback machine (`--via` a local command passing bytes both ways), as the
session behind [devc-sbx-login-env](devc-sbx-login-env.md) did. Read herdr-core's
published source and docs (`crates/herdr-core/`, `docs/machines.md`, `docs/commands.md`) rather
than guessing from `--help`.

Where things are (2026-12-10; confirm, they are not checked here):

- Installer: `https://releases.herdr.dev/core/install.sh` (devc-sbx's README names it). Download
  it to the session's scratch dir and read it before running it; it must install into
  `~/.local/bin` only (no `sudo`, nothing system-wide).
- Source and docs: the `herdrdev/herdr-core` repository on GitHub (named by context7 and
  skillsmp listings; herdr.dev's own "Connecting machines" pages are the Herdr **TUI**'s, a
  different product). Clone it shallowly into the scratch dir; treat it as reference only.
  Nothing from it is copied into this repo.
- The README says `hc connect` carries the core's protocol over stdin/stdout: the protocol a
  `--via` command relays. Whether a local client uses the same protocol over a socket is
  question "Client access" below.

Design: [design/devc-web-sandboxes.md](../design/devc-web-sandboxes.md).

**Status: done** (2026-12-10). Result: [design/herdr-core-api.md](../design/herdr-core-api.md);
herdr-core 0.1.23 (unchanged since the devc-sbx plans), measured with a loopback machine.

## Already established (do not re-test)

From [devc-sbx-herdr-core](devc-sbx-herdr-core.md),
[devc-sbx-herdr-auto-update](devc-sbx-herdr-auto-update.md),
[devc-sbx-login-env](devc-sbx-login-env.md),
[herdr-app-file-editor](../herdr-app-file-editor.md), devc-sbx's README § Herdr, and the user's own
use (herdr-core 0.1.23, Herdr app 0.1.20, 2026-12-07..10):

- **Connecting machines:** `hc machine add --name N --install --via '<cmd>'`; the core runs
  `<cmd> '<line>'` locally and the line runs on the machine (`… exec "$p" connect`). The command
  must pass bytes both ways unchanged, write nothing of its own to stdout, ask nothing and take no
  PTY. devc-sbx's is `'<devc-sbx> exec <name> -- sh -c'`; `up` adds (`herdr: auto`) or prints
  it. Tested by the user: the Mac's core connected into a sandbox and the Herdr app used its
  terminals.
- **Install and update:** `--install` / `hc machine update N` copy or download the core into
  `~/.local/bin/herdr-core` on the machine. A rebuilt container is `unreachable` until
  `update`, which prints `<N> now runs hc <v>; its terminals kept running` (exit 0). devc-sbx's
  `up` runs `update` itself on a listed machine.
- **`hc machine ls --json`:** `{"machines":[{name, via, target, state, why, host, id, version,
  …}]}`; usage errors are exit 2 with `{"error":…}` on stdout.
- **State:** `${XDG_STATE_HOME:-~/.local/state}/herdr-core/<session>/`; sockets fall back into
  it. devc-sbx keeps it on a per-sandbox volume. Terminals survive the local core stopping;
  programs do not survive a container recreate; `--keep` terminals come back as a fresh shell in
  their folder.
- **Terminal environment:** programs start with only the core's own map (`env_clear`): the login
  shell's exports, not `containerEnv`. devc-sbx fixes this with `/etc/profile.d` and `zshenv`
  hooks.
- **CLI verbs seen:** `hc run [--bg] --on M [--keep] [--name W] <cmd>`, `hc read M/W`,
  `hc file edit --on M <path> --old … --new …`, `hc machine ls|add|update|rm`. Call-backs: a
  machine may call `terminal.send|get|read|wait` only on local terminals that started work on it.
- **The Herdr app:** spaces, tabs and splits are stored in each machine's core; its mods read
  machine files with `readTextFile(path, { on })`; its API is described in
  `~/.config/herdr-app/herdr.d.ts` and `AGENTS.md` on the Mac.

## Checklist

- [x] Install herdr-core's current Linux release into `~/.local/bin` (record the version and
      what changed since 0.1.23); start a local core; add a loopback machine
- [x] Inventory: every Herdr TUI method, event and CLI call devc web and devc-desktop use, with
      the file and what it is for. Sources: `devc/web/herdr_bridge.ts` (events, requests),
      `controllers.ts` (pane I/O), `herdr_workspaces.ts`, `pane_sessions.ts`, `sessions.ts`
      (`RUNNING_SCRIPT`), `agents.ts`, `server.ts` (`onAgentStatus`, snapshot use),
      `host_starts.ts` (the `devcd` session), `devc/herdr.ts` (`devc herdr`),
      `devc-desktop/src/main/herdr.ts`, `pty.ts`
- [x] **Client access.** How a local program talks to the local core: `hc` subcommands with
      `--json` (one process per call), or the core's own socket and protocol (what `hc` itself
      uses). Is either documented or meant for outside clients, and how stable is it? Any auth?
- [x] **Events.** Can a client subscribe to terminals being created, closed and changed (title,
      folder, agent), on remote machines too, or must it poll?
- [x] **Terminal I/O for xterm.js.** Follow a terminal's output as it happens, send input,
      resize, get the current screen and scrollback on attach, several viewers at once. Whether
      `hc read` / `terminal.read|wait` cover it or a streaming attach exists
- [x] **Agent status.** Does herdr-core detect the agent in a terminal (`claude`, `pi`, …) and
      report working / blocked / idle / done, for remote machines too? Test with Claude Code in a
      loopback terminal. Which devc web code would it replace (`sessions.ts`'s process scan for
      Claude session ids, `onAgentStatus`'s source)?
- [x] **Actions devc web takes.** Start a terminal with a command in a folder (the new-agent
      button), type text into one (sending a task), close one, and group terminals the way devc
      web's per-repo Herdr workspaces do (spaces? tabs?)
- [x] **Lifecycle as a client sees it**, simulated with the loopback machine (relay killed, state
      removed): what a client is told when a machine goes unreachable, comes back, or needs an
      update
- [x] **Host projects:** terminals on the local machine itself (no `--via`), replacing the
      `devcd` session and devc-desktop's host terminals
- [x] For each inventory row: the herdr-core equivalent, or "gap", with a note
- [x] Write `.plans/design/herdr-core-api.md` (Contracts)
- [x] Update `devc-web-hc.md`'s open questions from the findings

Left for devc-web-hc's host checks, not this survey: a devc container as a machine (its `--via`
relay is devc-web-hc's to build; the mechanics are the sandbox's), and devc web, devc-desktop and
the Herdr app sharing one core.

## Contracts

The output is `.plans/design/herdr-core-api.md` with these sections:

1. **Versions** — herdr-core surveyed; what changed since 0.1.23.
2. **Client access** — transport, framing, auth, stability; the recommended way for devc web.
3. **Mapping** — a table: `devc use (file) | TUI API today | herdr-core equivalent | gap? | note`.
4. **Terminal I/O and events** — what a browser terminal can be built on.
5. **Agent status** — what herdr-core reports and what devc code it replaces.
6. **Removable code** — files and functions that go when the move is done.
7. **Gaps and decisions** — numbered, each with a recommendation (a workaround, or "ask Herdr
   upstream").

## Concept boundaries

- **Herdr TUI** (`herdr`, `herdr server`, sessions, workspaces, `remote-api-bridge`) vs.
  **herdr-core** (`herdr-core`, `hc`, machines, spaces) vs. **the Herdr app** (`herdr-app`, the
  Mac GUI and its mods). The survey keeps the three vocabularies apart.
- devc-sbx's `herdr` config key (`prompt`/`auto`/`off`) is about adding the herdr-core machine;
  it is already herdr-core.

## Validation

The design doc exists with every section filled, every inventory row mapped, and the user has
been shown the gaps and decisions (the implementing agent ends by listing them for the user; it does not answer them itself).

## Outcome

what herdr-core
(0.1.23, unchanged since the devc-sbx plans) offers devc web and devc-desktop, measured in the
devcontainer with a loopback machine and written up in
[design/herdr-core-api.md](../design/herdr-core-api.md): a documented, growth-only JSON-RPC API on
the user's Unix socket (no auth; framed mode for attach); events for terminals on every machine
but none for machine state; raw-output attach with many viewers; agent status only from OSC
7501 (Claude Code and pi report it: idle, working, done, blocked with kind). Every Herdr TUI use
in devc web and devc-desktop mapped; gaps G1–G14 (no rename, no workspaces, no focus, renderer
rewrite, terminal environment, …) with recommendations, for the user. No host checks.
