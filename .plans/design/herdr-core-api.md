# herdr-core's API for devc web and devc-desktop

What herdr-core (`hc`) offers a program other than the Herdr app, measured in the devcontainer on
2026-12-10 by [herdr-core-api-survey](../archived/herdr-core-api-survey.md), and how every Herdr use in
devc web and devc-desktop maps onto it. Input to [devc-web-hc](../archived/devc-web-hc.md).

Vocabulary, kept apart throughout:

- **Herdr TUI**: `herdr`, `herdr server`, sessions, workspaces, tabs, panes, `remote-api-bridge`
  (what devc web and devc-desktop use today).
- **herdr-core**: `herdr-core` / `hc`, its core process, machines, terminals (`t7`,
  `machine/t7`), labels, documents.
- **the Herdr app**: `herdr-app`, the Mac GUI and its mods; it is a herdr-core client.

How it was measured: herdr-core 0.1.23 (Linux x86_64 release) in `~/.local/bin`; a local core
(session `default`); a loopback machine `loop` added with `--session loop --via '<script>'`, the
script being `exec sh -c "$1"` unless a flag file exists (then it exits 1, to simulate an
unreachable machine). A Python client spoke the socket protocol directly (plain and framed).
Claude Code (Haiku) and pi ran in loopback terminals. Source and docs read from
`github.com/herdrdev/herdr-core` at `659a754` (2026-12-10): `schema/README.md`,
`schema/hc.openrpc.json`, `docs/machines.md`, `docs/security.md`, `CONTRIBUTING.md`. Nothing from
it is copied here.

## 1. Versions

- **Surveyed: 0.1.23**, still the latest release on 2026-12-10 (`releases.herdr.dev/core/latest.json`).
  Nothing changed since the 0.1.23 the devc-sbx plans used.
- The repository's `main` is ahead of the release: the schema there adds `network.*` methods
  (devices joining a network through relays), `machine.access`, `machine.block`, and a
  `size_control` attach feature. The 0.1.23 core's `hello` advertises neither `size_control` nor
  the network methods. devc-web-hc must negotiate by `hello.features` / `hello.methods`, never by
  version.
- Protocol: **generation 1, "preview (version 0.x)"**. The API "only grows": a test in their repo
  fails on any change that would break a client of `released.openrpc.json` (a removed method,
  param or result field, a new required input). A real break needs a new generation.
- 0.1.21–0.1.23 changes that matter to devc: terminals start from the login environment, never
  the starting program's (0.1.23; see §7 G6); `hc events --doc` filters (0.1.22); kept terminals
  bring back a program that reported a resume command with OSC 7577 (0.1.23; pi does, Claude Code
  did not in this test).

## 2. Client access

**Transport.** The core listens on a Unix socket (Windows: a named pipe). Path, in order:
`$HC_SOCKET`; the `socket` setting in `~/.config/herdr-core/config.toml`;
`$XDG_RUNTIME_DIR/herdr-core/<session>.sock`; `/run/user/<uid>/herdr-core/<session>.sock` if
that directory exists; else `${XDG_STATE_HOME:-~/.local/state}/herdr-core/<session>/<session>.sock`
(here: `~/.local/state/herdr-core/default/default.sock`). Session `default` unless `HC_SESSION`.
No command prints the path; a client resolves it by these rules. On macOS check where the Herdr
app's core listens (a host check for devc-web-hc: G1).

**Starting it.** Any `hc` command starts a stopped core (`hc server status` is a cheap one). A
core started without systemd/launchd "ends with whatever started it" (printed in the container);
on the Mac the Herdr app's core runs under launchd. Terminals outlive the core regardless (their
holders keep running).

**Framing.** JSON-RPC 2.0, **one message per line** ("plain mode"); calls on one connection run
side by side, matched by `id`. `hello {generation: 1, framed: true}` switches the connection to
**framed mode** after its reply: frames `[channel u32 LE][kind u8][len u32 LE][payload]`,
channel 0 carrying JSON-RPC, other channels carrying attach streams. Framed mode is needed for
`terminal.attach` (and the `put_*` upload methods); everything else works in either mode. A plain
connection that calls `events.subscribe` then carries only notifications.

Errors: `{"code":-32000,"message":"…","data":{"kind":"<stable kind>","hint":"…"}}`. Kinds seen:
`not_found`, `unavailable` (machine unreachable, kept terminal awaiting its shell), `usage`,
`conflict` (documents).

**Discovery.** `hello` returns `version`, `generation`, `methods` and `features` (0.1.23:
`framed, attach, events, status, shell, resize_notifications, automatic_input,
restart_environment, put_chunks`). `rpc.discover` / `hc schema` return the whole OpenRPC
document.

**Auth.** None. The socket's directory is mode 0700; anyone running as the user is inside the
trust boundary ("no separate API password or per-client permission check"). Anything that can
reach the socket can run commands on every added machine. devc web must never forward the raw
socket or arbitrary methods to the page (as `REQUEST_METHODS` already limits Herdr TUI methods).

**Stability and intended use.** It is documented for outside clients ("Build your own client" in
the README; `schema/README.md`), versioned and growth-only, though still marked preview.

**`hc` CLI as the alternative.** Every verb prints JSON when stdout is not a TTY (`hc run --bg`
printed `{"address":"loop/t1","agent":"sh","cwd":"/tmp","name":"rt",…}`); usage errors exit 2 with
`{"error":…}`. Fine for one-off calls (machine add/update, which devc-sbx already uses), but a
process per call, and it cannot stream an attach.

**Recommendation for devc web:** speak the socket directly from the Deno server
(`Deno.connect({transport: 'unix', path})`): one framed connection for calls and attach streams
(one channel per open browser terminal), plus one plain connection for `events.subscribe`.
Reconnect on loss and re-subscribe (take a fresh snapshot: `seq` restarts with each core). Keep
the `hc` CLI for machine management (`hc machine add|update|rm`), as devc-sbx does. devc-desktop's
main process (Node) can speak the same socket with `node:net`, or go through devc web's server.

## 3. Mapping

`devc use (file) | TUI API today | herdr-core equivalent | gap? | note`. "Address" is herdr-core's
terminal address as the Mac's core sees it (`t7` local, `<machine>/t7` remote).

| devc use (file)                                                                                                                                                                            | TUI API today                                                                                                                                                       | herdr-core equivalent                                                                                                                                                                                                                          | gap?   | note                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Find `herdr` per environment, check the relay (`herdr_bridge.ts` `bridgeSupported`, `resolveHerdrPath`, `Environment.herdrPath()`)                                                         | `herdr remote-api-bridge --check` → `herdr-api-bridge-v1`                                                                                                           | none needed: one local core; per environment a machine. `machine.list` state; `hello` on the local socket                                                                                                                                      | no     | herdr-core is installed in an environment by `hc machine add --install` / `hc machine update`                                                   |
| Start each environment's server (`herdr_bridge.ts` `runDetached`, `SERVER_SCRIPT`; desktop `ensureServer`, `sessionRunning`)                                                               | `herdr --session S server` in a login shell; `herdr session list --json`                                                                                            | the remote core starts on connect (the `--via` line runs `herdr-core connect`, which starts the core there); the local one on any `hc` call                                                                                                    | no     | terminal env comes from the machine's login shell (G6)                                                                                          |
| Per-environment session names (`herdrSession`, `hostSessionName`, desktop `desktopSessionName`)                                                                                            | `--session <name>`                                                                                                                                                  | machine names (`devc-<id>`, `devc-sbx-<name>`); the local machine is unnamed (`t7`)                                                                                                                                                            | no     | a herdr-core _session_ (`HC_SESSION`) is a separate core, not needed here                                                                       |
| Calls (`herdr_bridge.ts` / desktop `bridgeRequest`)                                                                                                                                        | one `remote-api-bridge` process per request over `docker exec -i`                                                                                                   | JSON-RPC on the local socket; `on: <machine>` or a `machine/t7` address routes it                                                                                                                                                              | no     | no `docker exec` per call                                                                                                                       |
| Tree and liveness (`herdr_bridge.ts` lifecycle: `events.subscribe` to `GLOBAL_EVENT_TYPES`, then `session.snapshot` after each structural event; `workspace.list` probe)                   | workspace/tab/pane/layout events, full snapshot refetch                                                                                                             | `events.subscribe {}`: a snapshot of every terminal on every connected machine, then `created`, `removed`, `finished`, `lost`, `restarted` per terminal                                                                                        | partly | no workspaces/tabs/layout in herdr-core (grouping: row "per-repo workspaces"). Patch the snapshot from events; no refetch                       |
| Pane title and folder (`pane.updated` in the lifecycle; `livePane`, `liveOrchestratorPane` → `pane.get`)                                                                                   | `pane.updated`; `pane.get` for a live cwd                                                                                                                           | `title` events (OSC 0/2); `foreground` events `{pid, name, argv, cwd}` (read about twice a second); `terminal.get`                                                                                                                             | no     | measured: a `cd` produced a `foreground` event with the new cwd within about a second, so the live `pane.get` workaround goes                   |
| Agent status (`herdr_bridge.ts` `onAgentStatus` from `pane.agent_status_changed`, `pane.agent_detected`; `server.ts` `onAgentStatus`: task runs, notifications, keep-awake; `activity.ts`) | Herdr TUI's own detection (process names + screen manifests)                                                                                                        | `status` events `{status: {app, state, kind?, msg?, progress?, title?}, records, reported, status_ms}` and `turn` events, from OSC 7501 only                                                                                                   | partly | §5. Only programs that speak OSC 7501 have status: Claude Code and pi do (measured)                                                             |
| Busy checks (`server.ts` `routeBusy`, `pullRepoFor`/`resetRepoFor` `answer`, `worktree_remove` `refuse`; `recordPanes`)                                                                    | `agent_status` `working`/`blocked` in the snapshot                                                                                                                  | `status.state` in the subscription's records                                                                                                                                                                                                   | no     | same words: `idle, working, done, blocked, error`                                                                                               |
| New pane (`herdr_bridge.ts` `createPane`: `tab.create` else `workspace.create`, then `pane.list`; desktop `createShell`)                                                                   | create a tab in the repo's workspace, find its pane                                                                                                                 | `terminal.run {on, cwd, argv \| line, name?, labels, size?, display?, no_parent: true}` → `{address, …}`                                                                                                                                       | no     | with neither argv nor line: the machine's shell. `size` defaults to 200×120 until a viewer attaches; pass the tile's size                       |
| Per-repo workspaces (`herdr_workspaces.ts`: `workspace.list`, `workspace.create` labeled with the repo's card name)                                                                        | Herdr TUI workspaces                                                                                                                                                | labels on `terminal.run` (`devc.repo=<card>`); `events.subscribe {labels}` / `terminal.list {labels}` filter                                                                                                                                   | partly | herdr-core has no workspace. The Herdr app's spaces/tabs are its own, stored in a document in each core (G4)                                    |
| Terminal I/O (`controllers.ts`: `herdr terminal session control <pane> --takeover`; desktop `controlPane`)                                                                                 | rendered `terminal.frame`s (full screen paints) out; `terminal.input`, `.resize`, `.scroll`, `.mouse` in; one controller per pane, `--takeover` for each new viewer | framed `terminal.attach {terminal, cols, rows, history, observe?, resumed?}` → a channel: first paint (screen, `history` lines, status, title, modes) then **raw program output**; DATA in for keys/mouse, RESIZE, FOCUS, FACTS, CREDIT, CLOSE | partly | §4. No takeover dance: many viewers at once (measured, a viewer and an observer). Renderer must change from a frame painter to an emulator (G2) |
| Scroll (`terminal.scroll`), mouse (`terminal.mouse`, `static/term_mouse.js`)                                                                                                               | server-side scrollback and mouse                                                                                                                                    | client-side: xterm.js scrollback (seeded with `history` lines) and xterm.js's own mouse encoding sent as DATA                                                                                                                                  | no     | moves into the page                                                                                                                             |
| Selection text (`server.ts` `read_selection` → `pane.selection.read`; desktop `readSelection`)                                                                                             | text between two viewport cells                                                                                                                                     | xterm.js selection in the page; `terminal.read {terminal, lines}` for screen + history as text                                                                                                                                                 | no     | no cell-range read in herdr-core; not needed once the page has the real buffer                                                                  |
| Type a command into a new pane (`editorPane`, `openTab` with an agent, `resumeInPane`, `notInstalled`'s resume, `change` (send task), `host_starts.ts`)                                    | `pane.send_text` then `pane.rename`                                                                                                                                 | `terminal.run {line: "<cmd>", cwd, on}` (the program _is_ the terminal's program); or `terminal.run` a shell and attach-DATA the line                                                                                                          | partly | today's "not `exec`: quitting the agent leaves the shell" needs `line: "<cmd>; exec $SHELL"` or a shell + typed line (G5)                       |
| Send a task / question to a running agent (`server.ts` `change`, `ask_agent` → `agent.prompt`)                                                                                             | `pane.send_text`; `agent.prompt {target, text}`                                                                                                                     | `terminal.send {terminal, text, if?, force?, wait?}`: paste + Enter once the user's draft is sent or cleared (≤60 s) or after ~3 s quiet; refuses a `blocked` program unless `force`                                                           | no     | measured with Claude Code: `working` → `done`, `turn` 1 → 2. `if: "idle"` guards a send                                                         |
| Rename (`pane.rename` after starts; browser `request` `pane.rename`)                                                                                                                       | free-text pane name                                                                                                                                                 | **no rename**: `name` is set at start, 1–32 of `a-z0-9-_.`, unique among live terminals. `terminal.label {terminal, labels}` takes free text (measured: `devc.title=Fix the login bug: ✓ now`)                                                 | yes    | G3: a `devc.title` label                                                                                                                        |
| Close (`pane.close`: orchestrator, browser `request`; desktop `closePane`)                                                                                                                 | `pane.close`                                                                                                                                                        | `terminal.kill {terminal}` (hangup, terminate, kill) then `terminal.rm` (or start with `rm: true`)                                                                                                                                             | no     |                                                                                                                                                 |
| Focus (`server.ts` `focusPane` → `pane.focus`)                                                                                                                                             | moves the TUI's focus; devc maps `done` → `idle` on focus                                                                                                           | none: no focus concept. The FOCUS frame on an attach is the viewer's own focus                                                                                                                                                                 | yes    | G7: devc keeps "seen" itself                                                                                                                    |
| Foreground program (desktop `busyWith` → `pane.process_info`)                                                                                                                              | process info                                                                                                                                                        | `Terminal.foreground {pid, name, argv, cwd}` and its events                                                                                                                                                                                    | no     | measured: a `sh -c 'env … claude'` line shows `sh` as the group leader, not `claude`; start agents with `argv` to see the agent                 |
| Agent → pane for Claude sessions (`sessions.ts` `RUNNING_SCRIPT`, `MAC_RUNNING_SCRIPT`; `pane_sessions.ts`; `containers.ts` running exec)                                                  | `HERDR_PANE_ID`, `HERDR_SESSION` in `/proc/<pid>/environ`                                                                                                           | `HC_TERMINAL_ID=t7` (the id on _that_ machine) and `HC_TERMINAL_SOCKET` in every terminal's environment (measured); the Mac's address is `<machine>/t7`                                                                                        | partly | 7501 carries no session id (G8)                                                                                                                 |
| Host starts that outlive devc web (`host_starts.ts`: Herdr session `devcd`)                                                                                                                | a pane in the host's `devcd` session                                                                                                                                | `terminal.run` on the local core (no `on`), `argv: [devc, __web-start, …]`, `name: start-<slug>`                                                                                                                                               | no     | terminals are held by holder processes: they survive devc web and core restarts                                                                 |
| Host tiles' agent status (`host_tiles.ts`, desktop `listPanes`)                                                                                                                            | desktop reads its Herdr session's `pane.list` and posts it                                                                                                          | desktop's terminals are local hc terminals; their `status`/`title`/`foreground` arrive in devc web's own subscription                                                                                                                          | no     | the `POST /desktop/host-tiles` relay may become unnecessary (G9)                                                                                |
| Host terminal shell (desktop `pty.ts` `hostShell`)                                                                                                                                         | `$SHELL` for the Herdr server's panes                                                                                                                               | `terminal.run` with no argv runs the machine's shell (`$SHELL`, or config `shell = [...]`)                                                                                                                                                     | no     |                                                                                                                                                 |
| Agents table ids (`agents.ts`, `static/lib/agent_icons.js`)                                                                                                                                | Herdr's `pane.agent` ids                                                                                                                                            | `status.app` as the agent reports it (`claude-code`, `pi`), else `foreground.name`                                                                                                                                                             | partly | a small id map (`claude-code` → `claude`)                                                                                                       |
| `devc herdr` (`devc/herdr.ts`: attach the TUI; `HERDR_AGENT` sidecar so the TUI shows the container's agent)                                                                               | Herdr TUI agent kinds                                                                                                                                               | an agent inside `devc attach` speaks OSC 7501 through `docker exec`, so an hc terminal running `devc attach` gets the container agent's status with no sidecar (expected from the protocol; a host check)                                      | —      | G10: the command is the TUI's; keep or drop                                                                                                     |
| Machine lifecycle (`herdr_bridge.ts` `ContainerState`: connecting, connected, no-session, no-herdr, unsupported, error)                                                                    | per-environment probe                                                                                                                                               | `machine.list` → `state`: `connecting, connected, needs_login, needs_update, unreachable, blocked, inbound_only`, with `why`, `since_ms`, `version`                                                                                            | partly | no machine events (§4, G11)                                                                                                                     |

## 4. Terminal I/O and events

**Attach (measured).** On a framed connection, `terminal.attach {terminal, cols, rows,
history: 50}` answered `{channel: 1, automatic_input: true, resize_notifications: false,
terminal: {…}}`. The first DATA frame was the paint: `CAN`, a soft reset, every mode set
explicitly (mouse modes, bracketed paste, alt screen, kitty keyboard), then the screen. Keys sent
as DATA (`echo HELLO\r`) came back as raw output on the same channel; a second connection
attached with `observe: true` received the same bytes at the same time. RESIZE (u16 cols, u16
rows) applied the grid; CLOSE was answered with an empty CLOSE. Remote terminals (`loop/t2`)
attach the same way, relayed by the local core.

What a browser terminal needs, and where it comes from:

- **Output**: raw VT bytes after the first paint. The page must run a real emulator (xterm.js
  already is one) instead of `renderer.js`'s frame painter (G2).
- **Scrollback on attach**: `history: N` lines in the first paint (main screen only).
- **Input**: DATA. Terminal query answers xterm.js generates (DA, cursor reports, colors) go as
  AUTOMATIC_INPUT (kind 6) when both `hello.features` and the attach reply say
  `automatic_input`, so they do not count as typing (which would hold `terminal.send`'s draft
  wait and claim size control).
- **Size**: the active viewer (typing, RESIZE, focus) leads the grid; observers never resize. One
  terminal, one grid: two tiles of different sizes fight as they do today. `resumed: true` joins
  without taking control.
- **Flow control**: 256 KiB initial credit per stream; the viewer returns CREDIT for bytes
  consumed; a viewer more than 4 MiB behind gets a fresh repaint. devc web's server relays
  between the socket and the WebSocket, so it returns credit as it forwards (or as the page acks,
  if backpressure should reach the browser).
- **End**: CLOSE with `{"reason":"exited","exit_code":…}` (or `killed`, `server_stop`, …). A kept
  terminal's loss closes the stream; reattach after `restarted`.
- **Display facts**: `display {fg, bg, cursor, cell}` on attach (and FACTS frames) lets the core
  answer the program's color/cell-size queries with the page's theme.

**Events (measured).** `events.subscribe {}` on a plain connection: reply `{seq, terminals}`
(every live terminal, local and on every connected machine), then notifications
`{"method":"event","params":{seq, type, terminal, data}}`, a `heartbeat` every 15 s, and
`missed` + a fresh snapshot for a subscriber that fell behind. Seen in order for a local and a
loopback terminal: `created` (whole record), `foreground` (on start and after each `cd` or
program change), `title`, `labels`, `status`, `turn`, `finished` (`reason: killed`,
`signal: 1`), `removed`. Filters: `terminal`, `children_of`, `labels`, `docs`.

- The `terminal` filter matched only the **address** (`loop/t5`); the name form (`loop/cc2`)
  gave an empty snapshot and no events. Use addresses.
- Remote terminals come in the same stream as `machine/tN`.

**Lifecycle (measured with the loopback machine).**

- **Relay killed** (the `herdr-core connect` process): the core reconnected by itself within
  seconds; subscribers saw nothing (no `missed`, no events). Terminals and their programs were
  untouched.
- **Relay failing** (`--via` exits 1): `machine.list` → `state: "unreachable"`, `why: "cannot
  reach <via>: down"` (the via's stderr), `since_ms`. Calls on its terminals fail with
  `kind: unavailable`, `"loop is unreachable: …"`, hint `hc machine ls shows when it comes back`.
  The subscription kept the machine's terminals and **sent no event**. After the via worked
  again, `machine.connect {machine}` answered `state: connected` at once; subscribers again saw
  nothing (the doc says remote reestablishment is reported as `missed` to unfiltered
  subscribers; not observed in 0.1.23 within 15 s).
- **The machine's core stopped** (`HC_SESSION=loop hc server stop`): every remote terminal
  arrived as `finished` with `reason: server_stop` (and its status cleared first).
- **The machine's state removed** (a rebuilt container without a state volume): the next connect
  found another core id there: `state: unreachable`, `why: a different core answers there
  ("<id>")`. Only `machine.rm` + `machine add` again recovers; that sent `removed` for each of
  the old terminals. devc must handle this case (rebuild without a state volume) itself.
- **The machine's `hc` removed** (a rebuilt container *with* its state volume: `hc` lives in
  `~/.local/bin`, outside the volume; seen 2026-12-12): `state: unreachable`, `why: hc is not
  installed on <target>`, and it stays so. `hc machine update` copies `hc` back; the machine is
  `connected` at the core's next retry, same core id, terminals kept. devc's machine code
  (`hc_machines.ts` `NOT_INSTALLED`) matches that `why` and updates.
- **Needs update**: not simulated (needs two versions). `state: needs_update` is documented;
  devc-sbx found a rebuilt container `unreachable` until `hc machine update` (see the survey's
  "Already established").

So machine state must be polled with `machine.list` (or `terminal.list`, whose `machines` field
carries the same view), and a client must treat `missed` and its own reconnects as "take a
fresh snapshot".

## 5. Agent status

**What herdr-core reports.** Only what the program says through OSC 7501 (the Program Status
Protocol); "it does not guess from screen text or recognize agent brands", and per-agent
integrations are out of scope for herdr-core by policy (`CONTRIBUTING.md`). Per terminal:
`status` (root record `{app, state, kind?, msg?, progress?, title?}`, null if never said or after
exit), `records` (other records by id), `reported`, `status_ms`, `turn` (rises each time the state
leaves `working`). On remote machines too (measured over the loopback).

Measured:

| Program                                                                | Reported                                                                               |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Claude Code (Haiku, 2026-12 build in this container), at its prompt    | `{app: "claude-code", state: "idle"}`, title `Claude Code`                             |
| Claude Code, given a prompt                                            | `working`, then `done`; `turn` 1 → 2; `terminal.wait` returned `status: done`          |
| Claude Code at the folder-trust dialog                                 | `{app: "claude-code", state: "blocked", kind: "permission", msg: "trust this folder"}` |
| Claude Code at its first-run theme picker (no `CLAUDE_CONFIG_DIR`, G6) | nothing (`reported: false`)                                                            |
| pi                                                                     | `{app: "pi", state: "idle"}`, title `π - tmp`                                          |
| a plain shell                                                          | nothing                                                                                |

Not measured: Copilot CLI (not installed here), Codex, OpenCode. A program that does not speak
7501 shows no status at all, where the Herdr TUI guessed one (G12).

**devc code it replaces.**

- The Herdr TUI status path: `herdr_bridge.ts`'s `pane.agent_status_changed` /
  `pane.agent_detected` handling and the event-name normalization, feeding the same
  `onAgentStatus` hook in `server.ts` (task runs, notifications, keep-awake, `activity.ts`).
- desktop `listPanes`' `agent_status` and the host-tile relay of it (`host_tiles.ts`), if
  devc web subscribes to the same core (G9).
- `devc/herdr.ts`'s sidecar, for herdr-core users (G10).

**Not replaced:** `sessions.ts`'s `RUNNING_SCRIPT` / `MAC_RUNNING_SCRIPT` (which Claude session
runs in which pane, for resume). 7501 carries no session id. The script keeps working with
`HC_TERMINAL_ID` in place of `HERDR_PANE_ID`/`HERDR_SESSION` (G8). `sessions.ts`'s session list
(`list_sessions`) is unrelated to Herdr and stays.

## 6. Removable code

When the move is done (devc-web-hc decides the order):

- `devc/web/herdr_bridge.ts`: `herdrExec`, `SERVER_SCRIPT`, `GLOBAL_EVENT_TYPES`,
  `normalizeEventName`, `isStructuralEvent`, `isHerdrLaunch` (and the `docker events` watch it
  serves), `isNoSessionError`, `BridgeError`'s `no_session`, `bridgeSupported`, `bridgeRequest`,
  `createPane`, the lifecycle connection and its `session.snapshot` refetches. Replaced by an
  hc client module (socket, framed calls, subscription).
- `devc/web/controllers.ts`: the `terminal session control --takeover` controller and its
  takeover handling. Replaced by attach channels.
- `devc/web/herdr_workspaces.ts`: workspace lookup/creation (labels instead).
- `Environment.herdrPath()`, `resolveHerdrPath`, `runDetached` of `herdr server`, the
  per-environment session names (`herdrSession`, `hostSessionName`).
- `devc/web/host_starts.ts`: the `devcd` session start/probe (`DEVCD_SESSION`, `pane.send_text`
  / `pane.rename` into it). The run-folder protocol (`output.log`, `heartbeat`, `result.json`)
  stays.
- `server.ts`: `focusPane`'s `pane.focus`, `livePane`/`liveOrchestratorPane`'s live `pane.get`,
  `read_selection`'s `pane.selection.read`, the `request` passthrough (`REQUEST_METHODS` in
  `protocol.ts` becomes devc-named operations).
- `static/renderer.js`'s frame painting and `static/term_mouse.js`'s server-side mouse; the
  `frame` and `scroll`/`mouse` messages of the WebSocket protocol.
- `devc-desktop/src/main/herdr.ts`: `findHerdr`, `bridgeSupported`, `herdrVersion`,
  `sessionRunning`, `ensureServer`, `bridgeRequest`, `createShell`, `listPanes`, `closePane`,
  `busyWith`, `readSelection`, `controlPane`, `desktopSessionName`, `loginShellFor`.
- The agents Feature's `installHerdr` as a devc web requirement (herdr-core is installed per
  machine by `hc machine add --install`).
- Kept: `sessions.ts` (scripts switched to `HC_TERMINAL_ID`), `pane_sessions.ts` (ids become
  addresses), `agents.ts` (plus an id map), `activity.ts` (fed by status events).

## 7. Gaps and decisions

Recommendations as surveyed; the user's decisions are in § 8.

1. **G1: which core on the Mac.** devc web, devc-desktop and the Herdr app should share the
   user's default core (session `default`) so every terminal is visible in all three. Check on
   the Mac where the Herdr app's core listens (`$XDG_RUNTIME_DIR` is usually unset there, so the
   state-dir socket) and that `Deno.connect` reaches it. _Recommendation:_ resolve the socket by
   herdr-core's rules, honor `HC_SOCKET`; a host check in devc-web-hc.
2. **G2: renderer rewrite.** Raw output means xterm.js does the emulation (modes, scrollback,
   mouse, query answers) instead of painting Herdr's frames. Simpler server, more page work, and
   every tile type (terminal tiles, host tiles in devc-desktop) changes. _Recommendation:_ do it;
   xterm.js already does this natively. Keep `renderer.js` the only xterm.js importer.
3. **G3: no rename.** Names are short ids, set once. _Recommendation:_ a `devc.title` label for
   the display title (free text works), the terminal `name` only for stable ids devc chooses
   (`start-<slug>`, `orch-<id>`).
4. **G4: no workspaces.** herdr-core has terminals and labels only; the Herdr app's spaces/tabs
   are the app's own data (stored as a document in each core). _Recommendation:_ label terminals
   `devc.repo=<card>` and `devc.env=<id>`; group in devc web by label. Whether the Herdr app
   should show devc's grouping is a question for the app (ask Herdr upstream if wanted).
5. **G5: command, then a shell.** Today an agent is typed into a shell so quitting it leaves the
   shell. _Recommendation:_ `terminal.run {line: "<cmd>; exec \"$SHELL\" -l"}`; or run the agent
   as the terminal's program (closing when it exits) where that reads better (orchestrator).
6. **G6: terminal environment.** Terminals get the login shell's environment, not
   `containerEnv`/`remoteEnv` (measured: no `CLAUDE_CONFIG_DIR`, so Claude Code started in its
   first-run setup and reported nothing). devc-sbx fixed this with `/etc/profile.d` and `zshenv`
   hooks. _Recommendation:_ devc containers get the same hooks (devc-web-hc), or devc passes
   `env` on `terminal.run` from the container's resolved environment.
7. **G7: no focus.** _Recommendation:_ devc web keeps "seen"/focus itself (it already maps
   `done` → `idle` on focus); send FOCUS frames on attach for the program's own focus reporting.
8. **G8: no session id in status.** _Recommendation:_ keep the running-process scripts, reading
   `HC_TERMINAL_ID` and prefixing the machine name. Alternatively ask Claude Code/pi to put a
   session id in a 7501 record (ask upstream: those agents, not Herdr).
9. **G9: devc-desktop's host terminals.** Once they are local hc terminals, devc web's own
   subscription sees their status, so the `POST /desktop/host-tiles` relay can go.
   _Recommendation:_ same plan as devc web (devc-web-hc open question 5), done after devc web.
10. **G10: `devc herdr` and the sidecar.** They serve the Herdr TUI. _Recommendation:_ keep
    until the user stops using the TUI; then remove both. An hc terminal running `devc attach`
    should get the container agent's 7501 status through `docker exec` (host check).
11. **G11: no machine-state events.** Unreachable/reconnected produce no event; `missed` after a
    remote reconnect (documented) was not observed. _Recommendation:_ poll `machine.list` every
    few seconds while the page is open, and on any call failing with `unavailable`; ask Herdr
    upstream for machine events.
12. **G12: agents without OSC 7501.** Copilot, Codex, OpenCode untested; any agent that doesn't
    report shows no status (the Herdr TUI guessed one). _Recommendation:_ test each on the Mac;
    fall back to `foreground.name` for "an agent is running" with no state; ask the agent's
    makers (not Herdr) for 7501.
13. **G13: a wiped machine needs rm + add.** A container rebuilt without its herdr-core state
    leaves the machine `unreachable: a different core answers there`. _Recommendation:_ keep
    herdr-core state on a volume (as devc-sbx does), and have devc's machine code detect that
    `why` and re-add.
14. **G14: preview protocol.** Generation 1 is growth-only but "preview". _Recommendation:_
    check `hello.generation === 1` and required `features` at connect; fail with a clear message
    naming the herdr-core version otherwise.

## 8. Decisions (with the user, 2026-12-10)

These supersede §7's recommendations where they differ.

1. **G1 cores: today's session layout, one to one.** Each Herdr TUI session becomes the
   herdr-core session (`HC_SESSION`) of the same name on the Mac: host projects
   `devc-<slug>-<hash>`, starts `devcd`, devc-desktop `devc-desktop-<hash>` (the app's private
   state, invisible to the Herdr app and `hc ls`, as today). Only container machines register on
   the Mac's **default** core, beside devc-sbx's sandboxes (a registry and relay entry: their
   terminals run in the container's own core; no host terminals). devc web connects to each
   session it uses. Host check: where the default core listens on the Mac. Reconfirmed with
   the user: the Herdr app connects to a single core (`hc connect`, `HC_SESSION` from its own
   environment, no in-app choice; herdr-app `src/hc.rs`), so a dedicated `devc` session for
   machines would hide them from it.
2. **G2 renderer:** rewrite `renderer.js` as an xterm.js emulator on the raw attach stream;
   scroll, mouse and selection move into the page; `renderer.js` stays the only xterm.js
   importer.
3. **G3 rename:** a free-text `devc.title` label; `name` only for stable ids devc picks.
4. **G4 grouping:** labels (`devc.repo=<card>`, `devc.env=<id>`), grouped in devc web only; the
   Herdr app shows them ungrouped.
5. **G5 agents:** the agent is the terminal's own program (its argv), no wrapping shell (the
   shell today was a side effect, not a feature). When it exits the terminal is `finished` but
   kept (no `rm`): the tile shows its last screen (`terminal.read`) and exit code, with close
   and resume; devc removes it on close.
6. **G6 environment:** profile hooks in devc containers (`/etc/profile.d`, `zshenv`), as
   devc-sbx does, so every login-shell terminal gets the container's environment.
7. **G7 focus:** devc web tracks focus/seen itself (`done` → `idle` once seen) and sends FOCUS
   frames on the attach.
8. **G8 session ids:** keep the running-process scripts, reading `HC_TERMINAL_ID` and prefixing
   the machine name.
9. **G9 devc-desktop:** moves in the **same plan** as devc web (its host terminals draw with devc
   web's `renderer.js`, so the renderer change ships once). The `POST /desktop/host-tiles` relay
   **stays**: devc-desktop posts host-tile facts read from its own core; devc web never touches
   the app's session.
10. **G10 `devc herdr` and the sidecar:** kept for now (the user still uses the TUI); removed in
    a later cleanup.
11. **G11 machine state:** poll `machine.list` every few seconds while a page is open and at once
    when a call fails with `unavailable`; ask Herdr upstream for machine events.
12. **G12 agents without 7501:** test Copilot, Codex and OpenCode in the Mac host checks; for any
    that don't report, show "running" from `foreground.name`, with no state.
13. **G13 rebuilds:** herdr-core state on a per-container volume (as devc-sbx), and devc removes
    and re-adds the machine when `why` says a different core answers there.
14. **G14 protocol:** require `generation` 1 and the features devc uses (`framed`, `attach`,
    `events`, `status`) from `hello`; otherwise a clear error naming the herdr-core version.
