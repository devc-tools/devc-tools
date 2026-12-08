# devc-sbx-gh-api — `gh` and the GitHub API through the proxy

**Ready** (2026-12-08): step 0's capture ran (`gh-capture-20261208105945/`, local and
git-ignored) and the user confirmed the groups and rules below.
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
      the user confirms the groups. Done 2026-12-08: findings in
      [Step 0 findings](#step-0-findings), groups in Contracts
- [ ] `.gitignore`: `gh-capture-*/` (the capture's output, written in the checkout)
- [ ] Catalog: `devc-sbx/proxy/catalog/github.json` (Contracts), the GitHub additions to the
      catalog format (`graphql`, the `owner`/`repo` params)
- [ ] Config: `services.github.allow` and `services.github.repos.<repo>.allow`, names checked
      against the catalog (exit 2 `unknown group <g> (groups: …)`); default none
- [ ] Policy: `github.allow` and `github.repos.<repo>.allow` (version 1, Contracts); schema, Go
      types, CLI types, fixtures
- [ ] Proxy: MITM `api.github.com` (and `uploads.github.com` if a group needs it) under the
      groups; REST through the shared matcher with `{owner}`/`{repo}` bound per listed repo
- [ ] Proxy: GraphQL matcher (`github.com/vektah/gqlparser/v2`, already a dependency), with
      node-ID → repo and type resolution (Contracts → GraphQL)
- [ ] Proxy: search scoped by `repo:` qualifiers (Contracts → Search)
- [ ] Proxy: ref-changing operations checked against `push`/`tags`/`workflows` (Contracts → Ref
      changes)
- [ ] Capture mode: keep `--capture-github-api` / `DEVC_SBX_CAPTURE_GITHUB_API` as a hidden dev
      switch for later capture passes (it never applies rules), or remove it with the scripts;
      decide while building, record it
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

## Step 0 findings

Capture of 2026-12-08 (`gh` in the sandbox image, a throwaway repo, every command of the draft
table; report: `gh-capture-20261208105945/report.md`, raw lines in its `proxy.log`; not
committed, git-ignored). Failures were expected: `repo-clone` (git on github.com, repo not listed),
`pr-checks` (no checks), the final branch deletes (already deleted by `--delete-branch`).

1. **GraphQL reads are not separable by object type.** Nearly every command, read or write, sends
   `query repository`; PR, issue, release and Actions reads differ only in nested fields. Queries
   cannot change state. → one per-repo read group, `repo.read`; `pr.read`, `issue.read`,
   `actions.read`, `release.read` dropped.
2. **Search reaches past the listed repos.** `pr list --search`, `gh status` and `GET
   /search/issues` search everything the token sees. → scoped by `repo:` qualifiers (Search).
3. **Some API writes change git refs**, bypassing the push check: `mergePullRequest` writes the
   base branch; `--delete-branch` sends `DELETE git/refs/heads/{name}`; `POST releases` creates a
   tag; `release delete --cleanup-tag` sends `DELETE git/refs/tags/{name}`. The script's own setup
   used `PUT contents/{path}` and `POST git/refs`. → ref changes need the matching rules (Ref
   changes); the contents and git-data write APIs are in no group.
4. **Account-level reads were wider than expected.** `gh status` reads `/notifications` and
   `/users/{login}/received_events` (cross-repo). `viewer` also appears inside repo commands (gh
   resolves `@me`), and `__type` (schema introspection) inside several.
5. **Mutations are shared across PRs and issues**: `addComment`, `addLabelsToLabelable`,
   `removeLabelsFromLabelable`, `updateIssueComment`. → group by the resolved node's type.
6. New: `gh run delete` (`DELETE actions/runs/{n}`) → `actions.delete`. Release asset uploads go
   to `uploads.github.com`. Workflows are also addressed by file name
   (`actions/workflows/<file>.yml`).

Decided with the user (2026-12-08): 1, 2, 4 and 5 as recommended; 3 for **every** merge (not only
into the default branch): an API write never reaches further than the push, tag and workflow
rules already allow.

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
    "user.read": { "rest": [{ "methods": ["GET"], "paths": ["/", "/user"] }] },
    "pr.comment": {
      "graphql": { "mutation": { "addComment": ["PullRequest"], "updateIssueComment": ["PullRequest"],
                                 "addPullRequestReviewThreadReply": ["PullRequest"] } }
    }
  }
}
```

- A group is either a rule list (the Jira form) or `{ "rest"?: [rules], "graphql"?: { "query"?:
  [fields], "mutation"?: { field: [node types] } } }`. A mutation's node types are the types its
  subject id must resolve to (`PullRequest`, `Issue`, `Release`, …; the owning PR or issue for a
  comment, review, thread or label target); `[]` means the mutation names the repo itself
  (`createPullRequest`, `createIssue`: `repositoryId`). The loader accepts the object form only
  for GitHub; a test fails otherwise.
- `{owner}` and `{repo}` are bound by the proxy to each listed repo (compared case-insensitively);
  `{n}` is a numeric segment, `{name}` any one segment, `{path}` the rest (`/**`), as patterns
  `*` and `/**` (the catalog keeps the readable names; the loader maps them).
- The step 0 report's "By group" section is the source for every group's REST paths and GraphQL
  fields; the implementer writes the file from it and the tables below, and tests every recorded
  request against it.

### Groups

Account-level (`services.github.allow`):

| Group         | Covers                                                                                 |
| ------------- | -------------------------------------------------------------------------------------- |
| `user.read`   | `GET /`, `GET /user`, GraphQL `viewer` (identity fields only, below): `gh auth status`, `gh api user` |
| `search.read` | search not scoped to listed repos (Search): everything the token can see, private repos included |

Per repo (`services.github.repos.<repo>.allow`):

| Group              | `gh` commands (captured)                                                       | Also needs              |
| ------------------ | ------------------------------------------------------------------------------- | ----------------------- |
| `repo.read`        | every REST `GET`/`HEAD` under `/repos/{owner}/{repo}/` and every GraphQL query scoped to the repo: `repo view`, `pr list/view/diff/checks/status`, review threads, `issue list/view/status`, `run list/view` and logs, `workflow list/view`, `release list/view/download`, labels | |
| `pr.create`        | `pr create` (also `--draft`)                                                     |                         |
| `pr.edit`          | `pr edit` (title, body, base, labels), `pr ready` and `--undo`                   |                         |
| `pr.comment`       | `pr comment` (and `--edit-last`), review-thread replies                         |                         |
| `pr.review`        | `pr review`, pending reviews, threads, submit, delete pending, resolve/unresolve, mark files viewed | |
| `pr.merge`         | `pr merge` (also `--auto`, `--delete-branch`)                                    | Ref changes             |
| `pr.close`         | `pr close` (also `--comment`, `--delete-branch`), `pr reopen`                    | Ref changes (branch delete) |
| `issue.create`     | `issue create`                                                                   |                         |
| `issue.edit`       | `issue edit` (title, body, labels, assignees)                                    |                         |
| `issue.comment`    | `issue comment` (and `--edit-last`)                                              |                         |
| `issue.close`      | `issue close` (also `--comment`, `--reason "not planned"`), `issue reopen`      |                         |
| `issue.delete`     | `issue delete`                                                                   |                         |
| `actions.rerun`    | `run rerun`                                                                      |                         |
| `actions.cancel`   | `run cancel`                                                                     |                         |
| `actions.dispatch` | `workflow run`                                                                   |                         |
| `actions.delete`   | `run delete`                                                                     |                         |
| `release.create`   | `release create`, `release upload` (`uploads.github.com`)                         | Ref changes (tag)       |
| `release.edit`     | `release edit`                                                                   | Ref changes (tag rename) |
| `release.delete`   | `release delete` (also `--cleanup-tag`), `release delete-asset`                  | Ref changes (tag delete) |

A write group does not imply `repo.read`; `gh` reads before most writes, so in practice a repo
lists `repo.read` with them (README says so; `up` does not add it).

No "never" list (decided 2026-12-08): destructive operations are groups like any other, off until
listed. Operations with no group (the contents and git-data write APIs, repo settings, secrets,
deploy keys, webhooks, branch protection, collaborators, `gh status`'s notifications and events)
are refused; a gap to fill on demand, not a rule.

### Matching

- REST: the shared matcher; the repo is in the path (`/repos/{owner}/{repo}/…`).
- GraphQL: parse. One operation per document (more, or a parse failure: refused). Every top-level
  field must be allowed:
  - `repository(owner:, name:)`: a listed repo with `repo.read`. Inside it, fields returning
    another repository (`parent`, `forks`, `templateRepository`, and any other whose type is
    `Repository` or a connection of it) are refused unless that is resolvable to a listed repo
    (simplest: refuse them; the capture's commands use none).
  - `node(id:)` / `nodes(ids:)`: each id resolved; its repo listed with `repo.read`.
  - `viewer`: only identity fields (`login`, `id`, `databaseId`, `name`, `url`, `avatarUrl`);
    passes with `user.read` or any repo group (gh resolves `@me` in repo commands). Anything
    deeper (`viewer.repositories`, …) refused.
  - `__type`, `__schema`: always pass (schema, no data).
  - `search`: Search below.
  - `rateLimit`: always passes.
  - a mutation: its field in a group listed for the repo its subject resolves to, with the node
    type the catalog gives. Every id argument naming an object owned by a repo (subject, label,
    thread, comment, review) must resolve to that same repo; user ids (`assigneeIds`,
    `actorIds`, `userIds`, `reviewerIds`) are exempt.
- Resolution: a proxy-side `node(id:) { __typename … repository { nameWithOwner } }` (or the
  owning PR/issue's repository) with the real token, cached per id for the proxy's life (ids are
  immutable).
- Refusal: 403 JSON `{"message":"devc-sbx: <reason>"}` so `gh` prints it; GraphQL refusals as
  HTTP 403 too (gh prints the message).

### Search

GraphQL `search(query:)` and REST `GET /search/{issues,commits,code,repositories,…}?q=`: the
query's `repo:` qualifiers are parsed (also `org:`/`user:`, which count as unscoped). It passes
when it has at least one `repo:` qualifier, every one names a listed repo with `repo.read`, and
there is no `org:`/`user:`; otherwise it needs account-level `search.read`.

### Ref changes

API operations that change a ref pass only if the git rules would allow the same change by push:

| Operation                                                    | Checked as                                                           |
| ------------------------------------------------------------ | -------------------------------------------------------------------- |
| `mergePullRequest`, `enablePullRequestAutoMerge` (any base)   | a push to the base branch: a matching `push` rule (`"default": true` for the default branch); with `workflows: false`, refused if the PR brings new versions under `.github/workflows/` or `.github/actions/` (the push check's definition, on the PR's head vs base in the check clone) |
| `DELETE git/refs/heads/{name}` (`--delete-branch`)            | a branch delete: a rule matching `{name}` with `"delete": true`; part of `pr.merge` and `pr.close` only |
| `POST releases` / `PATCH releases/{n}` naming a tag that does not exist | creating a tag: a matching `tags` rule (the JSON body's `tag_name`, and `target_commitish` if a branch) |
| `DELETE git/refs/tags/{name}` (`--cleanup-tag`)               | a tag delete: a matching rule with `"delete": true`; part of `release.delete` only |

The base, head and PR state come from a proxy-side lookup of the PR (number or node id), not
from the request. No other ref-writing API (`PUT contents`, `POST git/refs`, `PATCH git/refs`,
merges API, `PUT pulls/{n}/update-branch`, …) is in any group.

### Output

`services: github (2 repos, 5 groups)`; `status` lists the account-level groups and each repo's.

## Concept boundaries

- Operation **groups** are not devc-bridge **capabilities**, though several map to them; do not
  reuse capability names.
- GitHub has no `issue.read` (reads are `repo.read`); Jira's `issue.read` is its own catalog's.
- The capture driver's labels (`pr.read`, `actions.read`, …, in `capture/github/driver.sh` and
  the report) are the draft's names, not catalog groups.
- `workflows` (pushes bringing workflow files) and `actions.dispatch` (triggering runs) are
  separate opt-ins.

## Tests

- Fixtures: the step 0 requests (from the local `proxy.log`; repo names and ids replaced by
  fixture values) with expected verdicts per group; GraphQL documents with node ids from an
  allowed and a not-allowed repo, and of the wrong type (`addComment` on an issue under
  `pr.comment` only); multi-operation documents; `viewer` with identity fields and with
  `repositories`; search with and without `repo:`; a merge into the default branch with and
  without a `"default": true` rule, into another branch, and bringing a workflow file under
  `workflows: false`; branch and tag deletes with and without `delete`.

## Validation

- `go test ./...` in `devc-sbx/proxy/`; manual `gh pr create`/`view`/`comment` in a sandbox
  allowed, `gh pr merge` refused with the `devc-sbx:` message until `pr.merge` is listed;
  `gh auth status` refused until `user.read` is listed; `gh pr merge --delete-branch` refused
  without a matching `delete` rule.
