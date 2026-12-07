# devc-sbx-jira — Jira through the proxy, with Atlassian's CLI

**Ready.** The shape is decided with the user (2026-12-07), step 0 has run (acli 1.3.42-stable,
2026-12-07; findings below and in Contracts), and the user chose acli over the Teamwork Graph CLI
for now (deprecation notice below).

The sandbox gets Atlassian's official CLI, `acli` (developer.atlassian.com/cloud/acli), logged in
to the user's Jira Cloud site with a **placeholder** API token. The real token is read on the host
and held only by the proxy, which MITMs the site's hosts and swaps the placeholder there, and
nowhere else. With `"write": false` (the default) only reads pass. Same pattern as
[devc-sbx-claude-credential](devc-sbx-claude-credential.md); design:
[design/devc-sbx.md](design/devc-sbx.md) ("Later": each credential has its own placeholder, decided
host-first); config: [design/devc-sbx-config.md](design/devc-sbx-config.md) § `services.jira`.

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
- **Capture pass later**: this plan is written now and stays not ready until step 0 is run with a
  real site and token. (Run 2026-12-07.)

## Checklist

- [x] Step 0: capture pass (below); findings written into Contracts and "What is known"
- [x] Decide with the user: acli or the Teamwork Graph CLI (acli; `twg` later)
- [ ] Config: `services.jira` (Contracts), accepted under `services` after `github`, `claude`;
      starter config comment block after `claude`
- [ ] CLI: read `services.jira.credential` with `readCredential` at `up` and `reload`;
      `secrets/jira-token`; `--jira-credential-file` for the proxy; placeholder kept across
      `reload` (like Claude's)
- [ ] Sandbox: acli installed when `services.jira` is set; the placeholder login run in the
      sandbox at `up` (and at `reload` when `site` or `email` changed)
- [ ] Policy: the `jira` block (schema version 3; Contracts); fixtures
- [ ] Proxy: MITM the Jira hosts; the Basic-auth swap; the read-only check; strip the Jira
      placeholder on every other MITM host and the others' on the Jira hosts; log lines
- [ ] CLI: the cloud id from `https://<site>/_edge/tenant_info` at `up` and `reload` (Contracts)
- [ ] Proxy: an allowlist admits `api.atlassian.com` and the site when `services.jira` is set;
      `egress.deny` covering either is refused at `up` (as Anthropic's)
- [ ] `up`/`status`/`reload` summary line
- [ ] Tests: CLI (config, refusals, credential, policy, summary), Go (swap, strip, read-only,
      host-first), shared fixtures; a gated e2e (env-gated like the Claude one)
- [ ] README: "Jira" section (making the API token, storing it, the config, read-only and the
      three search POSTs, that acli prints only a generic error for a refusal and the proxy log
      has the reason, why `--web` is not supported, acli's telemetry hosts); proxy README
      (`--jira-credential-file`, op `jira`)
- [ ] Design doc (Sub-plans row status, Decisions bullet, threat model item 2 names Jira, Later:
      `twg`), the contract's `services.jira` (built) and Gaps, PLAN.md

## Validation

- [ ] `cd devc-sbx/proxy && go test ./...` passes, with tests that: swap
      `Basic base64(<email>:<placeholder>)` to the real token on `api.atlassian.com` under
      `/ex/jira/<cloudId>/` and `/cli/<cloudId>/api/v1/jira/`; refuse (403, Jira's error body) the
      placeholder under another cloud id, on `/wiki/…` or `/acli/…`, with another user part, or in
      a query or body; pass a request with no credential untouched; with `write: false` pass GET,
      HEAD, OPTIONS and the three search POSTs and refuse `POST …/rest/api/3/issue` and
      `PUT`/`DELETE` with the exact `errorMessages` text; strip the Jira placeholder on GitHub and
      Anthropic hosts and theirs on `api.atlassian.com`; log op `jira` with no token or Basic
      header; read `--jira-credential-file` and re-read it on SIGHUP.
- [ ] `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`
      passes, with tests that: accept the Contracts config; refuse (exit 2) a missing
      `credential`, `site` or `email`, a site not matching `^[a-z0-9][a-z0-9-]*\.atlassian\.net$`,
      a non-boolean `write`, an unknown key, `egress.deny` covering `api.atlassian.com` or the
      site, never echoing the token; write `secrets/jira-token` 0600; resolve the cloud id from a
      stubbed `tenant_info` and fail (exit 1, naming `services.jira.site`) on non-200 or a bad
      id; write a version-3 policy whose `jira` block matches the schema; keep the placeholder
      across `reload`; print the summary line (read-only and writes-allowed forms, none when
      unset).
- [ ] The schema validates every new fixture under `devc-sbx/schema/fixtures/jira/` and refuses
      every new `devc-sbx/schema/invalid/jira-*.json` (missing email, bad host, host shared with
      GitHub or Anthropic, version below 3, bad cloud id), in both the Deno and Go schema tests.
- [ ] Gated e2e (`DEVC_SBX_E2E=1`, `DEVC_SBX_E2E_JIRA_TOKEN_FILE`, `DEVC_SBX_E2E_JIRA_SITE`,
      `DEVC_SBX_E2E_JIRA_EMAIL`): in a sandbox `acli jira auth status` succeeds,
      `acli jira workitem search --jql 'order by created DESC' --limit 1 --json` succeeds,
      `acli jira workitem create` fails, the real token appears nowhere in the sandbox
      (`grep -r` over `~` and `env`), and `~/.config/acli/jira_config.yaml` holds the
      placeholder. Host check (the user runs it; not runnable in the dev container).
- [ ] `deno fmt` on the touched markdown.

## Relevant Files

- `devc-sbx/cli/config.ts`, `devc-sbx/cli/jira.ts` (new), `devc-sbx/cli/policy.ts`,
  `devc-sbx/cli/commands.ts`, `devc-sbx/cli/sandbox_config.ts`, `devc-sbx/cli/schema.ts`
- `devc-sbx/cli/tests/config_test.ts`, `devc-sbx/cli/tests/jira_test.ts` (new),
  `devc-sbx/cli/tests/policy_test.ts`, `devc-sbx/cli/tests/commands_test.ts`,
  `devc-sbx/cli/tests/sandbox_config_test.ts`, `devc-sbx/cli/tests/e2e_test.ts`
- `devc-sbx/schema/policy.schema.json`, `devc-sbx/schema/fixtures/jira/` (new),
  `devc-sbx/schema/invalid/jira-*.json` (new)
- `devc-sbx/proxy/internal/policy/policy.go` (and its test), `devc-sbx/proxy/internal/proxy/jira.go`
  (new) and `jira_test.go` (new), `auth.go`, `auth_test.go`, `proxy.go`, `egress.go`,
  `egress_test.go`, `devc-sbx/proxy/cmd/devc-sbx-proxy/main.go`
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
`GET https://<site>/_edge/tenant_info`, no auth, JSON `{"cloudId": "<uuid>"}`; the value must
match `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`. Failure (network,
non-200, no `cloudId`): error naming `services.jira.site`, exit 1, nothing started.

### Credential files and proxy flags

- `~/.cache/devc-sbx/<id>/secrets/jira-token` (0600, in the 0700 `secrets/`), beside
  `github-token` and `anthropic-credential`; mounted read-only into the proxy only.
- Proxy flag `--jira-credential-file <file>` (default beside the others), read when the policy has
  `jira`; re-read on SIGHUP.

### Policy file (`devc-sbx/schema/policy.schema.json`)

`version` 3 when `jira` is present (2 with `anthropic` only, else 1; the proxy reads all three):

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

- `hosts`: exactly `["api.atlassian.com"]` (the only host the token goes to); not in
  `egress.deny`; disjoint from GitHub's and `anthropic.hosts`.
- `site`: admitted by an allowlist (login's `/_edge/tenant_info`) but not MITM'd for the swap.
- The Jira paths are `/ex/jira/<cloudId>/` and `/cli/<cloudId>/api/v1/jira/`; the reads allowlist
  is matched on the path after them.
- New invalid examples under `devc-sbx/schema/invalid/` (missing email, bad host, host shared
  with GitHub/Anthropic, version below 3) and a fixture under `devc-sbx/schema/fixtures/` with
  read-only cases.

### Proxy behaviour

- `policy.CredentialFor(host)` gains `CredentialJira` (`"jira"`): host first, as today.
- On `api.atlassian.com`, path under a Jira prefix (`/ex/jira/<cloudId>/` or
  `/cli/<cloudId>/api/v1/jira/`, the policy's cloud id): the request's `Authorization: Basic`
  decoding to `<email>:<placeholder>` with the policy's email → replaced by
  `<email>:<real token>`, re-encoded. The placeholder with another user part, on any other
  `api.atlassian.com` path (Confluence, another cloud id, `/acli/…`), or anywhere else in the
  request: refused 403 (Jira's error body). No credential: passed untouched (the update check
  and anonymous requests are Atlassian's business).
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

- acli on `PATH` for `vscode` when `services.jira` is set: Atlassian's apt repository in the
  sandbox Dockerfile (`dockerfileText` in `devc-sbx/cli/sandbox_config.ts`), as in
  `devc-sbx/capture/jira/Dockerfile`.
- The login is stored in the sandbox's `~/.config/acli/jira_config.yaml` (the placeholder only).
- After the containers start, `up` runs, through devc-core's exec path, the login with the
  placeholder on stdin: `acli jira auth login --site <site> --email <email> --token`. Failure is an
  error naming `services.jira` (with acli's message; the placeholder never printed). `reload` runs
  it again when `site` or `email` changed; the placeholder itself never changes on `reload`.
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
