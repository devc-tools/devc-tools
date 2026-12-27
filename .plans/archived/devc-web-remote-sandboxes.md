---
status: done
completed: 2026-12-26
---

# devc-web-remote-sandboxes — devc web shows and drives devc-sbx sandboxes on another machine, over SSH

devc web on the Mac lists, starts, stops and works in devc-sbx sandboxes that run on another
machine (first case: an Ubuntu host), as it does the Mac's own: terminals, files, git, PR review
and Push. It reaches the host with the user's `ssh`; nothing new runs or listens there. The host
needs `devc-sbx` and Docker, and an SSH login that asks for nothing.

Builds on [devc-web-sandboxes](devc-web-sandboxes.md) (design:
[design/devc-web-sandboxes.md](../design/devc-web-sandboxes.md)).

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
  `~/.cache/devc/ssh/` (dir `0700`) using `%C`. macOS allows about 103 bytes for a socket path,
  and ssh adds 17 to it while binding: with a longer one, sharing is left out.
- **Session limit:** the default 10 sessions per connection are shared by the `docker events`
  stream and every running command. Past them ssh opens a connection of its own (Step 0), which
  is slower, so concurrent one-shot commands are capped per host.
- stdout is the remote command's only. ssh's own failure is exit 255, which means "host
  unreachable", never "the command failed", when stderr is ssh's own message or empty.
- A stream (`docker events`) runs beside a shell that kills it when stdin closes, so none is left
  on the host.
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
  sent again when a state changes. Specified in [archived/devc-web.md](devc-web.md)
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

- [x] Add `games-sbx` to the Mac's core by hand, with a wrapper script for `--via` that runs
      `ssh -T m16 "<devc-sbx> exec $1 -- sh -c $(printf %q "$2")"`; open a terminal and run an
      agent in it. If this fails, stop: the design rests on it
- [x] Time `ssh m16 docker exec <id> true` with and without a shared connection
- [x] Run 12 concurrent commands on one shared connection; record what ssh does past 10
- [~] Sleep the Mac, and separately drop the network, during `docker events`: record how long
  until ssh exits, and whether `docker events` is left running on `m16` (a frozen connection
  stood in for both, below; the real ones are the user's to run)
- [x] Write the results here and correct the contracts they change

Results (2026-12-26, Mac OpenSSH 9.0p1, `m16` OpenSSH 10.2):

- The `--via` works: `hc machine add --install` took 0.8 s, `hc run --on` opened a shell and
  Claude Code, `hc exec` answers in 0.18 s, and removing the machine left nothing behind.
- `docker exec … true`: 0.63 to 0.74 s with a connection each, 0.04 s on a shared one.
- 14 at once on one connection: ssh prints `Session open refused by peer` and `ControlSocket …
  already exists, disabling multiplexing`, then opens **another connection by itself** and the
  command succeeds. The same happens when several commands start before the first connection is
  up. So: cap the one-shots (to stay on the fast path), warm the connection before using it, and
  drop those two lines from stderr.
- ssh binds the control socket under a temporary name 17 characters longer than `ControlPath`. Too
  long a path is a **fatal** exit 255, so sharing is left out when the path does not fit.
- The backgrounded master does not hold the first command's stdout or stderr open.
- Server side frozen (SIGSTOP of its sshd): the `docker events` client exits 255 after 61 s with
  **nothing on stderr**, so an empty stderr with 255 is a lost connection too. A command started
  meanwhile waited 58 s, then succeeded on a new connection.
- `docker events` **is left running** on the host when its ssh client is killed. With a shell beside
  it that kills it when stdin closes, it is not. After a drop the server never hears of, it stays
  until that sshd notices.

### Part 1 — listing, status, terminals, start and stop

- [x] `sandboxHosts` in the config, with validation
- [x] `ssh_host.ts`: `sshArgv`, connection sharing, the reachable/unreachable distinction
- [x] Remote ids, folders and machine names; `parseRemoteFolder` on every path sent out
- [x] One `SandboxSource` per host, with reconnect and the host's state
- [x] `server.ts` routes by host, and works with no Docker on this machine
- [x] `devc __sbx-via`, and the leader adding and updating remote machines
- [x] Start and stop
- [x] Page: the host's name, the unreachable state, Retry

### Part 2 — files, git and PR review

- [x] Remote `mounts()` in both modes; repos found and shown
- [x] No read of a remote home from this machine's disk (every `sandboxHomes()` guard checked)
- [x] File tiles, Go to file, git status, commits, worktrees, Push and PR review in a remote repo
- [x] File tiles' and git's sweep intervals checked against Step 0's timings; slower for a remote
      sandbox if they need it (they don't: a command on the shared connection takes 0.04 s, so
      both intervals stay as they are)

### Finish

- [x] `devc/README.md`: setting up a host, and what is not supported
- [x] Host checks (below) added to [devc-sbx-host-tests.md](../devc-sbx-host-tests.md)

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

Left for the user, on the Mac against `m16`:

- [~] A PR review, and a Push to GitHub, in a remote sandbox whose policy allows the repo
- [~] A logged-in agent in a remote sandbox: working, done and blocked show on its card, and a file
  tile follows its edit

## Out of scope

- Remote plain `devc` containers, and projects on the remote host outside a sandbox.
- Creating a home or a first `devc-sbx up` on a remote host: done there, as locally.
- Installing or updating `devc-sbx` there. An unknown JSON `version` turns that host off with one
  message naming it.
- `appPort` ports: they open on the remote host, not on the Mac.
- Language servers in a remote sandbox.

## Outcome

Built as designed: the `sandboxHosts` config; `web/ssh_host.ts` (every ssh argv, the shared
connection, reachable or not, reconnecting); one `SandboxSource` per host in `env_sbx.ts`;
`devc __sbx-via` (`sbx_via.ts`) for the herdr-core machines `sbxr-<name>-<hash>`; routing and host
states in `server.ts`; the host's name, the unreachable state and Retry on the page. The README has
a "Sandboxes on another machine" section.

**Run on the Mac against `m16`,** with a second devc web under its own HOME and herdr-core, a
throwaway host-mode sandbox (since removed) and the existing volume-mode `games-sbx`, which was only
listed and connected to:

- With no Docker on the Mac, both were listed and connected; an unknown host showed as unreachable
  with ssh's reason and held nothing up; a bad config entry was skipped with one line.
- Stop, then start (16 s). A terminal opened in a repo; Claude Code started in it and was shown as
  `claude`, at its first-run screen.
- Listing, reading, saving, Go to file, an outside edit reaching an open file, git status, history,
  stage, commit, uncommitted diff, Push (to a bare repo beside it), worktree create and remove.
- PR review reached the sandbox's proxy, which refused the test repo by policy, as it should.
- Same-named `games-sbx` on the Mac and on `m16`: two projects.
- The connection frozen (SIGSTOP of its sshd): unreachable after about a minute, then back by itself,
  the terminal still there.

**Found and fixed by that run:** a frozen connection makes commands time out well before ssh gives
up, and an open file was reported as gone meanwhile. A remote file now keeps its last stamp unless
the sandbox itself says otherwise; repeated with the connection frozen for 38 s, nothing was sent.

**Tests:** `deno task check` and `deno fmt --check` pass; devc-core 537 passed. devc's suite: 10
tests fail on this Mac: `FIND_REPOS_SCRIPT`, `listContainerDir` (3), `renameContainerEntry` (2),
`sandboxFileOps` on a volume-only repo, `statInSandbox`, and the two real `Deno.watchFs` ones. The
same 10 fail without this change. `deno lint` reports only the import-style findings the code
already had, 4 more of them in the new files.

**Not run:** the Mac really sleeping or losing its network, a PR review and Push against GitHub, and
the status of a logged-in agent (the unticked items above, also in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md)).

**Worth knowing:** New worktree in a host-mode sandbox needs `extensions.relativeWorktrees` set in
the repo first, as devc-sbx's README says; without it git fails with `could not write config file
.git/config: Device or resource busy`. A home that is not itself a git repo shows `?` on its card.
Neither is specific to another machine.
