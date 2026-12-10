# devc-web-outbox — agents reach devc web through an outbox in their environment

An agent asks devc web for two things today, both through devc-bridge over TCP to the Mac:
`task-add` (add a task to devc web's list; built, see [bridge-task-add](bridge-task-add.md)) and
`show` (open a file or diff at lines in devc web; planned, see [devc-show](devc-show.md)).
Sandboxes cannot reach the bridge. devc-bridge stays as it is for devc containers (design
decision 6).

Replacement: **an outbox inside the environment.** The agent runs a small command that writes a
request file into a folder in its own environment; devc web, which already execs into every
environment, reads and removes requests from there. No network, no token, nothing written on the
Mac by the environment, and the same in a devc container, a sandbox (both modes) and a host
project.

Design: [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md).

**Status: not ready** — decisions D0–D4 are the user's. After them, it can be built before or
after devc-web-sandboxes (it covers devc containers and host projects on its own). devc-show
should be built on this transport rather than on the bridge: update devc-show before building
either.

## Decisions for the user (recommendations first)

- **D0. Which environments use the outbox.** Recommended: **every kind** (devc containers,
  sandboxes, host projects), so agents have one command for `task-add` and `show` wherever they
  run, and devc-show is built once. The bridge's `task-add` then stays only until the user's
  agent instructions name the new command, and is removed after. Alternative: sandboxes and host
  projects only, devc containers keep `devc-bridge task-add` and get `devc-bridge show` (two
  commands for the same thing, chosen by where the agent runs).

- **D1. The command agents run, and how it gets there.** Recommended: one small POSIX `sh`
  script, `devc-outbox` (`devc-outbox task-add [--repo PATH] TEXT`,
  `devc-outbox show [--diff] PATH[:LINE[-END]]`), installed by the agents Feature into
  `/usr/local/bin` (devc containers and sandboxes both use that Feature), and on the Mac by
  `install.sh` for host projects. Alternative: keep the names `devc-bridge task-add` / `show` by
  having the bridge client write to the outbox (keeps agent instructions, but keeps the client).
- **D2. Where the outbox is.** Recommended: `$HOME/.local/state/devc-outbox/` in the
  environment (the remote user's home; on the Mac, the user's), `0700`, one file per request.
- **D3. How devc web reads it.** Recommended: one long-lived exec per running environment (an
  `sh` loop that every second moves finished request files to a `taken/` name and prints them as
  JSON lines), owned by the leader server; on exit it is restarted with the environment's other
  watches. Alternative: inotify where available (not in every image).
- **D4. Who acts on a request.** Recommended: the leader for `task-add` (it appends to
  `tasks.json` as the bridge does now, with `withTasksLock`); every server for `show` (each page
  decides whether it shows the agent's pane, as devc-show designs).

## Contracts (to fix after D1–D4)

- Request file: JSON, at most 16 KiB, written as `<id>.tmp` then renamed to `<id>.json` (`id`:
  time plus random). `{ "version": 1, "kind": "task-add" | "show", "cwd": "<abs path>",
  "pane": "<HERDR_PANE_ID or terminal id, if set>", … kind fields }`.
  - `task-add`: `{ "text": string (≤ 4000 chars), "repo"?: "<abs path>" }`.
  - `show`: devc-show's request fields (`path`, `start`, `end`, `diff`).
- Everything in a request is untrusted: validated with the same checks the bridge's `task-add`
  applies (length, repo routing to a repo devc web knows in that environment); anything else is
  dropped with a log line.
- The command exits 0 once the file is written; it never waits for devc web. `show`'s
  "exit 5 when no page is open" from devc-show becomes best-effort or is dropped (D-decision for
  devc-show).

## devc-bridge afterwards

With D0 as recommended: `task-add` leaves the bridge (host `task_add.ts`, the capability, the
client's help) once the outbox has shipped, and `show` is never added to it. Keep-awake and the
GitHub commands stay.

## Touchpoints

`features/agents/` (install the script), `install.sh`, `devc/web/server.ts` (per-environment
watch, leader), `devc-core/tasks.ts` (`appendAgentTask`), `devc-bridge/host/task_add.ts` and
`devc-core/bridge.ts` (capability removal), `.plans/devc-show.md` (transport).

## Validation

To be written with the contracts: unit tests for request parsing and validation, the watch loop
against a fake environment, task routing; host checks in a devc container, a sandbox and a host
project.
