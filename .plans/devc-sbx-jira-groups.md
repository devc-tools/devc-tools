# devc-sbx-jira-groups — Jira `allow` groups beyond `issue.read`

**Not ready: step 0 (a capture pass on a machine with Jira access) first; the user confirms the
groups.** Last of three, after [devc-sbx-services](archived/devc-sbx-services.md) (the catalog, the
matcher, `allow` replacing `write`) and [devc-sbx-gh-api](archived/devc-sbx-gh-api.md). Built on a machine
that can reach a real Jira Cloud site with a classic API token.

Fills `devc-sbx/proxy/catalog/jira.json` with the groups in
[design/devc-sbx-services.md](design/devc-sbx-services.md) § `jira`, so an agent can comment, log
time, create, edit and transition issues, and, only when listed, delete. Data only, plus tests and
docs: no proxy or CLI code changes unless step 0 finds a request the catalog format cannot express
(stop and report it).

## Checklist

- [ ] Step 0: capture pass (below); write the catalog of requests per group into this plan
- [ ] User confirms the group list (adds, drops or renames) from step 0's table
- [ ] `catalog/jira.json`: every confirmed group; `public` re-checked
- [ ] Tests: per group, the captured requests pass with the group and fail without it; no group's
      rules match another group's captured requests unless step 0 found them shared
- [ ] README: the Jira groups table, what each acli command needs
- [ ] Config contract: `services.jira.allow` group list final ("draft" removed); Gaps line closed
- [ ] Design doc: services doc's Jira table final
- [ ] Host test cases: one case per group in [devc-sbx-host-tests.md](devc-sbx-host-tests.md) § Jira

## Step 0: capture pass

As devc-sbx-jira's (acli in a container, every Atlassian host MITM'd and logged: method, host,
path, whether the token was sent; bodies only for POSTs on the Jira paths), on a test project of a
real site, with the newest acli. For each candidate group, run every acli command that does it and
the documented REST call (curl, `/ex/jira/<cloudId>/rest/api/3/…`) where acli has none:

| Group               | acli (expected; confirm the names with `acli jira workitem --help`) | REST                                     |
| ------------------- | ------------------------------------------------------------------- | ---------------------------------------- |
| `issue.create`      | `workitem create`, `workitem create-bulk`?, sub-task create         | `POST …/issue`                           |
| `issue.edit`        | `workitem edit`, `workitem assign`, labels                          | `PUT …/issue/{id}`                       |
| `issue.transition`  | `workitem transition`                                               | `POST …/issue/{id}/transitions`          |
| `issue.delete`      | `workitem delete`                                                   | `DELETE …/issue/{id}`                    |
| `comment.add`       | `workitem comment create`                                           | `POST …/issue/{id}/comment`              |
| `comment.edit`      | `workitem comment update`?                                          | `PUT …/issue/{id}/comment/{cid}`         |
| `comment.delete`    | `workitem comment delete`?                                          | `DELETE …/issue/{id}/comment/{cid}`      |
| `worklog.add`       | (none known)                                                        | `POST …/issue/{id}/worklog`              |
| `worklog.edit`      | (none known)                                                        | `PUT …/issue/{id}/worklog/{wid}`         |
| `worklog.delete`    | (none known)                                                        | `DELETE …/issue/{id}/worklog/{wid}`      |
| `link.add`          | `workitem link create`?                                             | `POST …/issueLink`                       |
| `link.delete`       | `workitem link delete`?                                             | `DELETE …/issueLink/{lid}`               |
| `attachment.add`    | `workitem attachment …`?                                            | `POST …/issue/{id}/attachments`          |
| `attachment.delete` | `workitem attachment delete`?                                       | `DELETE …/attachment/{aid}`              |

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

- `go test ./...` in `devc-sbx/proxy` (catalog tests with step 0's recorded requests);
  `deno task test` in `devc-sbx/cli` (group names accepted).
- By hand on the Jira machine: with `allow: ["issue.read", "comment.add"]`, `acli jira workitem
  comment create` works and `workitem edit` is refused (the proxy log has the reason; acli prints
  a generic error); with `issue.delete` absent, `workitem delete` is refused.
