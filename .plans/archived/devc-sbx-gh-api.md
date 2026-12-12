---
status: done
completed: 2026-12-08
---

# devc-sbx-gh-api — `gh` and the GitHub API through the proxy

**Done** (2026-12-08; see [Implementation notes](#implementation-notes)): built and verified
by the proxy's and CLI's tests; the host checks (Validation) are left for the user. Step 0's
capture ran (`gh-capture-20261208105945/`, local and git-ignored) and the user confirmed the
groups and rules below.
Second of three: after [devc-sbx-services](devc-sbx-services.md) (the catalog format, the path
matcher, policy version 1), before [devc-sbx-jira-groups](devc-sbx-jira-groups.md).

Opens api.github.com (refused since devc-sbx-proxy-git) under account-level and per-repo `allow`
groups ([design/devc-sbx-services.md](../design/devc-sbx-services.md) § `github`, decided
2026-12-08), so the real `gh` CLI works in the sandbox with the placeholder `GH_TOKEN`. REST is
matched by the shared method and path matcher; GraphQL (`POST /graphql`, which most `gh pr`
commands use) by parsing the document. Nothing is allowed until a group is listed.

This is what lets sandboxes stop needing devc-bridge's `gh-pr-*` commands. Bridge rules that depend
on GitHub state ("only Copilot's threads", "only your PR") need a lookup in the proxy; each such
rule is listed as a step 0 finding before it is built.

## Checklist

- [x] Step 0: capture the requests `gh` makes for each command in the candidate groups (run `gh`
      through the proxy in a log-only mode against a test repo); write the catalog into this plan;
      the user confirms the groups. Done 2026-12-08: findings in
      [Step 0 findings](#step-0-findings), groups in Contracts
- [x] `.gitignore`: `gh-capture-*/` (the capture's output, written in the checkout)
- [x] Catalog: `devc-sbx/proxy/catalog/github.json` (Contracts), the GitHub additions to the
      catalog format (`graphql`, the `owner`/`repo` params)
- [x] Config: `services.github.allow` and `services.github.repos.<repo>.allow`, names checked
      against the catalog (exit 2 `unknown group <g> (groups: …)`); default none
- [x] Policy: `github.allow` and `github.repos.<repo>.allow` (version 1, Contracts); schema, Go
      types, CLI types, fixtures
- [x] Proxy: MITM `api.github.com` (and `uploads.github.com` if a group needs it) under the
      groups; REST through the shared matcher with `{owner}`/`{repo}` bound per listed repo
- [x] Proxy: GraphQL matcher (`github.com/vektah/gqlparser/v2`, already a dependency), with
      node-ID → repo and type resolution (Contracts → GraphQL)
- [x] Proxy: search scoped by `repo:` qualifiers (Contracts → Search)
- [x] Proxy: ref-changing operations checked against `push`/`tags`/`workflows` (Contracts → Ref
      changes)
- [x] Capture mode: keep `--capture-github-api` / `DEVC_SBX_CAPTURE_GITHUB_API` as a hidden dev
      switch for later capture passes (it never applies rules), or remove it with the scripts;
      decide while building, record it. Kept (Implementation notes)
- [x] Response handling: none (responses pass through)
- [x] `up` live: both `allow`s; `services:` line and `status` (Contracts)
- [x] Fixtures and tests
- [x] README: the groups, `user.read` for `gh auth status`, what has no group yet
- [x] Config contract: GitHub `allow` Gap closed; services doc's GitHub table final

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
   [driver.sh](../../devc-sbx/capture/github/driver.sh) in it (each command of the draft Operations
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
    "emeraldwalk/devc-tools": { "push": [ … ], "allow": ["repo.read", "pr.create", "pr.comment"] }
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
      "graphql": {
        "mutation": {
          "addComment": ["PullRequest"],
          "updateIssueComment": ["PullRequest"],
          "addPullRequestReviewThreadReply": ["PullRequest"]
        }
      }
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

| Group         | Covers                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| `user.read`   | `GET /`, `GET /user`, GraphQL `viewer` (identity fields only, below): `gh auth status`, `gh api user` |
| `search.read` | search not scoped to listed repos (Search): everything the token can see, private repos included      |

Per repo (`services.github.repos.<repo>.allow`):

| Group              | `gh` commands (../captured)                                                                                                                                                                                                                                                       | Also needs                  |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `repo.read`        | every REST `GET`/`HEAD` under `/repos/{owner}/{repo}/` and every GraphQL query scoped to the repo: `repo view`, `pr list/view/diff/checks/status`, review threads, `issue list/view/status`, `run list/view` and logs, `workflow list/view`, `release list/view/download`, labels |                             |
| `pr.create`        | `pr create` (also `--draft`)                                                                                                                                                                                                                                                      |                             |
| `pr.edit`          | `pr edit` (title, body, base, labels), `pr ready` and `--undo`                                                                                                                                                                                                                    |                             |
| `pr.comment`       | `pr comment` (and `--edit-last`), review-thread replies                                                                                                                                                                                                                           |                             |
| `pr.review`        | `pr review`, pending reviews, threads, submit, delete pending, resolve/unresolve, mark files viewed                                                                                                                                                                               |                             |
| `pr.merge`         | `pr merge` (also `--auto`, `--delete-branch`)                                                                                                                                                                                                                                     | Ref changes                 |
| `pr.close`         | `pr close` (also `--comment`, `--delete-branch`), `pr reopen`                                                                                                                                                                                                                     | Ref changes (branch delete) |
| `issue.create`     | `issue create`                                                                                                                                                                                                                                                                    |                             |
| `issue.edit`       | `issue edit` (title, body, labels, assignees)                                                                                                                                                                                                                                     |                             |
| `issue.comment`    | `issue comment` (and `--edit-last`)                                                                                                                                                                                                                                               |                             |
| `issue.close`      | `issue close` (also `--comment`, `--reason "not planned"`), `issue reopen`                                                                                                                                                                                                        |                             |
| `issue.delete`     | `issue delete`                                                                                                                                                                                                                                                                    |                             |
| `actions.rerun`    | `run rerun`                                                                                                                                                                                                                                                                       |                             |
| `actions.cancel`   | `run cancel`                                                                                                                                                                                                                                                                      |                             |
| `actions.dispatch` | `workflow run`                                                                                                                                                                                                                                                                    |                             |
| `actions.delete`   | `run delete`                                                                                                                                                                                                                                                                      |                             |
| `release.create`   | `release create`, `release upload` (`uploads.github.com`)                                                                                                                                                                                                                         | Ref changes (tag)           |
| `release.edit`     | `release edit`                                                                                                                                                                                                                                                                    | Ref changes (tag rename)    |
| `release.delete`   | `release delete` (also `--cleanup-tag`), `release delete-asset`                                                                                                                                                                                                                   | Ref changes (tag delete)    |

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

| Operation                                                               | Checked as                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mergePullRequest`, `enablePullRequestAutoMerge` (any base)             | a push to the base branch: a matching `push` rule (`"default": true` for the default branch); with `workflows: false`, refused if the PR brings new versions under `.github/workflows/` or `.github/actions/` (the push check's definition, on the PR's head vs base in the check clone) |
| `DELETE git/refs/heads/{name}` (`--delete-branch`)                      | a branch delete: a rule matching `{name}` with `"delete": true`; part of `pr.merge` and `pr.close` only                                                                                                                                                                                  |
| `POST releases` / `PATCH releases/{n}` naming a tag that does not exist | creating a tag: a matching `tags` rule (the JSON body's `tag_name`, and `target_commitish` if a branch)                                                                                                                                                                                  |
| `DELETE git/refs/tags/{name}` (`--cleanup-tag`)                         | a tag delete: a matching rule with `"delete": true`; part of `release.delete` only                                                                                                                                                                                                       |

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

## Implementation notes

Built 2026-12-08 on `main`. Code: `proxy/catalog/github.json` and the catalog loader's GitHub
form; `proxy/internal/ghapi/` (the decision: `ghapi.go` REST and entry point, `graphql.go`,
`search.go`, `refs.go`); `proxy/internal/proxy/api.go` (the handler on `api.github.com` and
`uploads.github.com`, the `Lookup` on GitHub with the real token, the node cache) and
`clones.go` (`mergeGuarded`, `targetGuarded`); policy `github.allow` / `repos.<r>.allow` (schema,
Go, CLI); CLI config, policy, `status`, `services:` line and live apply.

**Capture switch: kept** as a hidden dev switch (`--capture-github-api`, set only by
`DEVC_SBX_CAPTURE_GITHUB_API=1` at `up`; warnings at `up` and `status` unchanged). A later group
(repo settings, Projects, gists) needs the same capture pass, and the mode never applies rules,
so keeping it costs nothing at run time. `capture/github/` stays with it.

**Deviations** (each keeps the security contracts; the design doc's "As built" repeats them):

1. **Nested GraphQL selections.** Matching said "refuse fields returning another repository".
   That is not enough: many edges reach other repos without being `Repository`-typed (an
   author's `pullRequests`, a cross-reference's `source`, a commit's
   `associatedPullRequests`, a linked project's items). Without a schema in the proxy, the
   walker works by field name in two modes:
   - **In the repo** (below `repository`, a resolved `node`/`nodes`, `search` results and a
     mutation's own payload edges): any leaf. An object field stays in the repo only if it is
     one of the in-repo edges (`pullRequest(s)`, `issue(s)`, `comments`, `reviews`,
     `reviewThreads`, `commits`, `labels`, `milestone`, `headRef`/`baseRef`/`refs`,
     `statusCheckRollup`/`checkSuites`/`checkRuns`, `releases`, `tree`/`entries`/`object`, …;
     `inRepoEdges` in `graphql.go`). Each was checked against GitHub's public schema: from the
     types reachable this way, they return the same repo's objects.
   - **Foreign**, below any other object field: only identity leaves (`id`, `number`, `title`,
     `state`, `url`, `name`, `nameWithOwner`, `login`, `totalCount`, page info, `description`,
     `color`, …) and the edges `owner`, `repository`, `author`, `user`, `organization`,
     `project`, `column`, `fieldValueByName`, `nodes`/`edges`/`node`/`pageInfo`.
   - A fragment on an account, repository or project type below the top switches to foreign.
     So `gh pr view` can still show a linked issue's or a parent issue's title and state from
     another repo, as GitHub shows them on the listed repo's pages, but never a body, comments or
     anything listed below it. Every captured `gh` document fits.
2. **The node cache** keeps an id's repo and type for 10 minutes, not for the proxy's life. An
   issue can be transferred to another repo, so the repo of an id is not immutable.
3. **`createPullRequest`'s `headRepositoryId`** is an id like any other: it must resolve to the
   same repo. A PR from a fork that sets it is refused. `gh pr create` in a listed repo does not
   set it.
4. **Auto-merge is checked when it is enabled** (as a merge now: push rule and workflow check
   on the current head). GitHub merges later without asking the proxy, and a head pushed after
   that is not re-checked as a merge. A head push from the sandbox to a listed repo is still
   checked by the push rules (workflow files included).
5. **Merge race.** The check reads the PR's head and runs the workflow check on it. If the head
   moves between the check and GitHub's merge, the merge takes the new head. `expectedHeadOid`,
   when the client sends it, must equal the checked head; the proxy does not add it.
6. **The merge's workflow check.** On the check clone, with `refs/pull/<n>/head` fetched into the
   push quarantine (no ref written in the clone), a path under `.github/workflows` or
   `.github/actions` is refused when it is changed by the PR (merge-base → head) and differs
   between base and head, and either differs from the default branch or was changed on the base
   too. The last case is a real merge of both versions; it is refused rather than computed.
7. **Ref-changing mutations** other than merge and auto-merge (`createRef`, `updateRef(s)`,
   `deleteRef`, `createCommitOnBranch`, `mergeBranch`, `updatePullRequestBranch`,
   `revertPullRequest`, `enqueuePullRequest`, `createLinkedBranch`, `cloneTemplateRepository`)
   are refused by name. The catalog loader refuses a group that lists one.
8. **Release tags.** A release create or edit whose tag does not exist needs a tag rule. With
   `workflows: false`, the release's target (a branch on GitHub, or a commit on one, read in the
   check clone) must bring no guarded file that differs from the default branch. A `PATCH`
   without `tag_name` (publishing a draft) reads the release's tag from GitHub first.
9. **Search** counts as unscoped (needing `search.read`) for any of: no `repo:`; a repo not
   listed or without `repo.read`; `org:`, `user:` or `owner:`; `-repo:`; parentheses; an
   upper-case `OR`/`NOT`; a comma list in `repo:`; an unterminated quote; or a search type that
   is not repo-scoped (users, topics, labels…).
10. **Request hygiene.** The proxy refuses method overrides (`_method`, `X-HTTP-Method-Override`,
    `X-HTTP-Method`), dot segments, and encoded slashes. One exception: inside a ref name
    (`git/refs/heads/<name>`, `git/refs/tags/<name>`), where `gh` sends `feature%2Fa`, an
    encoded slash is allowed when the decoded name is a valid ref name. Request bodies:
    - A GraphQL body is one JSON object (`query`, `variables`, `operationName` only), with no
      key twice at any depth.
    - GraphQL and release bodies: at most 1 MiB, identity encoding only.
11. **REST rules apply on both API hosts**: `release.create`'s asset upload is
    `uploads.github.com`; an account path there is refused like on `api.github.com`.
12. **Same-command analogs beyond the capture**, added to the group of the captured command:
    - `run rerun --failed` / `--job` (`rerun-failed-jobs`, `jobs/{n}/rerun`) in
      `actions.rerun`.
    - `disablePullRequestAutoMerge` (`pr merge --disable-auto`) in `pr.merge`.
    - `removeLabelsFromLabelable` on issues in `issue.edit`.
13. **`status`** shows a repo's groups as `; api <groups>` after its rules, and an account
    line `GitHub API, no repo: <groups>` only when there are some. The `services:` line counts
    groups: `github (2 repos, 5 groups)`, without the count when there are none.

**Fixtures.**

- `schema/fixtures/github-api/capture.json` is every request shape of the capture, keyed by
  capture command and tested against each group alone (`TestCapturedRequests`).
- `proxy.log` records shapes, not documents. The GraphQL documents were therefore rebuilt from
  `gh`'s own query builders and validated against GitHub's public schema. Repo names and ids are
  fixture values (`o/r`, `PR_kwDOFixture…`). The documents are gh's query text (MIT): the notice
  is in `schema/fixtures/github-api/LICENSE-gh` (added 2026-12-08). The proxy and CLI code hold
  no gh source (checked line by line against gh's tree, 2026-12-08); keep gh text to test data.
- `github-api*/cases.json` hold the refusal cases. `schema/invalid/github-allow-*.json` hold
  the bad group lists.

**Not verified here** (no Docker or `gh` in this environment):

- The Validation host checks: real `gh` in a sandbox, `gh auth status` with and without
  `user.read`, `gh pr merge` refused then allowed, `--delete-branch`.
- The gated e2e tests.
- GitHub's real answers to the proxy's node and PR lookups. The queries were validated against
  the public schema and tested against a fake GitHub only.

## Outcome

`gh` and the GitHub API through
the proxy. api.github.com and uploads.github.com are judged per request by
`proxy/catalog/github.json`:

- **Groups**: account-level `user.read` (identity `viewer`, `/user`) and `search.read` in
  `services.github.allow`. Per repo: `repo.read` for every read, plus PR, issue, Actions and
  release write groups.
- **REST**: rules bound to the request's listed repo; an unlisted repo gets no API access.
- **GraphQL**: one operation per document; nested selections walked in-repo or foreign
  (identity fields only). Node ids are resolved proxy-side with the real token, and mutations
  are grouped by the resolved type.
- **Search** scoped by `repo:`, else `search.read`.
- **API ref changes**: merges and auto-merge into any base are checked as a push, the
  workflow check included. `--delete-branch` and release tags need their rules. Contents and
  git-data writes are in no group.
- **CLI**: both `allow`s validated against the catalog, written to the policy, applied live,
  shown in `status` and the `services:` line.
- **Capture switch**: kept as a hidden dev switch.
- **Docs**: README, proxy README and design docs updated; config contract Gap closed.

Verified:

- In `devc-sbx/cli`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`
  (216 passed, 5 gated e2e ignored).
- In `devc-sbx/proxy`: `gofmt -l`, `go vet ./...`, `go test ./...` (fixtures from the
  capture's request shapes; an integration test with a fake GitHub and real check clones).

Not run (host): the gated e2e, and real `gh` in a sandbox (the plan's Validation).
