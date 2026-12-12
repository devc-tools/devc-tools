---
status: done
completed: 2026-12-11
---

# devc-sbx-json-surface — `ls --json` and `connection`, for programs that drive devc-sbx

devc web uses devc-sbx as a program, never as a library
([design/devc-web-sandboxes.md](../design/devc-web-sandboxes.md), decision 1). It needs two things
it cannot get from today's human-readable output: the list of sandboxes, and how to exec into a
running one plus which GitHub repos it lists. This plan adds both as versioned JSON on stdout.
Nothing in devc changes here; devc-web-sandboxes is the consumer.

**Status: done** (2026-12-11). Its prerequisite
[devc-sbx-github-profiles](devc-sbx-github-profiles.md) was done (2026-12-10): that plan lets a `services.github.repos` key end in `*` (`acme/*`), which `githubRepos` reports.

**As built:** both documents are compact one-line JSON. `docker ps` now passes `--no-trunc`, so
every container id devc-sbx uses (also `exec`'s) is the full one. `connection`'s `mode`, `home`
and `folder` are `null` in the one case the contract left open: a running sandbox whose record
is damaged (its containers exist, `exec` works). Host checks are in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md).

## Checklist

- [x] `devc-sbx ls --json` (Contracts)
- [x] `devc-sbx connection [NAME]` (Contracts)
- [x] Both in `main.ts`: `FLAGS` (`ls: ['--json']`, `connection: []`), `connection` in
      `TAKES_NAME` (its one argument is a NAME, as for `exec`), usage text and per-command help
- [x] Unit tests through the fake runner: `ls --json` with no sandboxes, a running and a stopped
      sandbox, an older record; `connection` for a running sandbox (fields from `connection.json`,
      repos from `applied.json`, including a pattern key such as `acme/*` reported as written), a stopped one (same exit and message as `exec`), no
      `applied.json` (`githubRepos: []`), outside every home without a NAME (as `exec`)
- [x] README: a short "For programs" section naming both commands, their JSON and the
      `version` rule
- [x] Validation passes

## Existing touchpoints

- `devc-sbx/cli/main.ts` — `FLAGS` (per-command flags), `TAKES_NAME`, dispatch, help text.
- `devc-sbx/cli/commands.ts`
  - `ls(deps)` — today's table (`NAME MODE STATE HOME`): records from `listSandboxEntries`,
    state from `docker.containers(name)` (both `proxy` and `sandbox` roles running = running).
  - `sandboxConnection(deps, name)` — the running sandbox's `ContainerInfo` from
    `<state>/connection.json` (written at `up`), with defaults; throws `SandboxError` when it is
    not running.
  - `policy(...)` — shows how the applied config is read: `readApplied(paths.applied)?.config`.
  - `sandboxName(deps, nameArg)` — the sandbox NAME, else the one whose home holds the cwd.
- `devc-sbx/cli/names.ts` — `SandboxRecord {name, mode, home, folder}`, `listSandboxEntries`
  (records and older records).
- `devc-sbx/cli/paths.ts` — `statePaths(home, name)`: `connection`, `applied`, ….

## Contracts

Both print exactly one JSON document and a newline to stdout, nothing else there; warnings and
errors go to stderr as everywhere in devc-sbx. Exit codes are devc-sbx's own (`EXIT` in
`errors.ts`): 0 ok, 1 runtime, 2 usage, 3 Docker missing.

`version` is the contract version, `1`. A consumer refuses a document whose `version` it does
not know. Adding a field does not change it; removing or changing one does.

### `devc-sbx ls --json`

```json
{
  "version": 1,
  "sandboxes": [
    {
      "name": "acme",
      "mode": "host",
      "home": "/Users/me/sbx/acme",
      "folder": "/Users/me/sbx/acme/mount",
      "state": "running",
      "containerId": "<full id of the sandbox-role container, or null>"
    },
    { "name": "old", "older": true }
  ]
}
```

- `mode` is `"host"` or `"volume"`; `home` and `folder` are absolute real paths (never `~`).
- `state` is `"running"` when both the proxy and sandbox containers run, else `"stopped"` (as
  the table says today).
- `containerId` is the sandbox-role container's full Docker id when one exists, else `null`.
- An older record is `{ "name", "older": true }` and nothing else.
- No sandboxes: `{"version":1,"sandboxes":[]}`, exit 0, no hints.

### `devc-sbx connection [NAME]`

The sandbox NAME, else the one whose home holds the current folder: resolved exactly as `exec`
resolves it (`sandboxName`). Always JSON; there is no human form.

```json
{
  "version": 1,
  "name": "acme",
  "mode": "host",
  "home": "/Users/me/sbx/acme",
  "folder": "/Users/me/sbx/acme/mount",
  "containerId": "<full id>",
  "remoteUser": "vscode",
  "remoteWorkspaceFolder": "/workspaces",
  "remoteEnv": { "KEY": "value" },
  "githubRepos": ["emeraldwalk/devc-tools"]
}
```

- `containerId`, `remoteUser`, `remoteWorkspaceFolder`, `remoteEnv` are exactly what
  `sandboxConnection` returns (devc-core's `ContainerInfo`), so a consumer passing them to
  devc-core's `dockerExecArgv` execs as `devc-sbx exec` does.
- `githubRepos`: the keys of `services.github.repos` in `applied.json`'s config (what the running
  proxy enforces), as written, sorted; `[]` when there is no `applied.json` or no GitHub service.
  A key is an exact `owner/repo` or a pattern `owner/<prefix>*` (one `*`, only at the end;
  devc-sbx-github-profiles). Profiles are already expanded in `applied.json` and never appear.
  **A consumer asking "does the proxy have rules for `owner/repo`?"** answers yes when some entry,
  compared case-insensitively, equals the name, or ends in `*` and the name starts with the part
  before the `*`. Which entry wins (exact, then longest prefix) only matters for _what_ the rules
  are, which this field does not carry, so a consumer needs only that yes/no test.
- Not running, unknown, or no NAME outside every home: the error and exit code `exec` gives
  in the same case (today `sandboxConnection`'s `SandboxError`, exit 1, for not running), and
  nothing on stdout.

## Concept boundaries

- `connection` is not `exec`: it runs nothing in the sandbox and needs no terminal.
- `githubRepos` lists the repo keys the proxy has rules for, patterns included; it is not the
  repos cloned in the workspace, not an expansion of a pattern into repo names, and not the `allow` groups (consumers that need groups can use `policy --json`).
- `<state>/connection.json` is a private state file; `devc-sbx connection` is the public form of
  it. Consumers never read state files.

## Validation

In `devc-sbx/cli/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`.

## Host checks (added to `.plans/devc-sbx-host-tests.md`)

- [~] `devc-sbx ls --json | jq .` with a running and a stopped sandbox: states and ids right
- [~] `devc-sbx connection <n> | jq .`, then
  `docker exec -u <remoteUser> -w <remoteWorkspaceFolder> <containerId> pwd` works

## Outcome

`devc-sbx ls --json`
and `devc-sbx connection [NAME]` print one versioned JSON document (`version: 1`) for programs
such as devc web: the sandboxes with state and full container id, and how to exec into a
running one plus its `githubRepos` (the applied `services.github.repos` keys, patterns as
written). `docker ps` ids are now untruncated; README has a "For programs" section. Host
checks for the user are in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md).
