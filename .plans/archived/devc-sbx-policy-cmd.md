---
status: done
completed: 2026-12-09
---

# devc-sbx-policy-cmd — `devc-sbx policy [SERVICE]`: the ruleset the proxy enforces

**Complete (2026-12-09).** Shape agreed with the user 2026-12-09. It replaces `devc-sbx service`
([devc-sbx-service-cmd.md](devc-sbx-service-cmd.md)). Where the build differs from the
contracts below, § As built says so and wins.

The goal is that a user or an agent can see exactly how access is constrained, written in each
API's own terms, so they can say "looks good" or "that rule allows XYZ". The proxy is the source
of truth: it prints the rules it would enforce from a `policy.json`, using its embedded catalogs,
and the CLI turns that into text. Every catalog group shows up, applied or not, so the same view
answers "what could I allow, and what would that let through".

Out of scope: a dry-run `policy check METHOD URL`, filtering responses, and rewriting the decision
engine to be generic.

## Checklist

- [x] Catalogs: an optional top-level `"notes"` map in `jira.json` and `github.json`, with scope
      notes for broad groups; the loader checks it
- [x] Proxy: `devc-sbx-proxy rules --policy <file>` prints the ruleset JSON (below)
- [x] Proxy: `ghapi` exports the nested-read field lists that `rules` prints, so the output and
      the walker share one source
- [x] CLI: `policy [SERVICE] [--name SANDBOX] [--config] [--json]` (dispatch, `--help`, `USAGE`,
      `USAGE_LINE`)
- [x] CLI: get the ruleset: `docker exec` in a running proxy; otherwise `docker run --rm` the
      proxy image against the applied `policy.json`; with `--config`, against a `policy.json`
      built from the config (no credential read, no network)
- [x] CLI: add what only the CLI knows (credential source, config key paths, applied time) and
      print `--json`
- [x] CLI: text output for `policy` (applied groups only) and `policy SERVICE` (every group)
- [x] CLI: remove `service` entirely (see § Removing `service`); `status` left as it was (see
      § As built)
- [x] Unconfigured built-ins: `policy jira` / `policy claude` still list what could be allowed
      (see § Services not configured)
- [x] Tests (Go and Deno), below
- [x] README: replace "Seeing a service's options" with "Seeing the policy"; update the command
      list; the proxy's default refusal and unfiltered responses go in the proxy description,
      not in the output
- [x] Design docs: `.plans/design/devc-sbx-cli-surface.md` (command, help text);
      `.plans/design/devc-sbx-services.md` § The catalog (`notes`, `rules` subcommand)
- [x] Host test case in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Credentials and
      `services`

## As built

- **No mounts.** A stopped sandbox and `--config` run the image as
  `docker run --rm devc-sbx-proxy:dev rules --policy-json <document>` (`rules` takes `--policy
  <file>` or `--policy-json <document>`, exactly one): the CLI's runner has no stdin, and a bind
  mount of a temp file fails when the CLI runs where Docker cannot see its files. A running proxy
  is still `docker exec <proxy> devc-sbx-proxy rules --policy /etc/devc-sbx/policy.json`; one
  from before `rules` (its usage on stderr) falls back to the image, with a note on stderr.
- **`status` unchanged.** Its `policy:` lines were already a one-line-per-item summary, and its
  `services:` block shows what `policy` does not (the sandbox env names, the auth form).
- **Text layout.** A group is a head line (`name`, repos in the GitHub summary, `✓` and the
  description in `policy SERVICE`, `(no token)` for `(public)`), its `⚠` note on the next line,
  then its rules indented, one REST path per line (`GET,HEAD  /path`), GraphQL as
  `QUERY fields  (condition)` / `MUTATION fields  (on PullRequest)`, wrapped at 100 columns.
  Param values are written back as `{cloudId}` in paths, the value in the head line. The GitHub
  summary ends with `also: <check names> (devc-sbx policy github)`; the git block has one row per
  repo (`fetch · push main (default) · tags v* · workflows refused`), then `web pages` and
  `other repos`. `policy github` puts each repo's git row and groups under
  `owner/repo (services.github.repos."owner/repo".allow)` and lists the checks in full.
- **Checks** are `always`, `viewer`, `node ids`, `in-repo reads`, `nested reads`, `search
  scope`, `ref writes`.
- **Unknown-group pointer:** `Run "devc-sbx policy jira" for each group's meaning and rules.`
- **Fixtures.** The CLI's tests answer `rules` with `cli/tests/testdata/ruleset*.json`, which
  proxy/internal/ruleset's `TestCLIFixtures` checks are its output for its testdata policies.
- Verified: `gofmt -l`, `go vet ./...`, `go test ./...` in `devc-sbx/proxy`; `deno fmt --check`,
  `deno lint`, `deno task check`, `deno task test` in `devc-sbx/cli`. Not run: anything against
  Docker (none where this was built); the host cases are in devc-sbx-host-tests.

## Contracts

### Catalog `notes`

```json
{ "groups": { … }, "descriptions": { … },
  "notes": { "issue.read": "all projects", "repo.read": "incl. Actions logs, release assets" } }
```

- Optional. Keys must be group names in the catalog; each value is one line, at most 50
  characters, lower-case first letter, no final period. Matching never reads it.
- A note says what a broad group covers that a reader might not expect. Write notes at least for
  Jira `issue.read`, GitHub `repo.read` and `search.read`; add others where a wildcard or a
  search reaches further than the group's name suggests.

### Proxy `rules` subcommand

```
devc-sbx-proxy rules --policy <file> [--allow-missing-params]
```

- Loads and checks the policy exactly as `serve` does, then prints the ruleset JSON to stdout and
  exits 0. Exit 2 if the policy is invalid, with the same message `serve` would give. It doesn't
  listen, needs no credential files and makes no network calls.
- `--allow-missing-params`: a catalog-backed credentials entry may leave out `params`. The rules
  then keep `{param}` in their paths, and `params` in the output holds each param's pattern
  (`{"cloudId": {"pattern": "^…$"}}`) instead of a value. Used only by `--config`.
- Add it to the usage comment at the top of `proxy/cmd/devc-sbx-proxy/main.go`.

The ruleset JSON (the proxy writes everything except the fields marked _CLI_):

```json
{
  "sandbox": "acme",                                  // CLI
  "source": "running" | "applied" | "config",         // CLI
  "applied_at": "2026-12-08T14:02:00Z",               // CLI; left out for "config"
  "services": [
    {
      "name": "github",
      "credential": { "kind": "command", "argv": ["gh", "auth", "token"] },   // CLI
      "unlisted": "refuse" | "anonymous",
      "account": { "groups": [ GROUP, … ] },
      "repos": [
        {
          "repo": "acme/api",
          "git": {
            "fetch": true,
            "push": [{ "branch": "main", "force": false, "delete": false, "default": true }],
            "tags": [{ "tag": "v*", "force": false, "delete": false }],
            "workflows": false,
            "web": true
          },
          "groups": [ GROUP, … ]
        }
      ],
      "checks": [
        { "name": "nested reads", "rule": "outside the repo, identity fields only",
          "fields": ["login", "name", "number", "title", "state", "url", …] },
        { "name": "search scope", "rule": "repo: qualifiers within listed repos, else search.read" },
        { "name": "ref writes", "rule": "API writes that move a ref are judged as the push" }
      ]
    },
    {
      "name": "jira",
      "hosts": ["yourco.atlassian.net", "api.atlassian.com"],
      "auth": { "basic": "you@example.com" },
      "credential": { "kind": "file", "path": "~/.config/devc-sbx/jira-token" },   // CLI
      "params": { "cloudId": "3f2a…" },
      "groups": [ GROUP, … ]                          // "(public)" first, then catalog order
    },
    {
      "name": "sentry",
      "hosts": ["sentry.io"], "auth": "bearer",
      "groups": [{ "name": "(rules)", "applied": true, "rules": [ RULE, … ] }]
    }
  ],
  "egress": { "any": false, "hosts": ["pypi.org", …], "deny": ["…"], "private_exceptions": ["host:port", …] },
  "private": "refused"
}
```

`GROUP`:

```json
{ "name": "issue.read", "applied": true,
  "description": "view and search issues, comments, boards, filters, dashboards",
  "note": "all projects",                             // when the catalog has one
  "config": "services.jira.allow",                    // CLI; left out for (public)/(rules)/(all)
  "token": true,                                      // false for (public): never sent the credential
  "rules": [ RULE, … ] }
```

`RULE`, one of:

```json
{ "kind": "rest", "methods": ["GET", "HEAD", "OPTIONS"], "path": "/ex/jira/3f2a…/**",
  "host": "api.atlassian.com", "wildcard": true }
{ "kind": "graphql", "operation": "query" | "mutation", "fields": ["addComment", …],
  "subject": ["PullRequest"], "condition": "identity fields only" }
{ "kind": "any" }
```

- REST paths are written the way the API docs write them. Params are filled in, and GitHub's
  `{owner}/{repo}` becomes the repo itself inside a repo's groups (`/repos/acme/api/pulls`).
  `wildcard` is true when the path ends in `/**` or holds `*`. `host` is left out when the rule
  applies to every host of its service.
- `subject` is present for mutations only; `[]` means the repository itself. `condition` carries
  restrictions that aren't a field list (e.g. `viewer`).
- Groups appear whether or not they are applied (`applied: false`), in catalog order. Pseudo-groups
  are always `applied: true`: `(public)` for a catalog's public rules, `(rules)` for a custom
  service's rules, `(all)` for Claude.
- Order of services: `github`, `claude`, `jira`, then custom services in `credentials` order.
  Only services present in the policy appear (`github` always).
- Built-in catalog services missing from the policy (Jira when `services.jira` isn't set) still
  appear, with `"configured": false`, no `hosts`/`params`, and every group `applied: false`.
  Claude, which has no catalog, appears as `{ "name": "claude", "configured": false }`.
  Configured services carry `"configured": true`.
- `checks` list GitHub's decisions that aren't method and path. Their field lists come from
  `ghapi`'s own variables (exported or behind an accessor), never copied.

### CLI command

```
devc-sbx policy [SERVICE] [--name SANDBOX] [--config] [--json]
```

- `USAGE` line (replacing `service`): `policy [SERVICE] [--name NAME]   the rules the proxy enforces (SERVICE: every group, applied marked)`.
- SERVICE: `github`, `claude`, `jira`, a custom service's name, or `egress`. A SERVICE that isn't
  in the ruleset gives exit 2: `devc-sbx: no service "X" in this policy (services: github, jira, …)`.
- The sandbox comes from `--name`, otherwise the usual resolution (the folder you're in, else
  `default`). A name with no sandbox: the usual exit 2. With `--config`, no sandbox is needed;
  `--name` is then ignored.
- Where the ruleset comes from:
  - running sandbox: `docker exec <proxy container> devc-sbx-proxy rules --policy <PROXY_POLICY_PATH>`;
    `source: "running"`
  - stopped sandbox: `docker run --rm` the proxy image with the host's `policy.json` mounted
    read-only; `source: "applied"`
  - `--config`: the CLI builds `policy.json` from the config, as `up` would but with generated
    placeholders, no credential read and no Jira `params`, writes it to a temp file and runs the
    image with `--allow-missing-params`; `source: "config"`
- Docker missing or not running: exit 3, as other commands.
- `applied_at`: when `up` or `build` last applied the policy (the agent picks a reliable source,
  e.g. `applied.json`'s write time).

### Text output

No colour. The header is `sandbox: NAME · applied <date time>`, or `sandbox: NAME · not running ·
applied …`, or `config.jsonc (not applied)` with `--config`. Default refusal and unfiltered
responses are **not** printed; they're properties of the proxy, documented in the README.

`policy` prints every service, with **applied groups only**. One block per service and host, the
group name in the first column, rules indented under it:

```
sandbox: acme · applied Dec 8 14:02

github · api.github.com · token: github
  repo.read     acme/api, acme/web
                  GET   /repos/{repo}/**                 ⚠ incl. Actions logs, release assets
                  QUERY repository  node  nodes
                  QUERY search  GET /search/*            repo: ⊆ listed repos
  pr.create     acme/api
                  POST  /repos/{repo}/pulls
                  MUT   createPullRequest
  user.read
                  GET   /user  /  /rate_limit
                  QUERY viewer                           identity fields
  (all)           nested reads outside the repo          identity fields only

github · github.com (git) · token: github
  fetch         acme/api, acme/web
  push          acme/api  main                           no force, no delete
                acme/api  feature/*                      force
  tags          acme/api  v*
  workflows     refused
  web           acme/api, acme/web                       no token

jira · yourco.atlassian.net  api.atlassian.com · token: jira
  (public)        GET   /acli/api/v1/version             no token
  issue.read      GET   /ex/jira/{cloudId}/**            ⚠ all projects
                  GET   /cli/{cloudId}/api/v1/jira/**
                  POST  …/jql/parse  …/search/jql  …/search/approximate-count
  comment.add     POST  /cli/{cloudId}/api/v1/jira/issue/comment

sentry · sentry.io · token: sentry
  (rules)         GET   /api/0/projects/acme/**
                  POST  /api/0/projects/acme/*/issues/

claude · api.anthropic.com · token: claude
  (all)           *

egress          pypi.org  registry.npmjs.org  proxy.golang.org     no token
private         refused
```

- In the summary view, GitHub groups are merged across repos: the group name is followed by the
  repos it's applied to, and paths keep `{repo}`.
- `unlisted: anonymous` adds `fetch, web  any other repo  no token` to the git block. Egress `any`
  prints `egress  *  no token`. Egress `deny` entries add `denied  host …`. Private exceptions
  add `private  refused (except host:port, …)`.
- `⚠ note` follows a group's first rule when the catalog has a note.
- `…/` shortening is allowed only for paths that repeat the line above's prefix; never drop a rule.

`policy SERVICE` prints **every group** of that service. Applied groups get `✓`. Each group
shows its description, then its rules. The header line has the service's settings (site, email,
credential source as text, never a value). The view ends with `✓ = in <config key> · applied at
"devc-sbx up"`. For GitHub: an `account` block, then one block per repo, whose first line holds
its git settings (`fetch ✓ · push main, feature/* (force) · tags v* · workflows refused`),
followed by that repo's groups with `{repo}` filled in. `policy egress` prints the egress and
private lines only.

```
jira · yourco.atlassian.net · you@example.com · token: file ~/.config/devc-sbx/jira-token
     (public)          GET    /acli/api/v1/version                       no token
  ✓  issue.read        view and search issues, comments, boards, filters, dashboards
                       GET    /ex/jira/{cloudId}/**                      ⚠ all projects
                       …
     issue.create      create issues and sub-tasks (also create-bulk, clone)
                       POST   /cli/{cloudId}/api/v1/jira/issue
                       …

  ✓ = in services.jira.allow · applied at "devc-sbx up"
```

### Services not configured

`policy` (the summary) leaves out services that aren't configured. `policy jira` with no
`services.jira` prints `jira · not configured`, every group unmarked with its description and
rules (`{cloudId}` kept), then
`Add "services.jira" to config.jsonc (site, email, credential, allow); see the README's "Jira".`
`policy claude` with no `services.claude` prints `claude · not configured` and
`Add "services.claude" to config.jsonc to hold your Claude token in the proxy; see the README's
"Claude without a login".` These are the hint lines `service` prints today; move them, don't
reword them.

### Removing `service`

`policy` takes over everything `service` did. Delete the command and its code, and repoint
every reference, so that `grep -rn "devc-sbx service\|SERVICE_USAGE_LINE"` over `devc-sbx/` and
`.plans/design/` finds nothing:

- `cli/main.ts`: the `USAGE` line, `TAKES_NAME` (`service` took a positional service name;
  `policy` takes SERVICE positionally and the sandbox via `--name`, as `up` and `build` take
  PATH positionally and the sandbox via `--name`),
  the dispatch case.
- `cli/commands.ts`: `SERVICE_USAGE_LINE`, the no-NAME listing and per-service views, and their
  hint lines. Keep any counting helper `up` or `status` still use (`servicesSummary`).
- `cli/services.ts`: the unknown-group pointer becomes
  `Run "devc-sbx policy jira" (or "policy github") for each group's rules.`; the
  `descriptions` comment names `devc-sbx policy`.
- `cli/config.ts`: the starter config's three comments point at `devc-sbx policy github` /
  `devc-sbx policy jira`.
- Tests: `cli/tests/main_test.ts`, `commands_test.ts`, `config_test.ts`,
  `user_devcontainer_test.ts` (its `service` reference).
- `README.md`: "Seeing a service's options" replaced; the GitHub and Jira group sections and the
  command list point at `policy`.
- `.plans/design/devc-sbx-cli-surface.md` (command list, `--help`, the example run),
  `.plans/design/devc-sbx-config.md` § "Seeing it" (rewrite for `policy`, keep an "Earlier:"
  line naming devc-sbx-service-cmd), `.plans/design/devc-sbx-services.md` § The catalog.
- `devc-sbx-host-tests.md`: replace the `devc-sbx service` case with `policy` cases (running,
  stopped, `--config`, an unconfigured `policy jira`).

The catalog `descriptions` stay; `policy SERVICE` shows them.

`--json` prints the ruleset JSON with the CLI fields added: the same data, every group,
`applied` flagged. Pretty-printed, two-space indent.

## Concept boundaries

- **`policy.json`** (the existing file, written by `up`, read by the proxy) and **the ruleset**
  (new: the JSON `rules` prints, expanded from `policy.json` and the catalogs) are different
  things. Don't name a type or file in a way that confuses them; the ruleset is never written to
  disk by the CLI except as `--json` output.
- **`applied`** on a group means "in the policy's allow list". The `applied` value of `source` and
  `applied.json` (the CLI's drift record) are different things.
- **`status`'s `config changed:` / `needs build:`** stay in `status`; `policy` doesn't report
  drift.
- **`descriptions`** (the existing catalog map) and **`notes`** (new): a description says what a
  group is for; a note warns what it reaches.

## Gotchas

- The CLI imports the catalogs as JSON modules (`cli/services.ts`). Add `notes?: Record<string,
  string>` to their TS type.
- The catalog loader uses `DisallowUnknownFields`: `notes` must be added to its raw struct.
- Keep catalog `groups` key order (the JSON file's order) everywhere; never sort.
- `✓` is U+2713 and `⚠` is U+26A0; tests compare exact strings.
- Claude's credentials entry: check how its "every request" is expressed in `policy.json`, and
  print it as `{ "kind": "any" }` whatever its form.

## Tests

- Go (`catalog_test.go`): `notes` keys must be groups; the length and case rules hold.
- Go (`main_test.go` or a new `rules` test): a policy with GitHub (two repos, account groups,
  push rules), Jira and a custom service gives the expected ruleset JSON (golden file).
  `--allow-missing-params` gives patterns. An invalid policy exits 2. Every catalog group
  appears, with `applied` matching the policy.
- Go: the `checks` field lists are the walker's (one test that would fail if they were copied).
- Deno: `policy` and `policy jira` / `github` / `egress` text from a fixed ruleset (golden
  strings); `--json` adds the CLI fields; unknown SERVICE exits 2; `--config` builds a
  `policy.json` without reading credentials (a `command` source that would fail is never run).
- Deno: `policy jira` / `policy claude` with neither configured print the not-configured views.
- Go: a policy without Jira still gives the Jira catalog with `configured: false`.
- Deno: `service` is gone (`devc-sbx service` is an unknown command, exit 2); the unknown-group
  error points at `devc-sbx policy jira`.

## Relevant Files

- `devc-sbx/proxy/catalog/catalog.go`, `catalog_test.go`, `jira.json`, `github.json`: `notes`.
- `devc-sbx/proxy/cmd/devc-sbx-proxy/main.go`: the `rules` subcommand.
- `devc-sbx/proxy/internal/policy/`: loading and the rule expansion `rules` uses.
- `devc-sbx/proxy/internal/ghapi/graphql.go`: `inRepoEdges`, `foreignLeaves`, `foreignEdges`.
- `devc-sbx/proxy/internal/proxy/github.go`: git fetch, push and web decisions (what `git` reports).
- `devc-sbx/cli/commands.ts`: the command, how the proxy is run (`ca-cert` is the `docker run --rm`
  pattern), `status`, and removing `service`.
- `devc-sbx/cli/policy.ts`: building `policy.json` (reused by `--config`).
- `devc-sbx/cli/services.ts`: catalog types, the unknown-group error.
- `devc-sbx/cli/resources.ts`: `PROXY_IMAGE`, `PROXY_POLICY_PATH`.
- `devc-sbx/README.md`, `.plans/design/devc-sbx-cli-surface.md`, `.plans/design/devc-sbx-services.md`.

## Outcome

`devc-sbx policy
[SERVICE] [--name NAME] [--config] [--json]` shows the rules the proxy enforces, in each API's
own terms, printed by the proxy itself (`devc-sbx-proxy rules`, proxy/internal/ruleset): a
running proxy's through `docker exec`, else the image's on the policy last applied (or, with
`--config`, the policy config.jsonc would give; no credential read, Jira's `{cloudId}` kept).
No SERVICE: every configured service's applied groups with their methods and paths, GraphQL
fields and git rules, then egress; with one, every group it has, the applied ones marked `✓`,
a built-in not configured with how to add it. `--json` adds each group's config key and each
service's credential source. Catalogs gain optional `notes` (the `⚠` lines; `issue.read`,
`repo.read`, `search.read`); the GraphQL walker's field lists are exported so the printed
checks are its own. Replaces `devc-sbx service`; `status` unchanged. README § Seeing the
policy, the config contract, services and CLI surface designs updated; host cases in
devc-sbx-host-tests. Verified: `gofmt -l`, `go vet`, `go test ./...` in `devc-sbx/proxy`;
`deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sbx/cli`. Not
run: anything against Docker.
