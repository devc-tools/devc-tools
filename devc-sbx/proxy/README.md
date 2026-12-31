# devc-sbx-proxy

The credential-injecting GitHub proxy of devc-sbx (design:
[.plans/design/devc-sbx.md](../../.plans/design/devc-sbx.md)). One runs as a sidecar
container beside each sandbox. The sandbox holds only a **placeholder token**; the proxy
intercepts GitHub's hosts, applies per-repo rules, and swaps the placeholder for the real token
on the requests the rules allow. The policy's `credentials` list adds other services (Claude,
Jira, the user's own): each entry's token is swapped for its own placeholder only on the entry's
hosts, in the entry's auth form, on requests its groups or rules allow. No real credential ever
enters the sandbox.

`devc-sbx up` (the CLI, a separate plan) starts it and writes its policy; nothing else
configures it.

The policy keeps keys the user's config no longer has: the CLI writes `egress.mode` `"open"`
when the config's `egress.public` holds `"*"` (else `"allowlist"`, with `"*"` left out), and
`read: true` for every listed repo. The proxy still reads `read: false`; nothing writes it.

## Command line

```
devc-sbx-proxy --policy <file> --state-dir <dir> [--listen :3128] [--listen-net <cidr>[,<cidr>…]]
               [--credential-file <file>] [--service-credentials-dir <dir>] [--capture-github-api]
devc-sbx-proxy ca-cert --state-dir <dir>   # print the CA's public PEM, creating the CA if missing
devc-sbx-proxy forward --listen-net <cidr>[,<cidr>…] --to <host> LISTEN:TARGET...
devc-sbx-proxy version
```

`forward` is a sandbox's port forwarder (`appPort`), run in a container of its own: it pipes raw TCP
from each `LISTEN` port, on its own addresses in `--listen-net` only, to `<host>:TARGET`. There
`--listen-net` is the network Docker publishes the ports on, not the sandbox's internal one, so the
sandbox cannot connect to it. The host is resolved for every connection. It reads no policy,
credential, CA or state directory. The options below are the proxy's.

- `--policy`: the resolved policy (`policy.json`), shape in
  [../schema/policy.schema.json](../schema/policy.schema.json). Unknown keys are an error. A bad
  policy at start exits 2; at reload it is logged and the old one kept.
- `--listen-net`: listen only on this container's own addresses inside these subnets, on
  `--listen`'s port, instead of on `--listen`'s address. The CLI passes the internal network's
  subnets, so the proxy is not reachable from other containers on Docker's default bridge
  network, which it joins for internet access (before or after it starts: either way works).
  No address in the subnets within 10 s exits 1.
- `--credential-file` (default `/run/devc-sbx/github-token`): the real token, first line.
  Never logged. Missing or empty: the proxy runs, and requests that would need the token are
  refused.
- `--service-credentials-dir` (default `/run/devc-sbx/services`): one file per `credentials`
  entry, named by its `service`, holding the real value on its first line. Only the entries'
  files are read. Never logged. A missing or empty file: the proxy runs, the problem is logged,
  and requests carrying that entry's placeholder are refused (503). Which prefix a Claude value
  has is the CLI's check, not the proxy's (it picks the entry's auth from it).
- `--state-dir` (default `/var/lib/devc-sbx`, the shared `devc-sbx-proxy-cache` volume):
  `ca/ca.key` (0600), `ca/ca.crt`, `clones/<owner>/<repo>.git` (check clones), `tmp/`.
- `--capture-github-api` (off by default; a hidden dev switch, kept for later capture passes):
  **the GitHub API capture pass only** (devc-sbx-gh-api's step 0, [../capture/github/capture.sh](../capture/github/capture.sh)). Every request to
  `api.github.com` and `uploads.github.com` is forwarded with the real token swapped in for the
  placeholder (`token <real>`), no rule applied, and logged as a `capture` line (see Log). A
  `capture` event at start says so. The CLI passes it only when `up` starts a sandbox with
  `DEVC_SBX_CAPTURE_GITHUB_API=1` in its environment (never on a running sandbox, never from
  the config), and labels the proxy `devc-sbx.capture=github-api`, which `up` and `status` warn
  about while it runs.
- The policy, the credential file and the services directory are re-read on `SIGHUP` and when
  any of them changes (polled every 2 s). `SIGTERM` waits up to 30 s for in-flight requests, then exits 0.

## What it does

| Host                                      | Handling                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------------- |
| `github.com`                              | intercepted (TLS from the proxy's CA); git rules below                        |
| `api.github.com`, `uploads.github.com`    | intercepted; the GitHub API groups below (403 JSON)                           |
| a `credentials` entry's `hosts`           | intercepted, admitted by an allowlist; credentials below                      |
| anything else, `egress.mode: "open"`      | CONNECT tunnel, not intercepted, no credential                                |
| anything else, `egress.mode: "allowlist"` | tunnel only for `egress.public`, `egress.private` and GitHub's download hosts |
| anything in `egress.deny`                 | refused (403), in any mode                                                    |
| this machine and the local network        | refused (403) unless an `egress.private` entry matches                        |

Egress (tunnels and plain-HTTP forwarding; never the intercepted GitHub hosts) is decided in this
order, for the request's host and port (the CONNECT port, or the URL's, default 80):

1. An `egress.deny` entry matches → refused.
2. `allowlist` mode and no `egress.public` or `egress.private` entry matches (GitHub's own,
   download and credentials hosts excepted) → refused.
3. `localhost` and `*.localhost` → refused, always. Without an `egress.private` entry matching:
   `docker.internal` and `*.docker.internal` (`host.docker.internal`, `gateway.docker.internal`)
   → refused, without resolving.
4. The host is resolved and **every** address is classed before anything is dialed; one refused
   address refuses the request. Then the addresses are dialed by IP, so nothing re-resolves (a
   name that resolves, or re-resolves, to a refused address is refused: DNS rebinding cannot get
   round it). The dialer's control hook checks the socket's address once more.
   - Always refused, whatever the lists say: loopback (`127/8`, `::1`), unspecified (`0/8`,
     `::`), multicast, broadcast.
   - Private, allowed only when an `egress.private` entry matches (exact or `*.suffix`, with or
     without a port): `10/8`, `172.16/12`, `192.168/16` (private network), `169.254/16` and
     `fe80::/10` (link-local, cloud metadata included), `100.64/10` (carrier-grade NAT),
     `fc00::/7` (IPv6 unique local), `64:ff9b:1::/48` (local NAT64), and every subnet of the
     proxy's own interfaces (Docker network; re-read at most every 2 s, so the bridge joined
     after start counts).
   - Public, allowed in `open` mode, when an `egress.public` entry matches, or for GitHub's,
     download and credentials hosts. Under `allowlist`, a host matched only by an
     `egress.private` entry is refused at a public address.
   - IPv4-mapped, IPv4-compatible and NAT64 (`64:ff9b::/96`) addresses are classed by their IPv4
     address.

Refusals are 403 with `devc-sbx: <reason>`; a refusal at step 4 names the address and the entry
that would open it (`db.test resolves to 10.1.2.3, a private network address; add
"db.test:5432" to egress.private to open it`; `x.test resolves to 93.184.216.34, a public
address; add "x.test" to egress.public to open it`), and its log line has an `ip` field. A dial
that fails for any other reason is 502.

On github.com, the placeholder is recognized in `Authorization: Basic` (as user or password),
`token …` and `Bearer …`:

| Request                          | Listed, `read: true`      | Listed, `read: false` | Unlisted                                  |
| -------------------------------- | ------------------------- | --------------------- | ----------------------------------------- |
| upload-pack (`info/refs` + POST) | credential injected       | 403                   | 403; or no credential under `"anonymous"` |
| receive-pack `info/refs`         | injected if any push rule | 403                   | 403                                       |
| receive-pack POST                | ref rules                 | 403                   | 403                                       |
| other `/<owner>/<repo>/…` paths  | forwarded, no credential  | 403                   | 403; or no credential under `"anonymous"` |
| paths naming no repo             | forwarded, no credential  |                       |                                           |

"Listed" is `Policy.Repo()`: the repo's exact key, else the `"owner/<prefix>*"` key with the
longest prefix that starts its name (case-insensitive), its entry used whole, never merged. A
pattern's entry is returned as a copy carrying the requested name, so per-repo work (check
clones, the default-branch cache) is the repo's own; refusals name the pattern
(`acme/web (via acme/*)`). This applies to the API below too.

Only the placeholder is accepted on GitHub's hosts (`github.com`, `api.github.com`,
`uploads.github.com`): a request whose `Authorization` has a non-empty value that is not exactly
the placeholder in one of the forms above (another token, the placeholder in another form, a
second value) is refused before anything else is judged, 403 with `devc-sbx: GitHub's hosts
accept only the sandbox's placeholder in Authorization ($GH_TOKEN, also in
/run/devc-sbx/services/github)` (JSON on the API hosts, plain text on `github.com`), and logged
without its value. The capture mode (`--capture-github-api`) keeps forwarding it. A request with
no `Authorization` is judged as above. A placeholder is never forwarded anywhere: it is replaced
or stripped.

Every response forwarded from GitHub's hosts or an entry's hosts carries
`Devc-Sbx-Credential: injected` when the proxy put the real credential in, else
`Devc-Sbx-Credential: none` (overwriting any value upstream sent). The proxy's own refusals and
502s do not, nor anything in the capture mode.

### The GitHub API

Requests to `api.github.com` and `uploads.github.com` are judged by `internal/ghapi` against
`catalog/github.json`'s groups. The groups come from the policy's `github.allow` (account-level:
`user.read`, `search.read`) and each listed repo's `allow`. Nothing passes that no listed group
allows, and a repo not listed gets no API access. An allowed request gets the real token
(`token <real>`) in place of the placeholder and is forwarded; responses pass through untouched.

- **REST**:
  - A `/repos/{owner}/{repo}/…` path must name a listed repo, and match a rule of one of its
    groups. `{owner}`/`{repo}` are bound to the request's own repo.
  - Other paths must match an account-level group.
  - The proxy refuses dot segments, encoded slashes (except inside a `git/refs/heads|tags/`
    ref name, where the decoded name must be a valid ref) and method overrides.
- **GraphQL** (`POST /graphql`, body at most 1 MiB, identity encoding):
  - **The body**: one JSON object with no key twice, holding one operation. Subscriptions are
    refused.
  - **Top-level fields**:
    - `repository(owner:, name:)` needs a listed repo with `repo.read`.
    - `node`/`nodes`: each id is resolved and must belong to a listed repo with `repo.read`.
    - `search`: see the search rule below.
    - `viewer`: identity fields only; it needs `user.read` or a group on any listed repo.
    - `rateLimit`, `__type` and `__schema` always pass.
    - Any other field is refused.
  - **Below the top**, the selection is walked by field name. In-repo edges keep reading the
    same repo's objects. Past any other edge, only identity fields are read (`ghapi/graphql.go`).
  - **A mutation** passes when it is in a group listed for the repo that all its id arguments
    resolve to, and its subject's resolved type is one the group names. User, team and bot ids
    are exempt from resolution. GraphQL mutations that write refs, except merge and auto-merge,
    are refused by name.
- **Node ids** are resolved by the proxy (`nodes(ids:)`, with the real token) to their type and
  repo, cached 10 minutes. A comment, review or thread counts as its PR or issue.
- **Search** (REST `/search/*?q=`, GraphQL `search`) passes when it is scoped by `repo:` only to
  listed repos with `repo.read`. Anything else (no `repo:`, `org:`/`user:`/`owner:`, `-repo:`,
  `OR`, `NOT`, parentheses) needs `search.read`.
- **Ref changes** are checked as the push they amount to:
  - **`mergePullRequest` and `enablePullRequestAutoMerge`**: a push rule for the PR's base
    (looked up fresh, by node id), `"default": true` for the default branch. With
    `workflows: false`, the workflow check runs on the check clone: `refs/pull/<n>/head` is
    fetched into a quarantine, and guarded files changed by the PR must not differ from the
    default branch. An `expectedHeadOid` must equal the head that was checked.
  - **`DELETE git/refs/heads|tags/<name>`** needs a matching rule with `"delete": true`, and
    never deletes the default branch.
  - **A release create or edit** whose tag does not exist needs a tag rule. With
    `workflows: false`, its target must bring no guarded file that differs from the default
    branch.
  - **Other ref-writing REST**: contents, git data, merges, `update-branch` and the REST merge
    are in no group.

### Service credentials

The policy's `credentials` list holds one entry per service besides GitHub:

- `service`: its name (`claude`, `jira`, `gcloud`, `cloudflare`, or the user's own), the log's `op` and its
  file's name;
- `placeholder`: `DEVCSBX_` and 40 base62 characters, with an optional lower-case prefix ending
  `-` (Claude's carry the real prefix, `sk-ant-oat01-DEVCSBX_…`, since Claude Code and pi branch
  on it); different from every other placeholder and containing none of them;
- `hosts`: exact names, port 443; unique across entries, never GitHub's, never in `egress.deny`;
- `auth`: `"bearer"` (`Authorization: Bearer`), `{"header": "<name>"}` (the token as that
  header's value; never `Authorization`, `Proxy-Authorization`, `Cookie`, `Host` or a hop-by-hop
  header) or `{"basic": "<user>"}` (`Authorization: Basic base64(<user>:<token>)`).
  With the `jira` catalog the placeholder is also accepted as `Authorization: Bearer`, and
  forwarded as Basic. With the `gcloud` catalog, on a host ending `-maven.pkg.dev` the form is
  `{"basic": "oauth2accesstoken"}` instead of the entry's, in and out;
- what it may do: `rules` (`[{"methods": [...], "paths": [...]}]`), or `catalog` with `params`
  and `groups`, expanded by the proxy from the catalog built into it
  ([catalog/](catalog/), e.g. `jira.json`: `issue.read`, with `{cloudId}` filled from `params`;
  a catalog also has `public` rules, allowed without the credential). A `params` value is a
  string or a non-empty list of distinct strings, each matching the catalog's pattern; a rule
  naming a list param holds once per value (`gcloud.json`'s `{project}`). An entry must give the
  params its groups' rules (and the public ones) name; the others may be left out. A catalog path
  may start with a host instead of `/` (`logging.googleapis.com/v2/entries:list`), or with a param
  whose value does (`{artifact}/{path}`, the value a whole `<host>/<project>/<repo>`): it holds on
  that host only, which must be one of `hosts`. Only such a param's value may hold a `/`. A
  custom service's `rules` always start with `/`. A catalog group's rule
  may name a `check` the proxy runs on top of method and path (below); a custom service's
  `rules` have none;
- `mint` (optional, only `"google-authorized-user"`, only on `"service": "gcloud"` with
  `"auth": "bearer"`): the real value is not sent as is but minted from (below).

The host decides first which credential may be injected (`CredentialFor`): GitHub's token only
on GitHub's hosts, an entry's only on its own hosts, nothing anywhere else.

Paths are matched by segment, decoded and case-sensitive, the query ignored: `*` is exactly one
non-empty segment; a final `/**` matches the base, the base with a trailing `/` and anything
below; a trailing slash counts. Methods are upper-case, `*` for any.

On an entry's hosts (CONNECT to port 443, intercepted), in this order:

| Request                                                                                                                        | Handling                   |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| a `Host` header naming another host                                                                                            | 400                        |
| every other placeholder (GitHub's, the other entries'), in any header                                                          | stripped                   |
| the entry's auth header (`Authorization`, or its `header`) with a non-empty value that does not mention the placeholder        | 403 (below)                |
| a path with `..`, `.` or empty segments, `%2F`, `%5C` or `\`, credential or not                                                | 403                        |
| the entry's placeholder anywhere but its auth form (another header, a second value, another Basic user, the path or the query) | 403                        |
| method and path matched by no group or rule, credential or not (catalog `public` aside)                                        | 403                        |
| matched only by a rule with a `check`, the check failing (the body read up to 1 MiB; over it: 413)                             | 403 (413)                  |
| matched only by a catalog `public` rule, with the placeholder                                                                  | 403; without it, forwarded |
| allowed, the placeholder in its auth form, no real value                                                                       | 503                        |
| allowed, the placeholder in its auth form, `mint` set and no token to be had (below)                                           | 503 or 502                 |
| allowed, the placeholder in its auth form                                                                                      | the real value injected    |
| allowed, no credential                                                                                                         | forwarded unchanged        |

The refusal of another credential is `devc-sbx: services.<name>: only the sandbox's placeholder
is accepted here, as "<auth form>"; it is in /run/devc-sbx/services/<name>`, before the path is
judged; only the entry's own auth header is looked at (an `AuthHeader` entry's request may carry
an unrelated `Authorization`), and a minting entry mints nothing for it.

Basic is parsed with the scheme case-insensitive, the credential base64 (padded, else unpadded),
split at the first `:` (no `:`: the whole value is the user); a value that does not decode is
not the placeholder. Bodies are not looked at, except by a rule's `check`; one that passes
forwards the body unchanged. Jira's `jira-issue-edit` (`issue.edit`, on `PUT
/ex/jira/<cloudId>/rest/api/3/issue/<seg>`), refuses, in order: a `<seg>` that is not an issue
key or id (`archive`, `unarchive`); `overrideScreenSecurity` or `overrideEditableFlag` in the
query, or a query that does not parse; a `Content-Encoding` other than `identity`; a body over
1 MiB (413); a body that is not one JSON object; a key twice (case folded) at the top level or in
`fields` or `update`; a top-level key other than `fields` and `update`, or either not an object;
`comment`, `worklog`, `issuelinks` or `attachment` (any case) in `fields` or `update`. Its other
checks refuse the same path segment (where the path has one), query, encoding and size, then:
`jira-issue-create` (`issue.create`, `POST …/issue`) the same bodies; `jira-issue-transition`
(`issue.transition`, `POST …/issue/<seg>/transitions`) all but a `transition` holding only a numeric
`id`, and an optional `fields` holding only `resolution`; `jira-issue-link` (`link.add`, `POST
…/issueLink`) a key other than `type`, `inwardIssue` and `outwardIssue`; `jira-issue-key`
(`issue.edit`'s `PUT …/issue/<seg>/assignee`, `watcher.delete`'s `DELETE …/issue/<seg>/watchers`)
no body, its job being to keep `…/issue/properties/<name>` out. Refusals are
`{"message":"devc-sbx: <reason>"}` (JSON), e.g. `devc-sbx: services.jira: POST
/ex/jira/<cloudId>/rest/api/3/issue is not allowed`.

Google Cloud's check, `gcloud-logging-entries-list` (`logging.read`, on `POST
/v2/entries:list`), refuses, in order: a query parameter other than `alt`, `prettyPrint`,
`fields` and `$.xgafv`, or a query that does not parse; an `X-HTTP-Method-Override` header; an
`X-Goog-User-Project` that is not a listed project; a `Content-Encoding` other than `identity`;
a body over 1 MiB (413); a body that is not one JSON object; a key twice (case folded); a key
other than `resourceNames`, `filter`, `orderBy`, `pageSize` and `pageToken` in that exact case
(Google also takes each field's snake_case name, so `resource_names` is refused, never ignored);
a `resourceNames` that is missing, empty or not a list of strings; an entry that is not
`projects/<id>` or `projects/<id>/locations/<loc>/buckets/<bucket>/views/<view>` with `<id>` one
of the entry's `project` values.

`gcloud-artifacts-read` (`artifacts.read`, on `GET` and `HEAD` below a listed repo) refuses an
`X-HTTP-Method-Override`, `X-HTTP-Method` or `X-Method-Override` header, and a body.

**Cloudflare** (the `cloudflare` entry, only `api.cloudflare.com`, only bearer) has a `cloudflare`
block in place of catalog, groups and rules: `account`, `allow` (account groups) and `resources`
(kind → name or `<prefix>*` → groups), its groups in `catalog/cloudflare.json`. `internal/cfapi`
judges each request: the path's account; the resource it names, by name or by an ID looked up
with the real token (kept 10 minutes); the group; then the rule's check on the body. A checked body
is read whole (JSON 1 MiB, an upload 100 MiB) and only known keys, binding types and form parts pass;
it is **written again** from what was judged (canonical JSON, a new form boundary, in Pages'
nested `_worker.bundle` too), so nothing upstream can read it differently. Asset uploads carry a
token Cloudflare issued: only one the proxy saw issued to this sandbox passes, only on the upload
paths, and never the stand-in. A refusal has Cloudflare's error shape
(`{"success":false,"errors":[{"code":990403,"message":"devc-sbx: …"}],…}`).

**Minting** (an entry with `mint`): the file holds an `authorized_user` login, one JSON object
with `client_id`, `client_secret` and `refresh_token`. On an allowed request carrying the
placeholder, the proxy uses an access token it got from
`POST https://oauth2.googleapis.com/token` (`grant_type=refresh_token`, a form, 10 s timeout,
dialled by the proxy itself, not through the egress rules) and keeps until 5 minutes before its
`expires_in` runs out; one refresh at a time, concurrent requests wait for it. The swap is
`Authorization: Bearer <access token>` (on a Maven host, Basic with the user
`oauth2accesstoken`). A 400 or 401 with `invalid_grant` is 503
`services.gcloud: the Google login has expired or was revoked; run "gcloud auth
application-default login" on your computer, then devc-sbx up`; any other failure is 502
`services.gcloud: could not get an access token: <why>`, retried on the next request; a file that
is not such a login is 503. A changed file drops the token kept. Neither the login nor any access
token is logged. A refused request never mints. The upstream is dialed through the egress
address check: an entry's host that resolves to a private address is refused unless an
`egress.private` entry opens it. On GitHub's hosts and plain HTTP every entry's
placeholder is stripped from all headers; on tunnelled hosts nothing is seen.

### Push rules

Each command of a push is a **create**, **update** (fast-forward or not) or **delete**.

- Branches: the rule is picked by pattern (`*` matches anything, `/` included; an exact rule
  beats a glob, then the most literal characters, then the earliest). The repo's default branch
  (looked up on api.github.com) matches only a rule with `"default": true` naming it. A branch
  that differs from the default branch only in case (`MAIN` for `main`) is treated as the
  default branch, so no rule matches it and it is refused (it would collide with the default
  branch in a clone on a case-insensitive filesystem). Create is
  allowed; a fast-forward is allowed; a non-fast-forward needs `force`; a delete needs `delete`.
- Tags: picked the same way from `tags`. Create is allowed; moving needs `force`; delete needs
  `delete`.
- Any other ref is refused. One refused command refuses the whole push; nothing reaches GitHub.
- **Workflow files**, unless the repo has `"workflows": true`: every create, update or tag move
  (not a delete) is checked once the checks above passed. With `D` the default branch's tip on
  GitHub, `R` the ref's current value (none for a create) and `N` the pushed commit (a tag is
  peeled; a non-commit has no files), each file under `.github/workflows` or `.github/actions`
  (any depth) that differs between `D` and `N` must be the same in `R` and `N`. So a branch may
  keep a workflow change it already carries on GitHub, and pick up the default branch's, but
  nothing new comes in through the push. Only the pushed tip is checked (GitHub runs workflows
  from it). A failed check refuses.

A fast-forward and workflow files are checked in the proxy's **check clone** of the repo: a bare,
blobless clone fetched from GitHub with the real token (never from the sandbox). The push's pack is
indexed once into a throwaway quarantine directory borrowing the clone's objects;
`git merge-base --is-ancestor` decides ancestry, `git diff-tree -r --no-renames --name-only`
(plumbing: no external diff, textconv or rename pairing, tree ids only so no blob is fetched)
lists workflow files, and the quarantine is deleted. Git there runs with hooks off, no system or global
config and https only; the token is passed in the environment, never stored in the clone.

Before a push over `http.postBuffer` (1 MiB by default), git POSTs a lone flush-pkt (`0000`) to
settle authentication. It holds no commands, so it is forwarded without a ref check; the push
that follows is judged as usual.

A refused push gets a normal receive-pack answer, so `git push` prints the reason:

```
remote: devc-sbx: not a fast-forward and the rule for feat does not allow force
 ! [remote rejected] feat -> feat (devc-sbx: not a fast-forward and the rule for feat does not allow force)
```

```
! [remote rejected] feat -> feat (devc-sbx: refs/heads/feat changes .github/workflows/ci.yml (workflow files are not allowed in o/r))
```

Other refusals on github.com are HTTP 403 with a `text/plain` body `devc-sbx: <reason>`. On
api.github.com and uploads.github.com every refusal is HTTP 403 with
`Content-Type: application/json` and GitHub's own error shape,
`{"message":"devc-sbx: <reason>"}`, which `gh` prints (`devc-sbx: merging #2 pushes to main,
the default branch of o/r; allowing it needs "pushDefaultBranch": {"branch": "main"}`).

### Log

One JSON line per decision on stderr, with no headers, bodies or tokens:

```json
{
  "t": "2026-12-04T10:00:00Z",
  "host": "github.com",
  "repo": "o/r",
  "op": "push",
  "refs": [
    {
      "ref": "refs/heads/feat",
      "kind": "force",
      "verdict": "refuse",
      "reason": "devc-sbx: not a fast-forward …"
    }
  ],
  "verdict": "refuse"
}
```

A push refused for workflow files also has a top-level `"workflows": ["<path>", …]` field
(paths only, never contents).
A repo judged by a pattern key (`"acme/*"`) has `"via": "acme/*"` beside its `repo` (the name
as requested).

`op` is `fetch`, `push`, `web` (other github.com paths), `api` (api.github.com and
uploads.github.com: `method`, `path`, the `repo` judged for, and for GraphQL a `graphql` field,
`"mutation addComment"`: the operation type and top-level fields, never the document), a `credentials` entry's
`service` (`claude`, `jira`, `sentry`, …; on its hosts, with `method` and `path`, never the
query or a header, placeholders in the path shown as `<placeholder>`; `reason`
`credential injected` when swapped), `tunnel` or `http` (plain HTTP).
Start, reload and stop are logged as `{"t":…,"event":…,"msg":…}`.

With `--capture-github-api`, `t` is to the nanosecond on every line, and each API request is one
line with `op` `capture` (verdict `allow`): `method`, `path`, `query` (the query's keys, never
their values), `auth` (`placeholder`, `mangled`, `other`, `none`), `token` (the real token was
sent), `status`, and for `POST /graphql` a `graphql` object: `operations` (`type`, `name`,
top-level `fields`, fragments followed), `variables` (names, nested keys as dotted paths) and
`args` (`<field>.<argument>[.<key>]=<value>` for the repo- and id-naming arguments only: owner,
name, repo, id, ids, `*Id`), or an `error` that quotes nothing of the body. Never a header, a
body or a token.

## Build and test

```sh
cd devc-sbx/proxy
gofmt -l . && go vet ./... && go test ./...
go build ./cmd/devc-sbx-proxy
docker build -t devc-sbx-proxy:dev .     # on a host with Docker
docker run --rm devc-sbx-proxy:dev version
```

The integration test (`internal/proxy/integration_test.go`) needs `git` with `git-http-backend`:
it serves bare repos as a fake github.com and api.github.com behind a test TLS server and runs a
real `git` client through the proxy. Rule fixtures shared with the CLI's Deno tests are in
[../schema/fixtures/](../schema/fixtures/) (`policy.json` + `cases.json`); policies that must be
refused are in [../schema/invalid/](../schema/invalid/). One rule the schema cannot state: a repo
listed twice under names that differ only in case is an error. The GraphQL documents in
`github-api/capture.json` are taken from GitHub CLI's source (MIT; notice in
[../schema/fixtures/github-api/LICENSE-gh](../schema/fixtures/github-api/LICENSE-gh)); they are
test data only and are outside the image's build context. No `gh` source goes into the proxy or
the CLI.
