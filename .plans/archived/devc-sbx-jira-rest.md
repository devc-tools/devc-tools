---
status: done
completed: 2026-12-22
---

# devc-sbx-jira-rest — Jira's REST API in every `allow` group, not only acli's paths

**Repo:** `devc-tools`
**Run on:** a machine with Go and Deno; the host checks need a Jira Cloud site.

Eleven of Jira's groups allow only acli's own endpoints. Each gets the REST call for the same
operation, so an agent can use either. Where the REST call can do more than its group allows, a
proxy-side check (as `issue.edit` has, [devc-sbx-jira-rest-edit](devc-sbx-jira-rest-edit.md))
narrows it. Group names do not change; a config that lists a group gets its REST calls on upgrade.

## Decided with the user (2026-12-22)

- REST access comes from the existing groups; no new group.
- A REST transition may set `resolution`, because Jira records it in the issue's history. No
  other field, and nothing that history leaves out or that changes how it reads
  (`historyMetadata`, `properties`).

## What is known (Jira's OpenAPI spec, `swagger-v3.v3.json`, 2026-12-22; no live site used)

- `POST /issue` and `POST /issue/{key}/transitions` take `IssueUpdateDetails`
  (`additionalProperties: true`): `fields`, `update`, `properties`, `historyMetadata`,
  `transition`. Unchecked, a create could transition, and a transition could edit fields or
  comment.
- `POST /issueLink` takes `type`, `inwardIssue`, `outwardIssue` and `comment`; the last adds a
  comment.
- `PUT /issue/*/assignee` and `DELETE /issue/*/watchers` also match
  `/issue/properties/{propertyKey}` (bulk set and bulk delete of an issue property). No other
  path below matches an operation outside its group.
- Comment bodies may carry `visibility` and `properties`, as the worklog bodies already allowed
  may. Not checked.

## Contract: rules

Paths drop the prefix `/ex/jira/{cloudId}/rest/api/3`. All are added to `catalog/jira.json`
beside the rules there now; none is removed.

| Group               | Added rule                                   | Check                   |
| ------------------- | -------------------------------------------- | ----------------------- |
| `issue.read`        | `POST /comment/list`                         |                         |
| `issue.read`        | `POST /worklog/list`                         |                         |
| `issue.read`        | `POST /changelog/bulkfetch`                  |                         |
| `issue.read`        | `POST /issue/*/changelog/list`               |                         |
| `issue.read`        | `POST /issue/watching`                       |                         |
| `issue.read`        | `POST /jql/match`                            |                         |
| `issue.create`      | `POST /issue`                                | `jira-issue-create`     |
| `issue.edit`        | `PUT /issue/{name}/assignee`                 | `jira-issue-key`        |
| `issue.transition`  | `POST /issue/{name}/transitions`             | `jira-issue-transition` |
| `issue.delete`      | `DELETE /issue/*`                            |                         |
| `issue.archive`     | `PUT /issue/archive`, `PUT /issue/unarchive` |                         |
| `comment.add`       | `POST /issue/*/comment`                      |                         |
| `comment.edit`      | `PUT /issue/*/comment/*`                     |                         |
| `comment.delete`    | `DELETE /issue/*/comment/*`                  |                         |
| `attachment.delete` | `DELETE /attachment/*`                       |                         |
| `watcher.delete`    | `DELETE /issue/{name}/watchers`              | `jira-issue-key`        |
| `link.add`          | `POST /issueLink`                            | `jira-issue-link`       |
| `link.delete`       | `DELETE /issueLink/*`                        |                         |

**Still refused:** `/bulk/issues/*`, `POST /issue/bulk`, `POST /issue/archive` (archives by JQL),
issue, comment and worklog property writes, `/notify`, votes, remote links, adding a watcher, and
every write under `/rest/api/2`.

`notes`: the eleven `acli only: Jira's REST API for this is refused` notes go. `issue.transition`
gets `by REST: a transition id and resolution only`. The `issue.read` and `issue.edit` notes stay.

## Contract: the checks

Shared by all four, in this order, with `jira-issue-edit`'s existing wording:

1. Where the path has an issue segment (the one after `/rest/api/3/issue/`), it matches
   `jiraIssueRe`. Else `not an issue key or id`.
2. The query parses, and has neither `overrideScreenSecurity` nor `overrideEditableFlag`.
3. No `Content-Encoding` but `identity`.
4. The body is at most 1 MiB, else 413. This applies to `jira-issue-key` too, though it does not
   judge the body: the proxy reads only 1 MiB + 1 byte for a checked request, so a longer one
   must never be forwarded.

Then, for all but `jira-issue-key` (which allows an empty body), the body is one JSON object with
no key twice (case folded), and:

- **`jira-issue-create`**: `jira-issue-edit`'s body rules exactly: only `fields` and `update`,
  both objects, neither naming `comment`, `worklog`, `issuelinks` or `attachment`.
- **`jira-issue-transition`**: only `transition` and `fields`, else
  `only "transition" and "fields" are allowed, not "<key>"`. `transition` is required
  (`"transition" is required`) and is an object whose one key is `id`
  (`only "id" is allowed in "transition", not "<key>"`), a string of digits or a JSON integer
  (`"transition" needs a numeric "id"`). `fields`, when present, is an object whose only key is
  `resolution`, exact case (`only "resolution" is allowed in "fields", not "<key>"`); its value
  is not checked. `update` is refused.
- **`jira-issue-link`**: only `type`, `inwardIssue` and `outwardIssue`, else
  `only "type", "inwardIssue" and "outwardIssue" are allowed, not "<key>"`; for `comment`,
  `"comment" is refused here: use its own group`. Their values are not checked.

Gotcha: keys are compared exactly against the allowed lists (`Fields` is refused), and case
folded only for duplicates and refused names, as `jira-issue-edit` does.

The condition lines (`catalog.Checks`, printed by `devc-sbx policy` and `jira.txt`):

- `jira-issue-key`: `issue key or id`
- `jira-issue-create`: `fields and update only; no comment, worklog, issuelinks or attachment`
- `jira-issue-transition`: `transition id and fields.resolution only; issue key or id`
- `jira-issue-link`: `type, inwardIssue and outwardIssue only; no comment`

## Contract: `jira.txt`

In `service_details.ts`, the custom-fields rows `create` and `transition` become:

- `create`: `POST /issue {"fields":{…}}, or acli jira workitem create --from-json, under additionalAttributes`
- `transition`: `set required fields with PUT first (a transition sets only resolution)`

and a block follows it, before the blank line that ends `extra`:

```
REST writes, paths under base (each needs its group; text bodies are ADF JSON, not plain text):
  comment:    POST /issue/<key>/comment {"body":{"type":"doc","version":1,"content":[…]}}
  transition: GET /issue/<key>/transitions for ids, then POST {"transition":{"id":"31"},"fields":{"resolution":{"name":"Done"}}}
  assign:     PUT /issue/<key>/assignee {"accountId":"…"}
  link:       POST /issueLink {"type":{"name":"Blocks"},"inwardIssue":{"key":"…"},"outwardIssue":{"key":"…"}}
```

## Checklist

- [x] `catalog.go`: the four check names and condition lines; `jira.json`: the rules and notes
- [x] `checks.go`: the four checks, sharing the preamble and body rules with `jira-issue-edit`,
      whose behaviour and messages do not change
- [x] Go tests: catalog (each added request passes with its group and with no other), the
      checks' tables, one handler test forwarding a create body byte for byte
- [x] `TestJiraACLIOnlyNotes` replaced: no Jira note starts `acli only`, and every group has a
      rule under `/ex/jira/`
- [x] CLI fixtures `ruleset.json` and `ruleset-min.json` regenerated; the tests that quote the
      acli-only note updated
- [x] `service_details.ts` and its test: `jira.txt` as above
- [x] README § Jira groups: the table's REST calls, the checks, the "Refused" bullet (no
      acli-only groups), `issue.read`'s POST list; a REST comment example
- [x] `proxy/README.md`: the checks (it says `jira-issue-edit` is Jira's one check)
- [x] `design/devc-sbx-services.md` § `jira`: table and prose
- [x] Host checks added to [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Jira
- [x] `deno fmt` on touched markdown and TS; `gofmt` on touched Go

## Validation

- [x] `cd devc-sbx/proxy && gofmt -l . && go vet ./... && go test ./...`: no output from
      `gofmt`, all pass, with cases for:
  - each rule in the table: allowed with its group, `not allowed` without it
  - `PUT /issue/properties/assignee` with `issue.edit` and `DELETE /issue/properties/watchers`
    with `watcher.delete`: refused (`not an issue key or id`)
  - create: `{"fields":{"summary":"x"}}` allowed; `transition`, `properties`,
    `historyMetadata`, `{"update":{"comment":[]}}` and `{"update":{"issuelinks":[]}}` refused
  - transition: `{"transition":{"id":"31"}}`, `{"transition":{"id":31}}` and with
    `"fields":{"resolution":{"name":"Done"}}` allowed; `fields.summary`, `update`,
    `historyMetadata`, `properties`, no `transition`, `{"transition":{"name":"Done"}}` and a
    key twice refused
  - link: the three keys allowed; `comment` and `Comment` refused
  - every check: a gzip body refused, a body over 1 MiB refused with 413
  - `POST /issue/bulk`, `POST /issue/archive`, `POST /bulk/issues/delete`,
    `POST /issue/ABC-1/watchers`, `POST /issue/ABC-1/remotelink` and
    `POST /ex/jira/{cloudId}/rest/api/2/issue/ABC-1/comment` refused with every group listed
- [x] `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`
- [x] `grep -rn 'acli only' devc-sbx --include=*.json --include=*.md --include=*.ts` finds nothing
- [x] `deno task plans check`
- [~] Host check (the user runs it): with `allow: ["issue.read", "issue.create",
  "issue.transition", "comment.add"]`, `curl` with the stand-in as a bearer creates an issue,
  comments on it, and transitions it with `fields.resolution`; the issue's history shows the
  status **and** the resolution change; the same transition with `fields.summary` is refused
  (403, reason in the response). A site whose workflow has no resolution on the transition
  screen answers 400 from Jira: use one that has it

## Relevant Files

- `devc-sbx/proxy/catalog/jira.json`, `catalog.go`, `catalog_test.go`
- `devc-sbx/proxy/internal/policy/checks.go`, `checks_test.go`
- `devc-sbx/proxy/internal/proxy/credentials_test.go`
- `devc-sbx/proxy/internal/ruleset/ruleset_test.go` (only if its expectations name Jira's rules)
- `devc-sbx/cli/service_details.ts`
- `devc-sbx/cli/tests/service_details_test.ts`, `devc-sbx/cli/tests/commands_test.ts`
- `devc-sbx/cli/tests/testdata/ruleset.json`, `ruleset-min.json`
- `devc-sbx/schema/fixtures/credentials-jira/cases.json` (the added `issue.read` POSTs)
- `devc-sbx/README.md`, `devc-sbx/proxy/README.md`
- `.plans/design/devc-sbx-services.md`, `.plans/devc-sbx-host-tests.md`
- As built, also `devc-sbx/proxy/internal/proxy/credentials.go`

## Outcome

Built 2026-12-22 as written: twelve groups gain REST calls and `issue.read` six reads sent as
`POST`, with four new checks beside `jira-issue-edit` (`jira-issue-create` runs the same code).
One addition: a checked request without a body is forwarded with none (`http.NoBody`), since
`DELETE …/watchers` is the first checked call that has none. Go (`gofmt`, `go vet`, `go test
./...`) and Deno (`fmt`, `lint`, `check`, `test`) pass. Not run: the calls against a real Jira site,
among them that the issue's history shows a resolution set by a transition; see
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Jira.
