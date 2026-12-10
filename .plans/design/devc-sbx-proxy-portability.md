# devc-sbx proxy portability — a VM sandbox behind the proxy

Exploration, started 2026-12-09 (item #8 of the CLI-surface review: "if I wanted to use it in a
VM or on a remote machine, how could we make that work"). First case: a Lima VM (`limactl`)
instead of the sandbox container. Nothing decided yet; the open decisions are at the end.

## The goal: the container's guarantees, not more

The aim is the **same guarantees the container sandbox has**, not a stronger "everything is
intercepted" model. In the container today:

```
sandbox ── devc-sbx-<name>-int (--internal, no route out) ── proxy:3128 ── internet
```

- **G1. The proxy is the only thing the sandbox can reach.** Tools that honour `HTTPS_PROXY`
  get the rules, MITM and credential injection; anything else (a tool ignoring the variable,
  SSH, UDP) fails, because there is no route out. The proxy does not enforce this; Docker does.
- **G2. No DNS out.** Names are resolved by the proxy, not the sandbox (see "DNS in the
  container today" for one check left).
- **G3. Enforced outside the sandbox's control.** The agent cannot change Docker's networks,
  whatever it does inside its container (no `NET_ADMIN`, no Docker socket; guarded).
- **G4. Same proxy, same inputs.** Policy, credential file and CA as `up` writes them; the
  sandbox gets `HTTPS_PROXY`, the CA in its trust store and placeholder tokens.

So the proxy needs **no new mode**. A transparent mode (redirected TCP, SNI peeking) would be a
new guarantee the container does not have either; it is out of scope here and only worth
revisiting if tools ignoring `HTTPS_PROXY` become a problem in both.

G4 carries over to a VM with provisioning only (Lima `provision` scripts and `env`: CA into the
guest trust store, `HTTPS_PROXY`/`NO_PROXY`, placeholder tokens). **G1–G3 are the whole problem.**

## Why it cannot be enforced in the guest

A Lima guest's user normally has passwordless sudo, so guest `iptables`/`nftables` that only
allow the proxy can be flushed by the agent. That is a convenience, not a boundary: G3 fails.

A weaker variant keeps the rules in the guest and runs the agent as a user **without** sudo
(rules owned by root, agent's uid can only reach the proxy). That holds only while the guest
kernel holds — a kernel privilege escalation undoes it — and it breaks the devcontainer
habit of `sudo apt install`. It is weaker than the container (whose boundary is the Docker
host's kernel and, on Docker Desktop, a hypervisor as well), so it is listed as option E, not
recommended.

## What Lima offers (researched 2026-12-09)

From the Lima network docs and the gvisor-tap-vsock README:

- **Every Lima network gives the guest internet.** Default user-mode (slirp, 192.168.5.0/24),
  `user-v2` (gvisor-tap-vsock, embedded in Lima's host agent), `vzNAT`, and socket_vmnet
  `shared`/`bridged`. None documents an outbound filter, allowlist or "block outbound".
- **The default slirp network cannot be turned off on its own.** The only documented way to
  remove it is to enable `user-v2`, which replaces it ("Enabling user-v2 network will disable the
  default user-mode network") — and `user-v2` has internet too. Adding a host-only socket_vmnet
  network adds a second NIC; slirp stays.
- **`networkOpts.hostLoopback: false`** (Lima v2.3+, vz only, not with user-v2) refuses the
  guest's connections to `host.lima.internal` (the host's loopback), but per the docs "DNS,
  outbound connections to other hosts and `limactl shell` keep working".
- **Guest DNS** goes to 192.168.5.3, answered by the host agent with the host's resolver
  (`hostResolver.enabled`, default on); `hostResolver.enabled: false` plus a `dns` list
  changes the servers. No documented way to have no DNS.
- **gvisor-tap-vsock** (the `user-v2` stack) is a Go userspace network stack: every guest packet
  leaves through a host process. It has no filter option today ("the same behaviour as slirp"),
  but it is a library, so a filter is code, not kernel config.
- With vz and systemd ≥ 256 in the guest, Lima's SSH runs over **vsock**, not the guest network.
  Whether Lima works with the guest network removed entirely is not documented.

**So stock Lima cannot meet G1.** Any option needs either a change to Lima's network stack, a
network stack of our own, or a firewall on the host.

Note on firewalls on macOS: slirp and `user-v2` traffic leaves through Lima's host agent, an
ordinary host process, so `pf` sees it as the host's own traffic and cannot tell it apart. `pf`
could filter a socket_vmnet/vzNAT bridge, but slirp would still be there.

## Options

|                                             | Enforcement                                                                                                                | Proxy runs                                                         | Lima?                                                                         | Meets G1–G3                                | Cost                                                |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------- |
| **A. Lima `user-v2` with an egress filter** | Lima's host agent (gvisor-tap-vsock) dials only the proxy's address; DNS refused                                           | host: today's container, port published on loopback; or the binary | yes, patched                                                                  | yes                                        | a Lima change (upstream PR, or a fork until merged) |
| **B. Own network stack**                    | a Go netstack of ours (gvisor-tap-vsock as a library) that forwards only TCP to the proxy; could live in the proxy process | same process, or beside it                                         | no: vfkit / Virtualization.framework / QEMU directly                          | yes, and simplest to audit                 | most: we own VM lifecycle, images, mounts, SSH      |
| **C. Linux host firewall**                  | QEMU guest on a tap/bridge with no NAT; `nftables` on the host allows only the proxy                                       | host                                                               | Lima QEMU with a socket/bridged network, if slirp can be dropped (unverified) | yes                                        | Linux hosts only; root for the bridge               |
| **D. Gateway VM**                           | a second VM routes for the sandbox VM                                                                                      | gateway VM                                                         | yes                                                                           | **no**: the sandbox VM keeps its slirp NIC | —                                                   |
| **E. Guest firewall, agent without sudo**   | root-owned `nftables` in the guest                                                                                         | host or guest                                                      | yes, stock                                                                    | G3 only up to the guest kernel             | low; breaks `sudo` in the sandbox                   |

Notes:

- **A is a Lima source change, not a config setting.** Per the docs read 2026-12-09, no
  existing setting confines a guest: `user-v2` takes only `mode`, `gateway` and `netmask`;
  `networkOpts.hostLoopback: false` is the only restriction and covers host loopback alone;
  gvisor-tap-vsock has no outbound filter flag. A means either a patched Lima (a fork, or a PR
  adding something like `networkOpts.allowOutbound: ["host:port"]` for `user-v2` plus refusing
  DNS, in Lima's host agent where gvisor-tap-vsock dials out) or a feature request and a wait.
  **Not verified against source:** only the docs were read, not Lima's `usernet` code nor its
  latest releases (v2.3, 2026-11), so an undocumented option is possible. Reading that code
  confirms it and sizes the patch.
- **A** fits the request best: stock Lima workflow, one patch. Lima's `user-v2` already builds
  the guest's network from gvisor-tap-vsock in Go, so the change is "outbound dials only to
  these host:port pairs; DNS answers nothing (or refused)". The proxy's own guards (egress
  allow/deny, private addresses refused at dial time) stay where they are. Needs a look at
  Lima's `usernet` code to size it, and whether upstream would take it.
- **B** is what Gondolin-style microVM sandboxes do. It is the most control (and the proxy and
  the network enforcement could be one process), but it means building a VM manager, not
  using Lima.
- **C** helps only on Linux hosts; this user's host is macOS (Docker Desktop).
- **Where the proxy runs** is independent of the option for A and C: the existing image on
  Docker, with its port published on host loopback (the guest reaches it through the
  enforcement layer, nothing else), keeps `up`'s credential and policy handling unchanged.

## DNS in the container today (check)

G2 depends on Docker. CVE-2024-29018: containers on an `--internal` network could resolve
external names through dockerd's embedded resolver (a DNS exfiltration channel); fixed in Moby
25.0.5 / 26.0.0, where the embedded resolver refuses external names for internal-only
containers. The advisory says Docker Desktop was not affected because it "always runs an
internal resolver on a RFC 1918 address" — which does not say whether that resolver answers
external names for an internal network. **Host check:** in a running sandbox,
`getent hosts example.com` (and `nslookup example.com`) should fail. If it resolves, the
container sandbox has a DNS leak to fix before a VM is held to the same bar. Belongs in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md) once confirmed.

## Open decisions (for the user)

Not ready to decide (user, 2026-12-09); nothing here is settled.

0. **Before deciding A:** read Lima's `usernet` / gvisor-tap-vsock setup to confirm no existing
   option confines the guest and to size the patch (see the note under Options).
1. **Lima or not.** Stay with Lima (option A, needs a Lima change) or own the VM layer
   (option B)? Recommendation: **A**, sized first by reading Lima's `usernet`/gvisor-tap-vsock
   setup; fall back to B only if A is not feasible.
2. **Spike before a plan.** On a Mac: a vz Lima VM with `user-v2`, confirm SSH (vsock) and
   mounts still work, then a patched host agent that only dials the proxy; `limactl shell`
   then `curl https://example.com` (fails), `HTTPS_PROXY=… curl https://api.github.com`
   (works through the proxy), `getent hosts example.com` (fails).
3. **Remote machines** (the other half of #8) are not covered here: the same G1–G3 question,
   but the proxy and the credentials would live on a machine that is not the user's.

## Sources

- Lima networks: https://lima-vm.io/docs/config/network/ , `user-v2`:
  https://lima-vm.io/docs/config/network/user-v2/ , default user-mode:
  https://lima-vm.io/docs/config/network/user/ , vzNAT:
  https://lima-vm.io/docs/config/network/vznat/
- gvisor-tap-vsock: https://github.com/containers/gvisor-tap-vsock
- CVE-2024-29018: https://nvd.nist.gov/vuln/detail/cve-2024-29018 ,
  https://osv.dev/vulnerability/GHSA-mq39-4gv4-mvpx
