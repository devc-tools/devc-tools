---
status: done
completed: 2026-12-17
---

# devc-sbx-egress-public-private — `egress.allow` becomes `egress.public` and `egress.private`, so wildcard and portless entries can open VPN and LAN hosts

Today only an exact `host:port` in `egress.allow` opens a private address (VPN, LAN, Docker
host), so a VPN domain such as `*.int.illumon.com` needs one entry per host and port. An entry
names hosts, not addresses: whether a name is public or private is known only when it resolves,
so a wildcard in one list cannot say which the user meant. Two lists make the intent explicit:
`public` for hosts reached at public addresses, `private` for hosts reached at private ones.

## Decided with the user (2026-12-17)

1. **Two lists, no alias.** `egress.allow` is removed, not deprecated: there is one user. A
   config that still has it exits 2 with a message naming the new keys.
2. **Strict matching per address.** A `private` entry opens private addresses only; a `public`
   entry (or `"*"`) public ones only. A `private` entry whose name resolves to a public address is
   refused in allowlist mode (with `"*"` it passes anyway, as any public host does).
3. **`"*"` is never private.** It is allowed only in `public`; opening the whole LAN with one
   character is not offered. The policy's `private: "allow"` enum, which nothing writes, goes.

## Contract

Config (`egress` in the sandbox config):

- Keys: `public` (default `["*"]`), `private` (default `[]`), `deny`. Any other key exits 2.
  `allow` exits 2 with exactly:
  `egress.allow: renamed; use "public", and "private" for hosts on your VPN or local network`.
- Entries keep today's syntax (`EGRESS_ENTRY_RE` / schema `egressEntry`): an exact host,
  `*.suffix`, an IPv4 literal, or a bracketed IPv6 literal, with an optional `:port`. No port
  means every port.
- `"*"`: allowed once in `public` and never in `private` (exits 2: `egress.private: "*" is not
  allowed; list the hosts on your VPN or local network`) or `deny` (unchanged).
- `public` without `"*"` is an allowlist, as `allow` is today. A host covered only by a `private`
  entry passes the allowlist step, then must resolve to private addresses.
- `deny` is unchanged and still refuses first. It may not cover a configured service's hosts
  (unchanged).
- Live keys (`config_diff`): `egress.public`, `egress.private`, `egress.deny`.

Policy file (`policy.json`, `schema/policy.schema.json`):

- `egress` is `{"mode": "open"|"allowlist", "public": [...], "private": [...], "deny": [...]}`.
  `additionalProperties: false`; `mode` is required, and the lists default to `[]`. `"*"` stays out
  of `public` (it is `mode: "open"`, as today).
- The `private` enum and the fixture `schema/fixtures/egress-private-allow/` are removed.
  `schema/invalid/egress-private-bad.json` becomes a `private` list holding `"*"`.
- Under allowlist mode, the CLI adds the Jira site to `egress.public` (was `allow`).

Proxy egress order (for a tunnel or plain-HTTP request to host:port):

1. A `deny` entry matches → refused (unchanged).
2. Allowlist mode, and no `public` or `private` entry matches, and the host is not a GitHub,
   download or credentials host → refused, `<host> is not in the sandbox's egress allowlist`.
3. `localhost` / `*.localhost` → always refused. `docker.internal` / `*.docker.internal` →
   refused by name unless a `private` entry matches.
4. Each resolved address is classed, as today:
   - Always refused classes (loopback, unspecified, multicast, broadcast) stay refused, even
     with a `private` entry.
   - Private classes: allowed only if a `private` entry matches host:port. Otherwise the
     refusal is `<host> resolves to <ip>, a <class> address; add "<host>:<port>" to
     egress.private to open it`. The trailing `(only an exact "host:port" entry …)` note is
     removed everywhere.
   - Public: allowed in open mode, or if a `public` entry matches, or if the host is a GitHub,
     download or credentials host. Otherwise the refusal is `<host> resolves to <ip>, a public
     address; add "<host>" to egress.public to open it`.

- A credentials entry's upstream at a private address needs a `private` entry (was: an exact
  `host:port` in `allow`).

Ruleset JSON (`devc-sbx policy --json`, `ruleset.Egress`): `{"any": bool, "public": [...],
"private": [...], "deny": [...]}`, replacing `hosts` and `private_exceptions`; the top-level
`private` (`"refused"`/`"allowed"`) is removed. `isException` is removed. As built, the text views
keep their labels: `devc-sbx policy`'s `private` row reads `refused (this machine and the local
network)`, or `<entries> (without a token); the rest of this machine and the local network
refused`; `status`'s `this machine and local network` line reads `refused` or `only <entries>`,
and its `exceptions` line is gone.

Config template comment (`config.ts`) shows:

```jsonc
"egress": {
  // Entries are host or host:port: "registry.npmjs.org", "*.pypi.org", "[fd00::5]:8080".
  // No port means every port.
  // public: hosts reached at public addresses. "*" is any public host; a list without "*"
  // is an allowlist.
  "public": ["*"],
  // private: hosts on your VPN or local network, or this machine through Docker
  // (host.docker.internal, 10.x, 172.16-31.x, 192.168.x, link-local, the Docker networks),
  // e.g. ["*.corp.example", "host.docker.internal:5432"]. Never "*". Loopback is never
  // reachable.
  "private": [],
  // Hosts always refused, whatever the lists above say, e.g. ["*.example.net"].
  "deny": []
}
```

## Checklist

- [x] proxy `internal/policy`: parse `public` / `private`, drop the `private` enum and
      `exception()`, and match each list by address class; `Exceptions()` gives way to accessors
      for the two lists
- [x] proxy `DecideEgress` / `CheckAddr`: steps 2–4 above, the new hints, and the near note removed
- [x] proxy `internal/proxy`: tunnel, plain-HTTP and credentials upstream dials use the
      new verdict; check log fields still name the host and ip
- [x] proxy `internal/ruleset`: the new `Egress` shape
- [x] schema: the `egress` shape and descriptions; `invalid/` cases updated, plus
      `egress-private-star.json`
- [x] fixtures: rewrite `egress/` and `egress-allowlist/` (policy and cases), delete
      `egress-private-allow/`, and rename `allow` → `public` in every other `policy.json`
- [x] CLI `config.ts`: keys, defaults, the rename error, `"*"` checks, template
      comment (the deny-vs-service check is unchanged: it never involved `allow`)
- [x] CLI `policy.ts`, `policy_view.ts`, `config_diff.ts`, `main.ts` help text: new shapes and labels
- [x] CLI tests and `testdata/ruleset{,-min}.json` updated
- [x] docs: `devc-sbx/README.md` egress section, `devc-sbx/proxy/README.md` (opening policy note,
      the host table, egress order, credentials upstream text)
- [x] design docs and pending plans that name `egress.allow`: switch them to the new keys
- [x] add a host check to `devc-sbx-host-tests.md`: a sandbox with `private: ["*.<vpn domain>"]`
      reaches a VPN host on two ports; without the entry, the refusal names `egress.private`
- [~] the user's own sandbox configs: find every config with an `egress` key at implementation
  time and rename `allow` → `public` (moving exact `host:port` VPN/LAN entries to `private`)
  — deferred: the configs are on the Mac (`~/.config/devc-sbx/`, homes' `.devc-sbx/`), not
  reachable from the container

## Validation

- [x] `cd devc-sbx/proxy && go test ./...` passes
- [x] devc-sbx CLI tests pass (`deno task test` from the repo root, or the devc-sbx test task)
- [x] fixture: `private: ["*.example.com"]` allows `x.example.com:8443` at `10.9.9.9`
- [x] fixture: `private: ["nas.example.org"]` allows `nas.example.org:445` at `192.168.1.10`
- [x] fixture: open mode with no `private` entry refuses `x.example.com:8443` at `10.9.9.9` with
      `add "x.example.com:8443" to egress.private to open it`, and no near note
- [x] fixture: allowlist mode with only `private: ["x.example.com"]` refuses it at a public
      address with `add "x.example.com" to egress.public`
- [x] fixture: `private: ["host.docker.internal"]` opens it by name on any port;
      `private: ["localhost:80"]` and `private: ["127.0.0.1"]` still refuse
- [x] fixture: `public: ["x.example.com"]` (allowlist) refuses `x.example.com` at `10.9.9.9`
- [x] config test: `egress.allow` exits 2 with the exact rename message; `"*"` in `private` exits 2
- [x] schema test: `invalid/egress-private-star.json` fails; the `fixtures/*/policy.json` files validate
- [x] `deno task plans check` ok; `deno fmt --check` on touched markdown and TS files

## Relevant Files

- devc-sbx/proxy/internal/policy/egress.go, policy.go, credentials.go, policy_test.go
- devc-sbx/proxy/internal/proxy/egress.go, credentials.go, proxy.go, log.go, egress_test.go,
  credentials_test.go, api_test.go, integration_test.go
- devc-sbx/proxy/internal/ruleset/ruleset.go, ruleset_test.go, testdata/policy.json,
  testdata/policy-min.json
- devc-sbx/schema/policy.schema.json
- devc-sbx/schema/invalid/egress-*.json, credentials-denied-host.json, plus new
  egress-private-star.json
- devc-sbx/schema/fixtures/*/policy.json (every one with `egress`), egress/cases.json,
  egress-allowlist/cases.json; egress-private-allow/ removed
- devc-sbx/cli/config.ts, config_diff.ts, policy.ts, policy_view.ts, main.ts
- devc-sbx/cli/tests/config_test.ts, policy_test.ts, commands_test.ts, jira_test.ts,
  profiles_test.ts, claude_test.ts, home_test.ts, e2e_test.ts, testdata/ruleset.json,
  testdata/ruleset-min.json
- devc-sbx/README.md, devc-sbx/proxy/README.md
- .plans/design/devc-sbx.md, .plans/design/devc-sbx-config.md, .plans/design/devc-sbx-services.md
- .plans/devc-sbx-compose.md, .plans/devc-sbx-cloudflare.md, .plans/devc-sbx-host-tests.md

## Outcome

Built as specified, except as noted under Contract (text view labels). The proxy's verdict now
carries `PublicOK` and `PrivateOK`, checked per dialed address; the `exception()` rule, the
`private` enum and the near note are gone. The CLI refuses `egress.allow` with the rename
message. A sandbox whose `applied.json` predates this lists `egress.public` / `egress.private` as
changed live keys, so the next `up` re-applies its policy. Go tests were run with a Go 1.27.5
toolchain downloaded into the session's scratch directory (the container has no Go). Left: the
user's own configs (deferred above) and the host checks in
[devc-sbx-host-tests](../devc-sbx-host-tests.md).
