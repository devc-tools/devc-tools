# devc-sbx-proxy

The credential-injecting GitHub proxy of devc-sbx (design:
[.plans/design/devc-sbx.md](../../.plans/design/devc-sbx.md)). One runs as a sidecar
container beside each sandbox. The sandbox holds only a **placeholder token**; the proxy
intercepts GitHub's hosts, applies per-repo rules, and swaps the placeholder for the real token
on the requests the rules allow. When the policy has an `anthropic` block it holds the Claude
credential too, with its own placeholder, swapped only on `api.anthropic.com`; with a `jira`
block the Jira API token, its placeholder swapped inside Basic auth on `api.atlassian.com`, under
the site's Jira paths only. No real credential ever enters the sandbox.

`devc-sbx up` (the CLI, a separate plan) starts it and writes its policy; nothing else
configures it.

The policy keeps keys the user's config no longer has: the CLI writes `egress.mode` `"open"`
when the config's `egress.allow` holds `"*"` (else `"allowlist"`, with `"*"` left out),
`egress.private` always `"deny"`, and `read: true` for every listed repo. The proxy still reads
`private: "allow"` and `read: false`; nothing writes them.

## Command line

```
devc-sbx-proxy --policy <file> --state-dir <dir> [--listen :3128] [--listen-net <cidr>[,<cidr>…]]
               [--credential-file <file>] [--anthropic-credential-file <file>]
               [--jira-credential-file <file>]
devc-sbx-proxy ca-cert --state-dir <dir>   # print the CA's public PEM, creating the CA if missing
devc-sbx-proxy version
```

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
- `--anthropic-credential-file` (default `/run/devc-sbx/anthropic-credential`): the real Claude
  credential, first line; read only when the policy has an `anthropic` block. It must start with
  the prefix the block's `header` needs (`sk-ant-oat01-` for `authorization-bearer`,
  `sk-ant-api03-` for `x-api-key`), so a key is never sent as a bearer token or the reverse.
  Never logged. Missing, empty or the wrong prefix: the proxy runs, and requests carrying the
  Claude placeholder are refused (503).
- `--jira-credential-file` (default `/run/devc-sbx/jira-token`): the real Atlassian API token,
  first line; read only when the policy has a `jira` block. Never logged. Missing or empty: the
  proxy runs, and requests carrying the Jira placeholder are refused (503).
- `--state-dir` (default `/var/lib/devc-sbx`, the shared `devc-sbx-proxy-cache` volume):
  `ca/ca.key` (0600), `ca/ca.crt`, `clones/<owner>/<repo>.git` (check clones), `tmp/`.
- The policy and the credential files are re-read on `SIGHUP` and when any of them changes
  (polled every 2 s). `SIGTERM` waits up to 30 s for in-flight requests, then exits 0.

## What it does

| Host                                      | Handling                                                   |
| ----------------------------------------- | ---------------------------------------------------------- |
| `github.com`                              | intercepted (TLS from the proxy's CA); git rules below     |
| `api.github.com`, `uploads.github.com`    | intercepted, refused (403 JSON) until devc-sbx-gh-api      |
| `anthropic.hosts` (`api.anthropic.com`)   | with an `anthropic` block: intercepted; Claude swap below  |
| `jira.hosts` (`api.atlassian.com`)        | with a `jira` block: intercepted; Jira swap below          |
| `jira.site` (`<name>.atlassian.net`)      | with a `jira` block: tunnel, admitted by an allowlist      |
| anything else, `egress.mode: "open"`      | CONNECT tunnel, not intercepted, no credential             |
| anything else, `egress.mode: "allowlist"` | tunnel only for `egress.allow` and GitHub's download hosts |
| anything in `egress.deny`                 | refused (403), in any mode                                 |
| this machine and the local network        | refused (403) under `egress.private: "deny"` (default)     |

Egress (tunnels and plain-HTTP forwarding; never the intercepted GitHub hosts) is decided in this
order, for the request's host and port (the CONNECT port, or the URL's, default 80):

1. An `egress.deny` entry matches → refused.
2. `allowlist` mode and no `egress.allow` entry matches (GitHub's own and download hosts
   excepted) → refused.
3. `localhost` and `*.localhost` → refused, always. Under `private: "deny"` without an
   **exception** (an `egress.allow` entry with an exact host and a port matching the request):
   `docker.internal` and `*.docker.internal` (`host.docker.internal`, `gateway.docker.internal`)
   → refused, without resolving.
4. The host is resolved and **every** address is classed before anything is dialed; one refused
   address refuses the request. Then the addresses are dialed by IP, so nothing re-resolves (a
   name that resolves, or re-resolves, to a refused address is refused: DNS rebinding cannot get
   round it). The dialer's control hook checks the socket's address once more.
   - Always refused: loopback (`127/8`, `::1`), unspecified (`0/8`, `::`), multicast, broadcast.
   - Private, refused under `private: "deny"` without an exception: `10/8`, `172.16/12`,
     `192.168/16` (private network), `169.254/16` and `fe80::/10` (link-local, cloud metadata
     included), `100.64/10` (carrier-grade NAT), `fc00::/7` (IPv6 unique local),
     `64:ff9b:1::/48` (local NAT64), and every subnet of the proxy's own interfaces (Docker
     network; re-read at most every 2 s, so the bridge joined after start counts).
   - IPv4-mapped, IPv4-compatible and NAT64 (`64:ff9b::/96`) addresses are classed by their IPv4
     address.

Refusals are 403 with `devc-sbx: <reason>`; a refusal at step 4 names the address
(`db.test resolves to 10.1.2.3, a private network address; add "db.test:5432" to egress.allow
to open it`), and its log line has an `ip` field. A dial that
fails for any other reason is 502.

On github.com, the placeholder is recognized in `Authorization: Basic` (as user or password),
`token …` and `Bearer …`:

| Request                          | Listed, `read: true`      | Listed, `read: false` | Unlisted                                  |
| -------------------------------- | ------------------------- | --------------------- | ----------------------------------------- |
| upload-pack (`info/refs` + POST) | credential injected       | 403                   | 403; or no credential under `"anonymous"` |
| receive-pack `info/refs`         | injected if any push rule | 403                   | 403                                       |
| receive-pack POST                | ref rules                 | 403                   | 403                                       |
| other `/<owner>/<repo>/…` paths  | forwarded, no credential  | 403                   | 403; or no credential under `"anonymous"` |
| paths naming no repo             | forwarded, no credential  |                       |                                           |

A request carrying some other credential is forwarded with it unchanged. A placeholder is never
forwarded anywhere: it is replaced or stripped.

### The Claude credential

The policy's `anthropic` block (policy version 2) holds the Claude credential's own placeholder
(`sk-ant-oat01-DEVCSBX_…` or `sk-ant-api03-DEVCSBX_…`: the real prefix, since Claude Code and pi
branch on it), its `header` and its `hosts` (anthropic.com names only; none in `egress.deny`).
The host decides first which credential may be injected (`CredentialFor`): GitHub's token only
on GitHub's hosts, the Claude credential only on its own hosts, nothing anywhere else.

On the Claude credential's hosts (port 443 only; an allowlist admits them):

| Request                                                                   | Handling                                   |
| ------------------------------------------------------------------------- | ------------------------------------------ |
| `Authorization: Bearer <placeholder>` (`authorization-bearer`), one value | the real token injected                    |
| `x-api-key: <placeholder>` (`x-api-key`), one value                       | the real key injected                      |
| the placeholder in any other form, or in the other header                 | 403 `permission_error` (Anthropic's shape) |
| some other credential, or none                                            | forwarded unchanged                        |
| the GitHub placeholder                                                    | stripped                                   |

Nothing else is filtered there: the sandbox may use Claude through the proxy. On GitHub's hosts
and plain HTTP the Claude placeholder is stripped from `Authorization` and `x-api-key`; on
tunnelled hosts nothing is seen. Refusals are
`{"type":"error","error":{"type":"permission_error","message":"devc-sbx: …"}}`, which Claude
Code prints.

### The Jira credential

The policy's `jira` block (policy version 3) holds the Jira credential's own placeholder
(`DEVCSBX_…`, never the GitHub one), the Atlassian account's `email`, the `site`, its `cloudId`,
`hosts` (exactly `["api.atlassian.com"]`; neither it nor the site in `egress.deny`) and `write`.
acli sends the API token as `Authorization: Basic base64(<email>:<token>)`; the Jira paths are
`/ex/jira/<cloudId>/` and `/cli/<cloudId>/api/v1/jira/`, the block's cloud id exactly.

On `api.atlassian.com` (port 443 only; an allowlist admits it and the site):

| Request                                                                                     | Handling                    |
| ------------------------------------------------------------------------------------------- | --------------------------- |
| one `Authorization: Basic base64(<email>:<placeholder>)`, the block's email, on a Jira path | the real token injected     |
| the placeholder with another user part, in another header or in the query                   | 403                         |
| the placeholder on any other path (another cloud id, Confluence, `/acli/…`)                 | 403                         |
| the placeholder on a path with `%2F`/`%2f`, a `.` or `..` segment, or an empty one          | 403, before any other check |
| `write: false`, a Jira path, not a read (below)                                             | 403, credential or not      |
| the placeholder, no real token                                                              | 503                         |
| some other credential, or none                                                              | forwarded unchanged         |
| the GitHub or Claude placeholder                                                            | stripped                    |

Basic is parsed with the scheme case-insensitive, the credential base64 (padded, else unpadded),
split at the first `:`; a value that does not decode is not the placeholder. Paths are matched
decoded; the query is ignored. Reads, under `write: false`: `GET`, `HEAD`, `OPTIONS`, and `POST`
to exactly `/ex/jira/<cloudId>/rest/api/3/jql/parse`, `/cli/<cloudId>/api/v1/jira/issue/search/jql`
and `/cli/<cloudId>/api/v1/jira/issue/search/approximate-count` (acli's searches). Refusals are
Jira's error shape, `{"errorMessages":["devc-sbx: …"]}`, e.g. `devc-sbx: services.jira.write is
false; POST /ex/jira/<cloudId>/rest/api/3/issue is a write`; acli prints only its own message, so
the log line is where the reason is. Bodies are not looked at. On GitHub's and Anthropic's hosts
and plain HTTP the Jira placeholder is stripped from `Authorization` (raw or inside Basic) and
`x-api-key`. Other Atlassian hosts (`as.atlassian.com`, the site) are not intercepted.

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
`{"message":"devc-sbx: <reason>"}`, which `gh` prints. Until devc-sbx-gh-api the API is refused
whole, so `gh` commands that use it fail with that message; `gh repo clone` is one of them (it
looks the repo up through the API first), and `git clone https://github.com/<owner>/<repo>` is the
way to clone.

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

`op` is `fetch`, `push`, `web` (other github.com paths), `api`, `anthropic` (the Claude
credential's hosts; `reason` `credential injected` when swapped), `jira` (`api.atlassian.com`
with a `jira` block; with `method` and `path`, never the query or the Basic header; `reason`
`credential injected` when swapped), `tunnel` or `http` (plain HTTP).
Start, reload and stop are logged as `{"t":…,"event":…,"msg":…}`.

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
listed twice under names that differ only in case is an error.
