# herdr-core-api-survey — can devc web and devc-desktop run on herdr-core (`hc`)?

devc web and devc-desktop drive the **Herdr TUI's server** today: devc web finds `herdr` in each
environment, starts `herdr server` there and speaks its JSON API through
`herdr remote-api-bridge` over `docker exec` (`devc/web/herdr_bridge.ts`); devc-desktop drives
host terminals the same way (`devc-desktop/src/main/herdr.ts`). The decision (design decision 5)
is to move everything to **herdr-core**: the Mac's own core, with every environment added as an
`hc` machine (`--via` a command that execs into it), as devc-sbx already does for sandboxes.

This plan is a survey, not a build: it maps every Herdr API use in devc web and devc-desktop to
herdr-core, finds the gaps, and writes the result down so [devc-web-hc](devc-web-hc.md) can be
planned. It runs on the Mac with the user (hc is not installed in the devcontainer).

Design: [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md).
Background: [archived/devc-sbx-herdr-core.md](archived/devc-sbx-herdr-core.md) (what was
established about herdr-core 0.1.23: `machine add --via`, `--install`, state, call-backs).

**Status: ready to run on the Mac, with the user** (2026-12-10).

## Checklist

- [ ] Inventory (can be done in the devcontainer first): every Herdr API method, event and CLI
      call devc web and devc-desktop use, with the file and what it is for. Sources:
      `devc/web/herdr_bridge.ts` (events, requests), `controllers.ts` (pane I/O),
      `herdr_workspaces.ts`, `pane_sessions.ts`, `sessions.ts` (`RUNNING_SCRIPT`), `agents.ts`,
      `server.ts` (`onAgentStatus`, snapshot use), `host_starts.ts` (the `devcd` session),
      `devc/herdr.ts` (`devc herdr`), `devc-desktop/src/main/herdr.ts`, `pty.ts`
- [ ] On the Mac, with the user: herdr-core's API surface — how a local program talks to the
      local core (socket, protocol, auth), its methods and events. Sources: `hc --help` and
      subcommands, herdr-core's docs and source if published, a captured session
- [ ] For each inventory row: the herdr-core equivalent, or "gap", with a note
- [ ] Agent status: does herdr-core report per-terminal agent (`claude`, `pi`, …) and status
      (working / blocked / idle / done) for terminals on remote machines? Which of devc web's own
      agent code would it replace (`sessions.ts`'s process scan for Claude session ids, say)?
- [ ] Terminal I/O for xterm.js: attach to a terminal's output stream, send input, resize,
      scrollback/screen on attach, many viewers on one terminal
- [ ] Machines: `hc machine add --via` for a devc container — what command (a non-interactive
      `devc exec`-style relay that passes bytes unchanged and asks nothing), and for a host
      project (the local machine itself); how a machine's terminals are grouped (spaces? per
      project?) versus devc web's Herdr sessions and per-repo workspaces
- [ ] Lifecycle: what happens to a machine when its container stops, is rebuilt, or is removed;
      `needs_update` after a rebuild; whether devc web or devc should run `hc machine update`
- [ ] Concurrency: devc web, devc-desktop and the Herdr app all using the one local core
- [ ] Write `.plans/design/herdr-core-api.md`: the mapping table, the gaps (each with a proposed
      workaround or "ask Herdr upstream"), what code in devc web and devc-desktop goes away, and
      the decisions [devc-web-hc](devc-web-hc.md) needs from the user
- [ ] Update `devc-web-hc.md`'s open questions from the findings

## Contracts

The output is `.plans/design/herdr-core-api.md` with these sections:

1. **Versions** — herdr-core, Herdr app, Herdr TUI versions surveyed.
2. **How to talk to the local core** — transport, framing, auth, one request vs. streams.
3. **Mapping** — a table: `devc use (file) | TUI API today | herdr-core equivalent | gap? | note`.
4. **Agent status** — what herdr-core reports and what devc code it replaces.
5. **Machines** — the `--via` command per environment kind, grouping, lifecycle.
6. **Removable code** — files and functions that go when the move is done.
7. **Gaps and decisions** — numbered, each with a recommendation.

## Concept boundaries

- **Herdr TUI** (`herdr`, `herdr server`, sessions, workspaces, `remote-api-bridge`) vs.
  **herdr-core** (`herdr-core`, `hc`, machines, the Herdr app). The survey keeps the two
  vocabularies apart in its table.
- devc-sbx's `herdr` config key (`prompt`/`auto`/`off`) is about adding the herdr-core machine;
  it is already herdr-core.

## Validation

The design doc exists with every section filled, every inventory row mapped, and the user has
read the gaps and decisions.
