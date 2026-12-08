# devc-sbx config — the contract

The shape of `~/.config/devc-sbx/config.jsonc`, agreed with the user (2026-12-07) as a UX
contract: the target, not a description of today's code. Plans that add or change a key conform to
this file, and change it here first. Where the code differs today, "Gaps" (end) lists it.

Principles:

- **Few concepts.** A setting exists for a concrete need; features without one are cut (as
  `unsafe` and the git audit were).
- **Sandbox settings, then services.** Sandbox settings first, alphabetical. Then `services`: one
  block per service whose credential the proxy holds, `github` first, the rest alphabetical.
  Inside a block, keys in the order a user sets them.
- **Each service: provide a credential, plus that service's rules.** How the credential is used
  (sandbox env names, headers, hosts) is devc-sbx's business and never appears in the config.
- **No secrets in the file.** It names where a credential comes from, never the credential.
- **The file is host-only.** The sandbox cannot read or change it; nothing in the sandboxed
  folder is read as configuration.
- **Removed and moved keys are refused** (exit 2) with a message saying what to do; no silent
  migration.

## Example

```jsonc
{
  "agents": ["claude"],
  "egress": { "allow": ["*"], "deny": [] },
  "git": { "name": "Your Name", "email": "you@example.com" },
  "image": "mcr.microsoft.com/devcontainers/base:ubuntu",
  "workspace": { "target": "/workspaces", "maxRepos": 500 },

  "services": {
    "github": {
      "credential": { "command": ["gh", "auth", "token"] },
      "repos": {
        "owner/repo": {
          "push": [
            { "branch": "*", "force": true },
            { "branch": "main", "default": true }
          ],
          "tags": [{ "tag": "v*" }],
          "workflows": false
        },
        "owner/other": {}
      }
    },
    "claude": {
      "credential": { "file": "~/.config/devc-sbx/claude-token" }
    },
    "jira": {
      "credential": { "file": "~/.config/devc-sbx/jira-token" },
      "site": "yourcompany.atlassian.net",
      "email": "you@example.com",
      "write": false
    }
  }
}
```

Every key is optional; an empty `{}` is a valid config (GitHub through `gh auth token`, no repos
listed: public repos can be cloned without a credential, others are refused).

## Sandbox settings

### `agents`

Agent CLIs to install: any of `"claude"`, `"copilot"`, `"pi"`, `"opencode"`. Default
`["claude"]`. Listed once each.

### `egress`

What the sandbox may reach besides the services (the services' hosts are always reachable, and
governed by their own rules).

- `allow`: hosts the sandbox may reach. Entries are `host` or `host:port`; `*.` wildcards a
  subdomain; `"*"` means any public host. Default `["*"]`. A list without `"*"` is an allowlist.
- `deny`: hosts always refused, whatever `allow` says. Default `[]`.
- **Private addresses** (this machine, `host.docker.internal`, the Docker networks, the LAN,
  link-local and cloud metadata) are never matched by a wildcard, `"*"` included, and are classed
  by the address actually dialed (DNS rebinding cannot reach them). Only an `allow` entry with an
  exact host **and** a port reaches one: `"host.docker.internal:5432"`. Loopback is never
  reachable.

### `git`

The commit identity in the sandbox: `{ "name", "email" }`. Default: `user.name` and `user.email`
from your own git config, read at `up`. Each key overrides one.

### `image`

The base image. Default `"mcr.microsoft.com/devcontainers/base:ubuntu"`.

### `workspace`

Where the workspace is in the sandbox. Whether it is a folder of yours or a Docker volume is not
a setting: it is the sandbox's, chosen when `up` creates it (`devc-sbx up PATH`: that folder is
mounted, repos present at `up` have their git config, hooks and worktree links read-only, and
anything the agent writes lands on your machine; `devc-sbx up`: a Docker volume of the sandbox's
own, filled by cloning inside, and nothing the agent writes reaches your machine).

- `target`: where it is in the sandbox. Default `"/workspaces"` (matches devc, so agent sessions
  keyed by path match). An absolute path outside the system and home trees, or `"host"`: the
  folder at its own path (a sandbox on a folder only; `up` refuses it for a volume sandbox). With
  a path, worktree links must be relative; `up` turns relative worktrees on in each repo.
- `maxRepos`: the most repos and worktrees `up PATH` freezes in a folder; more is refused. A
  whole number, 1 or more; default `500`.

## Services

Every service block has the same `credential`, then its own rules.

### `credential` (every service)

Where `up` and `reload` read the credential, on your machine. Exactly one of:

- `"env": "NAME"` — an environment variable of the terminal `up`/`reload` runs in. Error when
  unset or empty.
- `"file": "path"` — a file; `~` expands. Refused (exit 2, with the `chmod 600 <path>` to run)
  when readable or writable by group or others; error when missing or empty.
- `"command": ["prog", "arg", …]` — run without a shell (no `~` or variable expansion); its
  stdout is the credential. For a keychain (macOS `security find-generic-password … -w`, Linux
  `secret-tool lookup …`) or a password manager's CLI. Error on a non-zero exit or empty output;
  stdout is never printed.

The value must be a single token (no whitespace after trimming). It is never written to the
config, never printed, and reaches only the proxy; the sandbox gets a placeholder. The kind of
credential, where a service has more than one, is detected from the value (see `claude`).

### `services.github`

- `credential`: default `{ "command": ["gh", "auth", "token"] }`.
- `repos`: the repos the sandbox may use, `"owner/repo": { … }`. A listed repo can be fetched
  with your credential. Per repo:
  - `push`: rules; none means no pushes. `{ "branch": "<glob>", "force"?, "delete"? }`. `"*"`
    matches every branch except the default branch, which needs a rule naming it with
    `"default": true`. `force` allows non-fast-forward pushes, `delete` deleting the branch.
  - `tags`: `{ "tag": "<glob>", "force"?, "delete"? }`; creating is allowed by a matching rule,
    `force` moving, `delete` removing.
  - `workflows`: `false` (default) refuses a push bringing a new version of anything under
    `.github/workflows/` or `.github/actions/`; `true` allows it.
  - Later (devc-sbx-gh-api): `api` rules for the GitHub API.
- **Repos not listed** (no setting; cut 2026-12-07): follow `egress`. With `"*"` in
  `egress.allow`, public ones can be cloned and fetched without your credential, as any public
  site can be reached (their archives on `codeload.github.com` already can); with an allowlist,
  they are refused. Private ones fail either way, and pushes to them are always refused.

### `services.claude`

- `credential`: no default; without it each sandbox keeps its own Claude login (`up` says so
  once). A long-lived token from `claude setup-token` or a Console API key; devc-sbx tells which
  from its prefix (`sk-ant-oat01-` / `sk-ant-api03-`, confirmed by the
  devc-sbx-claude-credential capture pass; anything else is refused, exit 2). Used by every
  configured agent that talks to Anthropic and can take it: Claude Code and pi for a setup token,
  Claude Code, pi and opencode for an API key. Needs one of them in `agents`. Its host
  (`api.anthropic.com`) is always reachable and cannot be covered by `egress.deny`.
- Rules: none yet.

### `services.jira`

Built ([devc-sbx-jira](../archived/devc-sbx-jira.md)). Jira Cloud through Atlassian's own CLI, `acli`,
installed in the sandbox image when this block is set and logged in at `up` with a placeholder.

- `credential`: no default; required in the block. A classic Atlassian API token (not `--web`
  OAuth; scoped tokens are reported to fail with acli). No prefix check; like every credential
  source, a value of more than one word is refused (exit 3, never echoed).
- `site`: required; `"<name>.atlassian.net"`, lower case, no scheme, port or path. Its cloud id
  is read from `https://<site>/_edge/tenant_info` at `up` and `reload` (a failure is exit 1).
- `email`: required; the Atlassian account's email (no default from `git`).
- `write`: `false` (default) lets only reads through the proxy; `true` lets everything the token
  can do.
- Its hosts (`api.atlassian.com`, where the token is used on the site's Jira paths only, and the
  site) are always reachable and cannot be covered by `egress.deny`.
- `reload` re-reads the token, the cloud id and `write`, and logs acli in again when `site` or
  `email` changed; adding or removing the block takes `devc-sbx build` (acli is in the image).

### Later

Other services: a block with `credential` and that service's rules.

## Refused keys

Exit 2, naming the key:

| Key                                 | Message says                                                                                       |
| ----------------------------------- | -------------------------------------------------------------------------------------------------- |
| top-level `github`                  | moved under `services.github`                                                                      |
| `paths`                             | now `workspace.target`                                                                             |
| `clones`                            | removed; clone into the workspace                                                                  |
| `unsafe`                            | removed; its refusals are permanent                                                                |
| `herdr`                             | removed; every sandbox is a Herdr machine                                                          |
| `egress.mode`                       | removed; `allow: ["*"]` is open, a list without `"*"` an allowlist                                 |
| `egress.private`                    | removed; private addresses only through an exact `host:port` in `allow`                            |
| `services.github.repos.<repo>.read` | removed; a listed repo can always be fetched                                                       |
| `services.github.unlisted`          | removed; repos not listed follow `egress` (public ones open with `"*"`, refused with an allowlist) |
| any unknown key                     | unknown key                                                                                        |

## Gaps (today's code vs this contract)

None.

Earlier: devc-sbx-jira (2026-12-07) built `services.jira`; devc-sbx-config-contract
(2026-12-07) closed the egress, `read`, GitHub-credential and starter config gaps; devc-sbx-claude-credential (2026-12-07) built `services.claude` (its
`credential` through the shared credential-source module, the kind from the prefix); the
`services.github.unlisted` cut (2026-12-07) made repos not listed follow `egress` (the policy's
`github.unlisted` is derived: `"anonymous"` with `"*"`, `"refuse"` with an allowlist).
