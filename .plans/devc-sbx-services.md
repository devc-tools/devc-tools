# devc-sbx-services — the service model: credential source/target, custom services, catalogs

**Ready.** Builds the model in [design/devc-sbx-services.md](design/devc-sbx-services.md)
(decided with the user 2026-12-08) and closes the first three Gaps of
[design/devc-sbx-config.md](design/devc-sbx-config.md). First of three: then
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

- [ ] Catalog: `proxy/catalog/` (format below), `jira.json` with `issue.read` and `public`; a Go
      package embedding it, its loader and its checks; the CLI reads the same files
- [ ] Policy: version 1 only; `anthropic` and `jira` removed; `credentials` (Contracts); schema,
      Go types and loader, CLI types; fixtures rewritten (`anthropic*`, `jira*` become
      `credentials-*`), new fixtures for custom services, catalog groups, params and `public`
- [ ] Proxy: path matcher (segment-aware, Contracts) shared by catalog groups and custom rules;
      the credentials handler (Contracts → "On a credential's hosts") replacing `anthropic.go`
      and `jira.go`; `CredentialFor(host)` returns GitHub, a credentials entry or none; each
      handler strips every other placeholder; log op = the entry's `service`
- [ ] Proxy: `--service-credentials-dir` (one file per service) replaces
      `--anthropic-credential-file` and `--jira-credential-file`; SIGHUP re-reads it
- [ ] Config: `credential.source` / `credential.target` in every service; custom services
      (`hosts`, `allow` rules); Jira `allow` groups checked against the catalog; refusals (Contracts)
- [ ] CLI: compile Claude, Jira and custom services to `credentials` entries; secrets as
      `secrets/services/<service>`; a placeholder per service kept across `up` (as Claude's and
      Jira's are now); custom services' hosts admitted under an egress allowlist and refused in
      `egress.deny`, like the built-ins'
- [ ] Sandbox: `target.env` names in the sandbox's env; `/run/devc-sbx/services/<service>` (one
      read-only file per service holding its placeholder; built-ins included)
- [ ] `up` on a running sandbox: `source` values, `hosts`, `allow`, Jira `site`/`email` live; a
      service added or removed and a changed `target` under `needs build:` (config_diff.ts)
- [ ] Output: the `services:` line and `status` (Contracts)
- [ ] Starter config (`init`): `credential.source`, Jira `allow: ["issue.read"]`, a commented
      custom-service example
- [ ] Tests: CLI (config, refusals, compile, needs-build, summary), Go (matcher, catalog, handler,
      strip, Basic, header, bearer, `public`, host-first), shared fixtures; the gated Claude and
      Jira e2e updated to the new config
- [ ] README: "Services" (built-ins, custom services, `credential.source`/`target`, `allow`,
      path patterns, nothing allowed by default), Jira section (`allow`, `issue.read`), proxy README
      (`--service-credentials-dir`, log ops)
- [ ] Design docs: services doc and config contract Gaps (first three closed), devc-sbx.md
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

As [design/devc-sbx-config.md](design/devc-sbx-config.md) § Services, which wins on any detail.
Refusals (exit 2, `config.jsonc: <key path>: <why>`):

| Case                                                                  | Message (`<why>`)                                                        |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `credential.env` / `file` / `command` (flat)                          | `unknown key` (the generic message; greenfield)                          |
| `credential` without `source` (Claude, Jira, custom)                  | `missing source`                                                         |
| `source` with none or more than one of `env`, `file`, `command`       | `exactly one of env, file, command`                                      |
| `target` on a built-in                                                | `devc-sbx sets how the <name> credential is sent; remove target`         |
| custom service without `target`                                       | `a custom service needs target` (with `auth` defaulting, `{}` is enough) |
| custom service without `hosts`                                        | `not a built-in service (github, claude, jira); a custom service needs hosts` |
| service name not `^[a-z][a-z0-9-]{0,31}$`                             | `service names are lower-case letters, digits and -`                     |
| `target.env` invalid, duplicated across services, or reserved         | `<NAME> is set by devc-sbx` / `… changes how processes run` / `… used by services.<other>` |
| `auth` not `"bearer"`, `{ "header": <token name> }`, `{ "basic": <no colon, no whitespace> }` | `auth is "bearer", { "header" } or { "basic" }`   |
| `auth.header` naming `Authorization`, `Proxy-Authorization`, `Cookie`, `Host` or a hop-by-hop header | `<Header> cannot carry a credential here` (bearer/basic cover Authorization) |
| a host not an exact lower-case name, with a port or wildcard          | `hosts are exact names (port 443)`                                       |
| a host a built-in intercepts (`github.com`, `api.github.com`, `uploads.github.com`, `api.anthropic.com`, `api.atlassian.com`), configured or not, or another service's | `<host> belongs to services.<name>` |
| a host covered by `egress.deny`                                       | as the built-ins' message today                                          |
| custom `allow` rule: unknown key, empty `methods`/`paths`, a method not upper-case letters or `"*"`, a path not starting `/`, `*`/`**` inside a segment, `**` not last, `.`/`..`/empty segments | `bad rule: <what>` |
| Jira `allow` entry not a group in `catalog/jira.json`                 | `unknown group <g> (groups: issue.read, …)`                              |
| Jira `write`                                                          | `unknown key`                                                            |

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
  "params": { "cloudId": "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" },
  "public": [{ "methods": ["GET"], "paths": ["/acli/api/v1/version"] }],
  "groups": {
    "issue.read": [
      { "methods": ["GET", "HEAD", "OPTIONS"],
        "paths": ["/ex/jira/{cloudId}/**", "/cli/{cloudId}/api/v1/jira/**"] },
      { "methods": ["POST"],
        "paths": ["/ex/jira/{cloudId}/rest/api/3/jql/parse",
                  "/cli/{cloudId}/api/v1/jira/issue/search/jql",
                  "/cli/{cloudId}/api/v1/jira/issue/search/approximate-count"] }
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

| Request                                                    | Result                                     |
| ---------------------------------------------------------- | ------------------------------------------ |
| `Host` header names another host                           | 400                                        |
| unsafe path                                                | 403                                        |
| placeholder in a form other than `auth` (or another Basic user) | 403                                   |
| matches a group or rule, carries the placeholder           | swapped in its `auth` form; sent           |
| matches a group, rule or `public`, no placeholder          | sent untouched                             |
| matches only `public`, carries the placeholder             | 403                                        |
| matches nothing                                            | 403 `devc-sbx: services.<service>: <METHOD> <path> is not allowed` |
| no secret loaded for the entry                             | 503 (as today)                             |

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
