---
status: ready
---

# devc-web-remote-sandboxes — devc web shows and drives devc-sbx sandboxes on another machine, over SSH

devc web on the Mac lists, starts, stops and works in devc-sbx sandboxes that run on another
machine (first case: an Ubuntu host), as it does the Mac's own: terminals, files, git, PR review
and Push. It reaches the host with the user's `ssh`; nothing new runs or listens there. The host
needs `devc-sbx` and Docker, and an SSH login that asks for nothing.

Builds on [devc-web-sandboxes](archived/devc-web-sandboxes.md) (design:
[design/devc-web-sandboxes.md](design/devc-web-sandboxes.md)).

**Build and test this on the Mac**, where devc web runs, with the Ubuntu host as the remote.

## Known so far (2026-12-26)

- From the user's Mac, `ssh m16 /home/bingles/.local/bin/devc-sbx ls --json` printed version 1 JSON
  with one running volume-mode sandbox, `games-sbx`, home `/home/bingles/sbx/games-sbx`. No
  password was asked for. `m16` is Ubuntu 26.04 with Docker 29.10.2 and OpenSSH 10.2.
- `m16` has `#MaxSessions 10` in its `sshd_config`: the default, 10 sessions per connection.
- The Mac's Herdr app already talks to `m16`'s own herdr-core. `devc-sbx up` on `m16` adds a
  sandbox to **`m16`'s** core, not to the Mac's, and devc web reads only the Mac's.
- Not measured yet: a `--via` through ssh into a sandbox, the cost of a command over a shared
  connection, and what a dropped connection looks like. Step 0 measures them.

## Decisions

Agreed with the user:

1. SSH, not a service on the remote host or an open Docker port.
2. Sandboxes only. A remote plain `devc` container is out of scope: it depends on host files and
   on devc-bridge.
3. Build order: prove the terminal route by hand, then listing, status, terminals and start/stop,
   then files, git and PR review.

Chosen while writing this plan; change them if the user objects:

4. **Hosts are configured, not discovered:** `sandboxHosts` in `~/.config/devc/config.jsonc`.
5. **One `SandboxSource` per host**, each with its own transport. The local one is unchanged.
6. **A remote folder is a synthetic path under `/.devc-sbx/`** in both modes, so the existing
   `onlyInSandbox` checks (server and page) already treat it as not on this machine.
7. **devc web's leader adds the remote sandboxes' machines** to the Mac's core. For local
   sandboxes that stays devc-sbx's job.
8. **An unreachable host is not a stopped sandbox.** Its last listing stays, marked unreachable.

## Contracts

### Config

`~/.config/devc/config.jsonc`, read through devc-core's `config.ts`:

```jsonc
"sandboxHosts": [
  // "name": [a-z0-9-], starts with a letter or digit, at most 20, unique. Shown on the page.
  // "ssh": what `ssh` takes (a Host from ~/.ssh/config, or user@host). Default: name.
  // "devcSbx": the argv prefix that runs devc-sbx there. Default: ["devc-sbx"].
  { "name": "m16", "ssh": "m16", "devcSbx": ["/home/bingles/.local/bin/devc-sbx"] }
]
```

- An invalid entry is skipped with one `devc web:` log line; the others still work.
- `ssh` starting with `-`, or holding whitespace or control characters, is invalid (it would be
  read as an ssh option).
- Saving the config from the wizard must keep the key.
- `$DEVC_SBX` applies to the local source only.

### SSH transport (new `devc/web/ssh_host.ts`)

```ts
export interface SandboxHost {
  name: string;
  ssh: string;
  devcSbx: string[];
}
/** The local argv that runs `argv` on `host`: every word shell-quoted into ONE remote command. */
export function sshArgv(host: SandboxHost, argv: readonly string[]): string[];
```

- Shape: `ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15
  -o ServerAliveCountMax=3 <ControlMaster options> -- <ssh> <one quoted string>`.
- **Quoting is the main trap.** ssh joins its arguments with spaces and the remote shell splits
  them again, so a script or a path with a space breaks unless each word is quoted
  (`shellQuote`, `@devc-tools/core/mount_check.ts`).
- Connection sharing: `ControlMaster=auto`, `ControlPersist=60`, `ControlPath` under
  `~/.cache/devc/ssh/` (dir `0700`) using `%C`. Keep the path short: macOS allows about 103 bytes
  for a socket path.
- **Session limit:** the default 10 sessions per connection are shared by the `docker events`
  stream and every running command. Step 0 checks what ssh does at the limit; cap concurrent
  one-shot commands per host if it fails rather than opening another connection.
- stdout is the remote command's only. ssh's own failure is exit 255, which means "host
  unreachable", never "the command failed", when stderr is ssh's own message.
- Docker runs there as `sshArgv(host, ['docker', …])`, not through `DOCKER_HOST`: one transport,
  one connection.
- Host keys and authentication are the user's ssh config. Never pass an option that weakens
  host key checking.

### Identity

| What           | Local (unchanged)             | Remote                                                           |
| -------------- | ----------------------------- | ---------------------------------------------------------------- |
| Environment id | `sbx-<name>`                  | `sbx-<name>@<host>`                                              |
| Folder on wire | the host path                 | `/.devc-sbx/@<host><absolute path on the host>`                  |
| Volume folder  | `/.devc-sbx/<name>/workspace` | `/.devc-sbx/@<host>/.devc-sbx/<name>/workspace`                  |
| hc machine     | `devc-sbx-<name>`             | `sbxr-<name cut to 20>-<hex6 of SHA-256("<host name>\0<name>")>` |

- Sandbox names start with a letter or digit, so `@<host>` cannot be one.
- The machine name is at most 32 characters, herdr-core's limit. It does not start with
  `devc-`, so `devc prune` leaves it alone.
- Helpers beside `sandboxVolumeFolder` in `env_sbx.ts`: `remoteFolder(host, path)` and
  `parseRemoteFolder(folder): { host, path } | null`. **Every path sent to the remote host goes
  through the second**: the synthetic form must never reach `devc-sbx` or `docker`.
- A remote sandbox's `mounts()` is `sandboxMounts(…)` with `remoteFolder` applied to every bind's
  `source`, in both modes.

### Terminals

- Hidden subcommand `devc __sbx-via <host> <sandbox> <line>`, the ssh counterpart of
  `__hc-via`: looks `<host>` up in the config and execs
  `sshArgv(host, [...devcSbx, 'exec', sandbox, '--', 'sh', '-c', line])` with its own stdio.
  Bytes pass untouched; nothing of its own on stdout; exit 1 with one stderr line when the host is
  not configured, 2 on bad usage.
- Added as `hc machine add --name <machine> --install --via '<self> __sbx-via <host> <sandbox>'`.
- `hc_terminals.ts`'s C4 runs for a **remote** sandbox and still skips a local one. The decision
  table is `machineAction`'s; its name and target tail become parameters rather than being derived
  from the folder.

### Start and stop

- Start: `sshArgv(host, [...devcSbx, 'up', '--path', <path on the host>])` through
  `startInDevcd`. **Gotcha:** `startInDevcd` uses `localFolder` as the terminal's `cwd`, and a
  remote folder does not exist on the Mac: it needs a separate `cwd` (`$HOME`).
- Stop: `devc-sbx down NAME` over the transport. `down_project` stays refused.
- A dropped connection during a start must read as "lost the connection", not as a failed `up`.

### Host state on the wire

- `containers` and `projects` entries of a remote sandbox carry `host: "<name>"`. Absent: this
  machine.
- The `projects` message carries
  `sandboxHosts: [{ name, state: "connecting" | "connected" | "unreachable", error?: string }]`,
  sent again when a state changes. Specified in [archived/devc-web.md](archived/devc-web.md)
  with the other server-to-page messages.
- Unreachable: nothing is removed, no stop is reported, and actions on its sandboxes fail with
  `cannot reach <host>: <why>`. Retry with backoff (2 s doubling to 60 s), at once when the page's
  Retry is used, then list again.
- A host unreachable since startup shows as a host with an error and no sandboxes. It must not
  delay the page or the other sources.

## Existing touchpoints

- `devc-core/config.ts` — `GlobalConfig`: reads `sandboxHosts`.
- `devc/web/env_sbx.ts` — `SbxCli`, `SandboxEnvDeps` (`run`, `runInput`, `runText`, `spawn`,
  `spawnBytes`, `docker`, `running`) and `SandboxSource`'s `events` are already injectable: the
  remote source is mostly these filled in over `sshArgv`. The ids, folders and `homes()` need the
  host.
- `devc/web/containers.ts` — `DockerEvents` takes `spawn`; `inspectMounts` takes the runner.
- `devc/web/server.ts`
  - `findSandboxCli` and `sandboxSource` (one, nullable) become a list; `projectSource` routes by
    the folder's host.
  - The local sandbox source exists only when Docker is on this machine; remote ones must not
    depend on that.
  - `sandboxHomes().has(root)` guards (`list_dir`, `read_file`, terminal `cwd`) read a home **from
    this machine's disk**. For a remote home they must not: see Files below.
- `devc/web/hc_terminals.ts` (`#runC4`), `devc/hc_machines.ts`, `devc/hc_via.ts`, `devc/main.ts` —
  the machine and the hidden subcommand.
- `devc/web/host_starts.ts` — `startInDevcd`'s `cwd`.
- `devc/web/static/` — `containers.js`, `cards.js`, `menus.js`: the host's name beside the
  sandbox mark, and the unreachable state.

**Files.** Repos, files, git and PR review already run in the sandbox. A home's own folder
outside `mount/` is not visible there, so for a remote sandbox devc web does not list it; the
repos are what it shows. In host mode the workspace is `mount/`, read in the sandbox like a
volume. Language servers stay off, as they are for volume repos (`lsp_manager.ts`).

## Concept boundaries

- **`host` the environment kind** (a project on this machine, `env_host.ts`), **`host` the sandbox
  mode** (`mode: "host"`, a bind mount) and **a sandbox host** (another machine, new here) are
  three things. New code says `sandboxHost` or `remote`, never a bare `host` type name.
- **`localFolder`** of a remote sandbox is not local: it is the synthetic path.
- **`devc-sbx-<name>`** machines are devc-sbx's; **`sbxr-…`** ones are devc web's.
- **`__hc-via`** reaches a local devc container; **`__sbx-via`** a sandbox on another machine.

## Checklist

### Step 0 — measure, on the Mac, before any code

- [ ] Add `games-sbx` to the Mac's core by hand, with a wrapper script for `--via` that runs
      `ssh -T m16 "<devc-sbx> exec $1 -- sh -c $(printf %q "$2")"`; open a terminal and run an
      agent in it. If this fails, stop: the design rests on it
- [ ] Time `ssh m16 docker exec <id> true` with and without a shared connection
- [ ] Run 12 concurrent commands on one shared connection; record what ssh does past 10
- [ ] Sleep the Mac, and separately drop the network, during `docker events`: record how long
      until ssh exits, and whether `docker events` is left running on `m16`
- [ ] Write the results here and correct the contracts they change

### Part 1 — listing, status, terminals, start and stop

- [ ] `sandboxHosts` in the config, with validation
- [ ] `ssh_host.ts`: `sshArgv`, connection sharing, the reachable/unreachable distinction
- [ ] Remote ids, folders and machine names; `parseRemoteFolder` on every path sent out
- [ ] One `SandboxSource` per host, with reconnect and the host's state
- [ ] `server.ts` routes by host, and works with no Docker on this machine
- [ ] `devc __sbx-via`, and the leader adding and updating remote machines
- [ ] Start and stop
- [ ] Page: the host's name, the unreachable state, Retry

### Part 2 — files, git and PR review

- [ ] Remote `mounts()` in both modes; repos found and shown
- [ ] No read of a remote home from this machine's disk (every `sandboxHomes()` guard checked)
- [ ] File tiles, Go to file, git status, commits, worktrees, Push and PR review in a remote repo
- [ ] File tiles' and git's sweep intervals checked against Step 0's timings; slower for a remote
      sandbox if they need it

### Finish

- [ ] `devc/README.md`: setting up a host, and what is not supported
- [ ] Host checks (below) added to [devc-sbx-host-tests.md](devc-sbx-host-tests.md)

## Validation

Automated, in `devc/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`. With
a fake `ssh` that runs its last argument with `sh -c`, so the quoting is really exercised:

- `sshArgv` round-trips words with spaces, quotes, `$`, newlines and an empty word.
- Same-named sandboxes on this machine and a remote host: separate ids, folders and machines.
- No remote command contains `/.devc-sbx/@`.
- ssh exiting 255 marks the host unreachable and removes nothing; reconnecting lists again.
- A remote source works with no local Docker; one bad host does not hold up the others.
- The local sandbox tests pass unchanged.

On the Mac, against `m16`, with a host-mode and a volume-mode sandbox:

- Listed with the host's name; terminals and agent status work; stop, then start.
- A file opens and follows an agent's edit; git status, a PR review and a Push work.
- The Mac sleeps and wakes: shown as unreachable, then recovers with no action.
- Docker stopped on the Mac: the remote sandboxes still work.
- A local sandbox with the same name works beside the remote one.

## Out of scope

- Remote plain `devc` containers, and projects on the remote host outside a sandbox.
- Creating a home or a first `devc-sbx up` on a remote host: done there, as locally.
- Installing or updating `devc-sbx` there. An unknown JSON `version` turns that host off with one
  message naming it.
- `appPort` ports: they open on the remote host, not on the Mac.
- Language servers in a remote sandbox.
