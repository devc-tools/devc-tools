# devc-sbx-jira — Jira through the proxy, with Atlassian's CLI

**Not ready (capture pass first).** The shape is decided with the user (2026-12-07); step 0 settles
the hosts, the auth header, the placeholder shape and the read-only request list, and its findings
are written into Contracts before anything is built.

The sandbox gets Atlassian's official CLI, `acli` (developer.atlassian.com/cloud/acli), logged in
to the user's Jira Cloud site with a **placeholder** API token. The real token is read on the host
and held only by the proxy, which MITMs the site's hosts and swaps the placeholder there, and
nowhere else. With `"write": false` (the default) only reads pass. Same pattern as
[devc-sbx-claude-credential](devc-sbx-claude-credential.md); design:
[design/devc-sbx.md](design/devc-sbx.md) ("Later": each credential has its own placeholder, decided
host-first); config: [design/devc-sbx-config.md](design/devc-sbx-config.md) § `services.jira`.

## What is known before the capture pass

From Atlassian's acli docs and issue tracker (2026-12-07), to confirm in step 0:

- **No environment variable** carries the token. The non-interactive login is
  `acli jira auth login --site <site> --email <email> --token`, the token on stdin. acli keeps the
  login under `~/.config/acli` (a user report; not documented), maybe in a keyring when one exists.
- **API token only.** `--web` (OAuth) refreshes and rotates its tokens, which the proxy would have
  to follow; not supported. Scoped API tokens and service-account tokens are reported to fail
  with acli (CLOUD-12991): a classic user API token
  (id.atlassian.com/manage-profile/security/api-tokens).
- An Atlassian API token goes as HTTP Basic auth, `base64(email:token)`. So the swap is not a
  header replacement as for GitHub and Claude: the proxy decodes, checks, and re-encodes.

**Deprecation notice (seen 2026-12-07):** Atlassian's acli command index says "Teamwork Graph CLI
is now Atlassian's recommended CLI" and that acli "remains supported for now, but we plan to
deprecate it". To raise with the user before building: keep acli, or plan for the Teamwork Graph
CLI (its auth and hosts would need their own capture).

## Decided with the user (2026-12-07)

- **Atlassian's official `acli`**, not a community Jira CLI.
- **Rules: a read-only switch.** `services.jira.write`: `false` (default) lets only reads through;
  `true` lets everything the token can do. Per-project rules are not in this plan.
- **Installed when configured.** Setting `services.jira` installs acli in the sandbox and logs it
  in with the placeholder; no new top-level key, nothing in `agents`.
- **Capture pass later**: this plan is written now and stays not ready until step 0 is run with a
  real site and token.

## Checklist

- [ ] Step 0: capture pass (below); findings written into Contracts and "What is known"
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
- [ ] Proxy: an allowlist admits the Jira hosts when `services.jira` is set; `egress.deny`
      covering one is refused at `up` (as Anthropic's)
- [ ] `up`/`status`/`reload` summary line
- [ ] Tests: CLI (config, refusals, credential, policy, summary), Go (swap, strip, read-only,
      host-first), shared fixtures; a gated e2e (env-gated like the Claude one)
- [ ] README: "Jira" section (making the API token, storing it, the config, read-only, what is
      refused and why `--web` is not supported); proxy README (`--jira-credential-file`, op `jira`)
- [ ] Design doc (Sub-plans row status, Decisions bullet, threat model item 2 names Jira, Later),
      the contract's Gaps, PLAN.md

## Step 0: capture pass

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

## Contracts (to confirm in step 0)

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
  `readCredential` (`devc-sbx/cli/credential.ts`), key `services.jira.credential`. A value that is
  not a classic API token (prefix from step 0) is refused, exit 2, never echoing it.
- `site`: required; a lower-case host `<name>.atlassian.net` (no scheme, port or path). Exit 2
  otherwise.
- `email`: required; the Atlassian account's email (it is the Basic user name; often not the git
  email, so no default).
- `write`: boolean, default `false`.
- Unknown keys refused (exit 2) as everywhere.
- `egress.deny` covering a Jira host: exit 2, as for Anthropic ("carries the Jira credential
  (services.jira); remove it, or remove "jira" from services").

### Credential files and proxy flags

- `~/.cache/devc-sbx/<id>/secrets/jira-token` (0600, in the 0700 `secrets/`), beside
  `github-token` and `anthropic-credential`; mounted read-only into the proxy only.
- Proxy flag `--jira-credential-file <file>` (default beside the others), read when the policy has
  `jira`; re-read on SIGHUP.

### Policy file (`devc-sbx/schema/policy.schema.json`)

`version` 3 when `jira` is present (2 with `anthropic` only, else 1; the proxy reads all three):

```json
"jira": {
  "placeholder": "<prefix from step 0>devcsbx_<40 base62>",
  "email": "you@example.com",
  "hosts": ["yourcompany.atlassian.net"],
  "write": false
}
```

- `hosts`: exact, lower-case; the site plus any gateway host step 0 finds; none in `egress.deny`;
  disjoint from GitHub's and `anthropic.hosts`.
- If step 0 finds a gateway path carrying a cloud id, the reads allowlist is matched on the path
  after it; the CLI does not need the cloud id.
- New invalid examples under `devc-sbx/schema/invalid/` (missing email, bad host, host shared
  with GitHub/Anthropic, version below 3) and a fixture under `devc-sbx/schema/fixtures/` with
  read-only cases.

### Proxy behaviour

- `policy.CredentialFor(host)` gains `CredentialJira` (`"jira"`): host first, as today.
- On a Jira host: the request's `Authorization: Basic` decodes to `<email>:<placeholder>` with the
  policy's email → replaced by `<email>:<real token>`, re-encoded. The placeholder with another
  user part, the placeholder anywhere else, or no credential: refused 403 (Jira's error body) for
  the first two; passed untouched for the last (anonymous requests are Jira's business).
- `write: false`: GET, HEAD, OPTIONS and the step-0 list of read POSTs pass; anything else is
  refused 403 `{"errorMessages": ["devc-sbx: services.jira.write is false; <METHOD> <path> is a
  write"]}`.
- The Jira placeholder is stripped on GitHub and Anthropic hosts, and theirs on Jira hosts
  (`auth.go`'s strip helpers; Basic credentials included).
- Log op `jira`: host, method, path, verdict, reason. Never the token or the Basic header.

### Sandbox

- acli on `PATH` for `vscode` when `services.jira` is set (install mechanism from step 0; the
  sandbox Dockerfile, `dockerfileText` in `devc-sbx/cli/sandbox_config.ts`, unless a Feature is
  simpler).
- After the containers start, `up` runs, through devc-core's exec path, the login with the
  placeholder on stdin: `acli jira auth login --site <site> --email <email> --token`. Failure is an
  error naming `services.jira` (with acli's message; the placeholder never printed). `reload` runs
  it again when `site` or `email` changed; the placeholder itself never changes on `reload`.
- No env keys are owned (acli reads none). The user devcontainer guards are unchanged.

### Summary line (`up`, `status`, `reload`)

`  jira: API token held by the proxy, used on <hosts>; read-only` (or `; writes allowed`).
Unset: no line (unlike Claude, no sandbox has its own Jira login by default).

## Existing touchpoints

- `devc-sbx/cli/config.ts` — `services` parsing (`onlyKeys(servicesRaw, …)`), `readClaude` as the
  model for `readJira`; the starter config text; `JIRA` constants beside `ANTHROPIC_HOSTS`.
- `devc-sbx/cli/claude.ts` — the model for a new `devc-sbx/cli/jira.ts` (key name, placeholder,
  policy block, credential read).
- `devc-sbx/cli/credential.ts` — reused as is.
- `devc-sbx/cli/policy.ts` — `PolicyJira`, the version rule, the deny check, the summary line.
- `devc-sbx/cli/commands.ts` — secrets writing, proxy flags, `up`/`reload` reads, the login exec.
- `devc-sbx/cli/sandbox_config.ts` — installing acli.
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
