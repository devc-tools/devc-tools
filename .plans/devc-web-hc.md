# devc-web-hc — devc web and devc-desktop on herdr-core

Move devc web's and devc-desktop's terminals, panes and agent status from the Herdr TUI's
per-environment server to the Mac's own herdr-core, with every environment an `hc` machine.
Design decision 5 in [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md).

**Status: not ready** — after [herdr-core-api-survey](herdr-core-api-survey.md), whose
`.plans/design/herdr-core-api.md` supplies the contracts this plan lacks.

> **Implementing agent: do not build from this outline.** If `.plans/design/herdr-core-api.md`
> does not exist, stop and report that the survey must run first. If it does, your task is to
> rewrite this plan into a ready one (Checklist, Existing touchpoints, Contracts, Concept
> boundaries, Validation, as the other plans here have), take its open questions to the user,
> and stop; building is a separate run.

**Working on devc web:** load the `devc-web` skill first (a user-level skill; ask the user if it is not offered): the
user may be running `devc web --live` from this checkout, and the skill says which edits reach
their tab and in what order to make them. Server → page messages are specified in
[archived/devc-web.md](archived/devc-web.md) § "Browser ⇄ server WebSocket protocol"; add new
ones there. `devc/web/protocol.ts` validates only browser → server messages.

## Goal

- devc web and devc-desktop talk to one thing for terminals: the local herdr-core.
- Each environment is a machine: a devc container (`--via` a devc relay into the container), a
  host project (the local machine), later a sandbox (`devc-sbx-<name>`, added by devc-sbx).
- Agent status comes from herdr-core, for every machine.

## Expected to go away (confirm in the survey)

- `resolveHerdrPath` and `Environment.herdrPath()`; starting `herdr server` in each environment
  (`runDetached`), `SERVER_SCRIPT`.
- `herdr_bridge.ts`'s `remote-api-bridge` relay over `docker exec`; the per-environment Herdr
  session names (`herdrSession`, `hostSessionName`).
- The agents Feature's `installHerdr` as a requirement for devc web (the Feature may keep the
  option for people who use the TUI).
- Whatever agent-detection code herdr-core's status replaces (`sessions.ts`'s
  `RUNNING_SCRIPT`, say).

## Open questions (to answer from the survey)

1. The `--via` relay for a devc container: a hidden `devc` subcommand (`devc __hc-via <id>`)
   built on devc-core's `dockerExecArgv` and `connectionFor`, so it is the single connection path.
2. Who adds and updates machines: devc at `up` (as devc-sbx does), devc web on discovery, or
   both; what happens on stop, rebuild and `down`.
3. How devc web's Herdr sessions and per-repo workspaces (`herdr_workspaces.ts`) map to
   herdr-core's grouping.
4. The `devcd` host session `host_starts.ts` runs starts in: a local-machine terminal instead.
5. devc-desktop: the same move, in the same plan or a follow-up.
6. `devc herdr` (attach the TUI): kept, changed to the Herdr app, or removed.

## Touchpoints (from today's code; the survey's inventory is authoritative)

`devc/web/herdr_bridge.ts`, `controllers.ts`, `environment.ts`, `containers.ts`, `env_host.ts`,
`host_starts.ts`, `herdr_workspaces.ts`, `pane_sessions.ts`, `sessions.ts`, `server.ts`;
`devc/herdr.ts`; `devc-desktop/src/main/herdr.ts`, `pty.ts`; `features/agents` (docs only).

## Validation

To be written with the contracts. At least: devc web's tests and `deno task check`; the
devc-web skill's live checks; devc-desktop's tests; host checks on the Mac with a devc container,
a host project and (after devc-web-sandboxes) a sandbox.
