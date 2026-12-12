---
status: done
completed: 2026-12-07
---

# devc-sbx-config-contract — config in line with the contract

Brings `~/.config/devc-sbx/config.jsonc` in line with the agreed contract,
[design/devc-sbx-config.md](../design/devc-sbx-config.md) (the source of truth; this plan closes its
"Gaps" for egress, `read`, the GitHub credential and the starter config). Claude credential
support stays in [devc-sbx-claude-credential](devc-sbx-claude-credential.md), which reuses this
plan's credential-source module. Design: [design/devc-sbx.md](../design/devc-sbx.md).

## Decided with the user (2026-12-07)

All by reference to the contract (design/devc-sbx-config.md):

- **Egress** (contract § `egress`): `egress` is `{ allow, deny }` only. `allow` defaults to
  `["*"]`; `"*"` is any public host; a list without `"*"` is an allowlist (GitHub's hosts stay
  reachable, as the allowlist mode always did). Private addresses are never matched by a
  wildcard, `"*"` included; only an exact `host:port` in `allow` reaches one; loopback never;
  `deny` wins. `private: "allow"` (open the whole local network) is dropped.
- **Refused keys** (contract § Refused keys): `egress.mode`, `egress.private` and
  `services.github.repos.<repo>.read`, exit 2 with the contract's messages. A listed repo can
  always be fetched.
- **`credential`** (contract § `credential`, § `services.github`): exactly one of `env`, `file`,
  `command`; GitHub's default `{ "command": ["gh", "auth", "token"] }` behaves (and fails) as
  `gh auth token` always did. Read at `up` and `reload`; one token; never printed.
- **Starter config** (contract § Example): the contract's layout and keys.

Decided here (implementation choices within the contract):

- **Policy and proxy unchanged in shape.** The CLI maps the config onto today's policy file: `"*"`
  in `allow` → `egress.mode: "open"` (with `"*"` left out of the policy's `allow`), otherwise
  `"allowlist"`; `egress.private` always `"deny"` (exact `host:port` entries are the proxy's
  existing exceptions); `read: true` for every listed repo. The schema, Go loader and the
  proxy's `private: "allow"` / `read: false` handling stay (nothing writes them). The one Go
  change: the dial-time refusal no longer suggests `or set egress.private to "allow"` (the key
  is gone); shared fixtures (`schema/fixtures/egress*/cases.json`) updated to match.
- `"*"` takes no port (`"*:443"` refused, saying so); `"*"` is refused in `deny` (the allowlist
  is the way to refuse everything else) and listed at most once in `allow`.
- A `file` path is absolute or starts with `~/` (a relative path is refused at validation: it
  would depend on the directory `up` runs in). The mode check is on the host (`stat`): any group
  or other bit (`mode & 0o077`) is refused, exit 2, with `chmod 600 <path>`; missing, empty,
  not a regular file (exit 2) or several words are errors.
- `env` names a variable (`[A-Za-z_][A-Za-z0-9_]*`). Unset/empty, a missing/empty file and a
  failing/silent command are exit 3 (`EXIT.missing`, as "`gh` not logged in"); every message
  names `services.github.credential` and never the value. A failing command's first stderr
  line is shown; stdout never is.
- An explicitly written default (`{ "command": ["gh", "auth", "token"] }`) takes the same path as
  an absent key (today's `gh` messages).

## Checklist

- [x] Plan written; decisions recorded
- [x] `cli/credential.ts`: `CredentialSource`, `parseCredentialSource`, `readCredential`,
      `expandHome` (shared; Claude reuses it)
- [x] `cli/config.ts`: `egress` `{ allow, deny }` with `"*"`; `egress.mode`/`egress.private`
      and repo `read` refused; `services.github.credential` (default the `gh` command);
      `STARTER_CONFIG` rewritten
- [x] `cli/policy.ts`: the mapping; `read` always true; `policySummary` without the
      `private: "allow"` line
- [x] `cli/docker.ts` `githubCredential`; `cli/commands.ts` `up` and `reload` use it; `Deps.env`
- [x] Go: refusal hint without `egress.private`; fixtures; `go test ./...`
- [x] Tests: config, policy, credential (new), commands (env credential at `up`/`reload`, default
      `gh` at `reload`); e2e config written in the new shape (not run here)
- [x] Docs: `devc-sbx/README.md` (config example, egress, "The GitHub credential", removed keys,
      exit codes), `devc-sbx/proxy/README.md` (mapping note), design doc (example, decisions,
      sub-plans), the contract's Gaps, devc-sbx-claude-credential adopts `credential`
- [x] PLAN.md: Completed entry with host checks; "Next (devc-sbx)" line

## Existing touchpoints

- `devc-sbx/cli/config.ts` — `SandboxConfig.egress` (`{ allow, deny }`), `EGRESS_ANY`,
  `GitHubService.credential`, `DEFAULT_GITHUB_CREDENTIAL`, `REMOVED_EGRESS_KEYS`, `readRepo`
  (refuses `read`), `readGitHub`, `STARTER_CONFIG`.
- `devc-sbx/cli/credential.ts` (new) — the credential-source module.
- `devc-sbx/cli/policy.ts` — `resolvePolicy` (mapping), `PolicyRepo.read: true`,
  `Policy.egress.private: 'deny'`, `policySummary`.
- `devc-sbx/cli/docker.ts` — `githubCredential(source, host)`; `ghToken(runner)` unchanged.
- `devc-sbx/cli/commands.ts` — `Deps.env`; `up` and `reload` call `githubCredential`.
- `devc-sbx/proxy/internal/policy/egress.go` — `CheckAddr`'s message.
- `devc-sbx/schema/fixtures/egress*/cases.json` — `reason_prefix` texts.

## Contracts

### Config

As the contract. Errors (exit 2):

- `config: egress.mode: removed; "allow": ["*"] is open, a list without "*" an allowlist; remove this key`
- `config: egress.private: removed; private addresses are reached only through an exact host:port in "allow" (e.g. "host.docker.internal:5432"); remove this key`
- `config: services.github.repos["<repo>"].read: removed; a listed repo can always be fetched; remove this key`
- `config: services.github.credential…: …` for a bad shape (not an object, none or several of
  `env`/`file`/`command`, an unknown key, a bad variable name, a relative path, an empty argv).

### Credential module (`devc-sbx/cli/credential.ts`)

```ts
export type CredentialSource = { env: string } | { file: string } | {
  command: string[];
};
export interface CredentialHost {
  runner: Runner;
  home: string;
  env(name: string): string | undefined;
}
/** Config validation; exit 2 naming `key` (e.g. "services.claude.credential"). Runs nothing. */
export function parseCredentialSource(
  v: unknown,
  key: string,
): CredentialSource;
/** Reads it on the host; errors name `key`, never the value. */
export function readCredential(
  source: CredentialSource,
  key: string,
  host: CredentialHost,
): Promise<string>;
export function expandHome(path: string, home: string): string;
```

`Deps` satisfies `CredentialHost`. GitHub goes through `githubCredential(source, host)` in
`docker.ts` (the default argv → `ghToken`, else `readCredential(…, 'services.github.credential',
…)`).

### Policy (unchanged schema, version 1)

| Config                                 | Policy                                         |
| -------------------------------------- | ---------------------------------------------- |
| `egress.allow` holds `"*"`             | `egress.mode: "open"`, `allow` = the rest      |
| `egress.allow` without `"*"` (or `[]`) | `egress.mode: "allowlist"`, `allow` = the list |
| —                                      | `egress.private: "deny"` always                |
| `egress.deny`                          | `egress.deny`                                  |
| a listed repo                          | `read: true`                                   |

## Concept boundaries

- The config's `egress` (`allow` with `"*"`, `deny`) vs the policy's `egress` (`mode`, `private`,
  `allow`, `deny`): the policy keeps its keys; only the CLI's mapping knows `"*"`.
- `credential` (where the host reads a service's credential) vs the credential file
  (`secrets/github-token`, what the proxy reads) vs the placeholder (what the sandbox holds).
- `readCredential` (any service's source) vs `ghToken` (the `gh` default with its own messages).

## Validation

`cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`: 131
passed, 3 ignored (e2e, gated). `cd devc-sbx/proxy && go test ./...`: pass.

## Implementation notes

- Follow-up (2026-12-07): `services.github.unlisted` cut (refused, exit 2); repos not listed
  follow `egress` (the policy's `unlisted` derived: `"anonymous"` with `"*"`, `"refuse"` with an
  allowlist); schema and proxy unchanged.

## Host checks (the user)

1. Edit `~/.config/devc-sbx/config.jsonc`: remove `egress.mode` and `egress.private` if present
   (to keep an allowlist, drop `"mode": "allowlist"` and keep `allow` without `"*"`; to keep
   open egress, put `"*"` in `allow` or remove `allow`), and any repo's `"read"`. `up` names any
   left over (exit 2).
2. `devc-sbx up` in `~/code-sbx` with the defaults: `policy:` lines show `other sites: open`
   and `this machine and local network: refused`; a push works as before.
3. `"credential": { "env": "GH_SBX_TOKEN" }` under `services.github`: with
   `GH_SBX_TOKEN=$(gh auth token) devc-sbx up` the sandbox starts and pushes; with the variable
   unset, `up` fails with `services.github.credential: the environment variable GH_SBX_TOKEN is
   not set in this terminal…` (exit 3).

## Outcome

config in line with the contract
([design/devc-sbx-config.md](../design/devc-sbx-config.md), 2026-12-07). `egress` is
`{ allow, deny }`: `allow` defaults to `["*"]` (any public host); a list without `"*"` is an
allowlist (GitHub stays reachable); private addresses only through an exact `host:port`;
`deny` wins. The CLI maps it onto the unchanged policy file (`"*"` → mode `open`, else
`allowlist`; `private` always `deny`; `read: true` for every listed repo); the proxy's only
change is its refusal hint (no more `or set egress.private to "allow"`), shared fixtures to
match. `egress.mode`, `egress.private` and a repo's `read` are exit 2 with the contract's
messages (`private: "allow"` is gone). `services.github.credential`: one of `env`, `file`
(`~` expands; refused with `chmod 600 <path>` when group/others have any bit) or `command`
(argv, no shell); default `gh auth token` with its old messages; read at `up` and `reload`;
one token; never printed. Shared module `devc-sbx/cli/credential.ts` for
devc-sbx-claude-credential (whose plan now adopts `credential`, kind from the prefix). Starter
config, README ("The GitHub credential"), design doc and the contract's Gaps updated. Deno
tests 131 pass (3 e2e ignored); Go tests pass. **Still to run by the user:** edit
`~/.config/devc-sbx/config.jsonc` — remove `egress.mode` and `egress.private` if present (an
allowlist keeps `allow` without `"*"`; open egress is `"*"` in `allow` or no `allow`), and
any repo's `"read"`; `up` in `~/code-sbx` with the defaults works (`other sites: open`, local
network refused, a push works); `"credential": { "env": "GH_SBX_TOKEN" }` under
`services.github`: `GH_SBX_TOKEN=$(gh auth token) devc-sbx up` works, and with the variable
unset `up` fails naming `services.github.credential` and `GH_SBX_TOKEN` (exit 3).
