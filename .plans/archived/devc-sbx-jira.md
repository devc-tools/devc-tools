---
status: done
completed: 2026-12-07
---

# devc-sbx-jira — Jira through the proxy, with Atlassian's CLI

**Done (2026-12-07; see "Implementation notes").** The shape is decided with the user (2026-12-07), step 0 has run (acli 1.3.42-stable,
2026-12-07; findings below and in Contracts), and the user chose acli over the Teamwork Graph CLI
for now (deprecation notice below).

The sandbox gets Atlassian's official CLI, `acli` (developer.atlassian.com/cloud/acli), logged in
to the user's Jira Cloud site with a **placeholder** API token. The real token is read on the host
and held only by the proxy, which MITMs `api.atlassian.com` and swaps the placeholder there, on the
site's Jira paths only. With `"write": false` (the default) only reads pass. Same pattern as
[devc-sbx-claude-credential](../devc-sbx-claude-credential.md); design:
[design/devc-sbx.md](../design/devc-sbx.md) ("Later": each credential has its own placeholder, decided
host-first); config: [design/devc-sbx-config.md](../design/devc-sbx-config.md) § `services.jira`.

## What is known

From Atlassian's acli docs and issue tracker (2026-12-07):

- **No environment variable** carries the token. The non-interactive login is
  `acli jira auth login --site <site> --email <email> --token`, the token on stdin.
- **API token only.** `--web` (OAuth) refreshes and rotates its tokens, which the proxy would have
  to follow; not supported. Scoped API tokens and service-account tokens are reported to fail
  with acli (CLOUD-12991): a classic user API token
  (id.atlassian.com/manage-profile/security/api-tokens; "Create API token", no scopes asked).
- An Atlassian API token goes as HTTP Basic auth, `base64(email:token)`. So the swap is not a
  header replacement as for GitHub and Claude: the proxy decodes, checks, and re-encodes.

### Step 0 findings (capture pass, acli 1.3.42-stable, 2026-12-07)

Run with a classic token on a real site, every Atlassian host MITM'd, Ubuntu 24.04 in Docker on
the user's Mac.

1. **Hosts.** The token goes to **`api.atlassian.com` only**, under two path prefixes:
   `/ex/jira/<cloudId>/rest/api/3/…` (Jira's REST API through Atlassian's gateway) and
   `/cli/<cloudId>/api/v1/jira/…` (an acli-specific backend; not a documented API). The site
   host (`<name>.atlassian.net`) gets one unauthenticated request, at login:
   `GET /_edge/tenant_info` (returns the cloud id). Without the token: `GET
   api.atlassian.com/acli/api/v1/version` (update check), `POST as.atlassian.com/api/v1/batch`
   (analytics; Basic auth with acli's own key, never the user's token) on every command, and
   Sentry (`o55978.ingest.us.sentry.io`) on errors. With only Atlassian hosts let through (Sentry
   refused), reads still work. Not tested: acli with `as.atlassian.com` refused.
2. **Header.** `Authorization: Basic base64(<email>:<token>)` on every authenticated request; the
   token appears nowhere else (no query, body, cookie or other header). No session cookie
   replaces it (Jira sets `atlassian.xsrf.token` and `Atl-Ctx-Cloud-Service-Provider`; acli sends
   no cookies). HTTP/2.
3. **Login.** Checked online: `/_edge/tenant_info`, then `GET /ex/jira/<cloudId>/rest/api/3/myself`
   with the token; with every connection refused it fails (`✗ Error: authentication failed`),
   with the token unswapped Jira answers 401 (`✗ Error: Unauthorized`). So the proxy must swap at
   login. Stored in `~/.config/acli/jira_config.yaml` (mode 0600; no keyring in the container);
   logout empties it. Not tested: a container restart (the file is in the sandbox's home).
4. **Placeholder shape.** No local format check: a bare placeholder and an `ATATT3xFfGF0`-prefixed
   one both log in and read. So the Jira placeholder is the plain `generatePlaceholder()` value
   (`DEVCSBX_` + 40 base62), with no prefix. The capture did not see a scoped token, so `up`
   cannot tell classic from scoped by prefix: no prefix check (a scoped token fails at login,
   with acli's message).
5. **Reads that POST.** `POST /ex/jira/<cloudId>/rest/api/3/jql/parse` (every `workitem search`),
   `POST /cli/<cloudId>/api/v1/jira/issue/search/jql` (`workitem search`, also `--csv`),
   `POST /cli/<cloudId>/api/v1/jira/issue/search/approximate-count` (`workitem search --count`).
   Every other read captured is a GET: `project list|view`, `workitem view`,
   `workitem comment list`, `board search|list-sprints`, `filter list|search`,
   `dashboard search`, `auth status`. Writes were not captured (`--writes` not run): with
   `write: false` everything outside this list is refused, so the write list is not needed.
6. **Errors.** acli does not show Jira's error body: a 403 on `workitem view` printed only
   `✗ Error: failed to fetch work item details` (exit 1). The proxy's reason reaches the user only
   through the proxy log; the README says so.
7. **Install.** Atlassian's apt repository (`https://acli.atlassian.com/linux/deb stable main`,
   key `https://acli.atlassian.com/gpg/public-key.asc`) installs on Ubuntu 24.04 for the Docker
   host's architecture; acli runs as `vscode` with no setup and trusts the system CA store (where
   the proxy's CA already is in the sandbox).

**Precedent:** the time-tracking repo's `jira-cli` (Go) calls the same gateway
(`https://api.atlassian.com/ex/jira/<cloudId>`) with Basic `email:token`, GETs only. A gateway URL
does not imply a scoped token: acli uses it with a classic one.

**Deprecation notice (seen 2026-12-07):** Atlassian's acli command index says "Teamwork Graph CLI
is now Atlassian's recommended CLI" and that acli "remains supported for now, but we plan to
deprecate it". **Decided (2026-12-07): build with acli.** The Teamwork Graph CLI (`twg`) is
later, when both hold: it ships for Linux arm64 (its install page lists Linux x64 only, and the
sandbox on an Apple Silicon Mac is arm64), and Atlassian documents API-token auth
(`TWG_TOKEN`/`TWG_USER` appear only in its agent notes; its documented sign-in is OAuth 2.1 with
tokens it refreshes itself, which the proxy cannot hold). Its access control would be a GraphQL
rule (queries pass, mutations refused on `api.atlassian.com/graphql`) plus the org admin's
connector permissions; switching needs its own capture pass. The proxy side (token held, swapped
on `api.atlassian.com`) carries over.

## Decided with the user (2026-12-07)

- **Atlassian's official `acli`**, not a community Jira CLI.
- **Rules: a read-only switch.** `services.jira.write`: `false` (default) lets only reads through;
  `true` lets everything the token can do. Per-project rules are not in this plan.
- **Installed when configured.** Setting `services.jira` installs acli in the sandbox and logs it
  in with the placeholder; no new top-level key, nothing in `agents`.
- **Capture pass first** (run 2026-12-07).

## Checklist

- [x] Step 0: capture pass (below); findings written into Contracts and "What is known"
- [x] Decide with the user: acli or the Teamwork Graph CLI (acli; `twg` later)
- [x] Config: `services.jira` (Contracts), accepted under `services` after `github`, `claude`;
      starter config comment block after `claude`
- [x] CLI: read `services.jira.credential` with `readCredential` at `up` and `reload`;
      `secrets/jira-token`; `--jira-credential-file` for the proxy; placeholder kept across
      `reload` (like Claude's)
- [x] Sandbox: acli installed when `services.jira` is set (refused on an image without
      `apt-get`); the placeholder login run in the sandbox at `up` (and at `reload` when `site` or
      `email` changed); `reload` refuses adding or removing `services.jira`
- [x] Policy: the `jira` block (schema version 3; Contracts); fixtures
- [x] Proxy: MITM the Jira hosts; the Basic-auth swap; the read-only check; strip the Jira
      placeholder on every other MITM host and the others' on the Jira hosts; log lines
- [x] CLI: the cloud id from `https://<site>/_edge/tenant_info` at `up` and `reload` (Contracts)
- [x] Proxy: an allowlist admits `api.atlassian.com` and the site when `services.jira` is set;
      `egress.deny` covering either is refused at `up` (as Anthropic's)
- [x] `up`/`status`/`reload` summary line
- [x] Tests: CLI (config, refusals, credential, policy, summary), Go (swap, strip, read-only,
      host-first), shared fixtures; a gated e2e (env-gated like the Claude one)
- [x] README: "Jira" section (making the API token, storing it, the config, read-only and the
      three search POSTs, that acli prints only a generic error for a refusal and the proxy log
      has the reason, why `--web` is not supported, acli's telemetry hosts); proxy README
      (`--jira-credential-file`, op `jira`)
- [x] Design doc (Sub-plans row status, Decisions bullet, threat model item 2 names Jira, Later:
      `twg`), the contract's `services.jira` (built) and Gaps, PLAN.md

## Validation

- [x] `cd devc-sbx/proxy && go test ./...` passes, with tests that: swap
      `Basic base64(<email>:<placeholder>)` to the real token on `api.atlassian.com` under
      `/ex/jira/<cloudId>/` and `/cli/<cloudId>/api/v1/jira/`; refuse (403, Jira's error body) the
      placeholder under another cloud id, on `/wiki/…` or `/acli/…`, with another user part, in
      another header or in the query; refuse a Jira-prefix path with a `..` or `.` segment, an
      empty segment or an encoded `/` (`%2F`, `%2f`); pass a request with no credential untouched; with `write: false` pass GET,
      HEAD, OPTIONS and the three search POSTs and refuse `POST …/rest/api/3/issue` and
      `PUT`/`DELETE` with the exact `errorMessages` text; strip the Jira placeholder on GitHub and
      Anthropic hosts and theirs on `api.atlassian.com`; log op `jira` with no token or Basic
      header; read `--jira-credential-file` and re-read it on SIGHUP.
- [x] `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`
      passes, with tests that: accept the Contracts config; refuse (exit 2) a missing
      `credential`, `site` or `email`, a site not matching `^[a-z0-9][a-z0-9-]*\.atlassian\.net$`,
      a non-boolean `write`, an unknown key, `egress.deny` covering `api.atlassian.com` or the
      site, never echoing the token; write `secrets/jira-token` 0600; resolve the cloud id from a
      stubbed `tenant_info` and fail (exit 1, naming `services.jira.site`) on non-200 or a bad
      id; write a version-3 policy whose `jira` block matches the schema; keep the placeholder
      across `reload`; refuse (exit 2) a `reload` that adds or removes `services.jira`; run the
      login again at `reload` only when `site` or `email` changed; add the acli install to the
      sandbox Dockerfile only when `services.jira` is set; print the summary line (read-only and
      writes-allowed forms, none when unset).
- [x] The schema validates every new fixture under `devc-sbx/schema/fixtures/jira/` (one with
      `jira` only, one with `jira` and `anthropic`) and refuses every new
      `devc-sbx/schema/invalid/jira-*.json` (missing email, `hosts` other than
      `["api.atlassian.com"]`, bad site, version below 3, bad cloud id, placeholder equal to the
      GitHub one, unknown key), in both the Deno and Go schema tests; existing version 1 and 2
      fixtures still pass.
- [~] Gated e2e (`DEVC_SBX_E2E=1`, `DEVC_SBX_E2E_JIRA_TOKEN_FILE`, `DEVC_SBX_E2E_JIRA_SITE`,
  `DEVC_SBX_E2E_JIRA_EMAIL`, `DEVC_SBX_E2E_JIRA_PROJECT`; skipped unless all are set), with
  `write` unset: in the sandbox `acli jira auth status` exits 0;
  `acli jira workitem search --jql 'order by created DESC' --limit 1 --json` exits 0;
  `acli jira workitem create --project <PROJECT> --type Task --summary devc-sbx-e2e` exits
  non-zero and the proxy log has an op `jira` refusal for `POST`; the real token is found
  neither by `grep -rF` over `/home/vscode` nor in `env`; `~/.config/acli/jira_config.yaml`
  contains the placeholder. Host check (the user runs it; not runnable in the dev container).
  **Not run as the automated test (2026-12-07).** The user checked the same things by hand
  in a sandbox `devc-sbx2 up` started: login and every read in Step 0's list worked; create,
  comment create, edit and transition each failed, with 4 op `jira` refusals in the proxy
  log; the real token was in neither `/home/vscode` nor `env` (read from the Mac with
  `docker exec … tar | grep -cF`, 0 and 0).
- [x] `deno fmt` on the touched markdown.

## Implementation notes

Built 2026-12-07. Where the code differs from the text above, and why:

- **Go verified on the host.** The dev container has neither Go nor Docker, so the Go code was
  written by reading only; the user then ran, on the Mac in `golang:1.27-alpine` with `devc-sbx/`
  mounted (the policy tests read `../../../schema/`),
  `gofmt -l . && go vet ./... && go test ./...`: all passed (2026-12-07). `devc-sbx2 up`'s proxy
  image build compiled it too.
- **Whitespace in the token is exit 3, not 2.** `readCredential` (shared, reused as is) refuses a
  value of more than one word with exit 3 for every service, never echoing it. The contract
  (`design/devc-sbx-config.md`) now says so.
- **Schema version rule as one nested `if`/`then`/`else`.** The schema's top level holds one
  `if`, and the CLI's validator has no `allOf`: `jira` present → `version` 3; else `version` 1
  or 2, and 2 with `anthropic`. The accepted set is the one Contracts asks for (version 3 exactly
  when `jira` is present, `anthropic` with 2 or 3). `policy.go` checks the same by hand.
- **Read-only applies to every request on the Jira paths**, with the placeholder or not: a
  request with no credential is forwarded with its headers untouched, but a write there is still
  refused under `write: false`. The `.`/`..`/empty-segment/`%2F` refusal is only for requests
  carrying the placeholder, as written.
- **Both loaders also refuse `egress.deny` covering the site** (the config refuses it; the policy
  now does too), besides `api.atlassian.com`. Extra invalid fixtures: `jira-two-hosts`,
  `jira-missing-write`, `jira-email-colon`, `jira-denied-host`, `jira-denied-site`,
  `jira-version-3-without`.
- **The placeholder anywhere else** means any other request header (cookies included), raw or
  inside a Basic credential, or the query (raw or percent-decoded).
- **`Deps.fetch`** is set in `defaultDeps()` (`commands.ts`, where `Deps` is built), not in
  `main.ts`, which is unchanged. `deno task test` gains `--allow-net` for the e2e's real
  `tenant_info` request (the unit tests stub `fetch`).
- **The login at `up`** uses the same `docker exec` argv builder as `execCaptured`, with the
  connection `up` has just got (`execCaptured` would list the containers again); `reload` uses
  `execCaptured`. At `reload` the login runs right after the SIGHUP; the proxy reloads within
  milliseconds of the signal, well before a `docker exec` starts acli.
- **Log lines** gain `method` and `path` (omitted when empty); only op `jira` sets them.
- **SIGHUP re-read** is tested on `readJira` (re-reading a rotated file), not by signalling a
  running proxy; the reload closure calls it as it does `readAnthropic`.
- **e2e: the real-token search** reads `/home/vscode` out of the sandbox as a tar and searches
  it on the host, rather than `grep -rF` in the sandbox, which would hand the sandbox the token.

## Relevant Files

- `devc-sbx/cli/config.ts`, `devc-sbx/cli/jira.ts` (new), `devc-sbx/cli/policy.ts`,
  `devc-sbx/cli/commands.ts`, `devc-sbx/cli/sandbox_config.ts`, `devc-sbx/cli/schema.ts`,
  `devc-sbx/cli/paths.ts` (`jiraCredential`), `devc-sbx/cli/main.ts` (the `fetch` dep)
- `devc-sbx/cli/tests/config_test.ts`, `devc-sbx/cli/tests/jira_test.ts` (new),
  `devc-sbx/cli/tests/policy_test.ts`, `devc-sbx/cli/tests/commands_test.ts`,
  `devc-sbx/cli/tests/sandbox_config_test.ts`, `devc-sbx/cli/tests/e2e_test.ts`,
  `devc-sbx/cli/tests/helpers.ts` (a stub `fetch`)
- `devc-sbx/schema/policy.schema.json`, `devc-sbx/schema/fixtures/jira/` (new),
  `devc-sbx/schema/invalid/jira-*.json` (new)
- `devc-sbx/proxy/internal/policy/policy.go` (and its test), `devc-sbx/proxy/internal/proxy/jira.go`
  (new) and `jira_test.go` (new), `auth.go`, `auth_test.go`, `proxy.go`, `egress.go`,
  `egress_test.go`, `devc-sbx/proxy/cmd/devc-sbx-proxy/main.go`
- As built, also: `devc-sbx/cli/deno.json` (`--allow-net` for the e2e),
  `devc-sbx/cli/tests/sandbox_config_test.ts`, `devc-sbx/proxy/internal/policy/egress.go` (the
  allowlist admits; `proxy/egress.go` unchanged), `log.go`, `github.go`, `anthropic.go`,
  `integration_test.go` (`SetPolicy` gains the Jira token), `cmd/devc-sbx-proxy/main_test.go`;
  `auth.go` and `auth_test.go` unchanged (the Jira strip lives in `jira.go`)
- `devc-sbx/README.md`, `devc-sbx/proxy/README.md`
- `.plans/design/devc-sbx.md`, `.plans/design/devc-sbx-config.md`, `.plans/PLAN.md`

## Step 0: capture pass

**Done 2026-12-07** (findings under "What is known"). Kept for re-running on a new acli version.

**Script: `devc-sbx/capture/jira/capture.sh`** (run on a host with Docker; `--help` for its
arguments). It builds a throwaway Ubuntu image with acli from Atlassian's apt repository and a
mitmproxy addon that holds the real token and swaps a placeholder in Basic auth on Atlassian hosts,
as the planned proxy would; acli only ever sees placeholders. Phases: version and help tree; login
with every connection refused, with a bare placeholder, with an `ATATT3xFfGF0`-prefixed one, and
unswapped; reads; an Atlassian-only allowlist; the proxy's 403 as acli shows it; `--writes` (one
throwaway Task, deleted); logout. `summary.md` answers the questions below and is shareable;
`transcript.txt` holds Jira data. The addon and summary were tested with curl against a fake site;
acli itself was not run in the dev container (downloaded binaries are not run there).

Run acli in a sandbox whose proxy logs every intercepted request (method, host, path, which auth
header, the Basic user part, never the token) with a real site and classic API token, all hosts
MITM'd for the pass. Record the acli version. Answer:

1. **Hosts.** Every host acli sends the token to: the site (`<name>.atlassian.net`)? also
   `api.atlassian.com` (`/ex/jira/<cloudId>/…`) or another gateway? Which hosts does it reach
   without the token (telemetry, update checks)? Those are tunnelled like any site (and refused
   under an allowlist; note whether acli then still works).
2. **Header.** `Authorization: Basic base64(email:token)` everywhere? Any other place the token
   appears (a query, a body, a cookie)? Does a session cookie replace it after the first request?
3. **Login.** Does `acli jira auth login` check the token online (needs the proxy to swap at login)
   or only store it? Where is it stored in a container with no keyring? Does a stored placeholder
   survive a container restart (it is in the sandbox's home)?
4. **Placeholder shape.** Does acli check the token's format locally? Classic tokens start
   `ATATT3`; if a check exists, the placeholder carries that prefix (as Claude's carries
   `sk-ant-oat01-`). Which prefix do classic and scoped tokens have, so `up` can refuse a value
   that is not a classic token (exit 2, never echoing it)?
5. **Reads that POST.** The requests of the common read commands (work item view and search by
   JQL, project list, board/sprint list, comment list, transitions list) and write commands
   (create, edit, transition, comment, assign, delete). List every non-GET request a read
   command sends (e.g. `POST /rest/api/3/search/jql`, `/rest/api/3/issue/bulkfetch`,
   `/rest/api/3/jql/parse`): that list is the read-only allowlist.
6. **Errors.** How acli prints a 403 with Jira's error body `{"errorMessages": ["…"]}`, so the
   proxy's refusals reach the user readably.
7. **Install.** Atlassian's apt repository for the sandbox image (Ubuntu base, amd64 and arm64);
   whether acli runs as `vscode` with no further setup.

## Contracts

### Config (`~/.config/devc-sbx/config.jsonc`)

```jsonc
"services": {
  "jira": {
    "credential": { "file": "~/.config/devc-sbx/jira-token" }, // env / file / command; no default
    "site": "yourcompany.atlassian.net",
    "email": "you@example.com",
    "write": false // default; true lets writes through
  }
}
```

- `credential`: required when the block is present; through `parseCredentialSource` /
  `readCredential` (`devc-sbx/cli/credential.ts`), key `services.jira.credential`. No prefix
  check (step 0, item 4); a value with whitespace inside it is refused, exit 2, never echoing it.
- `site`: required; a lower-case host `<name>.atlassian.net` (no scheme, port or path). Exit 2
  otherwise.
- `email`: required; the Atlassian account's email (it is the Basic user name; often not the git
  email, so no default).
- `write`: boolean, default `false`.
- Unknown keys refused (exit 2) as everywhere.
- `egress.deny` covering `api.atlassian.com` or the site: exit 2, as for Anthropic ("carries the
  Jira credential (services.jira); remove it, or remove "jira" from services").

### Cloud id

The CLI resolves the site's cloud id on the host at `up` and `reload`:
`GET https://<site>/_edge/tenant_info`, no auth, 10 s timeout. The response is a JSON object with
a string `cloudId` (the capture saw 200 but did not record the body; `{"cloudId": "<uuid>"}` is
Atlassian's shape; ignore other keys). The value, lower-cased, must match
`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`. Failure (network, timeout,
non-200, not JSON, no or bad `cloudId`): error naming `services.jira.site` and the site, exit 1,
nothing started (at `reload`, nothing changed).

Gotcha: `Deps` has no HTTP today. Add `fetch: typeof globalThis.fetch` to `Deps` (`main.ts`
passes `globalThis.fetch`; tests stub it in `tests/helpers.ts`); never call `fetch` directly.

### Credential files and proxy flags

- `~/.cache/devc-sbx/<id>/secrets/jira-token` (0600, in the 0700 `secrets/`), beside
  `github-token` and `anthropic-credential`; mounted read-only into the proxy only.
- Proxy flag `--jira-credential-file <file>` (default beside the others), read when the policy has
  `jira`; re-read on SIGHUP.

### Policy file (`devc-sbx/schema/policy.schema.json`)

`version` 3 when `jira` is present (with or without `anthropic`), else 2 with `anthropic`, else 1;
the proxy reads all three (`VersionMax` 3 in `policy.go`).

Gotcha: the schema's top-level `"if": {"required": ["anthropic"]}, "then": {version: const 2}`
would refuse `jira` + `anthropic` at version 3. Change that `then` to `"enum": [2, 3]` and add:
`jira` present → `version` const 3; `version` 3 → `jira` required. `version.enum` becomes
`[1, 2, 3]`, its description updated. Mirror the same rules in `policy.go`'s validation.

```json
"jira": {
  "placeholder": "DEVCSBX_<40 base62>",
  "email": "you@example.com",
  "site": "yourcompany.atlassian.net",
  "cloudId": "<uuid from tenant_info>",
  "hosts": ["api.atlassian.com"],
  "write": false
}
```

- `placeholder`: `^DEVCSBX_[0-9A-Za-z]{40}$`, never equal to the top-level `placeholder` or
  `anthropic.placeholder`.
- `email`: non-empty, no `:` and no whitespace (it is the Basic user part).
- `site`: `^[a-z0-9][a-z0-9-]*\.atlassian\.net$`.
- `cloudId`: the lower-case UUID pattern above.
- `hosts`: exactly `["api.atlassian.com"]` (the only host the token goes to); not in
  `egress.deny`; disjoint from GitHub's and `anthropic.hosts`.
- `write`: boolean, required in the policy (the CLI writes the resolved value).
- `additionalProperties: false`.
- `site`: admitted by an allowlist (login's `/_edge/tenant_info`) but not MITM'd for the swap.
- The Jira paths are `/ex/jira/<cloudId>/` and `/cli/<cloudId>/api/v1/jira/`; the reads allowlist
  is matched on the path after them.
- Invalid examples and fixtures: as listed under Validation.

### Proxy behaviour

- `policy.CredentialFor(host)` gains `CredentialJira` (`"jira"`): host first, as today.
- On `api.atlassian.com`, path under a Jira prefix (`/ex/jira/<cloudId>/` or
  `/cli/<cloudId>/api/v1/jira/`, the policy's cloud id): the request's `Authorization: Basic`
  decoding to `<email>:<placeholder>` with the policy's email → replaced by
  `<email>:<real token>`, re-encoded. The placeholder with another user part, on any other
  `api.atlassian.com` path (Confluence, another cloud id, `/acli/…`), in any other header, or in
  the query: refused 403 (Jira's error body). Bodies are not scanned (as for GitHub and
  Anthropic). No credential: passed untouched (the update check and anonymous requests are
  Atlassian's business).
- Basic parsing: scheme compared case-insensitively; the rest decoded with `base64.StdEncoding`
  (falling back to `RawStdEncoding`), split at the **first** `:`; the user part compared exactly
  with the policy's `email`. A value that does not decode is not the placeholder (passed or
  stripped as any other header). Re-encode with `StdEncoding`.
- Path matching: on `r.URL.Path` (decoded). A request to `api.atlassian.com` whose
  `r.URL.EscapedPath()` contains `%2F` or `%2f`, or whose path has a `.` or `..` segment or an
  empty segment (`//`), is refused 403 before any other check when it carries the placeholder.
  Prefixes compare case-sensitively; the cloud id in the path must equal the policy's exactly.
  The query is ignored for the reads allowlist.
- No real token (the `--jira-credential-file` empty or missing): a Jira-prefix request carrying
  the placeholder is refused 503 `{"errorMessages": ["devc-sbx: the proxy has no Jira credential
  (see the proxy's log)"]}`, as `anthropic.go` does for Claude.
- `write: false`, on the Jira prefixes: GET, HEAD and OPTIONS pass, and POST to exactly these
  paths: `/ex/jira/<cloudId>/rest/api/3/jql/parse`,
  `/cli/<cloudId>/api/v1/jira/issue/search/jql`,
  `/cli/<cloudId>/api/v1/jira/issue/search/approximate-count`. Anything else is refused 403
  `{"errorMessages": ["devc-sbx: services.jira.write is false; <METHOD> <path> is a write"]}`
  (acli prints only its own generic error; the log line carries the reason).
- `as.atlassian.com` (analytics) and Sentry are not Jira hosts: tunnelled, or refused by an
  allowlist like any site. The allowlist admits `api.atlassian.com` and the site only.
- The Jira placeholder is stripped on GitHub and Anthropic hosts, and theirs on Jira hosts
  (`auth.go`'s strip helpers; Basic credentials included).
- Log op `jira`: host, method, path, verdict, reason. Never the token or the Basic header.

### Sandbox

- acli on `PATH` for `vscode` when `services.jira` is set: `dockerfileText` (in
  `devc-sbx/cli/sandbox_config.ts`) gains an option that appends one `RUN` (as root, after the CA
  step) doing what `devc-sbx/capture/jira/Dockerfile` does: exit 1 with
  `devc-sbx: services.jira installs acli with apt-get; the image has none (use a Debian or Ubuntu image)`
  when `apt-get` is missing; else `apt-get update`, install `ca-certificates curl gnupg`, add the
  key to `/etc/apt/keyrings/acli-archive-keyring.gpg` and the source
  `deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/acli-archive-keyring.gpg] https://acli.atlassian.com/linux/deb stable main`,
  install `acli`, remove `/var/lib/apt/lists/*`. Unset: the Dockerfile is byte-identical to
  today's. The default image (`mcr.microsoft.com/devcontainers/base:ubuntu`) works; a user image
  may not.
- The login is stored in the sandbox's `~/.config/acli/jira_config.yaml` (the placeholder only).
- After the containers start and the proxy has the policy, `up` runs the login as `vscode`:
  `sh -c 'printf %s "$1" | acli jira auth login --site "$2" --email "$3" --token' sh <placeholder> <site> <email>`
  through `execCaptured` (`devc-sbx/cli/commands.ts`), which already runs as the remote user
  (`vscode`, devc-core's `dockerExecArgv` passes `-u remoteUser`). `execCaptured` has no stdin, hence
  `printf`; the placeholder is not a secret (the sandbox holds it), so argv is fine. Non-zero
  exit: error `services.jira: acli login failed: <acli's last non-empty output line, ANSI escapes
  stripped>`, exit 1, the sandbox left running.
- `reload`: adding or removing `services.jira` is refused (exit 2):
  `services.jira: the sandbox was started without it; run "devc-sbx build" to change it` (or
  `with it`), as the Claude kind change is refused today (the image differs). A changed `site`
  resolves a new cloud id and, after the proxy's SIGHUP, runs the login again; so does a changed
  `email`. A changed `write` or credential only rewrites the policy or `secrets/jira-token`. The
  Jira placeholder is read from the old policy and never changes on `reload`.
- No env keys are owned (acli reads none). The user devcontainer guards are unchanged.

### Summary line (`up`, `status`, `reload`)

`jira: API token held by the proxy, used on api.atlassian.com for <site>; read-only` (or
`; writes allowed`).
Unset: no line (unlike Claude, no sandbox has its own Jira login by default).

## Existing touchpoints (what each file holds today)

- `devc-sbx/cli/config.ts` — `services` parsing (`onlyKeys(servicesRaw, …)`), `readClaude` as the
  model for `readJira`; the starter config text; `JIRA` constants beside `ANTHROPIC_HOSTS`.
- `devc-sbx/cli/claude.ts` — the model for a new `devc-sbx/cli/jira.ts` (key name, placeholder,
  policy block, credential read).
- `devc-sbx/cli/credential.ts` — reused as is.
- `devc-sbx/cli/policy.ts` — `PolicyJira`, the version rule, the deny check, the summary line.
- `devc-sbx/cli/commands.ts` — secrets writing, proxy flags, `up`/`reload` reads, the login exec.
- `devc-sbx/cli/sandbox_config.ts` — installing acli (apt, as `devc-sbx/capture/jira/Dockerfile`).
- `devc-sbx/schema/policy.schema.json`, `schema/invalid/`, `schema/fixtures/`.
- `devc-sbx/proxy/internal/policy/policy.go` — `Jira` struct, `CredentialFor`.
- `devc-sbx/proxy/internal/proxy/` — new `jira.go` (handler, as `anthropic.go`), `auth.go`
  (strips), `proxy.go` (dispatch, state gains the Jira token), `egress.go` (allowlist admits).
- `devc-sbx/proxy/cmd/devc-sbx-proxy/main.go` — `--jira-credential-file`.
- `devc-sbx/README.md`, `devc-sbx/proxy/README.md`.

## Concept boundaries

- **acli vs Appfire's "ACLI"**: Appfire sells a different "Atlassian CLI" (also called ACLI,
  `ACLI_SECURE_PROPERTIES`). This plan is Atlassian's own `acli`; nothing of Appfire's applies.
- **`services.jira.write` vs GitHub `push` rules**: a single switch over HTTP requests, not rules
  per object. Do not reuse the push rule types.
- **Jira placeholder vs the GitHub and Claude placeholders**: a third, independent value; never
  the same as either, and carried inside Basic auth, not as a bearer or `x-api-key`.
- **`email` vs `git.email`**: the Atlassian account, not the commit identity; never defaulted from
  it.
- **Policy `version`**: 3 means "has `jira`", not "has everything"; a policy with `jira` and no
  `anthropic` is version 3.

## .gitignore

Nothing new: secrets live under `~/.cache/devc-sbx/`.

## Outcome

`services.jira` (`credential`,
`site`, `email`, `write`): Atlassian's `acli` installed in the sandbox from its apt repository
and logged in with a placeholder API token; the proxy MITMs `api.atlassian.com` and swaps the
placeholder inside `Authorization: Basic` only under the site's Jira paths
(`/ex/jira/<cloudId>/`, `/cli/<cloudId>/api/v1/jira/`; the CLI reads the cloud id from the
site's `/_edge/tenant_info`). `write: false` (default) lets through only GET/HEAD/OPTIONS and
acli's three search POSTs. acli chosen over the Teamwork Graph CLI for now. Verified: Deno
suite here; Go (`gofmt`, `vet`, `test`) on the Mac in Docker; reads, refused writes and the
token's absence from the sandbox by hand with `devc-sbx2`. Not run: the automated gated e2e
(`DEVC_SBX_E2E=1` with `DEVC_SBX_E2E_JIRA_*`; see the plan).
