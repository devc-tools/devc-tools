---
status: done
completed: 2026-12-10
---

# devc-web-hc — devc web and devc-desktop on herdr-core

Move devc web's and devc-desktop's terminals, panes and agent status from the Herdr TUI (`herdr`
servers, `remote-api-bridge`, `terminal session control`) to herdr-core (`hc`). Design decision
5 in [design/devc-web-sandboxes.md](../design/devc-web-sandboxes.md). Every contract below comes
from the survey, [design/herdr-core-api.md](../design/herdr-core-api.md) (read it first: § 2 client
access, § 4 attach and events, § 5 status), and the user's decisions in its **§ 8**, which this
plan builds and does not reopen.

**Status: done** (2026-12-10; phases A–D committed). D1–D5 below were decided with the user the
same day. The host checks at the end are the user's, on the Mac.

> **Implementing agent:**
>
> - Load the `devc-web` skill before touching `devc/web/**` (a user-level skill; ask the user if
>   it is not offered). The user may run `devc web --live` from this checkout.
> - **Phase B changes the page ⇄ server protocol and the renderer.** Under `--live` the page is
>   this checkout's but the server is the user's installed `devc`: once B's page edits land,
>   that tab's terminals stop drawing until the server is new too. **Tell the user before
>   starting B**, and let them switch to `--live-yolo` or plain `devc web` (installed). Save
>   server files before page files.
> - Phase C changes devc-desktop; its drawer bundles devc web's page at build time, and its
>   `/main` host tiles load the page live from devc web. B and C ship together: the user
>   updates devc and rebuilds the app after both.
> - Commit after each phase (A, B, C, D), each with tests and checks passing.

## Outcome

devc web and devc-desktop moved from the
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

- devc web and devc-desktop speak herdr-core's socket API (one shared client in `devc-core`);
  no `herdr` binary, server or `remote-api-bridge` is used by either.
- Each devc container is a herdr-core **machine** on the Mac's default core (beside devc-sbx's
  sandboxes), reached through a devc relay (`devc __hc-via`), with its herdr-core state on a
  volume and the container's environment in every terminal.
- Today's Herdr TUI sessions on the Mac become herdr-core sessions one to one (short names: see
  C2): each host project, the `devcd` starts, devc-desktop's host terminals.
- The page's terminal is an xterm.js emulator on herdr-core's raw output; scroll, mouse and
  selection are the page's own.
- Agent status comes from herdr-core's OSC 7501 `status` events; the `onAgentStatus` hook keeps
  its shape.
- Kept: `devc herdr` and its sidecar (they serve the Herdr TUI, G10); the agents Feature's
  `installHerdr` option (no longer required by devc web).

## Decisions (with the user, 2026-12-10)

- **D1 — who adds machines.** devc web's **leader** (`leader.ts`) only: when a container is
  discovered running and after each container start. The devc CLI does not add machines. Only
  one process adds because herdr-core renames a taken name with a suffix (`-2`) rather than
  failing, so two adders would make two machines.
- **D2 — `down` keeps, `prune` sweeps** (as Docker keeps named volumes on `docker rm`, and as
  devc-sbx's `down` keeps its machine and volume). `devc down`, `stop` and devc web's
  `downProject` leave the project's herdr-core machine and state volume: the machine shows
  `unreachable`, and the next `up` gets its terminals back. `devc prune` (which already removes
  devc-bridge keys no container maps to) also removes devc's herdr-core state volumes and
  machines (`devc-…` with a `__hc-via` target) whose project folder has no container, running
  or stopped; `--dry-run` lists them.
- **D3 — no migration.** Agents running in Herdr TUI panes when the user switches are not shown
  in devc web; they stay reachable with `devc herdr`. New terminals are herdr-core terminals.
- **D4 — short session names** (forced: herdr-core refuses a session whose socket path exceeds
  the OS limit, 103 bytes on macOS; today's `devc-<slug24>-<hex8>` and `devc-desktop-<hex12>`
  do not fit under `~/.local/state/herdr-core/<s>/<s>.holder.<8hex>.sock`). Names in C2.
- **Machines on the default core** (confirmed after checking the Herdr app: it connects to one
  core only, through `hc connect`, choosing it by `HC_SESSION` in the app's own environment,
  with no in-app choice; a dedicated `devc` session would hide containers and sandboxes from
  it).
- **D5 — herdr-core on the Mac is a prerequisite**, installed by the user (README hint:
  `curl -fsSL https://releases.herdr.dev/core/install.sh | sh`); devc never installs it on the
  host. In containers it is installed by `machine add --install` / `machine update`.

## Checklist

### Phase A — foundations (no visible change; commit)

- [x] `devc-core/hc.ts`: the client (C1), with tests (codec, event reducer, connection logic over
      an in-memory duplex; no socket in tests)
- [x] Names (C2): machine and session name functions, pure, tested
- [x] `devc __hc-via` relay (C3), with tests of its argv and failure messages
- [x] Container contributions (C5): login-env file and state volume mounts in
      `devcContributions`; the login-env writer; devc-config Feature 0.2.0 (state dir, link,
      zshenv hook); `DEVC_CONFIG_FEATURE` pin bumped (the workflow guard keeps them in step)
- [x] Machine lifecycle (C4): the pure decision function and its runner, tested; `devc prune`
      sweeps orphaned machines and volumes (D2), with `--dry-run` and its help text

### Phase B — devc web (tell the user first; commit)

- [x] `Environment` (C6): herdr-core fields replace the Herdr TUI ones, in `environment.ts`,
      `containers.ts`, `env_host.ts`
- [x] Per-environment terminals (C7): replace `herdr_bridge.ts`'s `ContainerSession` and its
      lifecycle/status connections; `SessionHooks` consumers in `server.ts` keep working on the
      translated panes; the leader runs C4
- [x] Attach streams (C8) replace `controllers.ts`
- [x] Starts and actions (C9): every `pane.*` / `tab.*` / `workspace.*` / `agent.prompt` call in
      `server.ts`, `herdr_workspaces.ts` (removed), `host_starts.ts` (`devcd` core session)
- [x] Running agents (C10): `sessions.ts` scripts, `pane_sessions.ts`, `RunningSession`
- [x] Protocol (C8): `protocol.ts` and its tests; the spec table in
      `.plans/archived/devc-web.md` § "Browser ⇄ server WebSocket protocol"
- [x] Page: `renderer.js` as an emulator; tiles and host terminal pages on `output`; scroll,
      mouse (`term_mouse.js`) and selection client-side; container states (C12); no
      `start_session`
- [x] Remove the Herdr TUI path from devc web (design § 6, except `devc herdr` and its sidecar)

### Phase C — devc-desktop (commit)

- [x] `devc-desktop/src/main/herdr.ts` replaced by an hc-based module on the shared client (C11),
      session `devca-<hex10>`
- [x] IPC and preload (`host-term:*`, `window.hostTerm`, `window.devcHost`): output bytes instead
      of frames; no scroll/mouse/selection commands (C11)
- [x] Host-tile facts relay unchanged in shape, read from the app's core
- [x] devc-desktop tests; `build.mjs` alias for the shared client

### Phase D — tidy (commit)

- [x] Docs: `devc/README.md` (devc web needs herdr-core on the Mac; how containers appear in the
      Herdr app), devc-config Feature README, `.plans/design/devc-design.md` if it names Herdr
      TUI sessions for devc web
- [x] [devc-web-host-keepawake](devc-web-host-keepawake.md): re-point its touchpoints to C7's
      `onAgentStatus` source (a note in that plan, no code)
- [x] Host checks below handed to the user

## Existing touchpoints

devc web (`devc/web/`):

- `herdr_bridge.ts` — Herdr TUI bridge, lifecycle and status connections, `ContainerSession`,
  `createShell`/`createdPane`/`paneAtFolder`, `SessionHooks`. Replaced by C7; `paneAtFolder`'s
  rule (a shell already at the folder) reimplemented on hc terminals.
- `controllers.ts` — `terminal session control --takeover` per pane. Replaced by C8.
- `herdr_workspaces.ts` — per-repo workspaces. Removed (labels, C9).
- `environment.ts` — `Environment` (`herdrSession`, `herdrPath`, `runDetached`),
  `RunningSession`, `hostSessionName`. C6.
- `containers.ts` — `Discovery`, `resolveHerdrPath`, the `docker events` watch (incl.
  `isHerdrLaunch` → `onLaunch`), `ContainerEnvironment`. C6; the launch watch goes.
- `env_host.ts` — host projects, `HostSource` (finds sessions with `herdr session list --json`,
  starts `herdr server`). Host terminals move to the project's hc session (C2, C9).
- `host_starts.ts` — starts in Herdr session `devcd`. Same run-folder protocol, hc session
  `devcd` (C9).
- `sessions.ts` (`RUNNING_SCRIPT`, `MAC_RUNNING_SCRIPT`, `parseRunningOutput`),
  `pane_sessions.ts` — C10.
- `agents.ts` — agent ids and commands; plus the `status.app` → id map (C7).
- `server.ts` — every `bridgeRequest` call site (survey § 3 lists them by function:
  `editorPane`, `liveOrchestratorPane`, `orchestratorRequest`, `openTab`, `change`,
  `routeBusy`, `resumeInPane`, `prompt` (`ask_agent`), `focusPane`, `read_selection`,
  `request`, `livePane`, `recordPanes`), `onAgentStatus`, `ContainerState` handling,
  `start_session`, `retry`.
- `protocol.ts` — `ClientMessage`, `REQUEST_METHODS`. C8.
- `activity.ts`, `host_tiles.ts` — consumers of agent status; shapes unchanged.
- `leader.ts` — who runs C4.
- Page: `static/renderer.js` (only xterm.js importer), `client.js`, `tiles.js`, `cards.js`,
  `sidebar.js`, `menus.js`, `containers.js`, `host-terminal.js`, `term_mouse.js`,
  `lib/sidebar.js` (`paneLabel`, `paneTitle`).

devc CLI and core:

- `devc/main.ts` — hidden subcommands (`WEB_START_SUBCOMMAND` pattern) → `__hc-via` (C3); `prune`
  (D2), `help.ts`'s `prune` text.
- `devc-core/container.ts` — `connectionFor`, `dockerExecArgv`, `startContainer`'s `afterUp`.
- `devc-core/overlay.ts` — `devcContributions`, `BASELINE_FEATURES`, `DEVC_CONFIG_FEATURE`,
  `bridgeMount` (the pattern for C5's mounts); `merged_config.ts` `projectKey`.
- `features/devc-config/` — `devcontainer-feature.json`, install script, README.

devc-desktop:

- `src/main/herdr.ts`, `src/main/main.ts` (host terminal section, `postTileFacts`, `host-term:*`
  handlers), `src/main/pty.ts`, the preloads, `src/renderer/devc-web.d.ts`, `build.mjs`
  (`devc-web` alias), `tests/`.

Reference (read, never copy): devc-sbx's herdr-core integration — `devc-sbx/cli/commands.ts`
(`herdrAfterUp`, `herdrListed`, `runHc`), `resources.ts` (`herdrVolumeName`),
`sandbox_config.ts` (`loginEnvText`, the zshenv hook).

## Contracts

### C1 — `devc-core/hc.ts`, the herdr-core client

Runtime-neutral (`node:` builtins only), so devc (Deno, from source) and devc-desktop (Node,
bundled) share it. Wire facts are in the survey § 2 and § 4 and herdr-core's
`schema/README.md`; this is devc's surface over them.

```ts
/** herdr-core's Terminal record, as far as devc reads it; other fields are kept as received. */
export interface HcTerminal {
  address: string; // 't7' or 'machine/t7', as the connected core sees it
  name: string | null;
  argv: string[];
  cwd: string; // start folder
  state: 'live' | 'finished';
  labels: Record<string, string>;
  title: string;
  foreground: { pid: number; name: string; argv: string[]; cwd: string } | null;
  status: HcStatus | null;
  status_ms: number | null;
  turn: number;
  exit_code: number | null;
  reason: string | null;
  cols: number;
  rows: number;
  created_ms: number;
}
export interface HcStatus {
  state: string; // idle | working | done | blocked | error | …
  app?: string;
  kind?: string | null;
  msg?: string;
}
export interface HcEvent {
  seq: number;
  type: string;
  terminal?: string;
  machine?: string;
  data: Record<string, unknown> | null;
}

/** A failed call: herdr-core's `data.kind` (`not_found`, `unavailable`, `usage`, …), or devc's
 *  own `incompatible` (the hello check) and `no_core` (socket missing / refused). */
export class HcError extends Error {
  readonly kind: string;
  readonly hint?: string;
}

/** The client socket for `session` by herdr-core's rules: HC_SOCKET, else
 *  $XDG_RUNTIME_DIR/herdr-core/<s>.sock, else /run/user/<uid>/herdr-core/<s>.sock when that
 *  directory exists (Linux), else ${XDG_STATE_HOME:-$HOME/.local/state}/herdr-core/<s>/<s>.sock.
 *  Pure apart from the one directory check. */
export function hcSocketPath(
  session: string,
  env: Record<string, string | undefined>,
  host: { platform: string; uid: number; home: string },
): string;

/** Framed connection: `hello {generation: 1, framed: true}`, then calls and attach streams.
 *  Rejects with `incompatible` unless generation is 1 and features include framed, attach,
 *  events and status (G14; the message names the core's version). */
export function connectHc(socketPath: string): Promise<HcConnection>;

export interface HcConnection {
  readonly version: string;
  readonly features: readonly string[];
  call<T = unknown>(
    method: string,
    params: Record<string, unknown>,
  ): Promise<T>;
  attach(
    params: {
      terminal: string;
      cols: number;
      rows: number;
      history?: number;
      observe?: boolean;
      resumed?: boolean;
      display?: {
        fg?: string;
        bg?: string;
        cursor?: string;
        cell?: [number, number];
      };
    },
    on: {
      data(bytes: Uint8Array): void;
      closed(
        reason: {
          reason: string;
          exit_code?: number | null;
          signal?: number | null;
        },
      ): void;
    },
  ): Promise<HcStream>;
  close(): void;
  /** Settles when the socket ends: null on close(), else why. */
  readonly ended: Promise<HcError | null>;
}
export interface HcStream {
  input(bytes: Uint8Array): void; // DATA
  automaticInput(bytes: Uint8Array): void; // kind 6 when negotiated, else DATA
  resize(cols: number, rows: number): void;
  focus(focused: boolean): void;
  close(): void; // CLOSE; no `closed` callback follows
}

/** Plain connection carrying `events.subscribe`. `snapshot` runs first and after every
 *  `missed`; heartbeats are swallowed. */
export function subscribeHc(
  socketPath: string,
  filter: { labels?: Record<string, string>; terminal?: string },
  on: {
    snapshot(seq: number, terminals: HcTerminal[]): void;
    event(ev: HcEvent): void;
  },
): Promise<{ close(): void; ended: Promise<HcError | null> }>;

/** Applies one event to a terminal map keyed by address, per schema/README's "apply" table
 *  (created, lost, restarted, keep, finished, removed, status, turn, title, labels, size,
 *  foreground; `doc` ignored). Pure. Returns the changed record, or null for a removal. */
export function applyHcEvent(
  terminals: Map<string, HcTerminal>,
  ev: HcEvent,
): HcTerminal | null;

/** Frame codec: [channel u32 LE][kind u8][len u32 LE][payload]. Pure. */
export function encodeFrame(
  channel: number,
  kind: number,
  payload: Uint8Array,
): Uint8Array;
export function decodeFrames(
  buf: Uint8Array,
): {
  frames: { channel: number; kind: number; payload: Uint8Array }[];
  rest: Uint8Array;
};
```

Flow control: the client returns CREDIT for bytes as it hands them to `data` (the viewer behind
a WebSocket is not back-pressured; herdr-core repaints a viewer more than 4 MiB behind). Exported
from `devc-core/mod.ts` too.

### C2 — names

| What                                                   | Name                                                                                                                                                                    | Where                                               |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| A devc container's machine (on the Mac's default core) | `devc-<slug>-<hex6>`: slug of the project folder's basename as `hostSessionName` makes it, at most 18 chars; hex6 = first 6 hex of SHA-256 of `localFolder`. ≤ 30 chars | one per **project folder**, so it survives rebuilds |
| A host project's core session                          | `devch-<hex10>` (hex of `localFolder`)                                                                                                                                  | Mac                                                 |
| Starts                                                 | `devcd`                                                                                                                                                                 | Mac                                                 |
| devc-desktop's host terminals                          | `devca-<hex10>` (hex of the app's `userData` path, as `desktopSessionName` hashes it)                                                                                   | Mac                                                 |
| The shared core for machines                           | the default (`HC_SESSION`, `HC_SOCKET` from the login environment honored)                                                                                              | Mac                                                 |

Session names are at most 16 chars so the longest socket path fits for usernames up to 17
chars; a longer path is herdr-core's `usage` error, surfaced as C12's `error` with its message.
Machine names never start `devc-sbx-` (a slug `sbx` alone is fine: the hex follows).

### C3 — the relay: `devc __hc-via <localFolder> <line>`

- Added with `herdr-core machine add --name <N> --install --via '<self> __hc-via <quoted
  localFolder>'`; `<self>` is the same self-exec argv `host_starts.ts` uses for `__web-start`,
  shell-quoted. herdr-core appends `<line>` as the last argument.
- Finds the **running** devcontainer for `localFolder` (label `devcontainer.local_folder`),
  `connectionFor`s it, and runs `docker` with `dockerExecArgv(info, {interactive: true, cmd:
  ['sh', '-c', line]})`: stdin, stdout and stderr passed through, no TTY, nothing of its own on
  stdout. The single connection path (devc-core), as every other devc exec.
- Never starts a container. Not running, not found, or `connectionFor` failing: exit 1 with one
  stderr line (`devc: <folder>: container is not running`, …), which herdr-core shows as the
  machine's `why`.
- Hidden: not in `help.ts`.

### C4 — machine lifecycle (leader only)

A pure decision over `herdr-core machine ls --json` for one project, then `herdr-core` CLI calls
(add and update need the CLI: `--install` is not in the API):

| Machine for the project (name `N`, `via: true`, `target` ends with `__hc-via <quoted folder>`) | When                                                                        | Action                                                                                    |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| absent                                                                                         | container discovered running                                                | `machine add --name N --install --via V`                                                  |
| present                                                                                        | after a container **start** (docker `start` event, or devc web's own start) | `machine update N` (a new container lacks the binary in `~/.local/bin`)                   |
| `needs_update`                                                                                 | any listing                                                                 | `machine update N`                                                                        |
| `unreachable`, `why` contains `a different core answers there`                                 | any listing                                                                 | `machine rm N`, then add (G13)                                                            |
| name `N` taken by a machine whose target differs                                               | any                                                                         | no action; environment state `error` naming the conflict                                  |
| project `down` / `stop` (D2)                                                                   |                                                                             | nothing; `devc prune` later removes the machine and volume of a project with no container |

Machine state for the page is polled with `machine.list` (API) every 5 s while any client is
connected, and at once after a call fails with `unavailable` (G11). Non-leaders only poll.
Failed adds and updates are shown, not retried in a loop: the next discovery or start tries
again.

### C5 — container contributions

`devcContributions` gains, for every container devc starts (`projectKey` = `merged_config.ts`'s
key):

- **Login environment:** bind `~/.cache/devc/projects/<projectKey>/login-env.sh` (host, beside the merged config) →
  `/etc/profile.d/devc-env.sh`, read-only. Created empty before `up`; rewritten **in place**
  (same inode) after `up` (`startContainer`'s `afterUp`) and whenever devc web resolves a
  connection (`connectionFor`). Content: a comment line, then `export K='v'` (POSIX-quoted) for
  the container's `Config.Env` (containerEnv and image ENV) overlaid with the resolved
  `remoteEnv`, minus `HOME`, `USER`, `SHELL`, `HOSTNAME`, `PWD`, `SHLVL`, `TERM` and any name
  not matching `^[A-Za-z_][A-Za-z0-9_]*$`. (Measured: `CLAUDE_CONFIG_DIR`, a containerEnv in this
  devcontainer, was missing from herdr-core terminals.)
- **State volume (only with baseline Features on):** `type=volume,source=devc-<projectKey>-hc,
  target=/var/lib/devc/herdr-core`.
- **devc-config Feature 0.2.0:** at install (root): create `/var/lib/devc/herdr-core` owned by
  `$_REMOTE_USER`, mode 0700; link `$_REMOTE_USER_HOME/.local/state/herdr-core` → it unless that
  path exists; append `[ -r /etc/profile.d/devc-env.sh ] && . /etc/profile.d/devc-env.sh` to
  zsh's system zshenv (`/etc/zsh/zshenv` if `/etc/zsh` exists, else `/etc/zshenv`) when zsh is
  installed, marker-guarded. README and description updated. `DEVC_CONFIG_FEATURE` →
  `…/devc-config:0.2.0`.

### C6 — `Environment`

Removed: `herdrSession`, `herdrPath()`, `runDetached()` (if nothing else uses it),
`DiscoveryHooks.onLaunch`. Added:

```ts
/** Where the environment's terminals live: the core session devc web connects to, and the
 *  machine on it (null: the session's own terminals). */
readonly hc: { session: string; machine: string | null };
```

Containers: `{session: <default>, machine: <C2 name>}`. Host projects: `{session:
'devch-<hex10>', machine: null}`. `RunningSession` becomes `{session: string; terminal:
string}` (`terminal` = `HC_TERMINAL_ID`, local to that machine; C10).

### C7 — terminals per environment, and what the page sees

One `subscribeHc` per core session devc web uses, split per environment by address prefix
(`<machine>/`) for machines, or the whole session for a host project. Records are kept with
`applyHcEvent`; every snapshot or change is translated to devc's pane shape and sent with the
**existing** messages, so `SessionHooks` and the page keep their consumers:

- `snapshot`: `{container, snapshot: {panes: DevcPane[]}}` (no `workspaces`/`tabs`: the page's
  space labels need two or more workspaces and so show none).
- `pane_updated`: `{container, pane: DevcPane}` on a changed record.
- `agent_status`: `{container, pane_id, agent, agent_status}` when status changes, and
  `onAgentStatus(pane_id, agent, agent_status)` on the server, same shape as today.
- `pane_closed`: `{container, pane_id, reason}` on `finished` (reason as herdr-core gives it) and
  `removed`.

```ts
interface DevcPane {
  pane_id: string; // the herdr-core address, as the environment's core sees it
  cwd: string; // start folder
  foreground_cwd: string; // foreground.cwd, else cwd
  label: string; // labels['devc.title'] ?? ''
  terminal_title: string;
  terminal_title_stripped: string; // as today's stripping
  agent: string; // agents.ts id: status.app mapped ('claude-code' → 'claude', 'pi' → 'pi'),
  //               else foreground.name when it is a known agent command, else ''
  agent_status: string; // status.state when the program reported; '' otherwise
  state: 'live' | 'finished';
  exit_code: number | null;
}
```

Agents without a status mapping show no state (G12: Copilot, Codex, OpenCode get only "running"
from `foreground.name`). `ContainerState` per C12.

**Pane ids from the page are checked:** every message naming a `pane_id` resolves it only among
that environment's own records (by prefix for machines); anything else is `not_found`. Nothing a
page sends becomes a herdr-core address or method unchecked (the socket has no auth).

### C8 — terminal I/O and the WebSocket protocol

Server: one `HcStream` per open browser terminal (herdr-core allows many viewers; no takeover),
attached with the tile's `cols`/`rows`, `history: 1000`, and the page theme as `display`.

| Message                             | Direction     | Change                                                                                                                      |
| ----------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `open`                              | page → server | unchanged fields; the reply (`result`) is sent once attached                                                                |
| `output`                            | server → page | **new**, replaces `frame`: `container`, `pane_id`, `bytes` (base64 of raw output, first paint included)                     |
| `frame`                             | server → page | removed                                                                                                                     |
| `input`                             | page → server | unchanged (DATA)                                                                                                            |
| `input_auto`                        | page → server | **new**: `container`, `pane_id`, `bytes`: xterm.js's own query replies (AUTOMATIC_INPUT)                                    |
| `resize`                            | page → server | unchanged (RESIZE)                                                                                                          |
| `focus`                             | page → server | **new**: `container`, `pane_id`, `focused` (FOCUS; G7)                                                                      |
| `scroll`, `mouse`, `read_selection` | page → server | removed (xterm.js scrolls, encodes mouse as input, selects)                                                                 |
| `request`                           | page → server | `pane.rename {pane_id, label}` → `terminal.label {devc.title}`; `pane.close {pane_id}` → `terminal.kill` then `terminal.rm` |
| `new_shell`                         | page → server | `workspace_id` removed                                                                                                      |
| `start_session`                     | page → server | removed (nothing to start)                                                                                                  |
| `close`                             | page → server | unchanged (CLOSE)                                                                                                           |

Page: `renderer.js` writes raw bytes to xterm.js with scrollback (1000 lines), its own mouse
handling and selection; it stays the only xterm.js importer and keeps its `Renderer` shape where
it can (`write(bytes)` without a size; `onData`; a hook for xterm.js's own replies, routed to
`input_auto`). The spec table in `.plans/archived/devc-web.md` is updated to match.

### C9 — starts and actions

Every terminal devc starts gets the label `devc.env=<environment id>`, and where known
`devc.repo=<repo folder>` and `devc.title=<title>`.

| devc action                                                                                                         | herdr-core                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New shell (`new_shell`, `open_tab` without agent, `openTab` reuse)                                                  | `terminal.run {on: machine?, cwd, labels, size?, no_parent: true}` (no argv: the machine's shell). Reuse: an existing live shell whose `foreground.cwd` is the folder and whose foreground is the shell (as `paneAtFolder` decides today)                                                                            |
| New agent (`open_tab` with agent, `send_task`, resume, `ask_agent`'s fallback, `editorPane`'s editor, orchestrator) | `terminal.run {line: 'exec ' + <command from agents.ts / today's resume command>, cwd, labels, size?}`: the agent **is** the program (G5). On exit the terminal stays `finished` (no `rm`); the tile shows its last screen and exit code (`terminal.read` for a tile opened after it finished) with close and resume |
| Send to a running agent (send task into a pane, `ask_agent`, today `agent.prompt`)                                  | `terminal.send {terminal, text}`; a `blocked` refusal surfaces as today's busy error                                                                                                                                                                                                                                 |
| Busy checks (`routeBusy`, pull/reset/worktree guards)                                                               | `agent_status` `working`/`blocked` from C7                                                                                                                                                                                                                                                                           |
| Focus (`focusPane`)                                                                                                 | nothing in herdr-core; devc keeps seen state (`done` → `idle`) as today (G7)                                                                                                                                                                                                                                         |
| Live folder (`livePane`, `liveOrchestratorPane`)                                                                    | C7's `foreground_cwd` (updated about twice a second); no live call                                                                                                                                                                                                                                                   |
| Close                                                                                                               | `terminal.kill`, then `terminal.rm`                                                                                                                                                                                                                                                                                  |
| Host start (`host_starts.ts`)                                                                                       | core session `devcd`: `terminal.run {argv: [<self…>, '__web-start', …as today], name: 'start-<hex8>', labels: {'devc.start': <folder>}}`; following by run folder unchanged                                                                                                                                          |

### C10 — running agents

`RUNNING_SCRIPT` / `MAC_RUNNING_SCRIPT` print `R <session id> <HC_TERMINAL_ID>` per live Claude
process whose environment has `HC_TERMINAL_ID` (same record checks as today). The server forms
the address: `<machine>/<id>` for a container, `<id>` for a host project (its own session).
`pane_sessions.ts` keys by that address.

### C11 — devc-desktop

- Main process: an hc module on C1 (`build.mjs` alias `devc-core` → `../devc-core`, as
  `devc-web` is aliased; the tests' loader likewise), core session `devca-<hex10>`, started on
  demand. `findHerdr` → find `herdr-core` on the login shell's PATH, else
  `~/.local/bin/herdr-core`; refusal text: `The host terminal needs herdr-core: …`.
- `createShell` → `terminal.run` (no argv, `cwd` home, `size`); `listPanes` → `terminal.list`;
  `closePane` → kill + rm; `busyWith` → `foreground`; `controlPane` → `attach`;
  `readSelection` removed.
- Preload `PaneApi` (`host-terminal.js`): `onFrame(cb(paneId, Frame))` → `onOutput(cb(paneId,
  bytes: string /* base64 */))`; `paneCommand` takes `{type: 'input' | 'input_auto', bytes}`,
  `{type: 'resize', cols, rows}`, `{type: 'focus', focused}`; `readSelection` removed. IPC
  channel names otherwise unchanged. `PaneNews` unchanged, filled from the hc records.
- `POST /desktop/host-tiles`: unchanged body, filled from the app's core (devc web never
  connects to `devca-*`).

### C12 — what the page shows per environment

`ContainerState` becomes `'connecting' | 'connected' | 'no-hc' | 'incompatible' | 'unreachable'
| 'error'`, with `error` text:

- `no-hc`: no `herdr-core` on the Mac's login PATH or in `~/.local/bin` (hint: the install line,
  D5).
- `incompatible`: C1's hello check (the message names the version).
- `unreachable`: the machine's `state` is `unreachable`, or `connecting` for too long; text is
  its `why`.
- `error`: anything else (C4 conflicts, a refused session name).

`retry` re-polls `machine.list`, re-runs C4 for that project (leader) and reconnects.

## Concept boundaries

- **Herdr TUI** (`herdr`, sessions, workspaces, tabs, panes, `remote-api-bridge`) vs
  **herdr-core** (`herdr-core`/`hc`, core sessions, machines, terminals, labels) vs **the Herdr
  app**. After this plan, `devc herdr` and its sidecar are the only Herdr TUI code devc keeps.
- **"session"** means four things here: a herdr-core core session (`HC_SESSION`, C2); a Herdr
  TUI session (`devc herdr` only); an agent's conversation (`RunningSession.session`, a Claude
  session id); a devc web WebSocket client. Name variables for which one.
- **`pane_id`** on the wire keeps its name; its value is a herdr-core address. A DevcPane's
  `label` is devc's title (`devc.title`), not herdr-core's labels map.
- **Environment `id`** (Docker id / `host-<hex16>`) ≠ machine name ≠ core session name.
- **`devc __hc-via`** (the herdr-core relay) ≠ **devc-bridge** (host commands granted to a
  container) ≠ `herdr_bridge.ts` (removed).
- devc-sbx's machines `devc-sbx-<name>` are devc-sbx's; C4 never touches a machine whose target
  is not a `__hc-via`.

No `.gitignore` changes (nothing generated in the repo).

## Validation

- `cd devc && deno task check && deno task test`; devc-core's tests (and its npm build if
  `mod.ts` exports change); devc-desktop's test and build scripts; `deno fmt --check` at the
  root; `tests/workflow_guards_test.sh` (the Feature pin).
- In the devcontainer, end to end without Docker: herdr-core installed in `~/.local/bin`; devc
  web from the checkout with a stub `docker` (devc-web skill) and a **host project**: open a
  shell tile, type, resize, scroll back, select, rename, close; start an agent tile (pi, or
  Claude with `CLAUDE_CONFIG_DIR`), see `working` → `done`, quit it and see the finished tile;
  a second browser client on the same terminal; a `devcd` start runs and is followed.
- The relay without Docker: unit tests of its argv and failure lines; C4's decision table
  tested case by case.
- The page without a server: agent-browser with a fake WebSocket delivering `output` bytes
  (devc-web skill), checking scrollback, mouse-mode programs and `input_auto`.

## Implementation notes (2026-12-10)

- **Deviations from the contracts.** `RunningSession` (C10) keeps `hcSession` beside
  `terminal`, so a host project's running agents are matched to its own core session only.
  `open` sends no display facts (C8's optional `display`): the core's defaults apply. The
  `devc web --session NAME` flag is still parsed and ignored (documented as such), so existing
  argument lists (devc-desktop's `desktopWebArgs`) keep working; removing it is the user's call.
- **devc-desktop** speaks devc-core's client through `src/main/hc_host.ts` (`HostCore`); the
  `devc-core` alias is in `build.mjs`, the tests' loader and `tsconfig.json`.
- **Checked in the devcontainer:** devc (`deno task check`, `deno task test`: 1265 passed),
  devc-desktop (`tsc`, `npm test`: 76 passed, `npm run bundle`), devc-core (`deno test`: the
  two failures that predate this plan, `default_config_test` materialized and `git_dirs`
  `cliWorktreeMounts`; `npm run check`, `portability-check`), root `deno fmt --check`,
  `tests/workflow_guards_test.sh`. End to end against a real herdr-core 0.1.23 session (not the
  user's): `EnvTerminals` + `StreamManager` (start, type, output, `foreground_cwd`, close →
  `pane_closed`, removed) and devc-desktop's `HostCore` (shell, attach, input, output, busy,
  close). devc-core's `npm run build` could not run here (its `node_modules` holds the Mac's
  esbuild); the same bundle built with Linux esbuild. Not done here: the agent-browser page
  check with a fake WebSocket, and devc web from the checkout with a stub `docker`; the host
  checks below cover the page live.

## Host checks (Mac, for the user)

1. devc web finds the default core the Herdr app uses (G1); `no-hc` shows the hint when
   `herdr-core` is absent.
2. A devc container: discovered → machine `devc-…` added and installed; terminals open; the
   container shows in the Herdr app with the same terminals.
3. Rebuild the container: machine updated, **terminals' state kept** (volume); a container
   without baseline Features: `unreachable` → automatic rm + add.
4. `devc down` / `stop` → `unreachable`; `up` / start → connected again with the terminals kept;
   after `down`, `devc prune --dry-run` lists the machine and volume and `devc prune` removes
   them.
5. Agents: Claude Code and pi status in a container and a host project; Copilot, Codex,
   OpenCode: record which report OSC 7501 (G12).
6. Terminal environment in a container terminal (`echo $CLAUDE_CONFIG_DIR`, in zsh and bash).
7. devc-desktop: drawer and `/main` host tiles draw, type, resize; host-tile tabs show status.
8. Two devc web servers (CLI + desktop): one machine per project (only the leader adds).
9. A long home path: session names fit (C2).
10. Rebuild devc-desktop (`npm ci` on the Mac, then `npm run build:mac`) and update `devc`; the
    Containers pane's protocol check passes, and the drawer bundles the new page.
11. In a browser: scrollback, selection and copy (incl. **Copy as one line** and quote bars),
    mouse-mode programs (vim, an agent TUI), `input_auto` replies, focus → an agent's finished
    turn seen, the editor tile, the orchestrator panel, Send task, and a `devcd` start followed
    across a devc web restart.
