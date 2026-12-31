# devc-sbx services — the service model

How a service is configured in `config.jsonc` and what the proxy reads for it. Decided with the
user 2026-12-08. The config shape is in the contract, [devc-sbx-config.md](devc-sbx-config.md);
this file is the model behind it and the policy it compiles to. Design for the proxy as a
**service proxy**: it holds credentials on the host side and applies the user's rules to every
request on a service's hosts.

## Decisions

- **Built-in services by name, custom services by any other name.** `github`, `claude`, `jira`,
  `gcloud` and `cloudflare` are built-ins: devc-sbx knows their hosts, how their clients send the credential
  and what setup they need (acli and its login, the cloud id, the agents' env vars, git
  smart-HTTP, the Google Cloud CLI and minted tokens). Any
  other name under `services` is a **custom service**: a credential, the hosts it is used on and
  rules. No `kind` key (one Jira site, one GitHub, until a concrete need for two).
- **`credential` is the credential end to end: `source` and `target`.** `source` is where `up`
  reads it on the host (exactly one of `env`, `file`, `command`, as before). `target` is how the
  sandbox gets and sends its placeholder (`env`, `auth`): custom services only; a built-in's
  `target` is refused, devc-sbx sets it. The rest of a block is the credential's scope.
- **`allow` is opt-in, and nothing is allowed by default.** A service with no `allow` (or `[]`)
  has no access: `up` still accepts it and its `services:` entry says `(no access)`. Built-ins
  take **group names** (`noun.verb`), custom services take **method and path rules**. No
  wildcard groups (`issue.*`); every group is written out.
- **No "never" lists.** Anything a service can do may be offered as a group, destructive ones
  included (`issue.delete`, `pr.merge`, `release.delete`), off until named; the threat model is
  about the credential's scope, and what the user allows inside it is theirs to choose. What has
  no group yet (admin, permissions, user management, bulk operations) is missing for lack of a
  concrete need, not forbidden; it can be added as groups later.
- **Every request on a service's hosts is checked against `allow`**, with or without the
  placeholder (as Jira's `write: false` already did). A service's hosts are governed by its
  rules only, never by `egress`.
- **The policy gets a generic `credentials` list.** Claude, Jira and custom services compile to
  entries of one shape (placeholder, hosts, auth form, catalog groups or rules); the proxy has
  no Jira- or Claude-specific code. Built-in groups live in one catalog per service, data the
  proxy embeds and expands (see "The catalog"). The policy stays version 1 until MVP. GitHub stays its own policy block: git smart-HTTP, push rules and the
  gh API's GraphQL parsing do not reduce to method and path rules. This keeps the policy a plain
  input for a proxy run elsewhere (topic #8, not designed here).

## Example

```jsonc
"services": {
  "github": {
    "credential": { "source": { "command": ["gh", "auth", "token"] } },
    "allow": ["user.read"],                                 // account-level: requests naming no repo
    "repos": {
      "owner/repo": {
        "push": [{ "branch": "*" }],
        "tags": [{ "tag": "v*" }],
        "workflows": false,
        "allow": ["repo.read", "pr.create", "pr.comment", "actions.rerun"]
      },
      "owner/other": {}                                     // fetch only: no push, no API
    }
  },
  "claude": {
    "credential": { "source": { "file": "~/.config/devc-sbx/claude-token" } }
  },
  "jira": {
    "credential": { "source": { "file": "~/.config/devc-sbx/jira-token" } },
    "site": "yourcompany.atlassian.net",
    "email": "you@example.com",
    "allow": ["issue.read", "issue.create", "issue.edit", "issue.transition", "comment.add", "worklog.add"]
  },
  "sentry": {                                               // custom: not a built-in name
    "credential": {
      "source": { "env": "SENTRY_AUTH_TOKEN" },
      "target": { "env": "SENTRY_AUTH_TOKEN", "auth": "bearer" }
    },
    "hosts": ["sentry.io", "us.sentry.io"],
    "allow": [
      { "methods": ["GET", "HEAD"], "paths": ["/api/0/**"] },
      { "methods": ["POST", "PUT"], "paths": ["/api/0/organizations/acme/releases/**"] },
      { "methods": ["DELETE"], "paths": ["/api/0/projects/acme/*/files/dsyms/"] }
    ]
  }
}
```

## `credential`

### `source` (every service)

Exactly one of `env` (a variable of the terminal `up` runs in), `file` (`~` expands; refused when
group- or other-accessible) or `command` (argv, no shell). Unchanged from the flat
`credential.env` / `file` / `command` of before, one level down. The value is one token, read on
the host, reaching only the proxy.

### `target` (custom services only)

- `env`: the name of a sandbox environment variable set to the placeholder, or a list of names
  (for clients that read several). Each a valid name (`[A-Za-z_][A-Za-z0-9_]*`), used by one
  service only; never a name devc-sbx sets (`GH_TOKEN`, `GITHUB_TOKEN`, the Claude variables,
  `HTTP(S)_PROXY`, `NO_PROXY`, the CA variables) and never one that changes how processes run
  (`PATH`, `HOME`, `LD_*`, `NODE_OPTIONS`, `BASH_ENV`, …). Optional.
- The placeholder is always also in `/run/devc-sbx/services/<name>`, for clients that read a
  config file rather than env (pointed at it from `devc.jsonc` or dotfiles).
- `auth`: where the client sends the placeholder, and the only place the proxy swaps it.

  | `auth`                            | The client sends                                  | The proxy forwards                      |
  | --------------------------------- | ------------------------------------------------- | --------------------------------------- |
  | `"bearer"` (default)              | `Authorization: Bearer <placeholder>`             | `Authorization: Bearer <token>`         |
  | `{ "header": "X-Api-Key" }`       | `X-Api-Key: <placeholder>`                        | `X-Api-Key: <token>`                    |
  | `{ "basic": "user@example.com" }` | `Authorization: Basic base64(user:<placeholder>)` | the same with the token as the password |

  Jira's placeholder is also accepted as `Authorization: Bearer <placeholder>`, still forwarded
  as Basic with the configured email, so an agent need not send the email.

  The placeholder anywhere else (another header, the query, another form) is refused (403). A
  token in the query string (`?api_key=`) is not offered: it lands in logs, and is later if a
  real service needs it.
- **Only the placeholder is accepted** on a service's hosts, built-ins and GitHub's included: a
  non-empty value in the service's auth header (`Authorization`, or the `header`) that is not
  the placeholder is refused (403, naming the auth form and `/run/devc-sbx/services/<name>`),
  before the path is judged. A request with no credential is judged and forwarded without one.
  Every forwarded response carries `Devc-Sbx-Credential: injected` or `none`.
- **The sandbox's `/etc/devc-sbx/services/<name>.txt`** tells agents how to call each service
  (hosts, the placeholder's file, the auth form, the base URL, an example, the groups with their
  exact rules), built from the sandbox's config and the running proxy's `rules`, rewritten by
  `up` with `policy.txt`. GitHub's placeholder is also in `/run/devc-sbx/services/github`.

The placeholder is not secret: it works only through the proxy, on the service's hosts, for
requests `allow` lets through.

## Custom services

- `hosts`: required. Exact lower-case names, port 443 only, no wildcards (each is intercepted with
  its own certificate). Never a host a built-in or another service intercepts, never covered by
  `egress.deny`. Classed by the address dialed like any host: a name resolving to a private
  address is refused (a self-hosted service on the LAN is later).
- `allow`: rules `{ "methods": [...], "paths": [...] }`. A request passes when one rule matches
  its method and one of the rule's paths. None: no access.
  - `methods`: upper-case names, or `["*"]` for any.
  - `paths`, segment-aware: `*` is exactly one non-empty segment; `/**` at the end is that path
    and everything below (`/a/**` matches `/a`, `/a/`, `/a/b/c`); everything else is literal.
    Matched on the decoded path, case-sensitively; a trailing slash counts (`/a/b` ≠ `/a/b/`);
    the query is ignored. `*` here is not the ref-pattern `*` of push rules (which crosses `/`).
  - Checked after the unsafe-path refusal: `..`, `.`, empty segments (`//`) and an encoded `/`
    are refused before matching.

## On a service's hosts

| Request                                   | Result                     |
| ----------------------------------------- | -------------------------- |
| `Host` header naming another host         | 400                        |
| another service's placeholder             | stripped (every header)    |
| an unsafe path, placeholder or not        | 403                        |
| the placeholder in a form other than auth | 403                        |
| matches no `allow` rule (nor `public`)    | 403 `devc-sbx: <reason>`   |
| matches only `public`, with placeholder   | 403                        |
| matches `allow`, carries the placeholder  | the token swapped in; sent |
| matches `allow`, no placeholder           | sent untouched             |

Checked in this order. Refusals are JSON, `{"message":"devc-sbx: <reason>"}`, for every entry
(Claude's included; the earlier Anthropic and Jira error shapes are gone).

## Built-ins

### `jira`

`write` is replaced by groups, confirmed by devc-sbx-jira-groups' capture pass (acli
1.3.42-stable, 2026-12-08: every acli command run through a logging proxy, and the REST call
where acli has none). Paths below drop the prefixes: `/cli/…` is `/cli/{cloudId}/api/v1/jira`,
`/ex/…` is `/ex/jira/{cloudId}/rest/api/3`.

| Group               | Requests (acli command, or REST where acli has none)                                                                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `issue.read`        | `GET`, `HEAD`, `OPTIONS` on `/ex/**` and `/cli/**`; `POST /ex/…/jql/parse`, `/ex/…/search/jql`, `/ex/…/search/approximate-count`, `/ex/…/issue/bulkfetch`, `/cli/…/issue/search/jql`, `/cli/…/issue/search/approximate-count`; also `POST /ex/…/issue/watching`, `/issue/*/changelog/list`, `/changelog/bulkfetch`, `/comment/list`, `/worklog/list`, `/jql/match` |
| `issue.create`      | `POST /cli/…/issue` (`create`, sub-tasks), `/cli/…/issue/bulk-create` (`create-bulk`), `/cli/…/issue/clone` (`clone`); REST `POST /ex/…/issue`, checked                                                                                                                                                                                                            |
| `issue.edit`        | `PUT /cli/…/issue` (`edit`), `/cli/…/issue/assign` (`assign`); REST `PUT /ex/…/issue/*`, checked (below); REST `PUT /ex/…/issue/*/assignee`, checked (key or id)                                                                                                                                                                                                   |
| `issue.transition`  | `POST /cli/…/issue/transition`; REST `POST /ex/…/issue/*/transitions`, checked                                                                                                                                                                                                                                                                                     |
| `issue.delete`      | `DELETE /cli/…/issue`; REST `DELETE /ex/…/issue/*`                                                                                                                                                                                                                                                                                                                 |
| `issue.archive`     | `PUT /cli/…/issue/archive`, `/cli/…/issue/unarchive`; REST `PUT /ex/…/issue/archive`, `/ex/…/issue/unarchive`                                                                                                                                                                                                                                                      |
| `comment.add`       | `POST /cli/…/issue/comment` (`comment create`); REST `POST /ex/…/issue/*/comment`                                                                                                                                                                                                                                                                                  |
| `comment.edit`      | `PUT /cli/…/issue/*/comment/*` (`comment update`), `/cli/…/issue/comment` (`comment create --edit-last`); REST `PUT /ex/…/issue/*/comment/*`                                                                                                                                                                                                                       |
| `comment.delete`    | `DELETE /cli/…/issue/*/comment/*`; REST `DELETE /ex/…/issue/*/comment/*`                                                                                                                                                                                                                                                                                           |
| `worklog.add`       | REST `POST /ex/…/issue/*/worklog`                                                                                                                                                                                                                                                                                                                                  |
| `worklog.edit`      | REST `PUT /ex/…/issue/*/worklog/*`                                                                                                                                                                                                                                                                                                                                 |
| `worklog.delete`    | REST `DELETE /ex/…/issue/*/worklog/*`                                                                                                                                                                                                                                                                                                                              |
| `attachment.add`    | REST `POST /ex/…/issue/*/attachments`                                                                                                                                                                                                                                                                                                                              |
| `attachment.delete` | `DELETE /cli/…/issue/attachment/delete/*`; REST `DELETE /ex/…/attachment/*`                                                                                                                                                                                                                                                                                        |
| `watcher.delete`    | `DELETE /cli/…/issue/*/watcher` (`watcher remove`; acli has no watcher add); REST `DELETE /ex/…/issue/*/watchers`, checked (key or id)                                                                                                                                                                                                                             |
| `link.add`          | `POST /cli/…/issue/link` (`link create`); REST `POST /ex/…/issueLink`, checked                                                                                                                                                                                                                                                                                     |
| `link.delete`       | `DELETE /cli/…/issue/link/delete/*` (`link delete`); REST `DELETE /ex/…/issueLink/*`                                                                                                                                                                                                                                                                               |

A group covers acli's endpoints for the operation and Jira's REST calls for the same one
([devc-sbx-jira-rest](../archived/devc-sbx-jira-rest.md)); the worklog and attachment-add groups, which acli
has no command for, have REST only. A REST call that could do more than its group has a `check`: a
create or edit is `fields` and `update` without the other groups' fields, a transition is an id and
optionally `resolution` (allowed because Jira's history records it), a link carries no comment, and
an assignee or watchers path names an issue, not `properties`. Out of every group: REST's bulk
calls, archive by JQL, properties, notify, votes, remote links, adding a watcher, `/rest/api/2`
writes. `/cli/…/issue` (create, edit, delete) and `/cli/…/issue/comment` (add, edit-last)
are shared paths told apart by method. Bulk is not a separate endpoint: acli sends every key
(a `--jql` form's too) in one request to the single-key path, so a group allows multi-issue
changes; only `create-bulk` has its own path, in `issue.create`. `--jql` forms search first
(`issue.read`). Reads sent as POST (acli's three search POSTs) are exact-path rules in
`issue.read`, never a prefix. A group allows a kind of operation, not its content: `issue.edit`
can blank a description (Jira's history keeps it). Its REST edit (`PUT /ex/…/issue/<key>`, for
custom fields, which acli cannot set) was the first rule with a `check`
([devc-sbx-jira-rest-edit](../archived/devc-sbx-jira-rest-edit.md)): the proxy reads the body and passes
only an issue key or id and a JSON object of `fields` and `update` that names no `comment`,
`worklog`, `issuelinks` or `attachment`, so the group gains field edits and nothing Jira's
history leaves out (no `properties`, `historyMetadata`, archive, or comment removal). Comment edits and deletes cannot be limited
to the user's own comments by path; Jira's permissions decide.

The groups are in `catalog/jira.json`; the policy names them with the cloud id as a param.

### `gcloud`

Built ([devc-sbx-gcloud](../archived/devc-sbx-gcloud.md), 2026-12-21, from the
[capture](../archived/devc-sbx-gcloud-capture.md) of gcloud 596). Google Cloud through its own CLI,
installed in the image, with a stand-in in `CLOUDSDK_AUTH_ACCESS_TOKEN_FILE`.

- **The credential is a login, not a token**: the user's Application Default Credentials
  (`gcloud auth application-default login`, `"type": "authorized_user"`). Access tokens last an
  hour, so the proxy **mints** them: the entry says `"mint": "google-authorized-user"`, the
  file holds the login (four keys), and the proxy keeps one access token per entry, minted at
  Google's token endpoint, until 5 minutes before it expires. The login never leaves the proxy
  but to the token endpoint. `up` checks it there once (an expired login is exit 1).
- `projects` (project IDs) become the catalog's **list param** `project`; a rule with
  `{project}` holds once per value.
- `artifacts` (`<location>-maven.pkg.dev/<project>/<repo>`) become the list param `artifact`. It
  is apart from `projects` so that reading packages never opens a project's logs. The param
  starts with a host, so a repo is allowed only on the host it is listed on; the logging rules
  name `logging.googleapis.com` the same way.
- `artifacts.read` ([devc-sbx-gcloud-artifacts](../archived/devc-sbx-gcloud-artifacts.md)): `GET`
  and `HEAD` below each listed repo, Maven only. There the token travels as Basic, user
  `oauth2accesstoken`, which is what Google's build plugins send. The image's
  `/usr/local/bin/gcloud` wrapper gives `config config-helper` the expiry those plugins need.
- `logging.read`, on `logging.googleapis.com`: `GET
  /v2/projects/{project}/logs` and `POST /v2/entries:list` with the check
  `gcloud-logging-entries-list`, which pins `resourceNames` to the listed projects and refuses
  snake_case aliases (Google accepts both spellings). The logging setup and saved queries are
  out by decision; `logging tail` is gRPC and out until intercepted hosts speak HTTP/2.

### `cloudflare`

Built ([devc-sbx-cloudflare](../archived/devc-sbx-cloudflare.md), 2026-12-31, from the
[capture](../archived/devc-sbx-cloudflare-capture.md) of wrangler 4.177.0). wrangler in the sandbox
with a stand-in in `CLOUDFLARE_API_TOKEN`, kept to the listed resources of one account.

- **The scope is a list of resources, not of requests**: workers, KV namespaces, D1 databases, R2
  buckets, queues and Pages projects, by name or `<prefix>*` (longest prefix wins), each with its
  own groups. Cloudflare's tokens cannot name account-level resources, so only the proxy can.
- **Its entry has a block of its own** (`cloudflare`: `account`, `allow`, `resources`) and code of its
  own (`internal/cfapi`): IDs must be resolved to names and bodies checked, which method and path
  rules cannot say. It stays in `credentials`, unlike GitHub, because everything else (stand-in,
  secret file, host ownership, live reload) is the same as the others'.
- **Bodies are part of the scope.** A deploy bound to another project's database hands it over, so
  every resource a body names must be listed; `[]` is listed, with use only as a binding. Checks
  are allowlists (keys, binding types, form parts): what the proxy does not know is refused. A
  checked body is written again from what was judged, never forwarded as received.
- **No DNS, routes or custom domains, ever** (decided with the user): no zones kind exists.
- **Data loss is explicit**: a delete group per kind; deleting a Durable Object class in a deploy
  needs `worker.delete` too; forced worker deletes are always refused.
- **Upload tokens** (Workers and Pages assets) are the one other credential the host accepts: only
  one the proxy saw Cloudflare issue to this sandbox, only on the upload paths.

### `github`

- `allow` at the top: account-level groups, for requests that name no repo: `user.read`
  (`GET /`, `GET /user`, GraphQL `viewer` identity fields) and `search.read` (search not scoped
  to listed repos). Empty by default: `gh auth status` is refused until `user.read` is listed.
- `allow` per repo: next to `push`, `tags` and `workflows`. Final (built 2026-12-08; the
  [plan](../archived/devc-sbx-gh-api.md) has the command table, the README the user's):

  | Noun      | Verbs                                                        |
  | --------- | ------------------------------------------------------------ |
  | `repo`    | `read` (every read: GraphQL queries cannot be split by type) |
  | `pr`      | `create`, `edit`, `comment`, `review`, `merge`, `close`      |
  | `issue`   | `create`, `edit`, `comment`, `close`, `delete`               |
  | `actions` | `rerun`, `cancel`, `dispatch`, `delete`                      |
  | `release` | `create`, `edit`, `delete`                                   |

- **An API write never reaches past the git rules** (decided 2026-12-08): a merge (into any base)
  is checked as a push to the base branch, `workflows` included; `--delete-branch` and a
  release's tag create or delete need the matching `push`/`tags` rule with `delete` as needed.
  The contents and git-data write APIs are in no group.
- Search passes when scoped by `repo:` to listed repos with `repo.read`; otherwise it needs
  `search.read`. Mutations shared by PRs and issues (`addComment`, labels) are grouped by the
  resolved object's type.

- The placeholder is the one git uses (`GH_TOKEN`); swapped on `api.github.com` only for a
  request a listed group allows. `workflows` (pushes bringing workflow files) and
  `actions.dispatch` (triggering runs) are separate opt-ins.
- The groups are in `catalog/github.json` (REST rules and GraphQL fields); the policy carries
  group names.

### `claude`

No `allow`: the token is for model calls and nothing else, so setting `credential.source` is the
opt-in. Compiles to one credentials entry allowing everything on `api.anthropic.com`.

## Policy (what the proxy reads)

Version 1: nothing has shipped, so the policy stays at version 1 until MVP (the earlier 2 and 3
fold back into it). `anthropic` and `jira` go, into `credentials`. Every entry either names
**catalog groups** or carries **rules** (custom services, Claude), or is Cloudflare's, with its
own block; the proxy expands groups:

```json
{
  "version": 1,
  "placeholder": "DEVCSBX_…",
  "github": {
    "allow": ["user.read"],
    "repos": {
      "owner/repo": {
        "push": [],
        "tags": [],
        "workflows": false,
        "allow": ["repo.read", "pr.create"]
      }
    },
    "unlisted": "anonymous"
  },
  "egress": { "mode": "open", "public": [], "private": [], "deny": [] },
  "credentials": [
    {
      "service": "claude",
      "placeholder": "sk-ant-oat01-DEVCSBX_…",
      "hosts": ["api.anthropic.com"],
      "auth": "bearer",
      "rules": [{ "methods": ["*"], "paths": ["/**"] }]
    },
    {
      "service": "jira",
      "placeholder": "DEVCSBX_…",
      "hosts": ["api.atlassian.com"],
      "auth": { "basic": "you@example.com" },
      "catalog": "jira",
      "params": { "cloudId": "…" },
      "groups": ["issue.read", "comment.add"]
    },
    {
      "service": "cloudflare",
      "placeholder": "DEVCSBX_…",
      "hosts": ["api.cloudflare.com"],
      "auth": "bearer",
      "cloudflare": {
        "account": "0123456789abcdef0123456789abcdef",
        "allow": ["account.read"],
        "resources": {
          "workers": { "dash": ["worker.deploy"] },
          "kv": { "dash-*": [] }
        }
      }
    },
    {
      "service": "sentry",
      "placeholder": "DEVCSBX_…",
      "hosts": ["sentry.io", "us.sentry.io"],
      "auth": "bearer",
      "rules": [{ "methods": ["GET"], "paths": ["/api/0/**"] }]
    }
  ]
}
```

The secrets folder holds one token per `service`. Each entry's placeholder is its own (never
another's); hosts are disjoint across entries and GitHub's. The entry's `service` name is for
logs, refusals and file names. An entry may say `"mint": "google-authorized-user"` (only
`gcloud`, only bearer): the file holds a Google login and what is sent is an access token minted
from it (see `gcloud` above). A catalog `params` value is a string or a non-empty list. The site Jira needs admitted (acli reads the cloud id there) is an
`egress` allowance the CLI adds, not a credentials host.

### The catalog

**One group catalog per built-in, as data, expanded by the proxy** (decided 2026-12-08):
`devc-sbx/proxy/catalog/jira.json` and `github.json`, embedded in the proxy and read by the CLI
to refuse an unknown group name (exit 2). A group is a list of method and path rules (the
custom-rule shape), with `{param}` segments filled from the entry (`{cloudId}` for Jira;
`{owner}`/`{repo}` bound per listed repo for GitHub); GitHub's groups also list GraphQL fields.
Adding a group or applying a capture pass is a data edit in one file; one matcher serves groups
and custom rules; only GraphQL parsing and node-ID resolution stay GitHub code.

A catalog may also have **`public`** rules: requests that pass on the hosts whatever the groups,
never with the credential (one carrying the placeholder is refused). Jira's is acli's update
check, `GET /acli/api/v1/version` on `api.atlassian.com`, which passes today because it is off
the Jira paths and carries no token; without it, "every request on a service's hosts is checked"
would refuse it.

Every catalog also has **`descriptions`** (devc-sbx-service-cmd, 2026-12-08): one line per group,
for people, written as what the agent can do (naming acli or gh commands where clearer):
exactly the catalog's group names as keys, each a non-empty single line of at most 70
characters, lower-case first, no final period. The proxy's loader refuses a catalog whose
descriptions do not match its groups (both directions) or break those rules; matching never
reads them. `devc-sbx policy SERVICE` shows them, in the `groups` key order of the file.

A catalog may have **`notes`** (devc-sbx-policy-cmd, 2026-12-09): for a group that reaches
further than its name suggests, one line on what it covers (`issue.read`: every Jira read your
token can, all projects), shown as `devc-sbx policy`'s `⚠` lines. Keys must be groups; each a
single line of at most 50 characters, lower-case first, no final period; optional per group.

**`devc-sbx-proxy rules`** (devc-sbx-policy-cmd) prints the ruleset a policy gives
(proxy/internal/ruleset): every catalog group, applied or not, its rules expanded (params
filled, GitHub's `{owner}/{repo}` bound per repo), GraphQL fields per operation, each repo's git
rules, the checks that are not method and path (their field lists read from the GraphQL
walker's own sets), Cloudflare's kinds with their listed resources, egress. It is what `devc-sbx policy` shows.

## Threat model check

- **Placeholder-only in the sandbox**: unchanged; `target.env` and the services file carry only
  placeholders; `source` is read on the host and reaches only the proxy.
- **No credential outside its service's scope**: each token is swapped only on its entry's hosts,
  only in its `auth` form, only on a request `allow` passes; the unsafe-path, mangled-placeholder
  and `Host` checks Jira has today apply to every entry; other placeholders are stripped. A
  custom service cannot claim a built-in's or another service's host.
- **New exposure from custom services**: the user chooses the hosts and rules, and so the scope;
  a too-broad `allow` is the user's choice as `egress.public: ["*"]` is. Opt-in by default keeps a
  block that only names a credential from doing anything.

## Live and build

On a running sandbox `up` applies live: `source` values, `hosts`, `allow` (every service, GitHub's
included), Jira's `site` and `email`, Google Cloud's `projects` but the first, Cloudflare's
resources. Needs build: a
service added or removed, a changed `target` (the sandbox's env), the Claude credential's kind,
Google Cloud's first project (`CLOUDSDK_CORE_PROJECT`), Cloudflare's `account`
(`CLOUDFLARE_ACCOUNT_ID`). `up` applies the rest and says so:

```
Already up: acme
  needs build:
    services.sentry.credential.target changed
  devc-sbx build acme   apply it
```

## Later

- Tokens in the query string; custom services on a port other than 443; wildcard hosts.
- Jira admin and permission groups; GitHub groups beyond the table.
- Two services of one built-in kind (a `kind` key), if a concrete need comes.

## Follow-up plans

In this order (Jira last: it is built on a machine with Jira access):

1. [devc-sbx-services](../archived/devc-sbx-services.md) (done 2026-12-08; see "As built" below): `credential.source` / `target`, custom
   services, the catalog and matcher, policy `credentials` at version 1, one credentials handler
   replacing the Anthropic and Jira ones, Jira on the catalog with `issue.read` only,
   `(no access)`, `target` under `needs build:`.
2. [devc-sbx-gh-api](../archived/devc-sbx-gh-api.md) (done 2026-12-08; see "As built
   (devc-sbx-gh-api)" below): `catalog/github.json`, account-level and per-repo `allow`, REST and
   GraphQL.
3. [devc-sbx-jira-groups](../archived/devc-sbx-jira-groups.md) (done 2026-12-08): the rest of
   Jira's groups, as catalog data, from a capture pass of acli 1.3.42.

## As built (devc-sbx-services, 2026-12-08)

Where the build settled something this doc left open, or differs from it (none weakens the threat
model; the plan's Implementation notes have the detail):

- **Credential upstreams get the private-address check.** An entry's host is dialed through the
  same address classing as tunnels: one that resolves to a private address is refused, unless an
  `egress.private` entry opens it, as for any host. (Before, the Anthropic and
  Jira upstreams were dialed without it.)
- **The unsafe-path refusal covers every request on an entry's hosts**, with or without the
  placeholder, and the "placeholder in another form" check covers every header, the path and
  the query; other placeholders are stripped from every header, not only `Authorization` and
  `x-api-key`. Placeholders in logged paths are shown as `<placeholder>`.
- **The proxy no longer checks a Claude value's prefix**: Claude is an ordinary entry; the CLI
  picks its `auth` (bearer or `x-api-key`) from the prefix, and refuses anything else.
- **Jira with no group is not logged in at `up`** (acli's login checks `GET …/myself`, which
  would be refused); `up` on a running sandbox logs it in when the first group is listed, or
  when `site` or `email` change.
- **Placeholders** of `credentials` entries are `DEVCSBX_` and 40 base62 with an optional
  lower-case prefix ending `-` (Claude's `sk-ant-oat01-`); each contains no other placeholder.
- **Hosts** are names with a dot and a last label starting with a letter (no IP literals).
- **A service that is a build item** (added, removed, `target` changed, Claude's kind) keeps its
  running entry, placeholder and secret file until `build`; the services placeholder folder is
  always mounted, so it is never a build item itself.
- The CLI also checks catalog `params` by hand (Jira's `cloudId` a UUID), mirroring the proxy.

## As built (devc-sbx-gh-api, 2026-12-08)

The `github` section above is final. Where the build settled something or differs (none weakens
the threat model; the [plan's Implementation notes](../archived/devc-sbx-gh-api.md#implementation-notes)
have the detail):

- **Nested GraphQL selections** are walked by field name, not only by refusing
  repository-typed fields:
  - Below a listed repo's objects, an in-repo edge (PRs, issues, comments, reviews, commits,
    checks, releases, …; checked against GitHub's schema) keeps reading that repo.
  - Past any other edge, only identity fields are read: number, title, state, url, name,
    login, description, color.
  - A fragment on an account, repository or project type below the top counts as such an edge.
  - So a linked issue in an unlisted repo shows its title and state, never its body.
- **Node ids** are cached 10 minutes, not for the proxy's life: an issue transfer changes its
  repo.
- **Every id argument of a mutation** must resolve to the same listed repo, except user, team
  and bot ids. `createPullRequest`'s `headRepositoryId` included: a fork's id is refused.
- **Auto-merge is checked when it is enabled**: the merge GitHub does later is not seen by the
  proxy. A head that moves between the check and the merge is merged as it is, unless the client
  sends `expectedHeadOid`, which must equal the checked head.
- **A merge's workflow check** refuses a guarded file that the PR changes and that differs
  between head and base. It is refused when it either differs from the default branch or was
  changed on the base too; the second case is refused rather than merged in the proxy.
- **GraphQL mutations that write refs**, other than merge and auto-merge, are refused by name.
  The catalog loader refuses a group listing one.
- **Search counts as unscoped** with `org:`/`user:`/`owner:`, `-repo:`, `OR`/`NOT`,
  parentheses, or a search type that is not repo-scoped.
- **Request hygiene:**
  - Method overrides are refused.
  - An encoded slash is allowed only inside a ref name (`gh` sends `feature%2Fa`).
  - GraphQL bodies are one JSON object with no duplicate keys, at most 1 MiB, identity encoding.
- **The capture switch** (`--capture-github-api`) is kept as a hidden dev switch for later
  capture passes; it never applies rules.
- **Same-command analogs beyond the capture** (`run rerun --failed`/`--job`,
  `pr merge --disable-auto`, removing an issue's labels) are in the captured command's group.
