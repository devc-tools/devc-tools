# devc-sbx-gh-api — `gh` and the GitHub API through the proxy

**Not ready: step 0 (a capture pass of `gh`'s requests) first, and the user confirms the groups.**
Second of three: after [devc-sbx-services](archived/devc-sbx-services.md) (the catalog format, the path
matcher, policy version 1), before [devc-sbx-jira-groups](devc-sbx-jira-groups.md).

Opens api.github.com (refused since devc-sbx-proxy-git) under account-level and per-repo `allow`
groups ([design/devc-sbx-services.md](design/devc-sbx-services.md) § `github`, decided
2026-12-08), so the real `gh` CLI works in the sandbox with the placeholder `GH_TOKEN`. REST is
matched by the shared method and path matcher; GraphQL (`POST /graphql`, which most `gh pr`
commands use) by parsing the document. Nothing is allowed until a group is listed.

This is what lets sandboxes stop needing devc-bridge's `gh-pr-*` commands. Bridge rules that depend
on GitHub state ("only Copilot's threads", "only your PR") need a lookup in the proxy; each such
rule is listed as a step 0 finding before it is built.

## Checklist

- [ ] Step 0: capture the requests `gh` makes for each command in the candidate groups (run `gh`
      through the proxy in a log-only mode against a test repo); write the catalog into this plan;
      the user confirms the groups. **Tooling ready, capture not run** (2026-12-08): see
      [Step 0: the capture pass](#step-0-the-capture-pass)
- [ ] Catalog: `devc-sbx/proxy/catalog/github.json` (Contracts), the GitHub additions to the
      catalog format (`graphql`, the `owner`/`repo` params)
- [ ] Config: `services.github.allow` and `services.github.repos.<repo>.allow`, names checked
      against the catalog (exit 2 `unknown group <g> (groups: …)`); default none
- [ ] Policy: `github.allow` and `github.repos.<repo>.allow` (version 1, Contracts); schema, Go
      types, CLI types, fixtures
- [ ] Proxy: MITM `api.github.com` (and `uploads.github.com` if a group needs it) under the
      groups; REST through the shared matcher with `{owner}`/`{repo}` bound per listed repo
- [ ] Proxy: GraphQL matcher (`github.com/vektah/gqlparser/v2`), with node-ID → repo resolution
- [ ] Response handling: none (responses pass through)
- [ ] `up` live: both `allow`s; `services:` line and `status` (Contracts)
- [ ] Fixtures and tests
- [ ] README: the groups, `user.read` for `gh auth status`, what has no group yet
- [ ] Config contract: GitHub `allow` Gap closed; services doc's GitHub table final

## Step 0: the capture pass

**Tooling ready, capture not run.** Built 2026-12-08; it needs Docker and a logged-in `gh`, so it
runs on the user's machine.

### The capture mode (decided 2026-12-08)

- **Proxy:** `--capture-github-api` (off by default). `api.github.com` and `uploads.github.com`
  are MITM'd as now, but every request is forwarded with the real token swapped in for the
  placeholder (`token <real>`), no rule applied, and logged as an `op: "capture"` line: method,
  host, path, query keys (never values), `auth` (what the request carried), `token` (whether the
  real one went), status, and for `POST /graphql` the operations (type, name, top-level fields,
  fragments followed), the variable names (nested keys as dotted paths) and the owner, name, repo,
  id and `*Id` argument values (variables resolved). No header, body or token. Parsed with
  `github.com/vektah/gqlparser/v2` (the dependency the matcher uses). While it is on, `t` is to
  the nanosecond and a `capture` event at start says so. Code: `internal/proxy/capture.go`,
  `graphql.go`; tests in `capture_test.go`.
- **CLI:** `DEVC_SBX_CAPTURE_GITHUB_API=1` in `up`'s environment, read only when `up` starts a
  sandbox (or `build` replaces one). Any other non-empty value is exit 2; set on a running
  sandbox, exit 2 (`down` first). The proxy is labelled `devc-sbx.capture=github-api`; `up`
  prints two warnings and a `capture:` line, and `up` (on a running sandbox) and `status` warn
  again while the label is there. **Not a config setting** and not in the config contract: it
  goes away with this plan's proxy work (or stays as a hidden dev switch; decide then).

### How to run the capture

On a machine with Docker, a logged-in `gh` (with the `workflow` scope for the Actions writes:
`gh auth refresh -s workflow`), Deno and this checkout:

1. Make a **throwaway** repo, e.g. `gh repo create <you>/devc-sbx-capture --private --add-readme`.
   The script writes to it: two branches, two PRs (one **merged** into the default branch, one
   closed), review comments and threads, an issue (closed, then deleted: needs admin), a label,
   a release with its tag and assets (deleted), and a `workflow_dispatch` workflow file on the
   default branch (dispatched, run cancelled, rerun, cancelled and deleted; the file removed).
   It never edits, closes or deletes anything it did not create.
2. Run, from the checkout:

   ```sh
   devc-sbx/capture/github/capture.sh --repo <you>/devc-sbx-capture
   ```

   It checks your permission on the repo, says what it will do and asks you to type the repo
   name (`--yes` skips that), starts a volume sandbox `gh-capture` (`--name`; it must not exist)
   in capture mode with your normal `config.jsonc`, runs
   [driver.sh](../devc-sbx/capture/github/driver.sh) in it (each command of the draft Operations
   table, plus devc-bridge's review GraphQL as `gh api graphql`), collects the proxy log, writes
   the report and removes the sandbox (`--keep` leaves it running, still in capture mode).
   `DEVC_SBX` overrides the devc-sbx command (default `deno run …` on the checkout's
   `cli/main.ts`). Egress must let the sandbox reach `objects.githubusercontent.com` (release
   downloads; the default `"*"` does).
3. Output in `./gh-capture-<time>/`: `report.md` (each command's requests, then **By group**: each
   group's distinct requests, paths templated: the catalog's input; holds the repo's name and
   object ids, no token or body), `proxy.log`, `commands.tsv`, `transcript.txt` (command output:
   your repo's data, review before sharing). A last scan redacts your `gh auth token` from every
   output file and says so if it was found (it should never be).
4. Share `report.md`; the catalog and the groups are written from it into this plan.

Not captured: Copilot review requests (each spends a review), `gh pr checkout` and other git
paths (github.com, already governed), repo settings and the other "no group" operations.

## Existing touchpoints

- `devc-sbx/proxy/internal/proxy/github.go`, `proxy.go` — the GitHub host table, the injection
  step and the 403 refusal from devc-sbx-proxy-git.
- `devc-sbx/proxy/catalog/`, the catalog loader and the path matcher from devc-sbx-services.
- `devc-sbx/schema/policy.schema.json` — version 1 (greenfield, no new version).
- `devc-sbx/cli/config.ts`, `policy.ts`, `config_diff.ts`, `output.ts`.
- `devc-bridge/builtin/gh-pr-*`, `docs/bridge-github.md` — the PR-review behaviors to cover or
  deliberately drop.

## Contracts

### Config and policy

```jsonc
"github": {
  "credential": { "source": { "command": ["gh", "auth", "token"] } },
  "allow": ["user.read"],
  "repos": {
    "emeraldwalk/devc-tools": { "push": [ … ], "allow": ["repo.read", "pr.read", "pr.create", "pr.comment"] }
  }
}
```

The policy's `github` block carries the same two `allow` lists of group names. A request is
allowed iff it is in a group listed for the repo it targets, or, when it names no repo (`GET
/user`, GraphQL `viewer`, `rate_limit`), in a group of the top-level `allow`. A request whose repo
cannot be determined and that is in no account-level group is refused, as is a request for a repo
not listed (unlisted repos get no API access, whatever `egress`).

### Catalog — `catalog/github.json`

The devc-sbx-services catalog format, plus, per group, an optional `graphql` member:

```json
{
  "params": {},
  "groups": {
    "user.read": { "rest": [{ "methods": ["GET"], "paths": ["/user"] }], "graphql": { "query": ["viewer"] } },
    "pr.create": {
      "rest": [{ "methods": ["POST"], "paths": ["/repos/{owner}/{repo}/pulls"] }],
      "graphql": { "mutation": ["createPullRequest"] }
    }
  }
}
```

- A group is either a rule list (the Jira form) or `{ "rest": [rules], "graphql": { "query"?:
  [fields], "mutation"?: [fields] } }`. The loader accepts the object form only where the proxy
  handles GraphQL (GitHub); a test fails otherwise.
- `{owner}` and `{repo}` are bound by the proxy to each listed repo (compared case-insensitively),
  not set by the policy. Account-level groups have no repo params.

### Operations (draft, to be replaced by step 0's catalog)

| Group          | Examples                                                        |
| -------------- | --------------------------------------------------------------- |
| `user.read`    | account-level: `gh auth status`, `viewer`                       |
| `repo.read`    | `gh repo view`, contents, branches, commits                     |
| `pr.read`      | `gh pr view/list/diff/checks`, review threads                   |
| `pr.create`    | `gh pr create`                                                  |
| `pr.edit`      | `gh pr edit` (title/body/base)                                  |
| `pr.comment`   | `gh pr comment`, review replies                                 |
| `pr.review`    | pending review, submit                                          |
| `pr.merge`     | `gh pr merge`                                                   |
| `pr.close`     | `gh pr close/reopen`                                            |
| `issue.read`   | `gh issue view/list`                                            |
| `issue.create` | `gh issue create`                                               |
| `issue.edit`   | `gh issue edit`                                                 |
| `issue.comment`| `gh issue comment`                                              |
| `issue.close`  | `gh issue close/reopen`                                         |
| `actions.read` | `gh run list/view`, logs                                        |
| `actions.rerun`| `gh run rerun`                                                  |
| `actions.cancel`| `gh run cancel`                                                |
| `actions.dispatch`| `gh workflow run`                                            |
| `release.read` | `gh release view/list/download`                                 |
| `release.create`| `gh release create/upload` (`uploads.github.com`)              |
| `release.edit` | `gh release edit`                                               |
| `release.delete`| `gh release delete`                                            |

No "never" list (decided 2026-12-08): destructive operations are groups like any other, off until
listed. Operations with no concrete need yet (repo settings, secrets, deploy keys, webhooks,
branch protection, collaborators) get no group for now; a gap to fill on demand, not a rule.

### Matching

- REST: the shared matcher; the repo is in the path (`/repos/{owner}/{repo}/…`).
- GraphQL: parse; every top-level field of every operation must be in an allowed group; the repo
  comes from `repository(owner:, name:)` arguments or variables, or, for mutations taking node
  IDs, by resolving the ID with a proxy-side `node(id:)` query (cached). Multiple operations in one
  document, or a document that fails to parse, are refused.
- Refusal: 403 JSON `{"message":"devc-sbx: <reason>"}` so `gh` prints it.

### Output

`services: github (2 repos, 5 groups)`; `status` lists the account-level groups and each repo's.

## Concept boundaries

- Operation **groups** are not devc-bridge **capabilities**, though several map to them; do not
  reuse capability names.
- GitHub's `issue.read` and Jira's `issue.read` are different groups in different catalogs.
- `workflows` (pushes bringing workflow files) and `actions.dispatch` (triggering runs) are
  separate opt-ins.

## Tests

- Fixtures: recorded `gh` requests (step 0) with expected verdicts; GraphQL documents with node IDs
  from an allowed and a not-allowed repo; multi-operation documents; account-level requests with
  and without `user.read`.

## Validation

- `go test ./...` in `devc-sbx/proxy/`; manual `gh pr create`/`view`/`comment` in a sandbox
  allowed, `gh pr merge` refused with the `devc-sbx:` message until `pr.merge` is listed;
  `gh auth status` refused until `user.read` is listed.
