# devc-web-host-keepawake — devc web keeps the Mac awake while agents work

Today the Mac stays awake through devc-bridge: Claude Code hooks in each container run
`devc-bridge ping`, and the bridge runs `caffeinate` until pings stop for
`DEVC_BRIDGE_KEEPAWAKE_IDLE_MS`. Sandboxes cannot reach the bridge (the proxy refuses
`host.docker.internal`), and the hooks are wiring the user must maintain per agent.

devc web already receives every pane's agent status from Herdr (`pane.agent_status_changed` →
`onAgentStatus` in `server.ts`), for every environment kind. After this plan **devc web also
runs `caffeinate` while any agent anywhere is working**. That covers sandboxes and host
projects, which have no bridge. devc-bridge's keep-awake stays as it is for devc containers: it
works without devc web running, which devc web's cannot (decided with the user 2026-12-10).
Both may hold `caffeinate` at once; that is harmless.

Design: [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md) (decision 6).
[keepawake-ping-telemetry](keepawake-ping-telemetry.md) (the bridge's idle timeout) is unaffected.

**Status: after [devc-web-hc](devc-web-hc.md)** (order decided 2026-12-10), with the defaults
below; the user may change any of them before it is built. Its agent status then comes from
herdr-core, not the Herdr TUI's `pane.agent_status_changed`: re-point the touchpoints below to
whatever devc-web-hc feeds `onAgentStatus` from before building.

> **Implementing agent:** check that devc-web-hc is done (`.plans/archived/devc-web-hc.md`). If
> not, stop and report. If it is, update this plan's touchpoints to the agent-status source it
> built, then build.

**Working on devc web:** load the `devc-web` skill first (a user-level skill; ask the user if it is not offered): the
user may be running `devc web --live` from this checkout, and the skill says which edits reach
their tab and in what order to make them. Server → page messages are specified in
[archived/devc-web.md](archived/devc-web.md) § "Browser ⇄ server WebSocket protocol"; add new
ones there. `devc/web/protocol.ts` validates only browser → server messages.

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
- **D4. No devc web, no keep-awake for sandboxes and host projects.** Accepted: sandboxes are
  run from devc web. devc containers keep the bridge's keep-awake, which needs no devc web.
- **D5. devc-bridge's keep-awake is kept** (decided with the user 2026-12-10). devc web does not
  skip devc containers: its rule is the same for every kind, and a second `caffeinate` changes
  nothing.

## Checklist

### devc web

- [ ] New `devc/web/keepawake.ts`: the state (which `(environment, pane)` are working, the grace
      timer, the child process) as a small class with injected clock and spawn, so tests drive it
      without `caffeinate`
- [ ] `server.ts`: `onAgentStatus` feeds it; a pane or environment that goes away is no longer
      working; it is started and stopped with leadership (where the task queues are)
- [ ] The leader writes `keepawake.json`; every server watches it (Contracts)
- [ ] A `keepawake` server → page message (Contracts), sent on change and to each new client,
      as `bridge_status` is (`server.ts`), and added to the protocol spec
- [ ] The page shows devc web's own keep-awake state beside the bridge's `caffeinate` marker
      (`static/lib/host_status.js`, `static/host-status.js`, `static/client.js`): awake when
      either holds it, with which one in the tooltip
- [ ] Tests: working starts it; idle after working stops it only after the grace period; a new
      working pane during the grace period cancels the stop; a removed environment counts as not
      working; losing leadership stops it; non-darwin never spawns

- [ ] Validation passes

## Existing touchpoints

- `devc/web/server.ts` — `onAgentStatus(pane_id, agent, agent_status)` per environment; the
  leader block (`lead(...)`, `leader.leading()`), where host-wide work starts and stops;
  `bridgeStatus` / `bridge_status` message.
- `devc/web/leader.ts` — the lock that picks one server.
- `devc/web/bridge_status.ts` — reads devc-bridge's pidfile and state markers; keeps reporting
  whether the bridge runs (`running`).
- `.plans/archived/devc-web.md` § "Browser ⇄ server WebSocket protocol" — where server → page
  messages (like `bridge_status`) are specified; `keepawake` is added there.
- `devc-bridge/host/keepawake.ts` — the bridge's state machine, unchanged; its `-dims` reasoning
  is the reference for `devc/web/keepawake.ts`.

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
- `bridge_status.ts` keeps reporting the bridge (running, its `caffeinate` marker); devc web's
  own state is a separate message.

## Validation

- In `devc/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`.

## Host checks

- [ ] With devc web running on the Mac, start an agent turn in a sandbox (or a host project): `pmset -g assertions` lists
      `caffeinate`; 5 minutes after the turn ends it is gone; the page shows on, then off
