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
      the user confirms the groups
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
