---
status: done
completed: 2026-12-17
depends_on: []
---

# devc-sbx-jira-rest-edit — `issue.edit` allows Jira's REST edit (custom fields), checked by the proxy

`issue.edit` today covers acli's own edit endpoint only, so an agent cannot set a custom field
(acli has no flag for one). Jira's REST call for it, `PUT /rest/api/3/issue/<key>`, is refused
by every group. This plan adds it to `issue.edit` with a proxy-side check, so the group gains
field edits (custom fields included) and nothing else: no archive, no deletes, nothing Jira
leaves out of the issue's history.

Decided with the user (2026-12-17): in `issue.edit` (not a new group), and constrained by a
check rather than a bare `*` path.

## Why a check, not a path (from Jira's OpenAPI spec, `swagger-v3.v3.json`, 2026-12-17)

- `PUT /rest/api/3/issue/*` also matches the only two literal `PUT` paths under `/issue/`:
  `archive` and `unarchive` (bulk archive, `issue.archive`'s job).
- The body, `IssueUpdateDetails`, has `additionalProperties: true` and five documented keys:
  `fields`, `update`, `properties` (entity properties: not fields, not in the history),
  `historyMetadata` (changes how the history entry reads, actor included) and `transition`.
  `update` takes `add`, `set`, `remove`, `edit` and `copy` operations on any field name; the
  spec shows `update.comment[].add` (on Transition issue) and says nothing on what `comment`,
  `worklog`, `issuelinks` or `attachment` accept there. Those would bypass `comment.add`,
  `worklog.add`, `link.add` and their delete groups, and a removed comment is not in the history.
- Query: `notifyUsers` (only honoured for admins; notification, not history), `returnIssue`,
  `expand` (response shape) are harmless. `overrideScreenSecurity` and `overrideEditableFlag`
  edit hidden or uneditable fields (admin apps only): refused.

## Checklist

- [x] Catalog format: a rule in a rule-list group may carry `"check": "<name>"`, naming a check
      the proxy implements. Only one exists: `jira-issue-edit`. `Parse` refuses an unknown check
      name, a check in `public`, and a check in the `github` catalog. A custom service's `rules`
      entry with `check` is refused when the policy loads. Package doc of `catalog` updated
- [x] `catalog/jira.json` `issue.edit` gains
      `{"methods": ["PUT"], "paths": ["/ex/jira/{cloudId}/rest/api/3/issue/{name}"], "check": "jira-issue-edit"}`;
      its description becomes `edit issues (summary, description, labels, any field) and assign them`
- [x] Matching: a request that matches a rule without a check is allowed as today. A request
      that matches only checked rules is allowed when one of their checks passes, else refused
      (403) with the first check's reason. A request matching no rule is refused as today
- [x] The `jira-issue-edit` check (contract below), in the proxy, with the body read only for
      requests that need it and forwarded byte for byte when allowed
- [x] Ruleset (`devc-sbx-proxy rules`): a REST rule with a check carries `"condition"`, the
      check's one line (below). `devc-sbx policy` prints it after the path,
      `PUT  /ex/jira/<cloud id>/rest/api/3/issue/*  (fields and update only; …)`, as GraphQL
      conditions are printed today
- [x] Tests: catalog parse (check accepted, unknown/public/github refused), policy (custom rule
      with `check` refused), the check's cases (Validation), proxy handler end to end (body
      forwarded unchanged; refusal reason in the log), ruleset and CLI rendering fixtures
- [x] README § Jira groups: `issue.edit` row adds REST `PUT …/rest/api/3/issue/<key>` (fields,
      custom fields included) and a bullet with what the check refuses
- [x] Design doc `design/devc-sbx-services.md` § `jira`: the `issue.edit` row and a sentence
      on the check
- [x] Host check added to [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Jira
- [x] `deno fmt` on touched markdown and TS; `go vet` and `gofmt` on touched Go

## Contract: the `jira-issue-edit` check

Run on a request that matched the rule (`PUT`, path `/ex/jira/<cloudId>/rest/api/3/issue/<seg>`).
Refusal reasons are logged and returned as the proxy's usual 403 service refusal, prefixed
`services.jira: PUT <path>:` (placeholders redacted as today). In order:

1. `<seg>` is an issue key or id: `^(?:[A-Za-z][A-Za-z0-9_]*-[1-9][0-9]*|[1-9][0-9]*)$`.
   Else `not an issue key or id` (refuses `archive`, `unarchive`).
2. The query has neither `overrideScreenSecurity` nor `overrideEditableFlag`, names compared
   case-insensitively, whatever the value. Else `overrideScreenSecurity is refused` (the name
   found). A query `url.ParseQuery` rejects (a pair Go would skip, such as one with `;`) is
   refused first: `the query does not parse`.
3. No `Content-Encoding`, or `identity`. Else `an encoded body is refused`.
4. The body is at most 1 MiB (read up to 1 MiB + 1). Else 413 with `the body is over 1 MiB`.
5. The body is one JSON object and nothing after it (whitespace aside). Else
   `the body is not a JSON object`.
6. No key appears twice, compared case-insensitively, at the top level, in `fields` or in
   `update`. Else `"<key>" appears twice`. (Go's decoder keeps the last duplicate; Jira's may
   not. Read the object with `json.Decoder.Token`, not `Unmarshal` into a map.)
7. Top-level keys are only `fields` and `update` (exact case), each, when present, a JSON
   object. Else `only "fields" and "update" are allowed, not "<key>"` (or
   `"<key>" must be an object`). `{}` passes.
8. No key of `fields` or `update` equals `comment`, `worklog`, `issuelinks` or `attachment`,
   compared case-insensitively. Else `"<key>" is refused here: use its own group`.

The ruleset condition line: `fields and update only; no comment, worklog, issuelinks or
attachment; issue key or id`.

Values inside `fields` and `update` are not checked: any field the token may edit, custom
fields included, with any operation. Jira's history records those.

## Validation

- [x] `cd devc-sbx/proxy && go test ./...` passes, including, for the check, each of:
      `PUT …/issue/ABC-12` with `{"fields":{"customfield_10042":"x"}}` allowed and the body
      forwarded unchanged; `…/issue/10042` allowed; `{}` allowed;
      `{"update":{"labels":[{"add":"a"}]}}` allowed; `…/issue/archive` and `…/issue/unarchive`
      refused (`not an issue key or id`); `?overrideEditableFlag=true` refused;
      `?notifyUsers=false&returnIssue=true` allowed; `Content-Encoding: gzip` refused; a body
      over 1 MiB refused with 413; `[]`, `"x"`, `{} {}` and invalid JSON refused;
      `{"fields":{},"fields":{}}`, `{"fields":{"a":1,"A":2}}` refused (twice);
      `properties`, `historyMetadata`, `transition`, `Fields` refused at the top level;
      `{"update":{"comment":[{"remove":{"id":"1"}}]}}`, `{"fields":{"Worklog":{}}}`,
      `{"update":{"issuelinks":[]}}`, `{"fields":{"attachment":[]}}` refused; `"fields": []`
      refused (`must be an object`); without `issue.edit` in `allow`, `PUT …/issue/ABC-12` is
      refused as `not allowed` (no body read needed)
- [x] `go test ./catalog/` covers: `check` on a Jira rule loads; an unknown check name, a check
      in `public` and in `github.json` fail `Parse`
- [x] Policy load refuses a custom service rule with `"check"`
- [x] `devc-sbx-proxy rules` on a policy allowing `issue.edit` shows the REST rule with the
      condition line; `cd devc-sbx && deno task test` passes (ruleset fixtures and
      `policy_view` rendering updated)
- [x] `deno fmt --check` on touched markdown and TS; `gofmt -l` empty on touched Go
- [~] Host check (in devc-sbx-host-tests.md; the user runs it): with
  `allow: ["issue.read", "issue.edit"]`, `curl -u "<email>:$(cat /run/devc-sbx/services/jira)"
      -X PUT -H 'Content-Type: application/json' -d '{"fields":{"<customfield_id>":…}}'
      https://api.atlassian.com/ex/jira/<cloud id>/rest/api/3/issue/<KEY>` returns 204 and the
  field shows changed in the issue's history; the same with
  `{"update":{"comment":[{"add":{"body":…}}]}}` is refused (403, proxy log reason); without
  `issue.edit` the first is refused

## Relevant Files

- `devc-sbx/proxy/catalog/catalog.go` — rule `check` parsing and validation; package doc
- `devc-sbx/proxy/catalog/catalog_test.go` — parse cases; `issue.edit` expectations
- `devc-sbx/proxy/catalog/jira.json` — the rule and description
- `devc-sbx/proxy/internal/pathmatch/pathmatch.go` — the rule type gains `check` (and matching
  that reports which rules matched)
- `devc-sbx/proxy/internal/policy/credentials.go` — `Decide` with checks; custom rules refuse
  `check`
- `devc-sbx/proxy/internal/policy/` — a new file for the `jira-issue-edit` check and its tests
- `devc-sbx/proxy/internal/proxy/credentials.go` — read the body when a check needs it, 413,
  forward unchanged
- `devc-sbx/proxy/internal/proxy/` tests for the credential handler
- `devc-sbx/proxy/internal/ruleset/ruleset.go`, `ruleset_test.go`, `testdata/` — `condition`
  on checked REST rules
- `devc-sbx/cli/policy_view.ts` — print a REST rule's condition
- `devc-sbx/cli/tests/testdata/ruleset.json`, `ruleset-min.json`, and the `policy_view` test
- `devc-sbx/schema/` — the policy schema, if it states custom rule keys (refuse `check`)
- `devc-sbx/README.md` — § Jira groups
- `devc-sbx/proxy/README.md` — if it documents the catalog format or rule matching
- `.plans/design/devc-sbx-services.md` — § `jira`
- `.plans/devc-sbx-host-tests.md` — § Jira host check

## Outcome

**Done 2026-12-17** (the host check against a real Jira site not run; it is in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Jira). `issue.edit` gains Jira's REST edit,
`PUT /ex/jira/{cloudId}/rest/api/3/issue/{name}`, as the catalog's first rule with a `check`.
`pathmatch.Rule` has an optional `check`; `Match` never counts a checked rule and
`MatchedChecks` lists the checks; `Credential.Decide` answers `AccessCheck` and the credential
handler reads the body (1 MiB + 1) only then, runs `RunChecks` (`internal/policy/checks.go`) and
forwards the same bytes. The contract above is as built, plus the query-parse refusal in step 2.
A custom service's rule with `check` is refused (Go and the schema's shared invalid fixture
`credentials-rule-check.json`). `devc-sbx policy` prints the check's line after the path. Tests:
the check's table (`checks_test.go`), scope (`TestCheckedRuleScope`, `TestJiraRESTEdit`), the
handler end to end (`TestCredentialJiraIssueEdit`: body forwarded byte for byte, 413, log reason).
