# devc-sbx-egress-private — keep the sandbox off the user's machine and local network

The proxy exists for credentials; open-internet egress is a risk the user accepts. What is not
accepted by default is reaching the user's Mac (Docker Desktop's `host.docker.internal`), the
Docker gateway, sibling containers, the LAN, or cloud metadata through the proxy's tunnels. Today
`egress.mode: "open"` tunnels to any address but loopback and unspecified, so a sandbox can reach a
database or dev server on the host. This plan adds `egress.private` (default `"deny"`), port-aware
`egress.allow` entries (those naming an exact host and a port are also private-address
exceptions), and an `egress.deny` list. Design: `.plans/design/devc-sbx.md`.
After devc-sbx-proxy-git and devc-sbx-cli (both implemented).

The new default tightens existing sandboxes (host access was allowed); that is intended. GitHub's
hosts are unaffected: they are reached by the MITM path's own dialer and never resolve private.

## Running unattended

As in devc-sbx-proxy-git: Go, git and `deno` here, no Docker, no `gh`. Everything under Validation
must pass here; "Host checks" are run later by the user. Choices the plan leaves open are made and
recorded under "Implementation notes"; stop only for something that would weaken the threat model
in `.plans/design/devc-sbx.md`.

Another agent may be changing `devc-sbx/` at the same time: re-read the touchpoints before editing
and keep commits to this plan's files.

## Checklist

- [ ] Schema: `egress.private`, `egress.deny`, `host[:port]` entries in `egress.allow` and
      `egress.deny` (`devc-sbx/schema/policy.schema.json`); Go type and loader;
      `TestSchemaMatchesStructs` stays green
- [ ] Address classes (Contracts) as a pure function in `devc-sbx/proxy/internal/policy/`
- [ ] Egress decision per `host` and `port` (deny, allowlist, private exception) in the policy
      package
- [ ] Dial-time check of the address actually dialed, for tunnels and plain-HTTP forwarding
- [ ] The proxy's attached subnets read at start
- [ ] Refusals: 403 with `devc-sbx: <reason>` on CONNECT and plain HTTP; log lines
- [ ] Shared fixtures `devc-sbx/schema/fixtures/egress/` and invalid policies
- [ ] Go tests, including the rebinding-style test
- [ ] CLI: config validation and resolution of the new keys; starter config comments;
      `policySummary` lines
- [ ] CLI: the proxy image is rebuilt when its source changed (see "Proxy image")
- [ ] Docs: `devc-sbx/README.md`, `devc-sbx/proxy/README.md`
- [ ] `.plans/design/devc-sbx.md`: `egress.private`/`deny` in the config example, a "Decisions"
      bullet (host and local network refused by default)

## Existing touchpoints

- `devc-sbx/proxy/internal/proxy/proxy.go`:
  - `guardedDialer()` — today's dial-time refusal of loopback and unspecified addresses (a
    `net.Dialer.Control` hook). This is where the address classes are enforced; it becomes
    per-request (it must know the CONNECT host and port to honour an exception).
  - `handleConnect` — GitHub hosts go to `mitm`; others are judged by `HostAllowed` and then
    `tunnel`. `tunnel` dials with `s.tunnelDial` and today answers a failed dial with 502
    `could not connect to <addr>`.
  - `handlePlain` — plain-HTTP forwarding through `s.plain` (a `ReverseProxy` whose transport dials
    with `s.tunnelDial`); errors go to `upstreamError` (502).
  - `Options.TunnelDial` — the test-only dialer override. Tests of this plan must exercise the real
    guard, so the override moves below the guard (a test can replace the network dial, not the
    check) or the guard gets a resolver seam; record which.
  - `refuse()` — writes `devc-sbx: <reason>\n`.
- `devc-sbx/proxy/internal/policy/policy.go` — `Egress` struct, `Parse`'s egress checks
  (`egress.mode` required inside `egress`), `hostRe`, `HostAllowed(host)`.
- `devc-sbx/proxy/internal/proxy/log.go` — `entry` (`Host`, `Op`, `Verdict`, `Reason`).
- `devc-sbx/proxy/internal/policy/policy_test.go` — fixture runner over `schema/fixtures/*`, the
  `invalid/` runner, `TestSchemaMatchesStructs`.
- `devc-sbx/schema/policy.schema.json`, `devc-sbx/schema/fixtures/`, `devc-sbx/schema/invalid/`.
- `devc-sbx/cli/config.ts` — `SandboxConfig.egress`, `validateConfig`'s egress block, `HOST_RE`,
  `STARTER_CONFIG`.
- `devc-sbx/cli/policy.ts` — `Policy.egress`, `resolvePolicy`, `policySummary` ("other sites").
- `devc-sbx/cli/schema.ts` — the hand validator; it must cover any keyword the schema change uses
  (unknown keyword = error).
- `devc-sbx/cli/commands.ts` (`up`: `imageExists(PROXY_IMAGE)` then `docker.build`),
  `devc-sbx/cli/docker.ts`, `devc-sbx/cli/resources.ts` (`PROXY_IMAGE`).
- `devc-sbx/README.md` (the `egress` bullet), `devc-sbx/proxy/README.md` ("What it does" table).

## Contracts

### Policy (`policy.json`, schema version stays 1)

```json
"egress": {
  "mode": "open",
  "private": "deny",
  "allow": ["host.docker.internal:5432", "registry.npmjs.org", "*.example.com:8443"],
  "deny": ["*.example.net", "metrics.example.org:443"]
}
```

- `private`: `"deny"` (default) or `"allow"`. Optional in the schema (default `"deny"`); the CLI
  always writes it.
- `allow` and `deny` entries: `<host>` or `<host>:<port>`. `<host>` is a lower-case name, exact or
  `*.suffix` (today's pattern), or an IPv4 literal; an IPv6 literal is written in brackets
  (`[fd00::5]`, `[fd00::5]:8080`). `<port>` is 1–65535, no leading zero. No port = every port.
- `deny`: optional, default `[]`.
- `allow` keeps its meaning under `mode: "allowlist"` (the hosts the sandbox may reach), now
  port-aware. Under `private: "deny"`, an `allow` entry with an **exact host and a port**
  (`host.docker.internal:5432`, `10.0.0.5:8080`, `[fd00::5]:8080`), in either mode, is also an
  **exception** to the private-address refusal for exactly that host and port. A wildcard entry
  (`*.example.com:8443`) or an entry without a port (`registry.npmjs.org`, `host.docker.internal`)
  is never an exception: it keeps only its public meaning (the allowlist). An exception cannot
  open the always-refused classes (`[::1]:80`, `127.0.0.1:5432` stay refused).
- A `deny` entry that matches `github.com`, `api.github.com` or `uploads.github.com` exactly is a
  policy error (those hosts are governed by the repo rules, never by egress).
- Invalid: unknown `private` value, a port of 0 or above 65535, a port on a `*` alone, uppercase,
  an unbracketed IPv6 literal, a CIDR.

### Global config (`~/.config/devc-sbx/config.jsonc`)

The same three keys under `egress`, passed through. Validation names the key (`egress.private`,
`egress.allow[2]`, `egress.deny[0]`), exit 2. Host parts are lower-cased as today.

### Order of decision (tunnels and plain HTTP; not the GitHub MITM hosts)

For a request to `host:port` (`port` is the CONNECT port, or the URL's port, default 80):

1. `deny` matches `host[:port]` → refuse (any mode).
2. `mode: "allowlist"` and no `allow` entry and not one of GitHub's download hosts → refuse
   (today's rule and text).
3. Name check before dialing, under `private: "deny"` and no exception (exact `host:port` entry
   in `allow`) for the request's host and port:
   `localhost`, `*.localhost`, `host.docker.internal`, `gateway.docker.internal` and anything
   under `.docker.internal` → refuse.
4. Dial. In the dial-time hook, the address **actually dialed** (after DNS, every address tried)
   is classed:
   - **always refused** (any `private` value, any `allow` entry): loopback (`127.0.0.0/8`,
     `::1`), unspecified / this network (`0.0.0.0/8`, `::`), multicast, broadcast.
   - **private**, refused under `private: "deny"` unless an exception (exact `host:port` entry in
     `allow`) matched the request's host and port: `10/8`, `172.16/12`, `192.168/16`, `169.254/16` (cloud metadata included),
     `100.64/10`, `fc00::/7`, `fe80::/10`, and every subnet of an interface the proxy container is
     attached to (read once at start; covers the Docker gateway and sibling containers whatever
     address pool Docker uses).
   - IPv4-mapped (`::ffff:a.b.c.d`), IPv4-compatible and NAT64 (`64:ff9b::/96`) IPv6 addresses
     are classed by their embedded IPv4 address.
   - otherwise allowed.

Because the class is decided on the dialed address, a name that resolves (or re-resolves) to a
private address is refused: DNS rebinding cannot bypass it.

### Seams (Go)

- `policy.AddrClass(ip netip.Addr, attached []netip.Prefix) Class` — pure; `Class` is one of
  `Public`, `Private`, `Loopback`, `Unspecified`, `Multicast`, with a `String()` used in reasons
  (`loopback`, `private network`, `link-local`, `carrier-grade NAT`, `Docker network`, …; the
  implementer picks the words and records them).
- `(*Policy).Egress(host string, port int) EgressVerdict` — steps 1–3. `EgressVerdict{Allowed
  bool; PrivateOK bool; Reason string}`. `HostAllowed` is removed or becomes a wrapper; record.
- The guarded dialer takes the request's `EgressVerdict` (e.g. through the context) and applies
  step 4.

### Refusals

CONNECT and plain HTTP: **403**, body `devc-sbx: <reason>\n` (the existing `refuse`). A refusal
from the dial-time hook is a 403 with its reason, not today's 502; a dial failure for any other
reason stays 502 `could not connect to <addr>`. Reasons, after `devc-sbx: `:

- `<host> is in egress.deny`
- `<host> is not in the sandbox's egress allowlist` (unchanged)
- `<host> is the Docker host or this machine; add "<host>:<port>" to egress.allow to open it`
  (step 3; `<host>:<port>` is the request's own, the only entry form that is an exception)
- `<host> resolves to <ip>, a <class> address; add "<host>:<port>" to egress.allow to open it, or
  set egress.private to "allow"` (step 4, private; same `<host>:<port>`). When the policy has a
  wildcard or port-less `allow` entry matching the host, the reason adds `(only an exact
  "host:port" entry opens a private address)`.
- `<host> resolves to <ip>, a <class> address, which is never allowed` (step 4, always refused)

Log line: op `tunnel` or `http`, verdict refuse, `reason` the same text; a new optional `ip` field
carries the refused address. Allowed lines are unchanged.

### Proxy image

The policy gains keys an older proxy refuses (unknown key: the proxy exits 2 at start). The CLI
builds `devc-sbx-proxy:dev` only when missing today. From this plan on, `docker build` gets
`--label devc-sbx.source=<sha256 over devc-sbx/proxy/ and devc-sbx/schema/policy.schema.json>`,
and `up` rebuilds when the existing image's label differs or is absent, printing
`Rebuilding the proxy image devc-sbx-proxy:dev (its source changed)…`. Files hashed: every regular
file under `proxy/` (sorted paths, path and content), and the schema; record the exact rule.

### Summary lines (`status`, `up`, `reload`)

`policySummary` adds, after "other sites":

- `  this machine and local network: refused` / `… : allowed (egress.private is "allow")`
- `  exceptions: host.docker.internal:5432, …` when `private` is `"deny"` and `allow` has
  exact-host-with-port entries (only those are listed)
- `  always refused: *.example.net, …` when `deny` is non-empty

## Concept boundaries

- **Private** here means the address classes above, decided at dial time. It is not the
  `github.unlisted` notion of a private repo, and not Docker's `--internal` network (which is what
  keeps the sandbox itself from dialing out; this is about where the proxy dials).
- **Exception**: an `egress.allow` entry with an exact host and a port, seen from the private
  check. There is one list, not a second "private allow" list; wildcard and port-less entries are
  allowlist entries only.
- **egress.deny** is not `github.unlisted: "refuse"`; it never applies to the GitHub MITM hosts.

## .gitignore

Nothing new.

## Tests

- Fixtures `devc-sbx/schema/fixtures/egress/` (`policy.json` plus `cases.json`, a new case shape
  the Go fixture runner learns, e.g. `{"host", "port", "ip", "want": "allow"|"refuse",
  "reason_prefix"}`; record the shape). Cases: public host open; `host.docker.internal` refused by
  name; `host.docker.internal:5432` allowed with the exception and `:5433` refused; a name
  resolving to `10.1.2.3`, `172.17.0.1`, `192.168.65.254`, `169.254.169.254`, `100.64.0.1`,
  `fd00::1`, `fe80::1`, `::ffff:10.0.0.1`, `64:ff9b::a00:1` refused; `127.0.0.1` refused even with
  `private: "allow"` and an exception (`[::1]:80` in `allow` does not open `::1`); `deny` beats
  `allow`; `*.suffix:port` matching; allowlist mode with a private exception. **Not
  exceptions:** a port-less entry (`host.docker.internal` in `allow`, request
  `host.docker.internal:5432`) is refused by name with the hint (and the "only an exact" note); a
  wildcard with port (`*.internal.example:8080`, name resolving to `10.1.2.3`) is refused at dial;
  in allowlist mode both still allow a public address for their host.
- Invalid policies in `schema/invalid/`: `egress-private-bad.json`, `egress-port-zero.json`,
  `egress-ipv6-unbracketed.json`, `egress-deny-github.json`.
- `AddrClass` table test (including attached-subnet membership).
- Go integration (real listener, the real guard with a test resolver or `/etc/hosts`-free name
  mapping): **rebinding-style** — a name that resolves to `127.0.0.1` and one to a `10.x` address
  (served by a test listener bound there when the host allows, else asserted at the dial hook)
  are refused with 403 and the reason, for CONNECT and plain HTTP; the same name with an
  exception reaches the listener (10.x case); the log line has `ip`. A CONNECT to a GitHub host is
  unaffected by `private: "deny"`.
- Deno: config accepts and resolves the keys (defaults filled: `private: "deny"`, `deny: []`);
  each invalid form is exit 2 naming the key; the resolved policy validates against the schema;
  the starter config still validates; `policySummary` lines; the image-source hash is stable and
  changes when a proxy file changes.

## Validation

- `cd devc-sbx/proxy && gofmt -l . && go vet ./... && staticcheck ./... && go test ./...` (also
  `-race`).
- `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sbx/cli/`.

## Host checks (the user, on the host, after the plan)

- `devc-sbx up` on a folder; in the sandbox, with a server listening on the host (e.g.
  `python3 -m http.server 8000` on the Mac): `curl http://host.docker.internal:8000` and
  `curl https://host.docker.internal:8000` print `devc-sbx: … add "host.docker.internal:8000" to
  egress.allow …`; `curl http://169.254.169.254/` is refused; `curl https://example.com` works.
- Add `"host.docker.internal:8000"` to `egress.allow`, `devc-sbx reload`: the first curl reaches
  the server.
- The first `up` after this plan on a machine with an older `devc-sbx-proxy:dev` rebuilds it.

## Resolved questions

All answered by the user; nothing is open.

- **Which `allow` entries are private exceptions:** only an exact host with a port
  (`host.docker.internal:5432`). Wildcard entries and entries without a port keep only their
  public (allowlist) meaning. Loopback stays refused whatever the entry (`[::1]:80` opens
  nothing). See Contracts, Refusals and Tests.

## Implementation notes

