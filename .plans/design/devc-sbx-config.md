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
- **Each service: a credential, plus what it may do.** `credential.source` says where the
  credential comes from. For a built-in service (`github`, `claude`, `jira`), how it is used
  (sandbox env names, headers, hosts) is devc-sbx's business and never appears in the config; a
  custom service (any other name) says it in `credential.target` and `hosts`. The model:
  [devc-sbx-services.md](devc-sbx-services.md).
- **Nothing allowed until named.** `allow` is opt-in everywhere: a service without it has no
  access. No wildcard groups and no "never" lists; destructive operations are groups like any
  other, off until listed.
- **No secrets in the file.** It names where a credential comes from, never the credential.
- **Config is host-only.** It is read from `~/.config/devc-sbx/` and from a recorded sandbox
  home's `.devc-sbx/` (below), never from anywhere a sandbox can write: no sandbox may mount any
  of them, and a home inside a folder a sandbox mounts writable is refused.
- **Unknown keys are refused** (exit 2, `config.jsonc: <key path>: unknown key`), keys of
  earlier layouts included; no silent migration.

## Example

```jsonc
{
  "agents": ["claude"],
  "egress": { "public": ["*"], "private": [], "deny": [] },
  "git": { "name": "Your Name", "email": "you@example.com" },
  "herdr": "prompt",
  "image": "mcr.microsoft.com/devcontainers/base:ubuntu",
  "workspace": {
    "target": "/workspaces",
    "maxRepos": 500,
    "repos": { "owner/repo": "tools/repo" }
  },

  "services": {
    "github": {
      "credential": { "source": { "command": ["gh", "auth", "token"] } },
      "allow": ["user.read"],
      "repos": {
        "owner/repo": {
          "push": [{ "branch": "*", "force": true }],
          "pushDefaultBranch": { "branch": "main" },
          "tags": [{ "tag": "v*" }],
          "workflows": false,
          "allow": ["repo.read", "pr.create", "pr.comment"]
        },
        "owner/other": {}
      }
    },
    "claude": {
      "credential": { "source": { "file": "~/.config/devc-sbx/claude-token" } }
    },
    "jira": {
      "credential": { "source": { "file": "~/.config/devc-sbx/jira-token" } },
      "site": "yourcompany.atlassian.net",
      "email": "you@example.com",
      "allow": ["issue.read", "comment.add", "worklog.add"]
    },
    "sentry": {
      "credential": {
        "source": { "env": "SENTRY_AUTH_TOKEN" },
        "target": { "env": "SENTRY_AUTH_TOKEN", "auth": "bearer" }
      },
      "hosts": ["sentry.io"],
      "allow": [{ "methods": ["GET"], "paths": ["/api/0/**"] }]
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

### `herdr`

Whether `up` adds the sandbox's Herdr machine (`devc-sbx-<name>`, with `hc machine add`):
`"prompt"` (default; asks on a terminal, and prints the `hc` command as a hint when declined or
not on a terminal), `"auto"` (adds it without asking) or `"off"` (never; prints the `hc`
command). Anything else is refused (exit 2). It changes what `up` does, not the sandbox.

### `image`

The base image. Default `"mcr.microsoft.com/devcontainers/base:ubuntu"`.

### `workspace`

Where the workspace is in the sandbox, and, in a sandbox home's config, the home's mode. Every
sandbox comes from a [sandbox home](#sandbox-homes), whose `mount/` is always mounted, writable,
its repos present at `up` with their git config, hooks and worktree links read-only.

- `mode`: only in a sandbox home's `.devc-sbx/config.jsonc` (refused in the global file:
  `config.jsonc: workspace.mode: only a sandbox home's .devc-sbx/config.jsonc may set it`), and
  required there (`<home>/.devc-sbx/config.jsonc does not set workspace.mode; add "workspace":
  { "mode": "host" } or "volume"`). `"host"`: `mount/` is the workspace, at `target`; anything
  the agent writes lands on your machine. `"volume"`: a Docker volume of the sandbox's own is
  the workspace, at `target`, filled by cloning inside; `mount/` is at `/host`, for handing
  files back. `devc-sbx init --host|--volume` writes it. Fixed when `up` creates the sandbox; a
  changed value is reported by `up` and `status`, not applied.
- `target`: where the workspace is in the sandbox. Default `"/workspaces"` (matches devc, so
  agent sessions keyed by path match). An absolute path outside the system and home trees, and
  not `/host`, under it or holding it, or `"host"`: `mount/` at its own path (host mode only;
  `up` refuses it for a volume sandbox). With a path (and always for `/host`), worktree links
  must be relative; `up` offers (on a terminal, default no) to turn relative worktrees on in
  each frozen repo lacking them, and warns about the rest.
- `maxRepos`: the most repos and worktrees `up` freezes in a home's `mount/`; more is refused.
  A whole number, 1 or more; default `500`.
- `repos` (agreed 2026-12-31): the repos the workspace should hold, `"owner/repo": "<path>"`, the
  checkout's own path relative to the workspace (`"tools/api"`). Default none. Exact names only.
  Refused (exit 2): an absolute path, a trailing `/`, `.`, `..` or `.git` in it, one repo twice
  (names ignore case), one path twice or inside another. `devc-sbx clone` clones the missing ones
  in the sandbox; `up` and `build` only count them and never clone. It gives no access: that is
  `services.github.repos` (or `egress`, for a public repo). The global and home maps merge by
  key. Changing it changes nothing in a sandbox by itself: no `config changed:`, no `needs build:`.

`workspace.source` (devc-sbx-homes) is removed: an unknown key.

## Sandbox homes

A folder holding `.devc-sbx/` is a sandbox home ([devc-sbx-homes](../archived/devc-sbx-homes.md),
made the only kind of sandbox by [devc-sbx-home-only](../archived/devc-sbx-home-only.md)).
`devc-sbx init (--host | --volume) [--path P]` makes one: `.devc-sbx/config.jsonc` (a commented
starter setting only `workspace.mode`), `.devcontainer/devc.jsonc` and `mount/`, none overwritten.
`devc-sbx up` anywhere under it (or `--path P`) starts the sandbox named after it. A home is
complete only with `.devc-sbx/config.jsonc` setting `workspace.mode` and a `mount/` folder;
anything less is exit 2 saying what to run. The home's `config.jsonc` is merged over the global
file: objects key by key, arrays and scalars replaced, and each
`services.github.repos."owner/repo"` entry and each `credential` block replaced whole. The two
`devc.jsonc` files are layered with devc's merge: the home's is `<home>/.devcontainer/devc.jsonc`
(or `devc.json`; `devcontainer.json(c)` there is refused, and one still in `.devc-sbx/` stops
every command with how to move it). `.devcontainer/` also holds what that file uses: scripts
(`initializeCommand` runs in the home, the devcontainer CLI's workspace folder; the sandbox sees
the home read-only at `/sbx-home`) and local Features (`./x`, inside `.devcontainer/` only; none
in the global file). `${localWorkspaceFolder}` is the home in both modes. The global file may be
absent when the home has one. The home is the sandbox's, recorded when it is created: every command on that sandbox
reads the same layered config, wherever it runs. Homes do not nest.

## Services

Every service block has the same `credential`, then what it may do. `github`, `claude` and
`jira` are built-ins; any other name is a custom service (see "Custom services").

### `credential` (every service)

- `source`: required (except GitHub's, which has a default).
- `target`: custom services only; a built-in's is refused (exit 2, devc-sbx sets it).

#### `credential.source`

Where `up` reads the credential, on your machine (also on a running sandbox, where a changed
value reaches the running proxy). Exactly one of:

- `"env": "NAME"` — an environment variable of the terminal `up` runs in. Error when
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

#### `credential.target` (custom services)

- `env`: a name or a list of names of sandbox environment variables set to the placeholder.
  Optional. Valid names, each used by one service; never one devc-sbx sets (`GH_TOKEN`,
  `GITHUB_TOKEN`, the Claude variables, `HTTP(S)_PROXY`, `NO_PROXY`, the CA variables) or one
  that changes how processes run (`PATH`, `HOME`, `LD_*`, `NODE_OPTIONS`, `BASH_ENV`, …). The
  placeholder is also always in `/run/devc-sbx/services/<name>` in the sandbox.
- `auth`: how the client sends the placeholder, and the only place the proxy swaps it:
  `"bearer"` (default; `Authorization: Bearer`), `{ "header": "<Name>" }` (that header, the
  whole value) or `{ "basic": "<user>" }` (`Authorization: Basic`, the placeholder as the
  password). The placeholder anywhere else is refused, and so is any other value in that header:
  only the placeholder is accepted on the service's hosts. How to call it is in the sandbox's
  `/etc/devc-sbx/services/<name>.txt`.

### `services.github`

- `credential.source`: default `{ "command": ["gh", "auth", "token"] }`.
- `allow`: account-level groups, for requests that name no repo: `user.read` (`gh auth status`:
  `GET /user`, GraphQL `viewer` identity fields), `search.read` (search not scoped by `repo:` to
  listed repos: reaches every repo the token sees). Default none.
- `repos`: the repos the sandbox may use, `"owner/repo": { … }`. A listed repo can be fetched
  with your credential. Per repo:
  - `push`: rules; none means no pushes. `{ "branch": "<glob>", "force"?, "delete"? }`. Never
    matches the default branch. `force` allows non-fast-forward pushes, `delete` deleting the
    branch. A rule with `"default"` is refused, its message giving the `pushDefaultBranch`.
  - `pushDefaultBranch`: `false` (the default; no pushes to the default branch) or
    `{ "branch": "<exact name>", "force"? }`: pushes allowed only while the default branch has
    that name. `up` writes it to `policy.json` as the proxy's `"default": true` push rule.
  - `tags`: `{ "tag": "<glob>", "force"?, "delete"? }`; creating is allowed by a matching rule,
    `force` moving, `delete` removing.
  - `workflows`: `false` (default) refuses a push bringing a new version of anything under
    `.github/workflows/` or `.github/actions/`; `true` allows it.
  - `allow`: the GitHub API groups for the repo: `repo.read` (every read), `pr.create`,
    `pr.edit`, `pr.comment`, `pr.review`, `pr.merge`, `pr.close`, `issue.create`, `issue.edit`,
    `issue.comment`, `issue.close`, `issue.delete`, `actions.rerun`, `actions.cancel`,
    `actions.dispatch`, `actions.delete`, `release.create`, `release.edit`, `release.delete`
    (devc-sbx-gh-api's catalog). Default none: `gh` gets nothing for the repo until a group is
    listed. An API operation that changes a ref (a merge, `--delete-branch`, a release's tag)
    also needs the `push`/`tags` rule a push would, and a merge bringing workflow files needs
    `workflows: true`. A group of the other level is refused naming where it goes; a repo not
    listed gets no API access.
- **`${localEnv:NAME}` in repo keys and `services` values**
  ([devc-sbx-config-env](../archived/devc-sbx-config-env.md),
  [devc-sbx-config-env-values](../archived/devc-sbx-config-env-values.md)): `NAME` is
  `^[A-Za-z_][A-Za-z0-9_]*$`; a key or value may hold several, mixed with text. Values come
  **only** from `~/.config/devc-sbx/.env`, `~/.config/devc-sbx/.env.local`,
  `<home>/.devc-sbx/.env`, `<home>/.devc-sbx/.env.local`, in that order, a later file winning
  (the last two only with a sandbox home); never the terminal's environment (unlike
  `devc.jsonc`). Substituted in each file's parsed config before any validation and before the
  global/home merge, in one pass (a substituted value is not scanned again). **Where:**
  `services.github.repos` keys, and every string value under `services` (every service, any
  depth, array elements included). A repo key's variable must match `^[A-Za-z0-9._-]+$`; a
  value's may be any non-empty text, the result validated as if written. Exit 2, before any
  other check: an undefined name (every one listed in one error, with the files), an empty
  value, a repo key's value that is not a name, any other `${…}` in a repo key or beside a
  `${localEnv:` in a value (`${localEnv:N:default}`, `${env:N}`), and `${localEnv:` in any
  other key or outside `services` (`… is substituted only in services values and
  services.github.repos keys`). A value with no `${localEnv:` is left as written. Only the
  resolved values are recorded and shown (`policy.json`, `applied.json`, `status`, `policy`).
  `.env` format: `NAME=value` (optional `export`), `#` and blank lines ignored, value trimmed,
  one pair of matching outer quotes removed, nothing expanded, no inline comments, last line
  wins; any other line is exit 2 `<file>:<line>: not NAME=value`. A mount of the global `.env`
  or `.env.local` is refused, as `config.jsonc` is; the home's are under the hidden `.devc-sbx/`.
- **Repos not listed** (no setting; cut 2026-12-07): follow `egress`. With `"*"` in
  `egress.public`, public ones can be cloned and fetched without your credential, as any public
  site can be reached (their archives on `codeload.github.com` already can); with an allowlist,
  they are refused. Private ones fail either way, and pushes to them are always refused.

### `services.claude`

- `credential.source`: no default; without it each sandbox keeps its own Claude login. A long-lived
  token from `claude setup-token` or a Console API key; devc-sbx tells which
  from its prefix (`sk-ant-oat01-` / `sk-ant-api03-`, confirmed by the
  devc-sbx-claude-credential capture pass; anything else is refused, exit 2). Used by every
  configured agent that talks to Anthropic and can take it: Claude Code and pi for a setup token,
  Claude Code, pi and opencode for an API key. Needs one of them in `agents`. Its host
  (`api.anthropic.com`) is always reachable and cannot be covered by `egress.deny`.
- No `allow`: the token is for model calls only, so setting the credential is the opt-in.

### `services.jira`

Built ([devc-sbx-jira](../archived/devc-sbx-jira.md); `allow` by devc-sbx-services). Jira Cloud through Atlassian's own CLI, `acli`,
installed in the sandbox image when this block is set and logged in at `up` with a placeholder.

- `credential.source`: no default; required in the block. A classic Atlassian API token (not `--web`
  OAuth; scoped tokens are reported to fail with acli). No prefix check; like every credential
  source, a value of more than one word is refused (exit 3, never echoed).
- `site`: required; `"<name>.atlassian.net"`, lower case, no scheme, port or path. Its cloud id
  is read from `https://<site>/_edge/tenant_info` at `up` (a failure is exit 1).
- `email`: required; the Atlassian account's email (no default from `git`).
- `allow`: groups, `noun.verb`; default none. `issue` (`read`: view, search, JQL; `create`
  (also `create-bulk`, `clone`), `edit` (also `assign`), `transition`, `delete`, `archive`
  (and unarchive)), `comment` (`add`, `edit` (also `comment create --edit-last`), `delete`),
  `worklog` (`add`, `edit`, `delete`; REST only), `link` (`add`, `delete`), `attachment`
  (`add`, REST only; `delete`), `watcher` (`delete`). Their paths are in
  `proxy/catalog/jira.json`, from devc-sbx-jira-groups' capture pass of acli 1.3.42; README §
  Jira groups lists each group's acli commands. A `--jql` form also needs `issue.read` (it
  searches first). An unknown group is refused
  (exit 2). With no group acli is not logged in at `up` (its login check would be refused).
- Its hosts (`api.atlassian.com`, where the token is used on the requests the groups name, and the
  site) are always reachable and cannot be covered by `egress.deny`; under an `egress` allowlist
  the CLI adds the site to it.
- `up` on a running sandbox re-reads the token, the cloud id and `allow`, applies them to the
  running proxy, and logs acli in again when `site` or `email` changed or the first group is
  listed; adding or removing the
  block takes `devc-sbx build` (acli is in the image), and `up` lists it under `needs build:`.

### `services.gcloud`

Built ([devc-sbx-gcloud](../archived/devc-sbx-gcloud.md)). Google Cloud through its own CLI,
installed in the sandbox image when this block is set, with a stand-in token; the proxy mints
access tokens from the user's login.

- `credential.source`: optional; default
  `{ "file": "~/.config/gcloud/application_default_credentials.json" }` (what `gcloud auth
  application-default login` writes, mode 600). The value is that login's JSON, not one word:
  `"type": "authorized_user"` with non-empty `client_id`, `client_secret` and `refresh_token`;
  any other kind is exit 3, never echoed. Only those four keys reach the proxy. `up` checks the
  login once at Google's token endpoint (`invalid_grant`: exit 1, log in again).
- `projects`: required by `logging.read`; non-empty, distinct project IDs (`^[a-z][a-z0-9-]{4,28}[a-z0-9]$`; a
  project number or a domain-scoped ID is exit 2). The first is `CLOUDSDK_CORE_PROJECT` (none: not set).
- `artifacts`: required by `artifacts.read`; non-empty, distinct Artifact Registry Maven repos,
  `<location>-maven.pkg.dev/<project>/<repo>` (no scheme, no final `/`, no wildcard).
- `allow`: groups from `proxy/catalog/gcloud.json`; default none. `logging.read`
  (`gcloud logging read`, `gcloud logging logs list`, for the listed projects) and
  `artifacts.read` (`GET` and `HEAD` in the listed repos). An unknown group is exit 2.
- Its hosts, `logging.googleapis.com` and each listed repo's, cannot be covered by `egress.deny` or claimed by a custom
  service.
- In a home's config, its keys replace the global ones key by key; `projects`, `artifacts` and
  `allow` replace whole.
- `up` on a running sandbox re-reads and re-checks the login and applies `allow`, `projects`
  and `artifacts` live; adding or removing the block, or a new first project, takes `devc-sbx build`.

### `services.cloudflare`

Built ([devc-sbx-cloudflare](../archived/devc-sbx-cloudflare.md)). wrangler (the project's own, not
installed by devc-sbx) with a stand-in token, kept to the listed resources of one account.

- `credential.source`: required; the API token, one word.
- `account`: required; 32 lower-case hex characters. Any other account is refused.
- `allow`: account groups (`account.read`, `worker.list`, `kv.list`, `d1.list`, `r2.list`,
  `queue.list`, `pages.list`); default none.
- `workers`, `kv`, `d1`, `r2`, `queues`, `pages`: each a map of resource name, or `<prefix>*`, to a
  list of that kind's groups from `proxy/catalog/cloudflare.json`. The longest matching prefix wins,
  its entry used whole. `[]`: may be bound to a worker, nothing else. A name the kind cannot have,
  an ID, an unknown group or another kind's is exit 2.
- `zones`, `dns`, `routes`, `domains`: exit 2 saying DNS is not supported.
- `api.cloudflare.com` cannot be covered by `egress.deny` or claimed by a custom service. Under an
  `egress` allowlist, a worker with `worker.tail` adds `tail.developers.workers.dev`.
- Sandbox env: `CLOUDFLARE_API_TOKEN` (the stand-in), `CLOUDFLARE_ACCOUNT_ID`,
  `WRANGLER_SEND_METRICS=false`.
- In a home's config, `credential`, `account` and `allow` replace the global ones; the resource maps
  merge by key, each key's groups replaced whole.
- `up` on a running sandbox applies the token, `allow` and the resources live; adding or removing the
  block, or a changed `account`, takes `devc-sbx build`.

### Custom services

Any name other than a built-in's, e.g. `services.sentry`:

- `credential`: `source` and `target`, both as above.
- `hosts`: required. Exact lower-case names, port 443, no wildcards; never a host a built-in or
  another service intercepts, never covered by `egress.deny`; refused when it resolves to a
  private address, unless an `egress.private` entry opens it (as for any host).
- `allow`: rules `{ "methods": [...], "paths": [...] }`; a request passes when one rule matches
  its method and one of its paths. Default none: no access. `methods` are upper-case names or
  `["*"]`. In `paths`, `*` is one non-empty segment and a trailing `/**` is that path and
  everything below; the rest is literal, case-sensitive, a trailing slash counting, the query
  ignored. `..`, `.`, `//` and an encoded `/` are refused before matching.
- Every request on its hosts is checked against `allow`, with or without the placeholder.
- `up` on a running sandbox applies `source`, `hosts` and `allow` live; adding or removing the
  block, or changing `target`, takes `devc-sbx build`.

## Seeing it: `devc-sbx policy [SERVICE]`

The rules this file gives, as the proxy enforces them (devc-sbx-policy-cmd, 2026-12-09):
`devc-sbx policy` prints, from the proxy (`devc-sbx-proxy rules`), every configured service's
applied groups with their methods and paths, GraphQL fields and git rules, then egress;
`policy SERVICE` every group the service has, applied or not, each with its description, note
and rules, the applied ones marked `✓`; a built-in not configured with how to add it. It shows a
sandbox's applied policy (running or not); `--config` the policy this file would give at `up`,
with no sandbox and no credential read (the Jira cloud id stays `{cloudId}`); `--json` the same
as data, each group with the config key that turns it on and each service's credential source
as written. Output: [devc-sbx-policy-cmd.md](../archived/devc-sbx-policy-cmd.md) and the README's
"Seeing the policy". An unknown group in `allow` ends with
`Run "devc-sbx policy jira" for each group's meaning and rules.` (`github` for a GitHub key).

## Refused keys

Exit 2, `config.jsonc: <key path>: <why>`; key paths quote map keys
(`services.github.repos."acme/api".push`). An unknown key, a key of an earlier layout
(`clones`, `paths`, `unsafe`, `egress.mode`, …) included, is `unknown key`. A file that does not
parse is `config.jsonc line <N>: unexpected "<character>"` (`unexpected end of file` at the end).

## Gaps (today's code vs this contract)

None.

Earlier: devc-sbx-home-only (2026-12-10) made every sandbox a home made by `init`, added
`workspace.mode` (home only) and removed `workspace.source`
([archived/devc-sbx-home-only.md](../archived/devc-sbx-home-only.md)).

Earlier: devc-sbx-homes (2026-12-09) built sandbox homes, `workspace.source` and the amended
host-only principle ([archived/devc-sbx-homes.md](../archived/devc-sbx-homes.md)).

Earlier: devc-sbx-policy-cmd (2026-12-09) replaced `devc-sbx service` with `devc-sbx policy`
(above). devc-sbx-service-cmd (2026-12-08) had added `devc-sbx service [NAME]`, a read-only
view of this file ([archived/devc-sbx-service-cmd.md](../archived/devc-sbx-service-cmd.md)).
devc-sbx-jira-groups (2026-12-08) built the rest of Jira's `allow` groups as
catalog data ([archived/devc-sbx-jira-groups.md](../archived/devc-sbx-jira-groups.md)).
devc-sbx-gh-api (2026-12-08) built GitHub's `allow` (account-level and per repo)
and opened api.github.com and uploads.github.com under the groups
([archived/devc-sbx-gh-api.md](../archived/devc-sbx-gh-api.md)). devc-sbx-services (2026-12-08) built `credential.source` / `credential.target`, custom
services (`hosts`, `allow` rules) and Jira's `allow` groups (`write` removed), from
[devc-sbx-services.md](devc-sbx-services.md). Before that: devc-sbx-jira (2026-12-07) built `services.jira`; devc-sbx-config-contract
(2026-12-07) closed the egress, `read`, GitHub-credential and starter config gaps; devc-sbx-claude-credential (2026-12-07) built `services.claude` (its
`credential` through the shared credential-source module, the kind from the prefix); the
`services.github.unlisted` cut (2026-12-07) made repos not listed follow `egress` (the policy's
`github.unlisted` is derived: `"anonymous"` with `"*"`, `"refuse"` with an allowlist).
