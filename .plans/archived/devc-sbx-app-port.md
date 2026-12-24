---
status: done
completed: 2026-12-23
---

# devc-sbx-app-port — `appPort` in a sandbox, through a forwarder container per sandbox

**Repo:** `devc-tools`
**Run on:** any checkout for the code and offline tests; a host with Docker for § Host checks.

Make `appPort` in the user's `devc.jsonc` (global or a home's) open a server running in the
sandbox to the host's browser, without giving the sandbox a way out and without recreating it when
the ports change.

## Findings

- The sandbox's only network is `docker network create --internal` (`Docker.ensureInternalNetwork`).
  Docker does not publish ports on an internal network. `appPort` passes the guards today
  (`KNOWN_CONFIG_KEYS`), so it is accepted and should do nothing. Not yet confirmed on a host.
- `egress.private` is unrelated: it governs what the sandbox dials, not what dials the sandbox.
- `devcFile` hashes the user file's bytes, so any edit to `devc.jsonc`, `appPort` included, is a
  `needs build:` item today.

## Decisions

1. **A forwarder container per sandbox**, only when it has ports. Docker fixes published ports at
   create time, so one shared by all sandboxes would be recreated, dropping every sandbox's
   connections, on any port change; it would also join networks that are otherwise separate.
2. **Not published on the proxy container**, which holds the credentials and would have to be
   replaced on every port change.
3. **The proxy image**, with a new `forward` subcommand: no second image to build and release.
4. **`appPort` is the setting**, in `devc.jsonc`. No `config.jsonc` key and no CLI flag.
5. **An address is kept as written** (`0.0.0.0:5184:5184` listens on every host interface); without
   one the host side is `127.0.0.1`. This differs from Docker's default for `"3000:3000"`.
6. **Servers must listen on `0.0.0.0` in the sandbox**, as with `appPort` anywhere. Reaching
   loopback-only servers is [devc-port-forwarding](../devc-port-forwarding.md)'s `docker exec` route,
   not this one.

## Checklist

- [x] Step 1: `appPort` parsing and guards (§ Step 1)
- [x] Step 2: `devc-sbx-proxy forward` (§ Step 2)
- [x] Step 3: forwarder container and network lifecycle (§ Step 3)
- [x] Step 4: change detection and `status` (§ Step 4)
- [x] Step 5: docs (§ Step 5)
- [x] Tests (§ Tests)
- [x] Host checks added to `devc-sbx-host-tests.md` (§ Host checks)

## Existing touchpoints

| File                                        | Role in this plan                                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `devc-sbx/cli/user_devcontainer.ts`         | `guardUserLayer` and `guardMergedConfiguration`: refuse publish flags. `STARTER_*` texts may show `appPort`.                   |
| `devc-sbx/cli/resources.ts`                 | `ResourceNames`, `Role`, labels.                                                                                               |
| `devc-sbx/cli/docker.ts`                    | Creating the forwarder's (not internal) network; existing container and network helpers.                                       |
| `devc-sbx/cli/commands.ts`                  | `userDevcontainer`, `start`, `converge`, `status`, `down`, `rm`. `proxyContainerArgs` is the pattern to follow, not to extend. |
| `devc-sbx/cli/sandbox_config.ts`            | `buildDevcontainerConfig`: `appPort` left out of the generated config.                                                         |
| `devc-sbx/cli/config_diff.ts`               | `DevcFile`, `devcFile(s)`, `buildItems`: `appPort` alone is not a build item.                                                  |
| `devc-sbx/proxy/cmd/devc-sbx-proxy/main.go` | The `forward` subcommand; `parseSubnets` and `subnetListenAddrs` are reusable.                                                 |
| `devc-sbx/README.md`, `proxy/README.md`     | Docs.                                                                                                                          |

New: `devc-sbx/cli/ports.ts` (pure parsing and formatting), a Go package or file for the forwarder.

## Contracts

### `appPort`

A number, a string, or an array of them:

| Entry                 | Host side        | Sandbox port |
| --------------------- | ---------------- | ------------ |
| `3000` or `"3000"`    | `127.0.0.1:3000` | 3000         |
| `"8080:3000"`         | `127.0.0.1:8080` | 3000         |
| `"0.0.0.0:5184:5184"` | `0.0.0.0:5184`   | 5184         |
| `"[::1]:3000:3000"`   | `[::1]:3000`     | 3000         |

Ports are integers 1–65535. Ranges, `/udp`, an empty or random host port, and a host name instead
of an IP are refused (exit 2):
`<file>: appPort: "<entry>" is not PORT, HOST_PORT:PORT or IP:HOST_PORT:PORT`.
The global and home files merge as `mergeConfigs` does (arrays append, else the home's wins).
Exact duplicates collapse. Two different entries that bind the same host port on the same address,
or on any address when one is a wildcard, are refused, naming both.

```ts
export interface AppPort {
  /** An IP literal without brackets. */
  hostIp: string;
  hostPort: number;
  sandboxPort: number;
}
/** Throws a usage error naming `where`. Sorted and deduplicated. */
export function parseAppPorts(value: unknown, where: string): AppPort[];
```

### Guards

`runArgs` `-p`, `--publish`, `-P` and `--publish-all`, in every form (`-p3000:3000` and
`--publish=…` included), are refused in the user file and the merged configuration:
`Docker does not publish ports on the sandbox's network; use "appPort"`.

### `devc-sbx-proxy forward`

```
devc-sbx-proxy forward --listen-net <cidr>[,<cidr>…] --to <host> LISTEN:TARGET...
```

- Listens on its own addresses inside `--listen-net` only, on each `LISTEN`, and pipes every
  connection to `<host>:TARGET`. Raw TCP: WebSockets and any protocol pass.
- `<host>` is resolved per connection, so a sandbox container that restarted is found again.
- Half-close is passed on in both directions. A failed dial closes that client only and logs one
  line; it never ends the process. SIGTERM exits 0. Bad arguments exit 2.
- Reads no policy, credential, CA or state directory.

### Docker resources

| Resource  | Name                      | Notes                                                                    |
| --------- | ------------------------- | ------------------------------------------------------------------------ |
| Container | `devc-sbx-<name>-forward` | `containerLabels` with the new role `forward`, plus `devc-sbx.ports`     |
| Network   | `devc-sbx-<name>-host`    | An ordinary bridge, labelled `devc-sbx.name`, holding only the forwarder |

- `devc-sbx.ports` is the sorted port list in canonical text; `up` compares it to find drift.
- Created on the `-host` network with one `-p <ip>:<hostPort>:<LISTEN>` per entry, then connected
  to `devc-sbx-<name>-int`, then started. `LISTEN` is an unprivileged port the CLI assigns, so the
  forwarder needs no capability for a sandbox port under 1024.
- `--listen-net` is the `-host` network's subnets, so the sandbox cannot connect to the forwarder.
- `--to` is the sandbox container's name.
- Hardened: `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only`,
  `--sysctl net.ipv4.ip_forward=0` (it spans two networks and must never route between them), and
  **no mounts**: no policy, secrets or proxy cache.
- The proxy and the sandbox never join the `-host` network. The forwarder never joins `bridge`.

## Step 1: parsing and guards

`devc-sbx/cli/ports.ts` per the contract. Parse before Docker is touched, with the other user file
guards. `buildDevcontainerConfig` drops `appPort`, so the devcontainer CLI never passes `-p` for
the sandbox container. An `appPort` that reaches the merged configuration from elsewhere is not
honoured: only the user's own files open ports.

## Step 2: the subcommand

Per the contract. The Dockerfile needs no change.

## Step 3: lifecycle

One helper brings the forwarder in line with the wanted ports; `start` and `converge` both call it
once the sandbox is running.

- No ports: remove the forwarder and its network if they exist.
- Missing, not running, other ports, or another image than the proxy's: replace the forwarder
  alone. The sandbox and the proxy are not restarted.
- Same: leave it.
- Failure (a host port in use is the expected one) is a **warning**; the sandbox is up and the exit
  code stays 0. Leave no half-made container, and retry on the next `up`. Docker starts the
  container with all its ports or none, so the message says no port is open.
- `up` and `build` print a line per port:
  `port http://localhost:5184 → 5184 (all interfaces: other devices on your network can reach it)`,
  the parenthesis only for an address that is not loopback. On a running sandbox, only when it
  changed.
- `down` and `rm` remove the container by its label, as now, and also the `-host` network. `rm`
  lists it.
- `ls`, `ls --json` and what counts as running do not change: a sandbox without its forwarder is
  still running.

## Step 4: change detection and `status`

- A change to `appPort` alone is applied by `up` and is never under `needs build:`. `DevcFile`
  gains a digest of the parsed file without `appPort`; `buildItems` compares it when both sides
  have it. A record written before this has only the byte hash: compare that, so upgrading does not
  report a change on its own.
- `status` prints a `ports:` line per entry with the forwarder's state, and lists a difference
  under `config changed:`.

## Step 5: docs

- `devc-sbx/README.md`: an `appPort` section under "Your own devcontainer settings"; the refused
  flags; `up` on a running sandbox; the resources under "What is where".
- State the cost plainly: a page the sandbox serves runs in the host's browser, **outside the
  proxy**, so its scripts can send data to any site and make requests to the private network.
  Cookies for `localhost` are shared by every port. Suggest a separate browser profile, and
  `127.0.0.1` unless another device needs the port.
- Say that a server must listen on `0.0.0.0` (`vite --host 0.0.0.0`).
- `devc-sbx/proxy/README.md`: `forward`.

## Concept boundaries

- **`forwardPorts`** is VS Code's client-side setting. Still accepted, still not acted on here.
- **`devc-port-forwarding`** is for `devc`, over `docker exec`. Nothing is shared.
- **`egress.private` with `host.docker.internal`** is the opposite direction (sandbox → host).
- **`--listen-net`** on the proxy names the _internal_ network; on `forward` it names the _host_
  one.
- **`ports`** as a devcontainer key does not exist; Compose's `ports` belongs to
  [devc-sbx-compose](../devc-sbx-compose.md).

## .gitignore

Nothing.

## Tests

- `ports_test.ts`: every row of the table, each refusal, duplicates, wildcard conflicts, merged
  global and home files.
- `user_devcontainer_test.ts`: each publish flag form refused, in the user file and merged config.
- `sandbox_config_test.ts`: no `appPort` in the generated config.
- `commands_test.ts` (fake runner): created on start with the exact arguments and no mounts;
  unchanged on a second `up`; replaced alone when ports or the image change; removed when `appPort`
  goes; a failed start warns, cleans up and exits 0; `down` and `rm` remove the network.
- Change detection: `appPort` alone is no build item, another key is, an old record still works.
- Go: data both ways, half-close, target down then up, listening only inside `--listen-net`.

## Validation

- [x] `deno task check && deno task test` in `devc-sbx/cli`
- [x] `go vet ./... && go test ./...` in `devc-sbx/proxy`
- [x] `plans check`

## Host checks

Add these to [devc-sbx-host-tests](../devc-sbx-host-tests.md) as the work lands:

- `"appPort": 5184`, a server on `0.0.0.0:5184` in the sandbox: `http://localhost:5184` loads on
  the host, and Vite's hot reload works; another device cannot reach it.
- `"0.0.0.0:5184:5184"`: another device on the network reaches it.
- Changing the port and running `up`: the sandbox container's id is unchanged and a program running
  in it survives.
- From the sandbox, no direct connection to the internet, to the `-host` network or to the
  forwarder; another sandbox cannot reach the port through its own network.
- A host port in use: a warning, exit 0, no container left; freeing it and `up` opens the port.
- `down` leaves neither network. The same basics on Podman.

## Outcome

Built as designed: `devc-sbx/cli/ports.ts`, `ensureForwarder` in `commands.ts`,
`devc-sbx-proxy forward` (`forward.go`), change detection by `DevcFile.settings`.

Differences from the text above:

- The publish flags are refused in the user files only. `runArgs` cannot come from a Feature or the
  image, so there is nothing to check in the merged configuration.
- `DevcFile.settings` hashes the parsed settings, so a comment-only edit of `devc.jsonc`, or a new
  file with no settings, is no longer a `needs build:` item either.
- A record from before this has only the byte hash. `up` adds the settings hash while the files are
  unchanged; when the first `up` after upgrading already sees an edited `appPort`, it opens the port
  and also lists `devc.jsonc` under `needs build:` until the next build.
- `status` prints one `ports:` line for the forwarder, then a line per port.

Tests: `devc-sbx/cli` 378 passed, 5 ignored (the gated e2e), with check, fmt and lint clean;
`devc-sbx/proxy` vet and tests pass. The built `forward` binary was run by hand: it piped an HTTP
request and refused a connection on an address outside `--listen-net`.

Not run: anything with Docker (there is none where this was built). The host checks are in
[devc-sbx-host-tests](../devc-sbx-host-tests.md) § `appPort`.
