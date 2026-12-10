# devc-web-host-keepawake — devc web keeps the Mac awake while agents work

Today the Mac stays awake through devc-bridge: Claude Code hooks in each container run
`devc-bridge ping`, and the bridge runs `caffeinate` until pings stop for
`DEVC_BRIDGE_KEEPAWAKE_IDLE_MS`. Sandboxes cannot reach the bridge (the proxy refuses
`host.docker.internal`), and the hooks are wiring the user must maintain per agent.

devc web already receives every pane's agent status from Herdr (`pane.agent_status_changed` →
`onAgentStatus` in `server.ts`), for every environment kind. After this plan **devc web runs
`caffeinate` itself while any agent anywhere is working**, and devc-bridge's keep-awake
(`ping`, `caffeinate`, the keepawake state machine) is removed.

Design: [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md) (decision 6). Supersedes
[keepawake-ping-telemetry](keepawake-ping-telemetry.md) (there are no pings left to measure).

**Status: ready** (2026-12-10), with the defaults below; the user may change any of them before
it is built.

## Decisions (defaults, 2026-12-10)

- **D1. Awake while an agent is `working`**, in any pane of any environment devc web is
  connected to, plus a grace period of 5 minutes after the last pane stops working (so short
  gaps between turns do not toggle `caffeinate`). `blocked` (waiting for the user), `idle`,
  `done` and unknown do not keep it awake.
- **D2. Only the leader server does it** (`leader.ts`), like the task queues: several devc web
  servers can run at once and one `caffeinate` is enough. A server that stops leading stops its
  `caffeinate`.
- **D3. macOS only:** `caffeinate -dims` (the flags devc-bridge uses; its README explains them),
  run as a child of the server and killed when the period ends, the server stops leading, or the
  server exits. On other platforms nothing runs and the state is reported as unavailable.
- **D4. No devc web, no keep-awake.** The Mac is kept awake only while a devc web server runs
  (the CLI's or devc-desktop's). Accepted: devc web is how agents are run.
- **D5. devc-bridge's keep-awake is removed outright**, not kept beside: one mechanism per
  feature. The user removes the `devc-bridge ping` hooks from their Claude settings (host check).

## Checklist

### devc web

- [ ] New `devc/web/keepawake.ts`: the state (which `(environment, pane)` are working, the grace
      timer, the child process) as a small class with injected clock and spawn, so tests drive it
      without `caffeinate`
- [ ] `server.ts`: `onAgentStatus` feeds it; a pane or environment that goes away is no longer
      working; it is started and stopped with leadership (where the task queues are)
- [ ] The leader writes `keepawake.json`; every server watches it (Contracts)
- [ ] Protocol: a `keepawake` message (Contracts), sent on change and to each new client
- [ ] The page shows devc web's own keep-awake state where it showed the bridge's `caffeinate`
      marker (`static/lib/host_status.js`, `static/host-status.js`, `static/client.js`); the
      bridge's `active` markers are no longer shown
- [ ] Tests: working starts it; idle after working stops it only after the grace period; a new
      working pane during the grace period cancels the stop; a removed environment counts as not
      working; losing leadership stops it; non-darwin never spawns

### devc-bridge

- [ ] Remove the reserved `ping` command and the `caffeinate` built-in: host
      (`devc-bridge/host/core.ts`, `keepawake.ts`, `config.ts`, `main.ts`, `tray.ts` as they use
      them) and client (`devc-bridge/client/devc-bridge.ts` help text)
- [ ] Remove `DEVC_BRIDGE_KEEPAWAKE_*` settings and the README sections on keep-awake and on
      wiring `ping` into Claude Code hooks; say keep-awake is devc web's
- [ ] Remove or update the tests that cover them (`devc-bridge/host/tests/`, `devc-bridge/tests/`)
- [ ] `features/devc-bridge/README.md`: drop `ping` from its examples (use `echo`)

### Plans

- [ ] `keepawake-ping-telemetry.md`: status line says superseded by this plan; `PLAN.md` moves it
      out of Pending into Completed as superseded

- [ ] Validation passes

## Existing touchpoints

- `devc/web/server.ts` — `onAgentStatus(pane_id, agent, agent_status)` per environment; the
  leader block (`lead(...)`, `leader.leading()`), where host-wide work starts and stops;
  `bridgeStatus` / `bridge_status` message.
- `devc/web/leader.ts` — the lock that picks one server.
- `devc/web/bridge_status.ts` — reads devc-bridge's pidfile and state markers; keeps reporting
  whether the bridge runs (`running`).
- `devc/web/protocol.ts` — server → page message types.
- `devc-bridge/host/keepawake.ts` — the state machine being removed; its `-dims` reasoning moves
  into `devc/web/keepawake.ts`'s header.

## Contracts

- Server → page: `{ "type": "keepawake", "state": "on" | "off" | "unavailable" }`. `unavailable`
  on non-darwin, or when spawning `caffeinate` failed (then also an error line in the server log).
- The leader writes its state to `~/.config/devc/keepawake.json` (`{ "state": …, "since":
  <epoch ms> }`, written atomically on change); every server, the leader included, watches that
  file and sends what it says, so every page shows the one real state. No file: `off`.
- `devc/web/keepawake.ts` exports a class with at least: `status(envId, paneId, agentStatus)`,
  `removeEnvironment(envId)`, `setLeading(boolean)`, `state()`, `onChange(cb)`, `stop()`.
- Grace period: 300 000 ms, a named constant.

## Concept boundaries

- `keepawake.ts` (devc web) is not `activity.ts` (the time log) nor `usage.ts` (rate limits). It
  reads the same agent status events; it does not write the activity log.
- `bridge_status.ts` keeps meaning "is devc-bridge running"; it no longer implies keep-awake.

## Validation

- In `devc/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`.
- In `devc-bridge/host/` and `devc-bridge/client/`: `deno task check` and their tests
  (`deno task test` where defined).
- `grep -rn "devc-bridge ping\|KEEPAWAKE" --exclude-dir=archived --exclude-dir=node_modules .`
  finds nothing outside `.plans/` history.

## Host checks

- [ ] Remove `devc-bridge ping` from Claude Code hooks (user settings and any project settings)
- [ ] With devc web running on the Mac, start an agent turn: `pmset -g assertions` lists
      `caffeinate`; 5 minutes after the turn ends it is gone; the page shows on, then off
