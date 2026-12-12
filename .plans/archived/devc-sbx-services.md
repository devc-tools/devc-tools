---
status: done
completed: 2026-12-08
---

# devc-sbx-services — the service model: credential source/target, custom services, catalogs

**Done (2026-12-08; see Implementation notes).** Builds the model in [design/devc-sbx-services.md](../design/devc-sbx-services.md)
(decided with the user 2026-12-08) and closes the first three Gaps of
[design/devc-sbx-config.md](../design/devc-sbx-config.md). First of three: then
[devc-sbx-gh-api](devc-sbx-gh-api.md), then [devc-sbx-jira-groups](devc-sbx-jira-groups.md) (last:
it needs a machine with Jira access).

What changes for the user:

- `credential` becomes `{ "source": { env | file | command }, "target"?: { env, auth } }` in every
  service. The flat `credential.env|file|command` is an unknown key (greenfield, no migration).
- Any service name other than `github`, `claude`, `jira` is a **custom service**: `credential`
  with `target`, `hosts`, `allow` rules.
- Jira's `write` goes; `allow` takes groups, and the only group until devc-sbx-jira-groups is
  `issue.read` (exactly today's `write: false`). A Jira block without `allow` has no access.
- `up`'s `services:` line names each service's access, `(no access)` when `allow` is empty.

What changes inside: the proxy's Anthropic and Jira handlers are replaced by **one credentials
handler** driven by a generic policy list, built-in groups come from a **catalog** embedded in the
proxy, and the policy goes back to **version 1** (nothing has shipped; versions 2 and 3 fold into
it).

## Checklist

- [x] Catalog: `proxy/catalog/` (format below), `jira.json` with `issue.read` and `public`; a Go
      package embedding it, its loader and its checks; the CLI reads the same files
- [x] Policy: version 1 only; `anthropic` and `jira` removed; `credentials` (Contracts); schema,
      Go types and loader, CLI types; fixtures rewritten (`anthropic*`, `jira*` become
      `credentials-*`), new fixtures for custom services, catalog groups, params and `public`
- [x] Proxy: path matcher (segment-aware, Contracts) shared by catalog groups and custom rules;
      the credentials handler (Contracts → "On a credential's hosts") replacing `anthropic.go`
      and `jira.go`; `CredentialFor(host)` returns GitHub, a credentials entry or none; each
      handler strips every other placeholder; log op = the entry's `service`
- [x] Proxy: `--service-credentials-dir` (one file per service) replaces
      `--anthropic-credential-file` and `--jira-credential-file`; SIGHUP re-reads it
- [x] Config: `credential.source` / `credential.target` in every service; custom services
      (`hosts`, `allow` rules); Jira `allow` groups checked against the catalog; refusals (Contracts)
- [x] CLI: compile Claude, Jira and custom services to `credentials` entries; secrets as
      `secrets/services/<service>`; a placeholder per service kept across `up` (as Claude's and
      Jira's are now); custom services' hosts admitted under an egress allowlist and refused in
      `egress.deny`, like the built-ins'
- [x] Sandbox: `target.env` names in the sandbox's env; `/run/devc-sbx/services/<service>` (one
      read-only file per service holding its placeholder; built-ins included)
- [x] `up` on a running sandbox: `source` values, `hosts`, `allow`, Jira `site`/`email` live; a
      service added or removed and a changed `target` under `needs build:` (config_diff.ts)
- [x] Output: the `services:` line and `status` (Contracts)
- [x] Starter config (`init`): `credential.source`, Jira `allow: ["issue.read"]`, a commented
      custom-service example
- [x] Tests: CLI (config, refusals, compile, needs-build, summary), Go (matcher, catalog, handler,
      strip, Basic, header, bearer, `public`, host-first), shared fixtures; the gated Claude and
      Jira e2e updated to the new config
- [x] README: "Services" (built-ins, custom services, `credential.source`/`target`, `allow`,
      path patterns, nothing allowed by default), Jira section (`allow`, `issue.read`), proxy README
      (`--service-credentials-dir`, log ops)
- [x] Design docs: services doc and config contract Gaps (first three closed), devc-sbx.md
      Sub-plans row and threat model item 2

## Existing touchpoints

- `devc-sbx/schema/policy.schema.json`, `schema/fixtures/`, `schema/invalid/` — the policy;
  `version` becomes `const: 1`, the `anthropic`/`jira` blocks and the version `if/then` go,
  `credentials` comes in. `cli/schema.ts` validates with a fixed keyword set: a keyword the new
  schema needs (e.g. `oneOf`, `maxItems`) needs code there.
- `devc-sbx/proxy/internal/policy/policy.go` — types and loader (`Anthropic`, `Jira`,
  `CredentialFor`, `HasHost`, `Prefixes`); `policy_test.go` (fixtures, schema-vs-struct check).
- `devc-sbx/proxy/internal/proxy/anthropic.go`, `jira.go`, `auth.go` — replaced by one
  credentials handler (`credentials.go`); keep the checks they make (Host header, unsafe path,
  mangled placeholder, strip the others). `proxy.go` (dispatch at the `CredentialFor` switch,
  `state` holding the credentials), `github.go` (strips the others' placeholders).
- `devc-sbx/proxy/cmd/devc-sbx-proxy/main.go` — flags, secret loading, SIGHUP.
- `devc-sbx/cli/config.ts` — the config parser and starter config; `credential.ts` (the source
  reader, now under `source`); `claude.ts`, `jira.ts` (compile to entries; the cloud id stays);
  `policy.ts` (`Policy` type, version, compile); `commands.ts` (secrets, proxy flags, sandbox env
  and mounts, the live apply); `config_diff.ts` (live vs build); `output.ts` (summary);
  `sandbox_config.ts` (sandbox env); `paths.ts` (secrets paths); `proxy_image.ts` (hashes
  `proxy/`, so catalog edits rebuild the image with no change there).
- `devc-sbx/README.md`, `devc-sbx/proxy/README.md`.

## Contracts

### Config

As [design/devc-sbx-config.md](../design/devc-sbx-config.md) § Services, which wins on any detail.
Refusals (exit 2, `config.jsonc: <key path>: <why>`):

| Case                                                                                                                                                                                            | Message (`<why>`)                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `credential.env` / `file` / `command` (flat)                                                                                                                                                    | `unknown key` (the generic message; greenfield)                                            |
| `credential` without `source` (Claude, Jira, custom)                                                                                                                                            | `missing source`                                                                           |
| `source` with none or more than one of `env`, `file`, `command`                                                                                                                                 | `exactly one of env, file, command`                                                        |
| `target` on a built-in                                                                                                                                                                          | `devc-sbx sets how the <name> credential is sent; remove target`                           |
| custom service without `target`                                                                                                                                                                 | `a custom service needs target` (with `auth` defaulting, `{}` is enough)                   |
| custom service without `hosts`                                                                                                                                                                  | `not a built-in service (github, claude, jira); a custom service needs hosts`              |
| service name not `^[a-z][a-z0-9-]{0,31}$`                                                                                                                                                       | `service names are lower-case letters, digits and -`                                       |
| `target.env` invalid, duplicated across services, or reserved                                                                                                                                   | `<NAME> is set by devc-sbx` / `… changes how processes run` / `… used by services.<other>` |
| `auth` not `"bearer"`, `{ "header": <token name> }`, `{ "basic": <no colon, no whitespace> }`                                                                                                   | `auth is "bearer", { "header" } or { "basic" }`                                            |
| `auth.header` naming `Authorization`, `Proxy-Authorization`, `Cookie`, `Host` or a hop-by-hop header                                                                                            | `<Header> cannot carry a credential here` (bearer/basic cover Authorization)               |
| a host not an exact lower-case name, with a port or wildcard                                                                                                                                    | `hosts are exact names (port 443)`                                                         |
| a host a built-in intercepts (`github.com`, `api.github.com`, `uploads.github.com`, `api.anthropic.com`, `api.atlassian.com`), configured or not, or another service's                          | `<host> belongs to services.<name>`                                                        |
| a host covered by `egress.deny`                                                                                                                                                                 | as the built-ins' message today                                                            |
| custom `allow` rule: unknown key, empty `methods`/`paths`, a method not upper-case letters or `"*"`, a path not starting `/`, `*`/`**` inside a segment, `**` not last, `.`/`..`/empty segments | `bad rule: <what>`                                                                         |
| Jira `allow` entry not a group in `catalog/jira.json`                                                                                                                                           | `unknown group <g> (groups: issue.read, …)`                                                |
| Jira `write`                                                                                                                                                                                    | `unknown key`                                                                              |

Reserved `target.env` names: `GH_TOKEN`, `GITHUB_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`,
`ANTHROPIC_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`, `HTTP_PROXY`, `HTTPS_PROXY`,
`NO_PROXY` (and lower-case forms), `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`,
`REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE`, `GIT_SSL_CAINFO`, every name devc-sbx's sandbox layer sets
today, and `PATH`, `HOME`, `USER`, `SHELL`, `LD_*`, `DYLD_*`, `NODE_OPTIONS`, `BASH_ENV`, `ENV`,
`PYTHONPATH`, `PYTHONSTARTUP`, `PERL5OPT`, `RUBYOPT`, `GIT_*`. One list in the CLI, tested.

### Catalog — `devc-sbx/proxy/catalog/<catalog>.json`

Embedded in the proxy (`go:embed`, a package `proxy/internal/catalog` or beside it); the CLI
imports the same file (`import … with { type: 'json' }`) to check group names. Not a JSON Schema
file; the Go loader checks it, and a test loads every catalog.

```json
{
  "params": {
    "cloudId": "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
  },
  "public": [{ "methods": ["GET"], "paths": ["/acli/api/v1/version"] }],
  "groups": {
    "issue.read": [
      {
        "methods": ["GET", "HEAD", "OPTIONS"],
        "paths": ["/ex/jira/{cloudId}/**", "/cli/{cloudId}/api/v1/jira/**"]
      },
      {
        "methods": ["POST"],
        "paths": [
          "/ex/jira/{cloudId}/rest/api/3/jql/parse",
          "/cli/{cloudId}/api/v1/jira/issue/search/jql",
          "/cli/{cloudId}/api/v1/jira/issue/search/approximate-count"
        ]
      }
    ]
  }
}
```

- `params`: name → the pattern a value must match (anchored). A path segment `{name}` is replaced
  by the entry's value; a value never contains `/`, `*`, `{` or `}`.
- `groups`: name (`^[a-z]+\.[a-z]+$`) → rules, the custom-rule shape.
- `public`: rules that pass on the entry's hosts whatever its groups, **never with the
  credential**: a request matching only `public` that carries the placeholder is refused.
  Jira's is acli's update check (seen in devc-sbx-jira's capture), which today passes because it
  is off the Jira paths and carries no placeholder.
- Group and catalog names are fixed by the files; the proxy refuses a policy naming one it lacks.

### Path patterns (one matcher: catalog rules and custom rules)

Segments split on `/` after the unsafe-path refusal (`..`, `.`, empty segment other than a
trailing one, `%2F`/`%5C`, a backslash, as Jira's `unsafeJiraPath` does now), on the decoded
path, case-sensitive, query ignored. In a pattern: `*` is one non-empty segment; a final `/**`
matches the path before it, that path with a trailing `/`, and anything below; anything else is
literal; a trailing `/` counts. Methods: upper-case, `"*"` any.

### Policy (version 1)

```json
"credentials": [
  { "service": "claude", "placeholder": "sk-ant-oat01-DEVCSBX_…", "hosts": ["api.anthropic.com"],
    "auth": "bearer", "rules": [{ "methods": ["*"], "paths": ["/**"] }] },
  { "service": "jira", "placeholder": "DEVCSBX_…", "hosts": ["api.atlassian.com"],
    "auth": { "basic": "you@example.com" },
    "catalog": "jira", "params": { "cloudId": "…" }, "groups": ["issue.read"] },
  { "service": "sentry", "placeholder": "DEVCSBX_…", "hosts": ["sentry.io"],
    "auth": "bearer", "rules": [{ "methods": ["GET"], "paths": ["/api/0/**"] }] }
]
```

- `service`: `^[a-z][a-z0-9-]{0,31}$`, unique; names the secret file and the log op.
- `placeholder`: optional prefix + `DEVCSBX_` + 40 base62 (Claude's carries `sk-ant-oat01-` or
  `sk-ant-api03-`); unique across entries and GitHub's.
- `hosts`: exact lower-case, unique across entries, never a GitHub host, none in `egress.deny`.
- `auth`: `"bearer"` | `{ "header": "<Name>" }` | `{ "basic": "<user>" }`. Claude's API key is
  `{ "header": "x-api-key" }`.
- `catalog` + `params` + `groups`, and/or `rules`. A request's allowed set is the expanded groups,
  the `rules` and the catalog's `public` (credential-less). An entry with neither groups nor rules
  is valid: nothing passes (the `(no access)` case).
- Absent `credentials` or `[]`: no service besides GitHub.
- The Jira site (`<name>.atlassian.net`) stays an `egress` allowance the CLI adds when Jira is
  set, not a credentials host.

### On a credential's hosts

| Request                                                         | Result                                                             |
| --------------------------------------------------------------- | ------------------------------------------------------------------ |
| `Host` header names another host                                | 400                                                                |
| unsafe path                                                     | 403                                                                |
| placeholder in a form other than `auth` (or another Basic user) | 403                                                                |
| matches a group or rule, carries the placeholder                | swapped in its `auth` form; sent                                   |
| matches a group, rule or `public`, no placeholder               | sent untouched                                                     |
| matches only `public`, carries the placeholder                  | 403                                                                |
| matches nothing                                                 | 403 `devc-sbx: services.<service>: <METHOD> <path> is not allowed` |
| no secret loaded for the entry                                  | 503 (as today)                                                     |

Every placeholder of every other entry and GitHub's is stripped first. Refusal bodies: JSON
`{"message":"devc-sbx: …"}` (what `gh` and most clients print).

### Secrets and the sandbox

- Host: `<state>/secrets/services/<service>` (0600 in 0700), GitHub's stays
  `secrets/github-token`. Proxy flag `--service-credentials-dir <dir>`; a file per entry, read
  at start and on SIGHUP; a missing file is that entry's 503, not a start failure.
- Sandbox: each `target.env` name = the placeholder (custom only; built-ins keep their own env);
  `/run/devc-sbx/services/<service>` (0444, the placeholder and a newline) for every entry, from a
  read-only mount of a state-dir folder (the files change live; the mount is a build item only
  when created).

### Output

```
services: github (2 repos), claude, jira (issue.read), sentry (2 rules)
services: github (2 repos), jira (no access), sentry (no access)
```

`status` lists, per service: hosts, `auth` form (never a value), `target.env` names, groups or
rules in full.

## Concept boundaries

- **catalog group** vs **custom rule**: same rule shape; groups are named and come from a catalog,
  rules are written by the user. Neither is devc-bridge's **capability**.
- **`credentials` (policy)** vs **`credential` (config)**: the policy list is compiled; the config
  key is per service.
- **`egress.allow`** vs a service's **`allow`**: hosts the sandbox reaches vs requests on a
  service's own hosts. A service's hosts are never governed by `egress` (except `deny`, refused).
- **`public`** is catalog-only; not a user setting.
- `credential.target` vs `workspace.target`: unrelated.
- GitHub is not in `credentials`: its block and handler stay (devc-sbx-gh-api adds its `allow`).

## Tests

- Go: matcher table (`*`, `/**`, trailing slash, case, encoded slash, `..`, `//`); catalog loading
  and param checks; handler per row of "On a credential's hosts" for each `auth` form; Basic with
  the wrong user; strip of every other placeholder; SIGHUP with an entry added and removed.
- CLI: every refusal row; compile of each service (Jira params, Claude's two kinds); needs-build
  for `target` and add/remove; summary line; starter config parses.
- Fixtures: shared policy fixtures with request verdicts, as `schema/fixtures/*` do now.

## Validation

- `deno task check`, `deno task test` in `devc-sbx/cli`; `gofmt -l`, `go vet ./...`,
  `go test ./...` in `devc-sbx/proxy` (no Go toolchain in the dev container: run in
  `golang:1.27-alpine` on the host, as earlier plans did).
- By hand on a host: Claude through the proxy unchanged; Jira reads with `allow: ["issue.read"]`,
  everything refused with no `allow`; a custom service (any bearer-token API) with one GET rule
  passing and another path refused; changing `target.env` lists `needs build:`.

## Implementation notes

Built 2026-12-08 on `main`. Checks: `deno task check`, `deno task test` (208 passed, 5 ignored:
the gated e2e), `deno fmt --check` and `deno lint` in `devc-sbx/cli`; `gofmt -l .` (empty),
`go vet ./...` and `go test ./...` in `devc-sbx/proxy` (Go 1.27 in the dev container, not the
`golang:1.27-alpine` the Validation section names).

Not verified (no Docker or `gh` here):

- The gated e2e tests (bind, volume, Claude, Jira) were updated to the new config and policy and
  type-check, but were not run.
- The by-hand host checks under Validation: Claude through the proxy; Jira reads with
  `allow: ["issue.read"]` and everything refused with none; a custom bearer-token service with one
  GET rule passing and another path refused; a `target.env` change under `needs build:`.

Deviations and choices (the design doc's "As built" section has the user-facing ones):

- **No acli login while Jira has no group.** acli's login checks `GET …/myself`, which no rule
  would allow, so `up` would fail. `up` skips the login then; on a running sandbox it logs in
  when `site` or `email` changed (compared against `applied.json`, since the site is no longer in
  the policy) or when the groups go from none to some.
- **The Jira site is added to `egress.allow` by the CLI** under an allowlist (open egress
  reaches it already); it is not a credentials host. The policy's `credentials` entries' hosts
  are exempt from the allowlist in the proxy.
- **The proxy has no Claude-specific code.** The old prefix check on the Claude value (a key
  never sent as a bearer) moved to the CLI, which picks `auth` from the prefix and refuses
  anything else; the proxy swaps whatever is in the file in the entry's form.
- **Credential upstreams get the egress address check** (they had none): a private address is
  refused unless an exact `host:port` `egress.allow` entry opens it, as for any host. The
  config contract's "refused when it resolves to a private address" now says so.
- **Stricter than the table:** the unsafe-path refusal applies to every request on an entry's
  hosts, placeholder or not; other placeholders are stripped from every header (not only
  `Authorization` / `x-api-key`), on GitHub's hosts and plain HTTP too; the mangled check covers
  every header, a second auth value, the path and the query (raw and decoded); paths in the log
  and in refusal reasons have placeholders replaced by `<placeholder>`. Basic with no `:` is a
  user with no password (so never the placeholder).
- **Refusals are `{"message":"devc-sbx: …"}` for every entry**, Claude's included (the Anthropic
  `permission_error` shape and Jira's `errorMessages` shape are gone).
- **Placeholders:** entries' placeholders are `DEVCSBX_` only (the GitHub top-level one still
  accepts `devcsbx_`), with an optional lower-case prefix ending `-`; Go and the CLI check that
  none contains another. Custom services get a plain `DEVCSBX_…`, generated distinct from every
  other.
- **Hosts:** a dot and a last label starting with a letter (no IP literals), checked the same in
  the schema, Go and the CLI.
- **Build items keep their running entry.** A service added, removed, with a changed `target`
  or Claude's kind changed keeps its old entry, placeholder and secret file (or has none) until
  `build`; `applied.json` keeps the old block. The services placeholder folder is always
  mounted, so it is never a build item itself. On `build` the files of services no longer in the
  policy are removed.
- **`credentials` is always written** (`[]` when no service besides GitHub).
- **`policy updated:` lines** for entries: `services.<name> added (…)`, `removed`,
  `hosts: …`, `auth: …`, `now allows …` and a changed catalog param (`services.jira cloudId: …`).
- **`status`** prints a `services:` block per entry (hosts, auth form, env names from the config
  the sandbox was built with, groups or every rule), replacing the old `claude:` / `jira:` lines;
  the CLI surface doc's example follows.
- **GitHub's `credential: {}`** means the default source (its `source` has a default; the
  contract's "missing source" row names Claude, Jira and custom services only).
- **The CLI checks catalog params by hand** (an unknown or missing param, Jira's `cloudId` not a
  UUID) as well as group names, mirroring the proxy.
- `schema.ts` gained `oneOf` and `dependentRequired` for the new schema.

## Outcome

the service model of
[design/devc-sbx-services.md](../design/devc-sbx-services.md). Every service's `credential` is
`{ source, target? }` (the flat keys are unknown keys); any name besides `github`, `claude`,
`jira` is a custom service with `credential.target` (env names; `"bearer"`, `{ header }` or
`{ basic }`), `hosts` and `allow` method/path rules; Jira's `write` became `allow` groups from
`proxy/catalog/jira.json` (`issue.read` only), none by default. The policy (version 1 only)
replaces its `anthropic` and `jira` blocks with a `credentials` list; one proxy credentials
handler (segment-aware path matcher, catalog groups and `public` rules, swap in the entry's
auth form, every other placeholder stripped, the egress address check on its upstream)
replaces the Anthropic and Jira ones; `--service-credentials-dir` replaces their flags. The CLI
keeps a placeholder per service across `up`, writes `secrets/services/<service>` and a
read-only `/run/devc-sbx/services/<service>` per service, applies sources, hosts and `allow`
live and lists added/removed services and a changed `target` under `needs build:`; `up`'s
`services:` line names each service's access (`(no access)`), `status` lists hosts, auth
form, env names and rules. README, proxy README and design docs updated. Verified: `deno fmt
--check`, `deno lint`, `deno task check`, `deno task test` (208 passed, 5 gated e2e ignored) in
`devc-sbx/cli`; `gofmt -l`, `go vet ./...`, `go test ./...` in `devc-sbx/proxy` (Go 1.27 in
the dev container). Not run (host): the gated e2e (Claude and Jira updated to the new config),
and by hand: Claude through the proxy; Jira reads with `allow: ["issue.read"]` and everything
refused with none; a custom bearer-token service with one GET rule passing and another path
refused; a `target.env` change under `needs build:`. Existing `config.jsonc` files need
`credential` moved under `source` and Jira's `write` replaced by `allow`.
