# devc-sbx-claude-credential — the Claude credential only in the proxy

**Not ready: a capture pass comes first (step 0), as in devc-sbx-gh-api. Every claim below
marked "unverified" is settled there.**

Today Claude Code in a sandbox logs in with `/login`, and its OAuth token sits in
`~/.claude/.credentials.json` inside the sandbox — in the agents Feature's per-sandbox
`~/.claude` volume, or in the user's shared bind mount (README "A Claude home shared by every
sandbox"). The agent can read it and send it anywhere: the one exception to threat model item 1
("no real credential enters the sandbox"). A shared Claude home makes it worse: every sandbox
can read the token, plant hooks, settings, skills and `CLAUDE.md` that the others run, and read
the others' session history.

This plan applies the GitHub pattern to Claude: `up` reads the credential on the host and gives
it only to the proxy; the sandbox gets a placeholder; the proxy MITMs the Anthropic hosts and
swaps the placeholder there only. Design: `.plans/design/devc-sbx.md` (its "Later" rule: each
credential has its own placeholder, decided host-first, swapped only on its own hosts). After
devc-sbx-proxy-git and devc-sbx-cli (implemented); independent of devc-sbx-workspace-modes.

## Decided with the user (2026-12-06)

- **No real Claude credential in the sandbox.** The proxy injects it, as for GitHub.
- **Each credential has its own placeholder**, decided host-first: the destination host picks
  the one credential that may be injected there, and only that credential's placeholder is
  swapped. The Claude credential never goes to GitHub and the GitHub token never to Anthropic.
- **Mechanism**: the sandbox gets a placeholder in `CLAUDE_CODE_OAUTH_TOKEN` (a subscription's
  long-lived token from `claude setup-token`) or `ANTHROPIC_API_KEY` (a Console key, sent as
  `x-api-key`); no credentials file. Node in the sandbox already trusts the proxy CA
  (`NODE_EXTRA_CA_CERTS` in `sandbox_config.ts`, plus the system store from `dockerfileText`).
  The long-lived token avoids `/login`'s refresh flow (token rotation the proxy would have to
  follow).
- **Capture pass first**; the plan is not ready until it is done.
- **Where the host-side credential comes from** is open (options below).
- **Result**: a shared Claude home carries only preferences and history; `/login` is not needed
  in sandboxes. The agent can still use Claude through the proxy, but cannot take the token.
- **Guards**: the env keys involved become devc-sbx-owned (refused in the user devcontainer, as
  `GH_TOKEN`); the policy file schema gains the credential's hosts.

## Checklist

- [ ] Step 0: capture pass (below); findings written into this plan; Contracts updated; the
      user picks the host-side source (Open questions)
- [ ] Config: the Claude credential key (Contracts), validated; starter config comment
- [ ] CLI: read the credential at `up` and `reload`; `secrets/<file>` beside `github-token`;
      the placeholder in the sandbox env; second `--…-credential-file` for the proxy
- [ ] Policy: the credential's placeholder, kind and hosts (schema version bump; Contracts)
- [ ] Proxy: MITM the Anthropic hosts; swap the placeholder in the credential's header only
      there; strip it elsewhere on MITM hosts; log lines
- [ ] Proxy: `egress.mode: "allowlist"` admits the Anthropic hosts when the credential is set
- [ ] Guards: owned env keys; a warning when a shared Claude home holds `.credentials.json`
- [ ] Shared fixtures and Go tests; CLI tests
- [ ] README: "Claude without a login"; the shared Claude home section rewritten
- [ ] Design doc: Sub-plans row, threat model item 1 (no exception), "Later" entry removed

## Step 0: capture pass (all unverified until done)

Run Claude Code in a sandbox with the proxy in a log-only mode that MITMs every candidate host
and records method, host, path and which headers carry a credential (never their values), for:
`claude -p "hi"`, an interactive session with a tool call, `/status`, `/usage` (or `/cost`),
`/model`, a WebFetch, `claude update`, start-up with telemetry on and off
(`DISABLE_TELEMETRY`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`).

Record:

1. **Hosts and endpoints the credential is sent to.** Expected (unverified): `api.anthropic.com`
   (`/v1/messages`, `/v1/messages/count_tokens`, `/api/oauth/…` profile/usage/roles,
   `/api/claude_code/…`), possibly `claude.ai` / `console.anthropic.com` (OAuth, account
   pages), `statsig.anthropic.com` or another telemetry host, Sentry. Each host is either a
   credential host (MITM, swap) or not (tunnel; the placeholder there is worthless).
2. **Header shape per credential kind.** Expected (unverified): OAuth token as
   `Authorization: Bearer <token>` with an `anthropic-beta: oauth-…` header; API key as
   `x-api-key: <key>`. Any other place the token appears (query, body, cookie) is a finding.
3. **Local validation of the token format.** Does Claude Code check the prefix
   (`sk-ant-oat01-` for setup tokens, `sk-ant-api03-` for keys) or length before sending? If
   so, the placeholder must carry the real prefix (Contracts → Placeholder).
4. **Behavior on a missing or rejected token**: start-up checks (does an env token skip the
   login and onboarding screens? what does `/login` do with an env token set?), the message on
   a 401, whether it then falls back to `.credentials.json` or prompts.
5. **Precedence** when both an env token and `.credentials.json` exist (a shared Claude home
   with an old login).
6. **Refresh**: confirm a `setup-token` token is used as-is with no refresh calls; whether the
   API-key path makes any non-API call.

## Existing touchpoints

- `devc-sbx/cli/sandbox_config.ts` — `sandboxEnv(placeholder, clonesPath)` (the env the
  sandbox gets; `GH_TOKEN`, `DEVC_SBX_TOKEN`, `NODE_EXTRA_CA_CERTS`); `CLAUDE_NOTE_PATH`;
  `buildDevcontainerConfig` (the agents Feature's `~/.claude` volume is replaced by a user
  mount).
- `devc-sbx/cli/policy.ts` — `Policy` (`placeholder`), `generatePlaceholder()`
  (`devcsbx_` + 40 base62), `PLACEHOLDER_RE`, `resolvePolicy(config, placeholder)`,
  `policySummary`.
- `devc-sbx/cli/commands.ts`:
  - `up` — `ghToken(deps.runner)`, `writeCredential(paths, token)` (mode 0700 `secrets/`,
    0600 file), `generatePlaceholder()`, the proxy's `docker run` args (`--mount` of
    `secretsDir` at `PROXY_SECRETS_DIR` read-only, `--credential-file
    ${PROXY_SECRETS_DIR}/github-token`), `proxyUser` (the proxy runs as the host user on Linux
    to read the 0600 files).
  - `reload` — re-reads the GitHub token, rewrites `policy.json` and the credential, keeps the
    old placeholder (`PLACEHOLDER_RE`), SIGHUPs the proxy. The Claude credential follows the same
    path.
  - `status` — `policy:` lines from `policySummary`.
- `devc-sbx/cli/paths.ts` — `StatePaths.secretsDir`, `token` (`secrets/github-token`).
- `devc-sbx/cli/config.ts` — `SandboxConfig`, `validateConfig` (top-level `onlyKeys`),
  `STARTER_CONFIG`, `AGENTS`.
- `devc-sbx/cli/user_devcontainer.ts` — `ownedEnvKey(key)` (proxy vars any case, `GH_TOKEN`,
  `DEVC_SBX_*`, `NODE_EXTRA_CA_CERTS`); the risky-mount warnings (a shared Claude home source is
  a host path, readable at `up`).
- `devc-sbx/proxy/cmd/devc-sbx-proxy/main.go` — `--credential-file` (default
  `/run/devc-sbx/github-token`), `readCredential` (first line, trimmed), SIGHUP reload.
- `devc-sbx/proxy/internal/proxy/proxy.go` — `hostGitHub`/`hostAPI`/`hostUploads`,
  `isGitHubHost`, `handleConnect` (GitHub hosts → `mitm`, port 443 only; others →
  `DecideEgress` → `tunnel`), `mitm(w, host)` (leaf cert from the CA, serves `ghHandler`),
  `Options.Token`, `SetPolicy(p, token)`, `state{policy, token}`.
- `devc-sbx/proxy/internal/proxy/auth.go` — `carriesPlaceholder`, `mentionsPlaceholder`,
  `authState`, `stripPlaceholder` (Authorization only).
- `devc-sbx/proxy/internal/proxy/github.go` — `ghHandler` (per-host dispatch; strips the
  placeholder where it does not inject).
- `devc-sbx/proxy/internal/proxy/log.go` — `entry`.
- `devc-sbx/proxy/internal/policy/policy.go` — `Policy{Version, Placeholder, GitHub, Egress}`,
  `placeholderRe`, `Parse`; `egress.go` (`DecideEgress`, the allowlist).
- `devc-sbx/schema/policy.schema.json` (`version` const 1), `devc-sbx/schema/fixtures/`,
  `devc-sbx/cli/schema.ts` (hand validator: new keywords must be covered).
- `features/agents/devcontainer-feature.json` — `CLAUDE_CONFIG_DIR=/home/vscode/.claude`, the
  per-devcontainer `~/.claude` volume.
- Docs: `devc-sbx/README.md` ("A Claude home shared by every sandbox", "What is where", the
  refused-settings table), `devc-sbx/proxy/README.md`, `.plans/design/devc-sbx.md`.

## Contracts (draft; step 0 may change hosts, headers and the placeholder shape)

### Config (`~/.config/devc-sbx/config.jsonc`)

```jsonc
"claude": {
  "auth": "oauth-token",                              // "oauth-token" | "api-key"
  "credential": "~/.config/devc-sbx/secrets/claude"   // the source; see Open questions
}
```

- `claude` optional. Absent: today's behavior (log in inside the sandbox; the token is in the
  sandbox) and `up`/`status` print one note line saying so (open: a note or nothing).
- Unknown keys refused; `auth` required inside `claude`; errors `config: claude.<key>: …`, exit 2.
- Only meaningful when `agents` includes `"claude"`; otherwise refused (open: or also for `pi`/
  `opencode`, which can use `ANTHROPIC_API_KEY`).

### Sandbox env

- `auth: "oauth-token"` → `CLAUDE_CODE_OAUTH_TOKEN=<claude placeholder>`.
- `auth: "api-key"` → `ANTHROPIC_API_KEY=<claude placeholder>`.
- No `.credentials.json` is written anywhere; the sandbox never sees the real value.

### Placeholder

- Its own value, generated per sandbox like the GitHub one and kept across `reload`.
- Shape: `devcsbx_` + 40 base62 unless step 0 finds a local format check; then the real prefix
  followed by a recognisable marker and random characters (e.g.
  `sk-ant-oat01-devcsbx_<base62>`), with any length the check demands. The policy validates it
  with its own pattern.

### Policy (`policy.json`)

```json
"anthropic": {
  "placeholder": "devcsbx_…",
  "header": "authorization-bearer",   // or "x-api-key"
  "hosts": ["api.anthropic.com"]      // from step 0
}
```

- Optional; schema version bumped (devc-sbx-gh-api also plans a bump to 2: whichever lands first
  takes 2, the other the next; the proxy accepts every version it knows).
- `hosts`: exact lower-case names; none may be a GitHub host; none may also appear in
  `egress.deny` (policy error).

### Proxy

- `--anthropic-credential-file <path>` (default `/run/devc-sbx/anthropic-credential`); missing
  file with an `anthropic` policy block = injection refused, as for GitHub.
- **Host first**: `handleConnect` sends a CONNECT to an `anthropic.hosts` entry on port 443 to
  `mitm`, which serves an Anthropic handler. On those hosts only: a request whose credential
  header carries the Claude placeholder exactly (the `header` form) gets it replaced by the real
  credential; a header that mentions it any other way is refused 403
  `{"type":"error","error":{"type":"permission_error","message":"devc-sbx: …"}}` (Anthropic's
  error shape, so Claude Code prints it — step 0 confirms); the GitHub placeholder is stripped
  there. On GitHub hosts the Claude placeholder is stripped, never swapped. Every other host is
  unchanged (tunnelled, nothing swapped).
- No request filtering on the Anthropic hosts beyond the swap (the agent may use Claude through
  the proxy; that is accepted).
- `egress.mode: "allowlist"` admits the `anthropic.hosts` as it admits GitHub's.
- Log line: `host`, `op: "anthropic"`, `verdict`, `reason` (no header values).

### Guards and warnings

- `ownedEnvKey` adds `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`
  (refused always, whether or not `claude` is configured). Open: `ANTHROPIC_BASE_URL`,
  `CLAUDE_CONFIG_DIR` (a base URL elsewhere only means no injection, so not a leak).
- `up` and `status`: when a user mount's source is the sandbox's `~/.claude` (the shared Claude
  home) and holds `.credentials.json`, warn every run:
  `devc-sbx: WARNING: <source>/.credentials.json holds a Claude login every sandbox can read; remove it (the proxy now supplies Claude's credential)`.

### Unchanged

- The GitHub credential, its placeholder and the per-repo rules.
- The shared Claude home stays allowed; the README now says what it still exposes (preferences,
  hooks, skills, settings, `CLAUDE.md` and history are shared and writable by every sandbox).

## Concept boundaries

- The **GitHub placeholder** (`Policy.placeholder`, `GH_TOKEN`, `DEVC_SBX_TOKEN`) vs the
  **Claude placeholder** (`anthropic.placeholder`): never one value, never swapped on the other's
  hosts.
- `CLAUDE_CODE_OAUTH_TOKEN` (long-lived setup token) vs the `/login` OAuth credentials in
  `.credentials.json` (refreshing access + refresh token): only the first is supported.
- `ANTHROPIC_API_KEY` (`x-api-key`) vs `ANTHROPIC_AUTH_TOKEN` (`Authorization: Bearer`, for
  gateways): only the first is a supported `auth` here.
- The agents Feature's `claudeSeed` (links host files into `~/.claude`) is unrelated.

## Open questions (for the user)

1. **Where the host-side credential comes from.** Options:
   a. a file path in config (`claude.credential`), default
      `~/.config/devc-sbx/secrets/claude`, 0600, written by the user from `claude setup-token`
      (or a `devc-sbx claude-token` helper that runs `claude setup-token` on the host and stores
      it);
   b. a host env var read at `up` (`DEVC_SBX_CLAUDE_TOKEN` / `ANTHROPIC_API_KEY`), which then
      has to be set in every shell that runs `up`/`reload`;
   c. the macOS keychain (`security find-generic-password -s <service> -w`; the service name
      and whether host Claude Code stores a setup token there are unverified — its own login is
      a refreshing credential, which this plan avoids);
   d. a command in config (`"credentialCommand": "op read …"`), run on the host at `up`.
   Proposed: (a), with (d) as a later addition.
2. With `claude` unset: keep today's behavior silently, print a note, or warn?
3. Also inject for `pi` and `opencode` when they use the same API key?
4. Own `ANTHROPIC_BASE_URL` and `CLAUDE_CONFIG_DIR` too, or leave them to the user?
5. After this lands, should the README recommend the per-sandbox Claude home (volume) over the
   shared bind mount, given the shared one still exposes hooks/settings/history across sandboxes?

## Tests

- Go: host-first decisions (Claude placeholder on a GitHub host is stripped, GitHub placeholder
  on an Anthropic host is stripped, a mangled Claude placeholder is refused, a non-Anthropic
  host never sees a swap); both header forms; allowlist admits the Anthropic hosts; reload swaps
  the credential. Fixtures in `devc-sbx/schema/fixtures/anthropic/`; invalid policies (a GitHub
  host in `hosts`, a host in `egress.deny`).
- CLI: config validation; env per `auth`; the second credential file (0600) and the proxy flag;
  `reload` keeps the Claude placeholder; owned env keys refused; the `.credentials.json` warning.

## Validation

- `go test ./...` in `devc-sbx/proxy/`;
  `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`.

## Host checks (the user)

- `claude` starts in a sandbox without `/login`, answers, uses tools; `env` and
  `~/.claude` hold no real token; `/status` works (or its failure is understood from step 0);
  `curl` with the placeholder to another host carries only the placeholder.
