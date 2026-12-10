# devc-web-hc — devc web and devc-desktop on herdr-core

Move devc web's and devc-desktop's terminals, panes and agent status from the Herdr TUI's
per-environment server to the Mac's own herdr-core, with every environment an `hc` machine.
Design decision 5 in [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md).

**Status: not ready** — the survey ([herdr-core-api-survey](archived/herdr-core-api-survey.md)) is
done (2026-12-10); its `.plans/design/herdr-core-api.md` supplies the contracts this plan lacks.
Next: rewrite this plan into a ready one from it and its § 8 decisions.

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
- Whatever agent-detection code herdr-core's status replaces. **Survey:** the Herdr TUI status
  path goes (herdr-core's `status` events, OSC 7501); `sessions.ts`'s `RUNNING_SCRIPT` stays,
  reading `HC_TERMINAL_ID` instead of `HERDR_PANE_ID` (7501 carries no session id). Full list in
  [design/herdr-core-api.md](design/herdr-core-api.md) § 6.

## Open questions

The survey's answers are in [design/herdr-core-api.md](design/herdr-core-api.md); **the user
decided every gap (G1–G14) on 2026-12-10: § 8 there is authoritative** and overrides the
notes below where they differ (notably: sessions map one to one, devc-desktop moves in this
plan, the host-tiles relay stays, `devc herdr` stays). Per question:

1. The `--via` relay for a devc container: a hidden `devc` subcommand (`devc __hc-via <id>`)
   built on devc-core's `dockerExecArgv` and `connectionFor`, so it is the single connection path.
   **Survey:** unchanged; the relay's contract is the one devc-sbx's meets (bytes both ways, no
   PTY, nothing of its own on stdout). Its failures show as `machine.list` `state:
   unreachable` with the relay's stderr in `why`.
2. Who adds and updates machines: devc at `up` (as devc-sbx does), devc web on discovery, or
   both; what happens on stop, rebuild and `down`. **Survey:** herdr-core sends no event when a
   machine goes unreachable or comes back (G11): devc web polls `machine.list`. A container
   rebuilt without its herdr-core state is `unreachable: a different core answers there` until
   `machine rm` + `add` (G13): keep the state on a volume, as devc-sbx does. A stopped machine
   core finishes its terminals with `reason: server_stop`.
3. How devc web's Herdr sessions and per-repo workspaces (`herdr_workspaces.ts`) map to
   herdr-core's grouping. **Survey:** herdr-core has no workspaces or tabs; labels
   (`devc.repo=<card>`, `devc.env=<id>`) and label-filtered subscriptions instead (G4); no
   rename either: a `devc.title` label (G3).
4. The `devcd` host session `host_starts.ts` runs starts in: a local-machine terminal instead.
   **Survey:** yes: `terminal.run` on the local core (no `on`); terminals outlive devc web and
   core restarts.
5. devc-desktop: the same move, in the same plan or a follow-up. **Survey:** same API (Node can
   speak the socket); once its host terminals are local hc terminals devc web's subscription sees
   their status and the host-tiles relay can go (G9). Recommended after devc web.
6. `devc herdr` (attach the TUI): kept, changed to the Herdr app, or removed. **Survey:** it and
   its sidecar serve only the Herdr TUI (G10).

New from the survey, to decide while rewriting this plan:

7. The page's renderer becomes a real emulator (xterm.js on herdr-core's raw attach stream)
   instead of painting Herdr's frames; scroll, mouse and selection move into the page (G2).
8. Terminal environment: hc terminals get the login shell's environment, not `containerEnv`
   (G6); devc containers need devc-sbx's profile hooks or `env` on `terminal.run`.
9. Agents that don't speak OSC 7501 have no status (G12): test Copilot, Codex, OpenCode on the
   Mac.

## Touchpoints (from today's code; the survey's inventory is authoritative)

`devc/web/herdr_bridge.ts`, `controllers.ts`, `environment.ts`, `containers.ts`, `env_host.ts`,
`host_starts.ts`, `herdr_workspaces.ts`, `pane_sessions.ts`, `sessions.ts`, `server.ts`;
`devc/herdr.ts`; `devc-desktop/src/main/herdr.ts`, `pty.ts`; `features/agents` (docs only).

## Validation

To be written with the contracts. At least: devc web's tests and `deno task check`; the
devc-web skill's live checks; devc-desktop's tests; host checks on the Mac with a devc container,
a host project and (after devc-web-sandboxes) a sandbox.
