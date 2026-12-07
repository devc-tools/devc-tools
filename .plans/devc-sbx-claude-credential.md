# devc-sbx-claude-credential — the Claude credential only in the proxy

**Not ready: a capture pass comes first (step 0), as in devc-sbx-gh-api. Every claim below
marked "unverified" is settled there.**

Today Claude Code in a sandbox logs in with `/login`, and its OAuth token sits in
`~/.claude/.credentials.json` inside the sandbox — in the agents Feature's per-sandbox
`~/.claude` volume, or in a Claude home the user mounts. The agent can read it and send it
anywhere: the one exception to threat model item 1 ("no real credential enters the sandbox").
A shared Claude home makes it worse: every sandbox can read the token.

This plan applies the GitHub pattern to Claude: `up` reads the credential on the host from
`services.claude.credential` (an env variable, a file or a command; the config contract,
[design/devc-sbx-config.md](design/devc-sbx-config.md)) and gives it only to the proxy; the sandbox gets a placeholder; the proxy
MITMs the Anthropic hosts and swaps the placeholder there only. Design:
`.plans/design/devc-sbx.md` (its "Later" rule: each credential has its own placeholder, decided
host-first, swapped only on its own hosts). After devc-sbx-proxy-git and devc-sbx-cli
(implemented); independent of devc-sbx-workspace-modes (which leaves the Claude home to the
user's own mounts, with no special handling; this plan follows that).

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
- **Host-side source** (superseded 2026-12-07 by the config contract; see "Adopted from the
  config contract" below): was `credentialCommand` only. Still true: read on the host at `up`
  and `reload`, exactly like the GitHub token, and the same path afterwards: written to
  `~/.cache/devc-sbx/<id>/secrets/` (0600), mounted read-only only into the proxy, passed as a
  credential-file flag; `reload` reads it again and SIGHUPs the proxy. **No inline token in the
  config.** Claude Code's own `/login` keychain item is never read (it refreshes and rotates).
  Safe because the config file is host-only: the sandbox cannot change the source.
- **The token is created once by the user** with `claude setup-token` (long-lived, about a year)
  and stored by them (keychain, password manager, a 0600 file or an env variable); devc-sbx only
  reads it back, never generates one.
- **Config place** (devc-sbx-config-layout, 2026-12-06): the block is `services.claude`, after
  `services.github` (services: `github` first, the rest alphabetical); its one key is
  `credential` (2026-12-07; was `auth` then `credentialCommand`).
- **`services.claude` not configured**: one note line at `up` saying the sandbox holds its own Claude
  login; not a warning, not every command.
- **pi and opencode** get the placeholder too when they use the same credential (more env
  names, same mechanism).
- **Owned env keys**: the credential keys plus `ANTHROPIC_BASE_URL` and `CLAUDE_CONFIG_DIR`,
  refused in the user devcontainer (as `GH_TOKEN`).
- **Claude home: no special handling** (as devc-sbx-workspace-modes): no warning about a
  `.credentials.json` in a mounted Claude home; the README covers it.
- **Result**: a shared Claude home, if the user mounts one, carries only preferences and
  history; `/login` is not needed in sandboxes. The agent can still use Claude through the proxy,
  but cannot take the token.
- **Policy**: the policy file schema gains the credential's hosts.
- **`credentialCommand` for GitHub too** (2026-12-06): superseded and built by
  [devc-sbx-config-contract](devc-sbx-config-contract.md) (2026-12-07) as
  `services.github.credential`.

## Adopted from the config contract (2026-12-07)

The config contract ([design/devc-sbx-config.md](design/devc-sbx-config.md), § `credential` and
§ `services.claude`) replaces this plan's `auth` / `credentialCommand` draft:

- **`services.claude.credential`**, exactly one of `{ "env": "NAME" }`, `{ "file": "path" }`
  (`~` expands; refused unless 0600-ish: no group/other bits) or `{ "command": [argv…] }` (no
  shell). No default: without it each sandbox keeps its own Claude login (the note at `up`).
- **No `auth` key**: the kind is detected from the value's prefix (`sk-ant-oat01-` → a
  `claude setup-token` token → `CLAUDE_CODE_OAUTH_TOKEN`; `sk-ant-api03-` → a Console API key →
  `ANTHROPIC_API_KEY`), to confirm in step 0; a `type` key is added only if a kind cannot be
  detected. An unrecognised prefix is an error naming `services.claude.credential` (never the
  value).
- **Reuse, don't rebuild**: `devc-sbx/cli/credential.ts` (built by devc-sbx-config-contract)
  validates the source (`parseCredentialSource(v, "services.claude.credential")`) and reads it
  (`readCredential(source, "services.claude.credential", deps)`), with its errors (unset or
  empty variable, missing/empty/too-open file with `chmod 600 <path>`, failing or silent
  command, more than one word; exit 3, or 2 for the file mode). This plan adds only the kind
  detection.

## Checklist

- [ ] Step 0: capture pass (below); findings written into this plan; Contracts updated
- [ ] The user's answer to the open question (the `claude-token` helper) recorded
- [ ] Config: `services.claude` with `credential` (Contracts; validated by
      `parseCredentialSource`), accepted under `services`; starter config comment in the
      Services section after `github`
- [x] GitHub's `credential` and the shared credential-source module: done by
      devc-sbx-config-contract (`devc-sbx/cli/credential.ts`)
- [ ] CLI: read `services.claude.credential` with `readCredential` at `up` and `reload`; detect
      its kind from the prefix; `secrets/anthropic-credential` beside
      `github-token`; the placeholder in the sandbox env (every env name for the configured
      agents); `--anthropic-credential-file` for the proxy; the not-configured note
- [ ] Policy: the credential's placeholder, kind and hosts (schema version bump; Contracts)
- [ ] Proxy: MITM the Anthropic hosts; swap the placeholder in the credential's header only
      there; strip it elsewhere on MITM hosts; log lines
- [ ] Proxy: an allowlist (config `egress.allow` without `"*"`; policy mode `allowlist`) admits
      the Anthropic hosts when the credential is set
- [ ] Guards: owned env keys (`CLAUDE_CONFIG_DIR` set by devc-sbx to the agents Feature's value)
- [ ] Shared fixtures and Go tests; CLI tests
- [ ] README: "Claude without a login" (creating the token, storing it, `credential` examples:
      keychain command, 0600 file, env); the Claude home section points at the token's absence
- [ ] Design doc: Sub-plans row, threat model item 1 (no exception), "Later" entry removed

## Step 0: capture pass (all unverified until done)

Run Claude Code (and pi and opencode with the same credential) in a sandbox with the proxy in a
log-only mode that MITMs every candidate host and records method, host, path and which headers
carry a credential (never their values), for: `claude -p "hi"`, an interactive session with a
tool call, `/status`, `/usage` (or `/cost`), `/model`, a WebFetch, `claude update`, start-up
with telemetry on and off (`DISABLE_TELEMETRY`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`),
and a first start on an empty Claude home.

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
4. **Behavior on a missing or rejected token**: what `/login` does with an env token set, the
   message on a 401, whether it then falls back to `.credentials.json` or prompts.
5. **Precedence** when both an env token and `.credentials.json` exist (a mounted Claude home
   with an old login).
6. **Refresh**: confirm a `setup-token` token is used as-is with no refresh calls; whether the
   API-key path makes any non-API call.
7. **Scope of a `setup-token` token**: does it work for every endpoint Claude Code calls, or only
   inference? Account, usage and status screens (`/status`, `/usage`) may fail with it; record
   which, and the message shown.
8. **Onboarding**: does a token in env skip the first-run and onboarding screens (theme, login
   method, trust)? `~/.claude.json` (under `CLAUDE_CONFIG_DIR`) is per sandbox unless the user
   mounts a Claude home, so every new sandbox starts there.
9. **pi and opencode**: which env names each reads for an API key and for an OAuth token
   (expected, unverified: `ANTHROPIC_API_KEY` for both; pi's `ANTHROPIC_OAUTH_TOKEN`;
   opencode's own auth file for OAuth), which hosts and headers they use, and whether either
   checks the token format locally.

## Existing touchpoints

- `devc-sbx/cli/sandbox_config.ts` — `sandboxEnv(placeholder, …)` (the env the sandbox gets;
  `GH_TOKEN`, `DEVC_SBX_TOKEN`, `NODE_EXTRA_CA_CERTS`); `CLAUDE_NOTE_PATH`;
  `buildDevcontainerConfig`.
- `devc-sbx/cli/credential.ts` — `CredentialSource`, `parseCredentialSource(v, key)`,
  `readCredential(source, key, host)` (`Deps` is the `CredentialHost`): reused as is.
- `devc-sbx/cli/docker.ts` — `githubCredential(source, host)` (GitHub's: the `gh` default keeps
  `ghToken`'s messages). The Claude credential has no default and goes straight to
  `readCredential`.
- `devc-sbx/cli/policy.ts` — `Policy` (`placeholder`), `generatePlaceholder()`
  (`devcsbx_` + 40 base62), `PLACEHOLDER_RE`, `resolvePolicy(config, placeholder)`,
  `policySummary`.
- `devc-sbx/cli/commands.ts`:
  - `up` — `githubCredential(config.services.github.credential, deps)`,
    `writeCredential(paths, token)` (mode 0700 `secrets/`,
    0600 file), `generatePlaceholder()`, the proxy's `docker run` args (`--mount` of
    `secretsDir` at `PROXY_SECRETS_DIR` read-only, `--credential-file
    ${PROXY_SECRETS_DIR}/github-token`), `proxyUser` (the proxy runs as the host user on Linux
    to read the 0600 files).
  - `reload` — re-reads the GitHub credential, rewrites `policy.json` and the credential, keeps the
    old placeholder (`PLACEHOLDER_RE`), SIGHUPs the proxy. The Claude credential follows the same
    path.
  - `status` — `policy:` lines from `policySummary`.
- `devc-sbx/cli/paths.ts` — `StatePaths.secretsDir`, `token` (`secrets/github-token`).
- `devc-sbx/cli/config.ts` — `SandboxConfig` (`services: { github }` gains `claude?`),
  `validateConfig` (the `services` block's `onlyKeys`, `readGitHub` as the pattern for a service
  block), `STARTER_CONFIG` (its Services section), `AGENTS`.
- `devc-sbx/cli/user_devcontainer.ts` — `ownedEnvKey(key)` (proxy vars any case, `GH_TOKEN`,
  `DEVC_SBX_*`, `NODE_EXTRA_CA_CERTS`), used by `checkEnv`, the `-e`/`--env` run-arg check and
  the merged-configuration check (which refuses an owned key whose merged value differs from
  the one devc-sbx wrote).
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
- `features/agents/devcontainer-feature.json` — `containerEnv.CLAUDE_CONFIG_DIR =
  /home/vscode/.claude`, the per-devcontainer `~/.claude` volume.
- Docs: `devc-sbx/README.md` (the Claude home section, "What is where", the refused-settings
  table), `devc-sbx/proxy/README.md`, `.plans/design/devc-sbx.md`.

## Contracts (draft; step 0 may change hosts, headers, env names and the placeholder shape)

### Config (`~/.config/devc-sbx/config.jsonc`)

As the contract (design/devc-sbx-config.md § `services.claude`):

```jsonc
"services": {
  "github": { … },
  "claude": {
    "credential": { "command": ["security", "find-generic-password", "-s", "devc-sbx-claude", "-w"] }
    // or { "file": "~/.config/devc-sbx/claude-token" } (chmod 600), or { "env": "CLAUDE_SBX_TOKEN" }
  }
}
```

- `services.claude` optional. Absent: today's behavior (log in inside the sandbox; the token is
  in the sandbox), and when `agents` includes `"claude"`, `"pi"` or `"opencode"`, `up` prints
  one note line:
  `  claude: not configured (services.claude); each sandbox keeps its own Claude login (see "Claude without a login" in the README)`.
  Nothing on `status` or other commands.
- `credential` is the block's only key and required inside it; validated by
  `parseCredentialSource(v, "services.claude.credential")`; any other key is unknown
  (`config: services.claude.<key>: unknown key`, exit 2). A top-level `claude` key is an unknown
  key, as every top-level key outside the layout.
- Refused unless `agents` includes at least one of `"claude"`, `"pi"`, `"opencode"`.

### Reading the credential (`up`, `reload`)

- `readCredential(source, "services.claude.credential", deps)`, the module's errors as they are
  (unset/empty variable, missing/empty/too-open file, failing/silent command, more than one
  word; the value never printed).
- **Kind from the prefix** (step 0 confirms the prefixes): `sk-ant-oat01-` → OAuth token
  (`claude setup-token`); `sk-ant-api03-` → API key. Anything else: exit 2,
  `services.claude.credential: not a Claude token or API key (expected a value starting
  sk-ant-oat01- from "claude setup-token", or sk-ant-api03-)`, never echoing the value.
- Written to `secrets/anthropic-credential` (0600, beside `github-token`); the proxy gets
  `--anthropic-credential-file ${PROXY_SECRETS_DIR}/anthropic-credential`. `reload` reads it
  again (the kind may change: the policy's `header` and the sandbox env follow at the next
  `up`; `reload` refuses a kind change with a message to run `down` and `up`), rewrites the
  file and SIGHUPs the proxy (the proxy rereads both files).
- devc-sbx never generates a token and never reads Claude Code's own login items.

### Sandbox env

- OAuth token (detected) → `CLAUDE_CODE_OAUTH_TOKEN=<claude placeholder>`, plus the OAuth env
  names pi and opencode read (step 0) when those agents are configured.
- API key (detected) → `ANTHROPIC_API_KEY=<claude placeholder>` (Claude Code, pi and opencode
  all read it; step 0 confirms).
- `CLAUDE_CONFIG_DIR=/home/vscode/.claude` set by devc-sbx (the agents Feature's value), so the
  merged-configuration check accepts the Feature's identical value; a different value anywhere
  is refused.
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
- An allowlist (config `egress.allow` without `"*"`, policy mode `allowlist`) admits the
  `anthropic.hosts` as it admits GitHub's.
- Log line: `host`, `op: "anthropic"`, `verdict`, `reason` (no header values).

### Guards

- `ownedEnvKey` adds `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`,
  `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR`, and the pi/opencode names from step 0 (refused
  always, whether or not `services.claude` is configured). The refusal reason names the Claude
  credential and its proxy.
- No warning about a mounted Claude home or a `.credentials.json` in it.

### Unchanged

- The GitHub credential, its placeholder and the per-repo rules.
- Claude homes are the user's own mounts, with no special handling (devc-sbx-workspace-modes).

## Concept boundaries

- The **GitHub placeholder** (`Policy.placeholder`, `GH_TOKEN`, `DEVC_SBX_TOKEN`) vs the
  **Claude placeholder** (`anthropic.placeholder`): never one value, never swapped on the other's
  hosts.
- `CLAUDE_CODE_OAUTH_TOKEN` (long-lived setup token) vs the `/login` OAuth credentials in
  `.credentials.json` or the host keychain (refreshing access + refresh token): only the first
  is supported, and the host's `/login` item is never read.
- `services.claude.credential` (devc-sbx config, read on the host) vs Claude Code's own `apiKeyHelper`
  setting (run inside the sandbox by Claude Code): unrelated; the sandbox's `apiKeyHelper` is
  not used.
- `ANTHROPIC_API_KEY` (`x-api-key`) vs `ANTHROPIC_AUTH_TOKEN` (`Authorization: Bearer`, for
  gateways): only the first is a supported kind here.
- The agents Feature's `claudeSeed` (links host files into `~/.claude`) is unrelated.

## Open questions (for the user)

1. **A `devc-sbx claude-token` helper?** It would run `claude setup-token` on the host and store
   the result in the macOS keychain under the devc-sbx name (`devc-sbx-claude`), so the example
   `credential` command works with no other step. Without it the README tells the user to run
   `claude setup-token` and store the token themselves. Not decided.

## Tests

- Go: host-first decisions (Claude placeholder on a GitHub host is stripped, GitHub placeholder
  on an Anthropic host is stripped, a mangled Claude placeholder is refused, a non-Anthropic
  host never sees a swap); both header forms; allowlist admits the Anthropic hosts; reload swaps
  the credential. Fixtures in `devc-sbx/schema/fixtures/anthropic/`; invalid policies (a GitHub
  host in `hosts`, a host in `egress.deny`).
- CLI: the credential sources themselves are covered by devc-sbx-config-contract's
  `tests/credential_test.ts`; here: config validation (`services.claude` accepted, unknown keys
  beside `credential`, `claude` without a Claude-using agent); kind detection (each prefix, an
  unknown one refused without echoing it); env per detected kind and per agent; `CLAUDE_CONFIG_DIR` set; the second credential file (0600) and the proxy flag;
  `reload` reads the credential again and keeps the Claude placeholder; owned env keys refused; the
  not-configured note at `up` only.

## Validation

- `go test ./...` in `devc-sbx/proxy/`;
  `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`.

## Host checks (the user)

- `claude setup-token`, stored in the keychain as `devc-sbx-claude`; the example `credential`
  command set (and once with a 0600 `file`).
- `claude` starts in a sandbox without `/login`, answers, uses tools; `env` and
  `~/.claude` hold no real token; `/status` works (or its failure is understood from step 0);
  `curl` with the placeholder to another host carries only the placeholder.
- `reload` after replacing the keychain item: the proxy uses the new token.
- (GitHub's `credential` host checks belong to devc-sbx-config-contract.)
