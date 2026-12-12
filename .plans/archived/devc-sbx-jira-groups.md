---
status: done
completed: 2026-12-08
---

# devc-sbx-jira-groups — Jira `allow` groups beyond `issue.read`

**Done 2026-12-08** (the by-hand check on a Jira machine not run; it is in devc-sbx-host-tests.md). Last of three, after [devc-sbx-services](devc-sbx-services.md) (the catalog, the
matcher, `allow` replacing `write`) and [devc-sbx-gh-api](devc-sbx-gh-api.md). Built on a machine
that can reach a real Jira Cloud site with a classic API token.

Fills `devc-sbx/proxy/catalog/jira.json` with the groups in
[design/devc-sbx-services.md](../design/devc-sbx-services.md) § `jira`, so an agent can comment, log
time, create, edit and transition issues, and, only when listed, delete. Data only, plus tests and
docs: no proxy or CLI code changes unless step 0 finds a request the catalog format cannot express
(stop and report it).

## Checklist

- [x] Step 0: capture pass (below); write the catalog of requests per group into this plan
- [x] User confirms the group list (adds, drops or renames) from step 0's table
- [x] `catalog/jira.json`: every confirmed group; `public` re-checked
- [x] Tests: per group, the captured requests pass with the group and fail without it; no group's
      rules match another group's captured requests unless step 0 found them shared
- [x] README: the Jira groups table, what each acli command needs
- [x] Config contract: `services.jira.allow` group list final ("draft" removed); Gaps line closed
- [x] Design doc: services doc's Jira table final
- [x] Host test cases: one case per group in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Jira

## Step 0: capture pass

**Script: `devc-sbx/capture/jira/capture.sh --writes`** (on a host with Docker; `--help`). Its
`writes` phase drives every group below in `--project` on throwaway work items labelled
`devcsbx-capture-<time>`, and `summary.md` § "Requests per group" lists each group's requests
(command names `GROUP:WHAT`). If Docker Desktop's file sharing shows the token file stale
("mkdir …: file exists", or the run stops with "the token file is not in the container"), pass
`--token-file` a fresh copy at a new path or restart Docker Desktop.

**acli 1.3.42-stable's commands (from its help, 2026-12-08):** `workitem comment create|update|
delete|list|visibility`; `workitem link create|delete|list|type` (`create` and `delete` also take
`--from-json`/`--from-csv`); `workitem attachment list|delete` (**no add**: `attachment.add` is
REST only); **no worklog commands** (the three `worklog.*` groups are REST only); `create-bulk`
(`--from-json`/`--from-csv`); `--jql`/`--filter` on `edit`, `assign`, `transition`, `delete`,
`archive`, `clone` and `comment create`; `comment create --edit-last` (edits the last comment).
Not in the table, to decide from the capture: `workitem clone`, `archive`/`unarchive`, `watcher
remove` (the script runs them; their command names start with `other.`).

### Step 0 findings (acli 1.3.42-stable, 2026-12-08)

Run on a personal free Jira Cloud site (one team-managed Kanban project), not a company site.
Paths below drop the prefixes: `/cli/…` is `/cli/{cloudId}/api/v1/jira`, `/ex/…` is
`/ex/jira/{cloudId}/rest/api/3`. All on `api.atlassian.com`.

| Group               | Requests (acli command, or REST where acli has none)                                                                                                        |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issue.create`      | `POST /cli/…/issue` (`create`, sub-task: `parentIssueId` in the body); `POST /cli/…/issue/bulk-create` (`create-bulk`); `POST /cli/…/issue/clone` (`clone`) |
| `issue.edit`        | `PUT /cli/…/issue` (`edit`: summary, description, labels add/remove); `PUT /cli/…/issue/assign` (`assign`, also `--remove-assignee`)                        |
| `issue.transition`  | `POST /cli/…/issue/transition`                                                                                                                              |
| `issue.delete`      | `DELETE /cli/…/issue` (keys in the `issueIdsOrKeys` query)                                                                                                  |
| `issue.archive`     | `PUT /cli/…/issue/archive`, `PUT /cli/…/issue/unarchive`                                                                                                    |
| `comment.add`       | `POST /cli/…/issue/comment` (`comment create`)                                                                                                              |
| `comment.edit`      | `PUT /cli/…/issue/*/comment/*` (`comment update`); `PUT /cli/…/issue/comment` (`comment create --edit-last`)                                                |
| `comment.delete`    | `DELETE /cli/…/issue/*/comment/*`                                                                                                                           |
| `worklog.add`       | REST `POST /ex/…/issue/*/worklog`                                                                                                                           |
| `worklog.edit`      | REST `PUT /ex/…/issue/*/worklog/*`                                                                                                                          |
| `worklog.delete`    | REST `DELETE /ex/…/issue/*/worklog/*`                                                                                                                       |
| `attachment.add`    | REST `POST /ex/…/issue/*/attachments` (multipart, `X-Atlassian-Token: no-check`)                                                                            |
| `attachment.delete` | `DELETE /cli/…/issue/attachment/delete/*`                                                                                                                   |
| `watcher.delete`    | `DELETE /cli/…/issue/*/watcher` (`watcher remove`; `accountId` in the query)                                                                                |
| `link.add`          | `POST /cli/…/issue/link` (`link create --out --in --type`; the type by name, e.g. `Blocks`)                                                                 |
| `link.delete`       | `DELETE /cli/…/issue/link/delete/*` (`link delete --id`)                                                                                                    |

- **Shared paths, told apart by method:** `/cli/…/issue` is create (POST), edit (PUT), delete
  (DELETE); `/cli/…/issue/comment` is add (POST) and `--edit-last` (PUT). The catalog's rules carry
  methods, so no format change is needed.
- **Bulk is not a separate endpoint.** acli's endpoints take a list of keys (`issues`,
  `issueIdsOrKeys`); `--jql` searches, then makes one call with every key, to the same path as a
  single key. Only `create-bulk` has its own path. So a group allows multi-issue changes; a path
  rule cannot keep bulk out.
- **Reads first:** single-key writes make none. `--jql` writes first call `POST /ex/…/jql/parse`
  and `POST /cli/…/issue/search/jql` (both in `issue.read`), so they need `issue.read` alongside.
- **`link create --from-csv`** sends the same `POST /cli/…/issue/link` but failed with keys in
  the CSV ("Issue does not exist"), so the CSV form wants something else (ids?); same path either
  way. acli's help says `--type` takes outward descriptions; it wants the type's name.
- **Comment edit/delete** carry the issue key and comment id only: they cannot be limited to the
  user's own comments by path; Jira's permissions decide.
- Reads met on the way, all GETs under `/cli/…` (already `issue.read`): `issue/*/comment`,
  `groups/picker`, `project/*/role`, `issue/link-types`, `issue/*/link/list`,
  `issue/attachment/list/*`, `issue/*/watcher`.
- Off the Jira paths, with no user token: analytics (`POST as.atlassian.com/api/v1/batch`, acli's
  own Basic key) on every command, Sentry on errors, `/_edge/tenant_info` on the site at login.

### Decided with the user (2026-12-08)

- Groups: the table's 14, plus **`issue.archive`** (archive and unarchive) and
  **`watcher.delete`** (acli has no command to add a watcher).
- **`create-bulk` and `clone` are in `issue.create`.**
- **`comment create --edit-last` is in `comment.edit`** (it rewrites a comment).
- Bulk: accepted that each group allows multi-issue changes (paths cannot prevent it).

As devc-sbx-jira's (acli in a container, every Atlassian host MITM'd and logged: method, host,
path, whether the token was sent; bodies only for POSTs on the Jira paths), on a test project of a
real site, with the newest acli. For each candidate group, run every acli command that does it and
the documented REST call (curl, `/ex/jira/<cloudId>/rest/api/3/…`) where acli has none:

| Group               | acli (expected; confirm the names with `acli jira workitem --help`) | REST                                |
| ------------------- | ------------------------------------------------------------------- | ----------------------------------- |
| `issue.create`      | `workitem create`, `workitem create-bulk`?, sub-task create         | `POST …/issue`                      |
| `issue.edit`        | `workitem edit`, `workitem assign`, labels                          | `PUT …/issue/{id}`                  |
| `issue.transition`  | `workitem transition`                                               | `POST …/issue/{id}/transitions`     |
| `issue.delete`      | `workitem delete`                                                   | `DELETE …/issue/{id}`               |
| `comment.add`       | `workitem comment create`                                           | `POST …/issue/{id}/comment`         |
| `comment.edit`      | `workitem comment update`?                                          | `PUT …/issue/{id}/comment/{cid}`    |
| `comment.delete`    | `workitem comment delete`?                                          | `DELETE …/issue/{id}/comment/{cid}` |
| `worklog.add`       | (none known)                                                        | `POST …/issue/{id}/worklog`         |
| `worklog.edit`      | (none known)                                                        | `PUT …/issue/{id}/worklog/{wid}`    |
| `worklog.delete`    | (none known)                                                        | `DELETE …/issue/{id}/worklog/{wid}` |
| `link.add`          | `workitem link create`?                                             | `POST …/issueLink`                  |
| `link.delete`       | `workitem link delete`?                                             | `DELETE …/issueLink/{lid}`          |
| `attachment.add`    | `workitem attachment …`?                                            | `POST …/issue/{id}/attachments`     |
| `attachment.delete` | `workitem attachment delete`?                                       | `DELETE …/attachment/{aid}`         |

Also record:

- Reads each write command makes first (they need `issue.read` too, or the group includes them:
  decide per group with the user; default: the group includes only its writes, and README says
  which groups need `issue.read` alongside).
- Bulk commands (`create-bulk`, `--jql` on edit/transition/delete): whether they are one endpoint
  or loops of single ones. A bulk endpoint is not in any group yet (the services design leaves
  bulk out); loops are covered by the single group.
- Requests on `api.atlassian.com` outside the Jira paths with no token (update check, others):
  they go in `public` only if acli fails without them.
- Whether `comment.edit`/`delete` can be limited to the user's own comments by path (expected:
  no; Jira's permissions decide).
- acli's version.

## Existing touchpoints

- `devc-sbx/proxy/catalog/jira.json` — from devc-sbx-services; this plan adds groups.
- `devc-sbx/proxy/internal/catalog/` tests (or where devc-sbx-services put them).
- `devc-sbx/README.md` § Jira; `.plans/design/devc-sbx-config.md` § `services.jira`;
  `.plans/design/devc-sbx-services.md` § `jira`.

## Contracts

- Group names `noun.verb` as in the services design; step 0 may change the list only with the
  user's agreement. No wildcard groups; destructive groups (`*.delete`) are ordinary groups, off
  until listed.
- Each group's rules use `{cloudId}` and `*` for ids; exact paths, prefixes (`/**`) only where a
  group covers a whole subtree by design (none expected outside `issue.read`).
- acli's undocumented `/cli/{cloudId}/api/v1/jira/…` paths are listed exactly as captured.

## Concept boundaries

- A group covers a kind of operation, not content (`issue.edit` can blank a field).
- Jira project permissions still apply on top: a group lets a request through the proxy, Jira may
  still refuse it.

## Validation

- [x] `go test ./...` in `devc-sbx/proxy` (catalog tests with step 0's recorded requests);
      `deno task test` in `devc-sbx/cli` (group names accepted).
- [~] By hand on the Jira machine (not run here: no Jira site or Docker in the build container;
  it is the first case under Jira groups in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md)): with `allow: ["issue.read", "comment.add"]`, `acli jira workitem
  comment create` works and `workitem edit` is refused (the proxy log has the reason; acli prints
  a generic error); with `issue.delete` absent, `workitem delete` is refused.

## Outcome

Jira's `allow` groups
beyond `issue.read`, as `proxy/catalog/jira.json` data from a capture pass of acli
1.3.42-stable: `issue.create` (also `create-bulk`, `clone`), `issue.edit` (also `assign`),
`issue.transition`, `issue.delete`, `issue.archive`, `comment.add`, `comment.edit` (also
`--edit-last`), `comment.delete`, `worklog.add`/`edit`/`delete` and `attachment.add` (REST
only), `attachment.delete`, `watcher.delete`, `link.add`, `link.delete`. Catalog tests check
each group's captured requests pass with it and with no other; the CLI accepts the names (its
starter config lists them). README § Jira groups, the config contract (Gap closed) and the
services design updated. Verified: `gofmt -l`, `go vet`, `go test ./...` in `devc-sbx/proxy`;
`deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sbx/cli`. Not
run: the by-hand checks on a Jira machine, now under Jira in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md).
