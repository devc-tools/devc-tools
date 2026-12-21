---
status: done
completed: 2026-12-21
depends_on: [devc-sbx-gcloud-capture]
---

# devc-sbx-gcloud — a Google Cloud built-in: read-only logs of the listed projects

A built-in `services.gcloud`. The user logs in once on their computer
(`gcloud auth application-default login`). The proxy holds that login and mints short-lived
access tokens from it. The sandbox gets the Google Cloud CLI with a stand-in token, and on
`logging.googleapis.com` the proxy lets through only what the groups in `allow` name, for the
projects in `projects`. The first and only group is `logging.read`.

The capture ([devc-sbx-gcloud-capture](devc-sbx-gcloud-capture.md), gcloud 596.0.1,
2026-12-21) answered every open question; the answers are written in place below. The user
confirmed the narrowed `logging.read` rule list on 2026-12-21.

## Why (decided with the user, 2026-12-18)

- **Logging in must be easy.** One command on the user's computer, no Google Cloud setup (no
  service account, no key), no tokens to copy. A user login (`authorized_user`) is the only
  credential kind in this plan.
- **Access tokens last an hour**, so the proxy refreshes them itself from the login's refresh
  token. Reading the credential only on `up`, as other services do, cannot keep up.
- **The proxy is the boundary.** The login can do whatever the user can do in every project, so
  only the groups and the body check limit the agent, as with GitHub and Jira.
- **Read-only logs first.** One host and two requests. `logging.read`'s one body check pins
  `entries:list` to the listed projects; a path rule gives the log names.
- **`logging.read` is for reading logs, nothing more** (decided with the user, 2026-12-21). It
  allows the entries and the log names. The logging setup (sinks, buckets, views, exclusions,
  metrics, settings, log scopes) and the user's saved and recent queries are not part of
  inspecting logs, so they are refused. A setup group can come later (see Later).

## Checklist

- [x] Open questions answered from the capture (each answer written in place below)
- [x] User confirms the `logging.read` rule list and the config shape
- [x] Catalog: `catalog/gcloud.json` (param `project`, group `logging.read`, no public rules)
- [x] Catalog and policy: a param's value may be a list; a rule with that param expands into one
      rule per value
- [x] Proxy: the `gcloud-logging-entries-list` check
- [x] Proxy: an entry with `"mint": "google-authorized-user"`: token minting, caching, refresh,
      errors (contract below)
- [x] Proxy: `devc-sbx-proxy rules` lists the gcloud ruleset, with the check's condition line
- [x] Policy schema: list-valued params, `mint`; fixture `credentials-gcloud`; invalid fixtures
- [x] CLI: `services.gcloud` parsing, validation and home layering; credential read and
      checked on the host; policy entry; sandbox env and install step; summary line; `status`;
      `policy gcloud`; live vs build
- [x] CLI: the config template's commented `services.gcloud` example
- [x] Tests (see Validation)
- [x] README: a Google Cloud section and a Google Cloud groups section
- [x] Proxy README: minting, list params, the check
- [x] Design docs: `design/devc-sbx-services.md` (built-in, policy, catalog, minting),
      `design/devc-sbx-config.md` (the config contract)
- [x] Host test cases in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Google Cloud
- [x] `deno fmt` on touched markdown and TS; `go vet` and `gofmt` on touched Go

## Contracts

### Config (`config.jsonc`, global or a home's)

```jsonc
"gcloud": {
  // optional; this is the default:
  "credential": { "source": { "file": "~/.config/gcloud/application_default_credentials.json" } },
  "projects": ["acme-web", "acme-web-prod"],
  "allow": ["logging.read"]
}
```

- **`credential`**: optional. Only `source` (a `target` is refused, as for every built-in). The
  three source forms of the GitHub credential (`command`, `env`, `file`, same checks: a `file`
  must be `chmod 600`). Unlike every other credential, **the value is a JSON object**, not one
  word: `up` parses it and requires `"type": "authorized_user"` and non-empty string
  `client_id`, `client_secret` and `refresh_token`. Other keys (`quota_project_id`,
  `account`, `universe_domain`) are ignored and not passed on. Any other `type`
  (`service_account`, `external_account`, `impersonated_service_account`) or a missing key:
  exit 3, `services.gcloud.credential.source: not a user login; run "gcloud auth
  application-default login" on this computer` (the value never shown, as today). The
  one-word rule in `cli/credential.ts` is skipped for this service only.
- **The login is checked on the host.** `up` POSTs once to the token endpoint (contract under
  Minting, 10 s timeout). `invalid_grant` (expired or revoked; also an organization's forced
  re-authentication): exit 1, `services.gcloud: your Google login has expired; run "gcloud
  auth application-default login", then devc-sbx up`. A network failure or other error:
  exit 1 naming the HTTP status or error, never a token. The token minted here is discarded.
- **`projects`**: required, non-empty, each a project ID matching
  `^[a-z][a-z0-9-]{4,28}[a-z0-9]$`, no duplicates. A project number, or a domain-scoped ID
  (`example.com:proj`), is exit 2 naming the entry.
- **`allow`**: group names from the `gcloud` catalog. An unknown group is exit 2. Absent or `[]`:
  nothing passes, summary `gcloud (no access)`.
- **Layering**: a home's `services.gcloud` keys replace the global ones key by key; `projects`
  and `allow` are lists and replace whole.
- **Refused**: `egress.deny` covering `logging.googleapis.com`; a custom service claiming
  `logging.googleapis.com` (`BUILTIN_HOSTS` gains it, owner `gcloud`).

### Sandbox

- **Install**: when `services.gcloud` is set, the sandbox Dockerfile gains a `GCLOUD_STEP`, as
  `ACLI_STEP` does for Jira: refuse an image without `apt-get` (`devc-sbx: services.gcloud
  installs the Google Cloud CLI with apt-get; the image has none (use a Debian or Ubuntu
  image)`), add Google's apt repository (`deb [signed-by=/etc/apt/keyrings/cloud.google.gpg]
  https://packages.cloud.google.com/apt cloud-sdk main`, key from
  `https://packages.cloud.google.com/apt/doc/apt-key.gpg`, dearmored), install
  `google-cloud-cli`, clear the apt lists.
- **Env** (all join `SET_BY_DEVC_SBX`):
  - `CLOUDSDK_AUTH_ACCESS_TOKEN_FILE=/run/devc-sbx/services/gcloud` (the stand-in file every
    service has)
  - `CLOUDSDK_CORE_PROJECT` = `projects[0]`
  - `CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE=/etc/ssl/certs/ca-certificates.crt` (gcloud ignores the
    system store otherwise; the capture showed this is enough)
  - `CLOUDSDK_CORE_DISABLE_USAGE_REPORTING=true`
- **No login step** in the sandbox. `gcloud auth login`, `gcloud auth
  application-default login` and `gcloud auth activate-service-account` are not supported: they
  would put a real credential in the sandbox. The README says so. Google's login and token
  hosts are not intercepted: with only the stand-in, the sandbox has nothing to log in or
  revoke with. `gcloud auth list` says `No credentialed accounts.` and `gcloud auth
  print-access-token` prints the stand-in; both are fine.
- **The stand-in**: a plain `DEVCSBX_` placeholder. gcloud reads it from the file without checking
  its format or calling tokeninfo.
- **`cloudresourcemanager.googleapis.com` is not intercepted.** Only `gcloud config list` calls it
  (`GET /v1/projects/<id>` and `GET /v3/effectiveTags`, for its `[environment: …]` line); no
  logging command does. With the stand-in it gets a 401 (open egress) or the proxy's 403
  (allowlist), and `config list` still works: the capture saw it already shrug off a 403 on
  `effectiveTags`.

### Policy (`devc-sbx/schema/policy.schema.json`)

A `credentials` entry, still policy version 1:

```json
{
  "service": "gcloud",
  "placeholder": "DEVCSBX_…",
  "hosts": ["logging.googleapis.com"],
  "auth": "bearer",
  "mint": "google-authorized-user",
  "catalog": "gcloud",
  "params": { "project": ["acme-web", "acme-web-prod"] },
  "groups": ["logging.read"]
}
```

- **`mint`**: optional; the only value is `"google-authorized-user"`. Allowed only with
  `"service": "gcloud"` and `"auth": "bearer"`; anything else fails to load.
- **List params**: a `params` value is a string (as today) or a non-empty array of strings, each
  checked against the catalog's pattern. A rule with `{project}` expands into one rule per value.
  Jira's string param is unchanged.
- The real value is the file `gcloud` in the services credentials dir: the login JSON object
  (only `type`, `client_id`, `client_secret`, `refresh_token`, written by the CLI), re-read like
  the others.

### Minting (proxy, entries with `mint`)

- **When**: on a request the entry's groups allow and that carries the stand-in, the proxy needs
  an access token. It keeps one per entry until 5 minutes before it expires, then gets a new one
  on the next request. One refresh runs at a time; concurrent requests wait for it.
- **How**: `POST https://oauth2.googleapis.com/token`, `Content-Type:
  application/x-www-form-urlencoded`, fields `grant_type=refresh_token`, `client_id`,
  `client_secret`, `refresh_token`; 10 s timeout. Dialled by the proxy itself, never through the
  sandbox's egress rules. A 200 answer must be JSON with a non-empty string `access_token` and a
  positive number `expires_in` (seconds); the token kept expires at
  receive time + `expires_in`.
- **Swap**: the stand-in in `Authorization: Bearer` becomes `Authorization: Bearer
  <access_token>`. Everything else on the entry's hosts is as for any credentials entry (stand-in
  anywhere else refused, other placeholders stripped).
- **Errors** (the request is not forwarded; the reason goes in the log and the answer):
  - a 400 or 401 whose JSON `error` is `invalid_grant`: 503, `services.gcloud: the Google login
    has expired or was revoked; run "gcloud auth application-default login" on your computer,
    then devc-sbx up`
  - anything else (timeout, other status, bad JSON): 502, `services.gcloud: could not get an
    access token: <status or error>`; the next request tries again
  - the credential file missing, empty or not the expected JSON: 503, as a missing file is today
- **The file changes** (re-read on change or `SIGHUP`): the kept token is dropped.
- **Never logged**: the refresh token, the client secret, any access token.

### Catalog `catalog/gcloud.json` (from the capture)

```json
{
  "params": { "project": "^[a-z][a-z0-9-]{4,28}[a-z0-9]$" },
  "public": [],
  "groups": {
    "logging.read": [
      { "methods": ["GET"], "paths": ["/v2/projects/{project}/logs"] },
      {
        "methods": ["POST"],
        "paths": ["/v2/entries:list"],
        "check": "gcloud-logging-entries-list"
      }
    ]
  }
}
```

- **`POST /v2/entries:list`** is the only request `gcloud logging read` makes: with or without
  `--bucket/--location/--view`, `--freshness`, `--order`, and on every page. This rule is what
  reading logs needs.
- **`GET /v2/projects/<id>/logs`** (`gcloud logging logs list`, paged by `pageToken` in the query)
  lists the log names that exist, so an agent can write a `logName=` filter. Names only.

Everything else on `logging.googleapis.com` is refused. That includes every other `GET` under
`/v2/projects/<id>/`, which Google's discovery document lists as all configuration and never
entries: sinks, exclusions, metrics, settings, CMEK settings, locations, buckets, views, a view's
log names, links, log scopes, operations, and the user's saved and recent queries. Also refused:
`/v2/monitoredResourceDescriptors`, writes, deletes, `/batch`, other API versions, and
`logging tail` (gRPC; see Later). In gcloud terms, `logging read` and `logging logs list` work, and
the other `logging` commands (`sinks`, `buckets`, `views`, `metrics`, `settings`,
`resource-descriptors`) are refused.

**Rate limits**: Google answers `entries:list` with 429 after a few reads a minute (the capture saw
five), and gcloud retries on its own. The proxy passes a 429 through unchanged. The README says
so, so a slow `logging read` isn't taken for the proxy.

### The `gcloud-logging-entries-list` check

Run on a request that matched the rule (`POST /v2/entries:list`). Refusals are the proxy's usual
403 service refusal prefixed `services.gcloud: POST /v2/entries:list:`. In order:

1. The query holds only `alt`, `prettyPrint`, `fields` and `$.xgafv` (exact names; gcloud sends
   only `alt`; the others only shape the answer). Else
   `the query parameter "<name>" is refused`. A query `url.ParseQuery` rejects: `the query
   does not parse`.
2. No `X-HTTP-Method-Override` header. Else `a method override is refused`.
3. `X-Goog-User-Project` absent, or exactly a listed project. Else `x-goog-user-project must be
   a listed project`. (gcloud never sends it; curl or a library might.)
4. No `Content-Encoding`, or `identity`. Else `an encoded body is refused`.
5. The body is at most 1 MiB (read up to 1 MiB + 1). Else 413 with `the body is over 1 MiB`.
6. The body is one JSON object and nothing after it (whitespace aside). Else `the body is not a
   JSON object`. Read with `json.Decoder.Token` (the `jsonObject` helper in
   `internal/policy/checks.go`), not `Unmarshal` into a map.
7. Keys only from: `resourceNames`, `filter`, `orderBy`, `pageSize`, `pageToken` (exact case:
   what gcloud sends). A key twice: `"<key>" appears twice`. Any other key: `"<key>" is
   refused`. **Gotcha:** Google's JSON parser also accepts each field's snake_case name
   (`resource_names`), so a snake_case key would be a second way to name the same field. It
   must be refused, never ignored. `projectIds`/`project_ids` (deprecated, also selects
   projects) is refused the same way.
8. `resourceNames` is present and a non-empty array of strings. Else `resourceNames must list
   the projects to read`.
9. Each entry is `projects/<id>` or
   `projects/<id>/locations/<loc>/buckets/<bucket>/views/<view>` (each of `<loc>`, `<bucket>`,
   `<view>` matching `^[A-Za-z0-9_-]+$`), with `<id>` exactly one of the entry's `project`
   values. Else `"<entry>" is not a listed project` (an organization, folder, billing account or
   project number included).

The ruleset condition line: `only the listed projects; no organizations, folders or billing
accounts`. `filter`, `orderBy` and `pageToken` values are not checked: `resourceNames` bounds
what the query can read.

### Summary line, `status`, `policy`

- Summary: `gcloud (2 projects, logging.read)`, or `gcloud (no access)`.
- `status` lists the host, `Authorization: Bearer (minted from your Google login)`, the env names,
  the projects and the groups.
- `devc-sbx policy gcloud` lists `logging.read` with its rules, the check's line after the
  `entries:list` path, marking the groups the config allows, as `policy jira` does.

### Live and build

- **Live on `up`**: `source` (the login re-read and re-checked: `credential updated: gcloud`),
  `allow`, `projects` beyond the first.
- **Needs build**: adding or removing `services.gcloud` (the install step and env), a changed
  `projects[0]` (`CLOUDSDK_CORE_PROJECT`).

## Open questions (answered by the capture, 2026-12-21)

1. **The stand-in**: a plain `DEVCSBX_…` token works. gcloud doesn't check its format and calls
   no tokeninfo.
2. **Other hosts**: no logging command reaches another host. Only `gcloud config list` calls
   `cloudresourcemanager.googleapis.com` (project lookup, environment tag); left unintercepted
   (Sandbox above).
3. **The rule list**: under Catalog above. All `v2`, the project always by ID. gcloud also
   reads the logging setup (`sinks`, `buckets`, `views`, `metrics`, `settings`,
   `monitoredResourceDescriptors`), which `logging.read` leaves out by decision.
4. **The body**: `resourceNames`, `filter`, `orderBy`, `pageSize`, plus `pageToken` on later pages;
   camelCase only. The check allows exactly these.
5. **`x-goog-user-project`**: never sent.
6. **The ADC file's mode**: gcloud wrote it `600`, so the default source works without a `chmod`.
7. **The CA**: `CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE` with the system bundle is enough. No TLS
   refusals; every request was HTTP/1.1 (gcloud offers only `http/1.1`).

Also seen: the token endpoint answers `expires_in: 3599` with scope `cloud-platform` (plus
`openid`, `userinfo.email`, `sqlservice.login`) and an `id_token`, which the proxy ignores.
`logging tail` exists only as `gcloud beta logging tail`, so the capture never reached it (it
stays under Later).

## Validation

- [x] `cd devc-sbx/proxy && go test ./...` passes, including:
  - catalog: `gcloud.json` loads; a list param expands into one rule per value; a list value
    failing the pattern is refused; with `logging.read`, `GET /v2/projects/<listed>/logs` passes
    and `GET /v2/projects/<listed>/sinks`, `…/locations/global/recentQueries`,
    `…/logs/x`, `GET /v2/projects/<other>/logs` and `GET /v2/monitoredResourceDescriptors` are
    refused
  - the check: `{"resourceNames":["projects/acme-web"],"filter":"severity>=ERROR","pageSize":5}`
    allowed and forwarded byte for byte; a listed view path allowed; the capture's paged body
    (with `pageToken`, `orderBy`) allowed; `resource_names` refused, alone and beside
    `resourceNames`; `resourceNames` twice refused; `projects/other`,
    `organizations/1`, `folders/1`, `billingAccounts/x` and `projects/123456789` refused;
    `projectIds` refused; an unknown key refused; `[]` and a missing `resourceNames` refused;
    `?userProject=x` refused; `?alt=json` allowed; `X-HTTP-Method-Override` refused;
    `X-Goog-User-Project: other` refused; `Content-Encoding: gzip` refused; over 1 MiB is 413
  - minting (against an `httptest` token endpoint): the first allowed request mints and swaps;
    a second within the lifetime does not mint again; after expiry minus 5 min it mints again;
    ten concurrent requests mint once; `invalid_grant` is 503 with the re-login message; a 500
    is 502 and the next request retries; a changed credential file drops the token; the refresh
    token, client secret and access token appear in no log line
  - policy: `mint` with another service or auth fails to load; unknown `mint` fails
  - a request with no group, or to a path outside the rules, is refused with or without the
    stand-in, and never mints
- [x] `cd devc-sbx && deno task test` passes, including:
  - config: the default source; a missing or bad `projects` entry; a project number; an unknown
    group; `target` given; `logging.googleapis.com` claimed by a custom service; home layering
  - credential: an `authorized_user` JSON accepted; a `service_account` JSON and a missing
    `refresh_token` refused with the message, the value never shown
  - the host check: `invalid_grant` is exit 1 with the re-login message (fake fetch)
  - the policy entry written; env names; the Dockerfile with `GCLOUD_STEP`; the summary line;
    `needs build:` for `projects[0]`; `policy gcloud` rendering with the condition line
- [x] The schema accepts `credentials-gcloud`, and the invalid fixtures (`mint` on a custom
      service, an empty list param) are refused by the schema and the proxy
- [x] `deno fmt --check` on touched markdown and TS; `gofmt -l` empty on touched Go
- [-] Host check (in devc-sbx-host-tests.md; the user runs it; not run here, see As built): after `gcloud auth
      application-default login` on the Mac, with `projects: ["<p>"]` and `allow:
      ["logging.read"]`, `gcloud logging read 'severity>=DEFAULT' --limit 5` in the sandbox prints
  entries; `--project <another project>` is refused (403, proxy log reason);
  `--organization <id>` is refused; `gcloud logging sinks delete x` is refused;
  `gcloud logging logs list` works and `gcloud logging sinks list` is refused;
  `gcloud config list` exits 0 (Resource Manager not intercepted); an hour later
  the same read still works (a refresh happened); `cat /run/devc-sbx/services/gcloud` shows
  only the stand-in; without `logging.read`, the read is refused

## As built (2026-12-21)

- **Not run:** the host check above (a real Google login on the Mac, a live sandbox, an hour's
  wait for a refresh). Its cases are in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) §
  Google Cloud.
- `deno task test` runs in `devc-sbx/cli` (there is no task at `devc-sbx/`); 353 pass. Go: `go
  test -race ./...` passes in `devc-sbx/proxy`.
- The proxy's checks now take the entry (`checkFunc(c, r)`), so the gcloud check reads the listed
  projects from `params.project`. `Options.MintTokenURL` and `MintClient` exist for tests only.
- The ruleset sorts the built-in catalog services by name (`gcloud` before `jira`), and the CLI's
  policy orders entries Claude, gcloud, Jira, then custom, to match.
- A changed first project makes gcloud a build item as a whole (as a changed custom `target`
  does): `up` keeps the running entry until `devc-sbx build`, and says
  `services.gcloud.projects[0] is <new> in config.jsonc; the sandbox has <old>`.
- The shared credential reader gained a whole-value mode (`readCredential(…, { whole: true })`)
  for the login's JSON; every other credential still must be one word.
- `policyChanges` compared params with `!==`, which a list never passes; it compares by value now
  and prints a list joined with `,` (`services.gcloud project: acme-web, acme-other`).
- The schema fixture runner (Go) gained a `"check"` verdict for a request that a checked rule
  decides only with its body.

## Relevant Files

- `devc-sbx/proxy/catalog/gcloud.json` — new
- `devc-sbx/proxy/catalog/catalog.go`, `catalog_test.go` — load `gcloud`; list param values in
  `CheckParams`, `CheckParamValues`, `Expand`, `PublicRules`; register the new check name
- `devc-sbx/proxy/internal/policy/credentials.go` — params as string or list; `mint` and its
  load rules
- `devc-sbx/proxy/internal/policy/checks.go`, `checks_test.go` — `gcloud-logging-entries-list`
- `devc-sbx/proxy/internal/policy/policy_test.go` — load cases
- `devc-sbx/proxy/internal/proxy/credentials.go`, `credentials_test.go` — minting, the swap with
  a minted token, the check's 413
- `devc-sbx/proxy/internal/proxy/` — a new file for the minter and its tests
- `devc-sbx/proxy/internal/ruleset/ruleset.go`, `ruleset_test.go`, `testdata/` — the gcloud
  ruleset
- `devc-sbx/proxy/README.md` — minting, list params, the check
- `devc-sbx/schema/policy.schema.json` — `mint`, list params
- `devc-sbx/schema/fixtures/credentials-gcloud/` — new
- `devc-sbx/schema/invalid/` — new fixtures for `mint` misuse and an empty list param
- `devc-sbx/cli/gcloud.ts` — new: the credential parse, the host check, the policy entry, as
  `jira.ts` is for Jira
- `devc-sbx/cli/services.ts` — `BUILTIN_SERVICES`, `BUILTIN_HOSTS`, `SET_BY_DEVC_SBX`, `CATALOGS`,
  `CatalogService`
- `devc-sbx/cli/credential.ts` — skip the one-word rule for `services.gcloud`
- `devc-sbx/cli/config.ts` — parsing, defaults, layering, the commented template example
- `devc-sbx/cli/config_diff.ts` — live vs build
- `devc-sbx/cli/sandbox_config.ts` — `GCLOUD_STEP`, env
- `devc-sbx/cli/commands.ts` — reading the secret, the host check, the entry, `status`
- `devc-sbx/cli/policy.ts` — the entry in the policy
- `devc-sbx/cli/output.ts` — the summary line
- `devc-sbx/cli/policy_view.ts` — `policy gcloud`, its hint and note
- `devc-sbx/cli/tests/gcloud_test.ts` — new
- `devc-sbx/cli/tests/config_test.ts`, `commands_test.ts`, `credential_test.ts`,
  `policy_test.ts`, `sandbox_config_test.ts` — cases above
- `devc-sbx/cli/tests/testdata/ruleset.json`, `ruleset-min.json` — if the fixtures list catalogs
- `devc-sbx/README.md` — § Services (built-ins list), new § Google Cloud and § Google Cloud groups
- `.plans/design/devc-sbx-services.md` — the built-in, minting, the catalog
- `.plans/design/devc-sbx-config.md` — `services.gcloud`
- `.plans/devc-sbx-host-tests.md` — § Google Cloud

## Existing touchpoints

- `devc-sbx/cli/jira.ts` and its callers in `commands.ts`: the model for a built-in with a
  catalog, a host check at `up` (`resolveCloudId`) and an install step (`ACLI_STEP`).
- `devc-sbx/proxy/internal/policy/checks.go`: the check registry, `CheckRequest`, the
  `jsonObject` reader and the duplicate-key handling from `jira-issue-edit`.
- `devc-sbx/proxy/internal/proxy/credentials.go`: where the stand-in is swapped and the body is
  read for checks.

## Concept boundaries

- **`projects`** are Google Cloud project IDs the agent may read. They're unrelated to the
  sandbox's workspace, to `egress` hosts, and to a custom service's `hosts`.
- **Minted vs read credentials**: every other service's real value goes on the wire as is. The
  gcloud entry's real value (the login) never leaves the proxy except to Google's token
  endpoint; what goes on the wire is the minted access token.
- **ADC vs gcloud's own login**: devc-sbx reads only the Application Default Credentials file,
  never gcloud's credential store from `gcloud auth login`.

## Later (not in this plan)

- More groups and hosts (Cloud Run, Storage, …) on the same mechanism, and per-project groups.
- `logging.config`: read the logging setup (sinks, buckets, views, exclusions, metrics, settings,
  resource types), the reads the capture saw beyond `logging.read`. Saved and recent queries
  stay out unless asked for.
- `logging.tail` (gRPC needs HTTP/2 on intercepted hosts; today they offer `http/1.1` only).
- A service account the proxy impersonates, with only Logs Viewer, as a second wall.
- A metadata-server stand-in, so Google's client libraries (ADC) work in the sandbox.

## .gitignore

Nothing new (the capture's output is covered by devc-sbx-gcloud-capture).
