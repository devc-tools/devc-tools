---
status: done
completed: 2026-12-07
---

# devc-sbx-claude-credential — the Claude credential only in the proxy

**Done (2026-12-07).** The capture pass (step 0) set the hosts, headers, env names and placeholder
shape; built as in Contracts; host checks open (end).

Today Claude Code in a sandbox logs in with `/login`, and its OAuth token sits in
`~/.claude/.credentials.json` inside the sandbox — in the agents Feature's per-sandbox
`~/.claude` volume, or in a Claude home the user mounts. The agent can read it and send it
anywhere: the one exception to threat model item 1 ("no real credential enters the sandbox").
A shared Claude home makes it worse: every sandbox can read the token.

This plan applies the GitHub pattern to Claude: `up` reads the credential on the host from
`services.claude.credential` (an env variable, a file or a command; the config contract,
[design/devc-sbx-config.md](../design/devc-sbx-config.md)) and gives it only to the proxy; the sandbox gets a placeholder; the proxy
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

## Decided with the user (2026-12-07)

- **No `devc-sbx claude-token` helper** (the open question, closed). The README says: run
  `claude setup-token`, save the token in a 0600 file (or an env variable), and set
  `services.claude.credential` to `{ "file": "..." }` (or `{ "env": "..." }`); a `command`
  (keychain, password manager) is the alternative.
- Config per the contract: `services.claude.credential` is exactly one of `env` / `file` /
  `command`, through `credential.ts`; no `type`, `auth` or `credentialCommand`; the kind (OAuth
  token or API key) from the prefix. No default; unset, `up` prints the one note line.
- **Folded-in fix**: `up` on a sandbox that is already running reports "already up" without
  reading any credential (GitHub's included); today it reads them first.

## Adopted from the config contract (2026-12-07)

The config contract ([design/devc-sbx-config.md](../design/devc-sbx-config.md), § `credential` and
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

- [x] Step 0: capture pass (below); findings written into this plan; Contracts updated
- [x] The user's answer to the open question (the `claude-token` helper) recorded: no helper
- [x] Config: `services.claude` with `credential` (Contracts; validated by
      `parseCredentialSource`), accepted under `services`; starter config comment in the
      Services section after `github`
- [x] GitHub's `credential` and the shared credential-source module: done by
      devc-sbx-config-contract (`devc-sbx/cli/credential.ts`)
- [x] CLI: read `services.claude.credential` with `readCredential` at `up` and `reload`; detect
      its kind from the prefix; `secrets/anthropic-credential` beside
      `github-token`; the placeholder in the sandbox env (every env name for the configured
      agents); `--anthropic-credential-file` for the proxy; the not-configured note
- [x] Policy: the credential's placeholder, kind and hosts (schema version bump; Contracts)
- [x] Proxy: MITM the Anthropic hosts; swap the placeholder in the credential's header only
      there; strip it elsewhere on MITM hosts; log lines
- [x] Proxy: an allowlist (config `egress.allow` without `"*"`; policy mode `allowlist`) admits
      the Anthropic hosts when the credential is set
- [x] Guards: owned env keys (`CLAUDE_CONFIG_DIR` set by devc-sbx to the agents Feature's value)
- [x] Shared fixtures and Go tests; CLI tests
- [x] README: "Claude without a login" (creating the token, storing it, `credential` examples:
      keychain command, 0600 file, env); the Claude home section points at the token's absence
- [x] Design doc: Sub-plans row, threat model item 1 (no exception), "Later" entry removed
- [x] Folded in: `up` on a running sandbox says "already up" without reading any credential
- [x] The contract's Gaps (Claude items removed); PLAN.md (Completed, host checks)

## Step 0: capture pass (done 2026-12-07)

Done in the dev container, never with the user's Claude login: Claude Code 2.1.337 (the native
build, `~/.local/share/claude/versions/2.1.337`, a Bun binary whose bundled JS was read with
`strings`; names below are the minified ones, so they locate code in this build only), pi 1.7.0
(`@earendil-works/pi-ai`) and opencode 1.19.6 (Bun binary, read the same way). Runs: `claude -p
"hi" </dev/null` under `env -i` with `HOME` and `CLAUDE_CONFIG_DIR` set to empty scratch dirs,
no real credential variable, a fake token in the variable under test, and `HTTPS_PROXY` at a
local logger that recorded `CONNECT host:port` only (no TLS interception; first refusing every
CONNECT, then tunnelling). Interactive screens, `/status`, `/usage`, WebFetch and `claude
update` were not run (they need a real token or a TTY): those are host checks below.

1. **Hosts the credential goes to.** Every run (OAuth and API key, with and without the real
   prefix) connected only to `api.anthropic.com:443` (8–9 connections: inference plus start-up
   calls), plus `http-intake.logs.us5.datadoghq.com:443` in the API-key runs (Claude Code's error
   telemetry; it carries no Anthropic credential, and is a tunnelled host where a placeholder
   would be worthless anyway). Source: `BASE_API_URL: "https://api.anthropic.com"` (the OAuth
   config object with `TOKEN_URL`, `ROLES_URL`, `API_KEY_URL`), and the `/api/oauth/…` and
   `/api/claude_cli/…` endpoints all hang off `BASE_API_URL`; no `https://claude.ai/api…` call
   other than desktop-download redirects. Other credential-bearing hosts found in the source,
   none needed here: `platform.claude.com/v1/oauth/token` (`/login`'s code exchange and refresh;
   a setup token never refreshes), `mcp-proxy.anthropic.com` (`MCP_PROXY_URL`, claude.ai
   connectors over the OAuth bearer: needs scopes a setup token lacks, and API keys cannot use
   it: "claude.ai MCP proxy is not available on third-party providers"). `ANTHROPIC_BASE_URL`
   redirects every API call (and the credential) to another host: an owned env key.
   **Decision: the credential's hosts are `["api.anthropic.com"]` only.**
2. **Headers.** OAuth token: `Authorization: Bearer <token>` with `anthropic-beta:
   oauth-2025-04-20` (constant `uh`/`_4n = "oauth-2025-04-20"`; e.g. the bootstrap call builds
   `{Authorization:`Bearer ${S}`,"anthropic-beta":uh}`, else `{"x-api-key":z}`). API key:
   `x-api-key: <key>`. `ANTHROPIC_AUTH_TOKEN` is `Authorization: Bearer` without the beta header
   (gateways). Nothing in query, body or cookie for these kinds (`sk-ant-sid…` session keys go in
   a `Cookie`, a different, unsupported credential).
3. **Local format checks.** Neither kind is refused locally: `CLAUDE_CODE_OAUTH_TOKEN=devcsbx_…`
   and `ANTHROPIC_API_KEY=devcsbx_…` (no prefix) were sent and got the server's 401. But code
   branches on the prefix: Claude Code's `isAnthropicOAuthToken = (e) => e.startsWith("sk-ant-oat")`
   (and `CLAUDE_CODE_OAUTH_TOKEN?.startsWith("sk-ant-oat")` in host paths), its API-key telemetry
   (`e.startsWith("sk-ant-") && e.slice(7,10)==="api"`, else `non_sk_ant`), pi's
   `isOAuthToken(apiKey) = apiKey.includes("sk-ant-oat")` (OAuth → Bearer plus Claude Code
   identity headers; anything else → `x-api-key`), and the server answers a prefix-less bearer
   with "Invalid bearer token" but an `sk-ant-oat01-` one with "OAuth access token is invalid".
   **Decision: the placeholder carries the real prefix**: `sk-ant-oat01-devcsbx_<40 base62>` or
   `sk-ant-api03-devcsbx_<40 base62>` (Contracts → Placeholder). Prefixes confirmed:
   `sk-ant-oat01-` (setup token; the secret scanner's `anthropic-oauth-token` rule
   `sk-ant-(?:oat|ort)…`), `sk-ant-api03-` (Console key; scanner rule
   `sk-ant-api03-[a-zA-Z0-9_\-]{93}AA`). The kind is detected from these prefixes; no `type` key
   is needed.
4. **Missing or rejected token.** `-p` with a rejected OAuth token prints `Failed to
   authenticate. API Error: 401 OAuth access token is invalid.` and exits 1; with a rejected API
   key `Invalid API key · Fix external API key`, exit 1. No fallback to a login file was tried
   (the Claude home was empty). Source: with an env token a 401 may wait
   `CLAUDE_CODE_OAUTH_401_WAIT_MS` for a "rotated env token" (zero by default here: the run failed
   at once). What `/login` does with an env token set: unverified (host check).
5. **Precedence** (source, `ll()` / `zxi()`, the auth-token source): `apiKeyHelper` in `--bare`
   mode, then `ANTHROPIC_AUTH_TOKEN`, then `CLAUDE_CODE_OAUTH_TOKEN`, then the token file
   descriptors, then `apiKeyHelper`, then a profile, then the claude.ai login
   (`.credentials.json`) last. So an env setup token wins over a mounted Claude home's login, and
   `ANTHROPIC_AUTH_TOKEN` would win over the placeholder: it must be an owned key. For an API key
   alongside a claude.ai login, which one an interactive session uses (Claude Code asks about a
   new `ANTHROPIC_API_KEY`, below): unverified (host check).
6. **Refresh.** An env `CLAUDE_CODE_OAUTH_TOKEN` is used as-is: refreshing needs
   `CLAUDE_CODE_OAUTH_REFRESH_TOKEN` plus `CLAUDE_CODE_OAUTH_SCOPES` (source: "CLAUDE_CODE_OAUTH_SCOPES
   is required when using CLAUDE_CODE_OAUTH_REFRESH_TOKEN"), which devc-sbx never sets. No run
   contacted `platform.claude.com`. The API-key path made no non-API Anthropic call.
7. **Scope of a setup token.** Source: "env-var and setup-token sessions default to
   user:inference only". So inference works; features needing `user:profile`,
   `user:mcp_servers` and the like (claude.ai connectors, Claude in Chrome, profile-based plan
   and usage display) do not. Which screens (`/status`, `/usage`) show what with it: host check.
8. **Onboarding.** Not observable without a TTY: host check. Source facts: `~/.claude.json`
   (under `CLAUDE_CONFIG_DIR`) is per sandbox, so the theme and folder-trust screens come back in
   each new sandbox (as today); a new `ANTHROPIC_API_KEY` is asked about once interactively and
   the answer kept in `customApiKeyResponses` (a truncated form of the key), so the stable
   per-sandbox placeholder is asked about once per sandbox.
9. **pi and opencode.**
   - pi (`pi-ai/dist/providers/anthropic.js`, `env-api-keys.js`): reads `ANTHROPIC_AUTH_TOKEN`
     first (as `Authorization: Bearer`), then `ANTHROPIC_OAUTH_TOKEN`, then `ANTHROPIC_API_KEY`;
     the header follows the value (`includes("sk-ant-oat")` → Bearer with Claude Code's OAuth
     headers, else `x-api-key`); host `https://api.anthropic.com`; no local format refusal.
     **Confirmed: pi gets `ANTHROPIC_OAUTH_TOKEN` (OAuth kind) or `ANTHROPIC_API_KEY` (API-key
     kind).**
   - opencode 1.19.6: the Anthropic provider's env is `["ANTHROPIC_API_KEY"]` (`x-api-key`, via
     `@ai-sdk/anthropic` and the Anthropic SDK, which also reads `ANTHROPIC_AUTH_TOKEN` and
     `ANTHROPIC_BASE_URL`); no env name for an OAuth token (its Claude Pro/Max login is its own
     auth file); no `sk-ant-` check. **Confirmed: opencode gets `ANTHROPIC_API_KEY` for the
     API-key kind; nothing for the OAuth kind** (it keeps its own login, as today).
   - Hosts and headers seen in their own runs: not run (source only); a host check.

- **TLS trust**: Claude Code's native build reads `NODE_EXTRA_CA_CERTS` ("CA certs: Appended extra
  certificates from NODE_EXTRA_CA_CERTS") and the system store paths, both of which the sandbox
  already has for the proxy CA.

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

## Contracts (as built 2026-12-07)

### Config (`~/.config/devc-sbx/config.jsonc`)

As the contract (design/devc-sbx-config.md § `services.claude`):

```jsonc
"services": {
  "github": { … },
  "claude": {
    "credential": { "file": "~/.config/devc-sbx/claude-token" }
    // or { "env": "CLAUDE_SBX_TOKEN" }, or { "command": ["security", "find-generic-password", "-s", "devc-sbx-claude", "-w"] }
  }
}
```

- `services.claude` optional (`SandboxConfig.services.claude?: { credential }`). Absent: each
  sandbox keeps its own login; when `agents` includes `"claude"`, `"pi"` or `"opencode"`, `up`
  (only) prints
  `claude: not configured (services.claude); each sandbox keeps its own Claude login (see "Claude without a login" in the README)`.
- `credential` is the block's only key and required (`config: services.claude.credential:
  missing; …`); validated by `parseCredentialSource(v, "services.claude.credential")`; any other
  key: `config: services.claude.<key>: unknown key` (exit 2). A top-level `claude` is an unknown
  key.
- Refused (exit 2) unless `agents` includes one of `CLAUDE_AGENTS` (`config.ts`: `claude`, `pi`,
  `opencode`): `config: services.claude: no agent uses it; …`.
- With `services.claude`, an `egress.deny` entry covering `api.anthropic.com` on 443 (exact,
  `*.` suffix, no port or `:443`) is refused: `config: egress.deny[<i>]: "<entry>" covers
  api.anthropic.com, which carries the Claude credential (services.claude); …`.

### Reading the credential (`up`, `reload`) — `devc-sbx/cli/claude.ts`

```ts
export type ClaudeKind = 'oauth' | 'api-key';
export const CLAUDE_KEY = 'services.claude.credential';
export function claudeKind(value: string): ClaudeKind; // exit 2, value never echoed
export function readClaudeCredential(
  source: CredentialSource,
  agents: readonly string[],
  host: CredentialHost,
): Promise<{ value: string; kind: ClaudeKind }>;
export function generateClaudePlaceholder(kind: ClaudeKind): string;
export function placeholderKind(placeholder: string): ClaudeKind;
export function anthropicPolicy(placeholder: string): PolicyAnthropic;
export function claudeEnv(
  kind: ClaudeKind,
  placeholder: string,
  agents: readonly string[],
): Record<string, string>;
```

- `readCredential(source, "services.claude.credential", deps)`, with the module's errors as they
  are; then the kind: `sk-ant-oat01-` → `oauth`, `sk-ant-api03-` → `api-key`; anything else exit
  2, `services.claude.credential: not a Claude token or API key (expected a value starting
  sk-ant-oat01- from "claude setup-token", or sk-ant-api03-)`.
- An `oauth` token with neither `claude` nor `pi` in `agents` (only opencode) is exit 2: opencode
  reads no OAuth token from the environment.
- `up`: read (GitHub's, then Claude's) only after the "already up" check and before anything is
  removed or started. Written to `secrets/anthropic-credential` (0600, beside `github-token`;
  `StatePaths.anthropicCredential`); removed when `services.claude` is not set. The proxy always
  gets `--anthropic-credential-file /run/devc-sbx/anthropic-credential`.
- `reload`: reads it again and rewrites the file (the proxy rereads both files on SIGHUP). The
  Claude placeholder is kept (from the old policy's `anthropic.placeholder`). A change of kind,
  or adding or removing `services.claude`, is refused before anything is written (exit 2):
  `services.claude.credential: the sandbox was started with <a "claude setup-token" token | a
  Console API key | no Claude credential> and the config now gives <…>; run "devc-sbx down" and
  "devc-sbx up" to change it`.
- devc-sbx never generates a token and never reads Claude Code's own login items.

### Sandbox env (`sandboxEnv(placeholder, claude?)`)

- Always: `CLAUDE_CONFIG_DIR=/home/vscode/.claude` (the agents Feature's value).
- `oauth`: `CLAUDE_CODE_OAUTH_TOKEN` (if `claude` in agents) and `ANTHROPIC_OAUTH_TOKEN` (if
  `pi`) = the Claude placeholder.
- `api-key`: `ANTHROPIC_API_KEY` = the Claude placeholder (if any of `claude`, `pi`, `opencode`).
- No `.credentials.json` is written; the sandbox never sees the real value.

### Placeholder

- Its own value per sandbox, kept across `reload`: the kind's real prefix, then `devcsbx_` and 40
  base62 (`sk-ant-oat01-devcsbx_<40>` / `sk-ant-api03-devcsbx_<40>`; `CLAUDE_PLACEHOLDER_RE`).
  The prefix is there because Claude Code and pi branch on `sk-ant-oat` (step 0, item 3).

### Policy (`policy.json`, schema `devc-sbx/schema/policy.schema.json`)

```json
"version": 2,
"anthropic": {
  "placeholder": "sk-ant-oat01-devcsbx_…",
  "header": "authorization-bearer",   // or "x-api-key" (placeholder sk-ant-api03-…)
  "hosts": ["api.anthropic.com"]
}
```

- `version` 1 or 2; the CLI writes 2 only with an `anthropic` block (so a proxy from before
  version 2 still reloads a policy without one); `anthropic` needs version 2.
- `anthropic` keys all required; `header` matches the placeholder's prefix; `hosts` non-empty,
  unique, lower-case `*.anthropic.com` names (so never a GitHub host), none covered by
  `egress.deny` on 443 (a hand check in the CLI's `policyProblems` and the Go loader).
- Fixtures: `schema/fixtures/anthropic/`, `schema/fixtures/anthropic-api-key/` (cases: `host`,
  the host-first `credential` (`github` / `anthropic` / `none`), plain `egress` verdict on 443);
  invalid: `schema/invalid/anthropic-*.json`.
- The CLI's schema validator (`schema.ts`) gained `else`, `minItems`, `uniqueItems`.

### Proxy

- `--anthropic-credential-file <path>` (default `/run/devc-sbx/anthropic-credential`), read only
  when the policy has `anthropic`; a value without the prefix `header` needs is refused (logged;
  injection refused). Missing or empty: requests carrying the placeholder get 503.
- `Policy.CredentialFor(host)` (`github` / `anthropic` / `none`) is the host-first decision in
  `handleConnect`: GitHub's hosts → `ghHandler`, the `anthropic.hosts` (port 443 only) →
  `anthropicHandler`, else egress → tunnel.
- `anthropicHandler`: strips the GitHub placeholder (Authorization, x-api-key); the Claude
  placeholder exactly in its own header (one value; `Bearer <ph>` or `x-api-key: <ph>`) becomes
  the real credential; any other mention in `Authorization` or `x-api-key` is 403
  `{"type":"error","error":{"type":"permission_error","message":"devc-sbx: …"}}`; anything else is
  forwarded unchanged (no other filtering). A host a reload took out of `anthropic.hosts`
  mid-connection is judged by egress and forwarded with nothing swapped.
- `ghHandler` and plain HTTP strip the Claude placeholder from `Authorization` and `x-api-key`.
- `DecideEgress`: an allowlist admits the `anthropic.hosts` (plain HTTP; CONNECTs to them never
  get there).
- `SetPolicy(p, token, anthropic)`, `Options.Anthropic`.
- Log: `op: "anthropic"`, `verdict`, `reason` (`credential injected`, `no Claude credential`,
  `the Claude placeholder in another form`); no header values.

### Guards (`user_devcontainer.ts`)

- `ownedEnvKey` adds, in any case: `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`,
  `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_OAUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR`
  (refused whether or not `services.claude` is set), with the reason `devc-sbx sets this variable
  itself (the Claude credential stays in the proxy, which swaps its placeholder on
  api.anthropic.com; the Claude home is /home/vscode/.claude)`.
- A Feature's `containerEnv` owned key passes when devc-sbx wrote exactly that value (the agents
  Feature's `CLAUDE_CONFIG_DIR`); any other value is refused, as for the image's metadata.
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

## Open questions

None. (The `devc-sbx claude-token` helper: not built, decided 2026-12-07.)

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

## Implementation notes (2026-12-07)

Decided while building, unattended:

- **Hosts: `api.anthropic.com` only.** `mcp-proxy.anthropic.com` (claude.ai connectors) and
  `platform.claude.com` (`/login`'s token endpoint) also receive OAuth credentials in Claude
  Code, but a setup token is inference-only and never refreshes, and an API key cannot use the
  connectors: intercepting them would add MITM surface for nothing. They stay ordinary hosts.
- **The placeholder carries the real prefix** (`sk-ant-oat01-devcsbx_…`), never the GitHub one;
  the policy and proxy check that `header` matches it, and the proxy refuses a credential file
  whose prefix does not match the header (a key never goes out as a bearer token, nor the
  reverse).
- **The policy schema restricts `anthropic.hosts` to `*.anthropic.com` names**, so even a
  hand-edited policy cannot send the Claude credential to another host.
- **Policy version**: 2 only when the `anthropic` block is present, else 1, so a proxy built before
  this plan still accepts a `reload` of a sandbox without Claude (a sandbox with Claude needs the
  new proxy, which `up` builds from the source hash anyway).
- **`reload` refuses adding or removing `services.claude`**, as a kind change: the sandbox's env
  is fixed at `up`.
- **opencode with a setup token**: opencode reads no OAuth token from the environment; with only
  opencode in `agents` a setup token is refused at `up` (exit 2, saying to use an API key); with
  other agents opencode simply keeps its own login.
- **`CLAUDE_CONFIG_DIR` is always set** (the agents Feature's `/home/vscode/.claude`), whether or
  not the Feature or `services.claude` is there, so the merged-configuration check has one rule;
  the Feature's identical declaration passes, any other value anywhere is refused.
- **The Claude env keys are owned in any case** (`anthropic_api_key` too), stricter than
  `GH_TOKEN`'s exact match, since the Anthropic SDK and the agents read several spellings.
- **Proxy refusals on the Anthropic host** use Anthropic's error JSON (`permission_error`; 503
  `api_error` for a missing credential; 400 `invalid_request_error` for a Host mismatch).
- **Not done**: the agent note (`/etc/claude-code/CLAUDE.md`) does not mention the Claude
  placeholder; Claude Code shows its own 401/403 messages, which name `devc-sbx:`.

Validation: `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task
test`: 141 passed, 4 ignored (gated e2e, one new: `services.claude` with a fake or real token).
`cd devc-sbx/proxy && go vet ./... && go test ./...`: pass (new: `TestAnthropicThroughProxy`,
`TestReadAnthropic`, the `anthropic*` fixtures and invalid policies).

## Host checks (the user)

Marked **(real token)** where only a real setup token can show it (the capture pass used fake
ones).

1. Create the token: `claude setup-token`; save it in `~/.config/devc-sbx/claude-token`
   (`chmod 600`) and add `"claude": { "credential": { "file": "~/.config/devc-sbx/claude-token" } }`
   under `services`. `devc-sbx down && devc-sbx up` in `~/code-sbx`: the summary shows
   `claude: setup token held by the proxy, used on api.anthropic.com`.
2. **(real token)** `claude` starts in the sandbox without `/login`, answers and uses tools; `env`
   shows `CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat01-devcsbx_…` only; `~/.claude` holds no
   `.credentials.json`.
3. **(real token)** First run in a new sandbox: which onboarding screens appear (theme, folder
   trust; login should not) — step 0 item 8.
4. **(real token)** `/status`, `/usage` (or `/cost`), `/model`: which work with an
   inference-only token and what the others say (step 0 item 7).
5. **(real token)** With a mounted Claude home that still has an old `/login`: the env token is
   used (step 0 item 5), then delete that `.credentials.json`.
6. `curl -H "Authorization: Bearer $CLAUDE_CODE_OAUTH_TOKEN" https://example.com` from the
   sandbox carries only the placeholder (tunnelled); `curl -H "x-api-key:
   $CLAUDE_CODE_OAUTH_TOKEN" https://api.anthropic.com/v1/models` gets the proxy's 403.
7. `reload` after replacing the token in the file: the proxy uses the new one (the proxy log
   shows a reload; a request still works).
8. Optional, **(real key)**: a Console API key (`sk-ant-api03-…`) instead: `ANTHROPIC_API_KEY` is
   the placeholder; Claude Code asks once per sandbox whether to use this API key (step 0 item
   8); `reload` with a setup token in its place is refused until `down`/`up`.
9. Optional: pi with the same token (`ANTHROPIC_OAUTH_TOKEN`), opencode with an API key — their
   requests reach `api.anthropic.com` only (proxy log `op: "anthropic"`).
10. The e2e: `DEVC_SBX_E2E=1 DEVC_SBX_E2E_REPO=<owner>/<repo> deno task test` (optionally
    `DEVC_SBX_E2E_CLAUDE_TOKEN=<token>`): includes the new `services.claude` test.
11. If `devc.jsonc` sets any of `CLAUDE_CONFIG_DIR`, `ANTHROPIC_*`, `CLAUDE_CODE_OAUTH_TOKEN`
    (e.g. a shared Claude home elsewhere than `/home/vscode/.claude`), `up` now refuses it: mount
    the home on `/home/vscode/.claude` instead.

## Outcome

the Claude credential only in
the proxy (2026-12-07). Capture pass first, in the dev container with fake tokens only (Claude
Code 2.1.337's bundled source, pi 1.7.0, opencode 1.19.6; isolated `claude -p` runs behind a
CONNECT logger): the credential goes to `api.anthropic.com` only (setup token as
`Authorization: Bearer` + `anthropic-beta: oauth-2025-04-20`, API key as `x-api-key`); nothing
refuses a value locally, but Claude Code and pi branch on `sk-ant-oat`, so the placeholder
carries the real prefix; pi reads `ANTHROPIC_OAUTH_TOKEN`/`ANTHROPIC_API_KEY`, opencode only
`ANTHROPIC_API_KEY`; an env setup token wins over a `.credentials.json` and is inference-only.
Built: `services.claude.credential` (env, file or command through `credential.ts`; no default;
kind from `sk-ant-oat01-`/`sk-ant-api03-`; needs claude, pi or opencode in `agents`; its host
never in `egress.deny`); `up`/`reload` write `secrets/anthropic-credential` (0600) for the
proxy's `--anthropic-credential-file`; the sandbox gets an own placeholder
(`sk-ant-oat01-devcsbx_…`) in `CLAUDE_CODE_OAUTH_TOKEN`/`ANTHROPIC_OAUTH_TOKEN` or
`ANTHROPIC_API_KEY`; `reload` keeps it and refuses a kind change (or adding/removing the
block); unset, `up` prints one note line. Policy version 2 adds `anthropic { placeholder,
header, hosts }` (written only with it; hosts `*.anthropic.com` only); the proxy decides host
first (`CredentialFor`), MITMs `api.anthropic.com` and swaps the exact placeholder in its own
header there only (other forms 403 in Anthropic's error shape), strips the GitHub placeholder
there and the Claude one on GitHub hosts and plain HTTP; an allowlist admits the host. Owned env
keys: the Claude/Anthropic names and `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR` (always
`/home/vscode/.claude`; the agents Feature's equal value passes). Folded in: `up` on a running
sandbox says "already up" without reading any credential. No `devc-sbx claude-token` helper
(user, 2026-12-07). README "Claude without a login", proxy README, design doc (threat model
item 1 has no exception), the contract's Gaps (none left). Deno tests 141 pass (4 e2e
ignored); Go tests pass. **Still to run by the user** (plan § Host checks; "real token" ones
only a real setup token can show): `claude setup-token` into
`~/.config/devc-sbx/claude-token` (`chmod 600`), `"claude": { "credential": { "file": … } }`
under `services`, `down`/`up`; claude works without `/login`, env holds only the placeholder,
no `.credentials.json`; first-run screens, `/status` and `/usage` with a setup token; a mounted
Claude home with an old login; `reload` after replacing the token; the e2e; and a `devc.jsonc`
that sets `CLAUDE_CONFIG_DIR` or `ANTHROPIC_*` is now refused (mount a Claude home on
`/home/vscode/.claude`).
