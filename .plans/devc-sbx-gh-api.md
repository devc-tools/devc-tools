# devc-sbx-gh-api — `gh` and the GitHub API through the proxy

**Not ready: the operation catalog (Contracts → Operations) needs a capture pass first, and the
user picks the groups.**

Opens api.github.com (refused in devc-sbx-proxy-git) under per-repo and account-level `allow`
groups ([devc-sbx-services.md](design/devc-sbx-services.md), 2026-12-08), so the real
`gh` CLI works in the sandbox with the placeholder `GH_TOKEN`. REST is matched by method and path;
GraphQL (`POST /graphql`, which most `gh pr` commands use) by parsing the document. Unknown
requests are refused. After devc-sbx-proxy-git; usable before or after the CLI plans.

This is what lets sandboxes stop needing devc-bridge's `gh-pr-*` commands. Bridge rules that depend
on GitHub state ("only Copilot's threads", "only your PR") need a lookup in the proxy; each such
rule is listed as a step 0 finding before it is built.

## Checklist

- [ ] Step 0: capture the requests `gh` makes for each command in the candidate groups (run `gh`
      through the proxy in a log-only mode against a test repo); write the catalog into this plan;
      the user picks the groups to ship
- [ ] Policy: `allow` per repo and at the top of `github` (policy version 4, Contracts)
- [ ] REST matcher
- [ ] GraphQL matcher (`github.com/vektah/gqlparser/v2`), with node-ID → repo resolution
- [ ] Response handling: none (responses pass through)
- [ ] Fixtures and tests
- [ ] README: the groups, and what stays refused

## Existing touchpoints

- `devc-sbx/proxy/` — the host table, the injection step and the 403 refusal from
  devc-sbx-proxy-git.
- `devc-sbx/schema/policy.schema.json` — version 4 (devc-sbx-services); greenfield, no older versions.
- `devc-bridge/builtin/gh-pr-*`, `docs/bridge-github.md` — the PR-review behaviors to cover or
  deliberately drop.

## Contracts

### Policy addition

```json
"github": {
  "allow": ["user.read"],
  "repos": { "emeraldwalk/devc-tools": { "allow": ["repo.read", "pr.read", "pr.create", "pr.comment"] } }
}
```

`allow` lists **operation groups** (`noun.verb`). A request is allowed iff it is in a group listed
for the repo it targets, or, when it names no repo (`GET /user`, GraphQL `viewer`,
`rate_limit`), in a group of the top-level `allow`. Both default to none. A request whose repo
cannot be determined and that is in no account-level group is refused.

### Operations (draft, to be replaced by step 0's catalog)

| Group          | Examples                                                        |
| -------------- | --------------------------------------------------------------- |
| `user.read`    | account-level: `gh auth status`, `viewer`                       |
| `repo.read`    | `gh repo view`, contents, branches, commits                     |
| `pr.read`      | `gh pr view/list/diff/checks`, review threads                   |
| `pr.create`    | `gh pr create`, `gh pr edit` (title/body/base)                  |
| `pr.comment`   | `gh pr comment`, review replies                                 |
| `pr.review`    | pending review, submit as Comment only                          |
| `issue.read`   | `gh issue view/list`                                            |
| `actions.read` | `gh run list/view`, logs                                        |

No "never" list (decided 2026-12-08): destructive operations (`pr.merge`, `pr.close`,
`release.delete`, `actions.dispatch`, …) are groups like any other, off until listed. Operations
with no concrete need yet (repo settings, secrets, deploy keys, webhooks, branch protection,
collaborators) get no group for now; that is a gap to fill on demand, not a rule.

### Matching

- REST: method + path template (`/repos/{owner}/{repo}/pulls/{n}`); the repo is in the path.
- GraphQL: parse; every top-level field of every operation must be in an allowed group; the repo
  comes from `repository(owner:, name:)` arguments or variables, or, for mutations taking node
  IDs, by resolving the ID with a proxy-side `node(id:)` query (cached). Multiple operations in one
  document, or a document that fails to parse, are refused.
- Refusal: 403 JSON `{"message":"devc-sbx: <reason>"}` so `gh` prints it.

## Concept boundaries

- Operation **groups** are not devc-bridge **capabilities**, though several map to them; do not
  reuse capability names.

## Tests

- Fixtures: recorded `gh` requests (step 0) with expected verdicts; GraphQL documents with node IDs
  from an allowed and a not-allowed repo; multi-operation documents.

## Validation

- `go test ./...` in `devc-sbx/proxy/`; manual `gh pr create`/`view`/`comment` in a sandbox
  allowed, `gh pr merge` refused with the `devc-sbx:` message.
