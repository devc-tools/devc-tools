# devc-sandbox-push-workflows — per-repo allow or deny of workflow changes on push

A per-repo switch in the proxy's policy, `"workflows"`, default `false`: a push that would bring a
new version of anything under `.github/workflows/` or `.github/actions/` to GitHub is refused.
GitHub runs a `push`-triggered workflow from the pushed commit's own copy of the file, with the
repo's secrets and `GITHUB_TOKEN`, so on any branch (not only the default one) a workflow change is
a way to run code with those secrets. devc-bridge's `gh-push` refuses the same thing; this brings
the proxy (devc-sandbox-proxy-git, implemented) to parity. Design: `.plans/design/devc-sandbox.md`.

The proxy does not tell the user's pushes from an agent's (decided: not needed; can be added). A
repo whose owner wants to push workflow changes through a sandbox sets `"workflows": true`.

## Running unattended

As in devc-sandbox-proxy-git: Go, git and `deno` here, no Docker, no `gh`. Choices the plan leaves
open are made and recorded under "Implementation notes"; stop only for something that would weaken
the threat model.

## Checklist

- [x] Schema: `workflows` on a repo entry (`devc-sandbox/schema/policy.schema.json`); Go type and
      loader; `TestSchemaMatchesStructs` stays green
- [x] Push check (Contracts) in `devc-sandbox/proxy/internal/proxy/push.go`, run in the check clone
- [x] The pushed pack is indexed into the quarantine whenever the check needs the new commit, even
      under a `force: true` rule (today force skips it)
- [x] Refusal reasons and log fields
- [x] Fixtures (`devc-sandbox/schema/fixtures/workflows/`) and the fixture format extension
- [x] Integration test cases (Tests)
- [x] Deno side: devc-sandbox-cli's config accepts and passes `workflows` through; its tests
- [x] Docs: `devc-sandbox/proxy/README.md`, `devc-sandbox/README.md` (if devc-sandbox-cli has
      landed), the design doc's config example
- [x] `.plans/design/devc-sandbox.md`: move "workflow files" out of "Later"

## Existing touchpoints

- `devc-sandbox/proxy/internal/proxy/push.go` — `handlePush`, `pushChecker` (`DefaultBranch`,
  `IsAncestor`): where ref commands are judged and the pack is put in quarantine.
- `devc-sandbox/proxy/internal/proxy/clones.go` — the check clone and its git environment (hooks
  off, `GIT_CONFIG_COUNT`); the new check runs git the same way.
- `devc-sandbox/proxy/internal/policy/policy.go`, `rules.go` — the repo type and loader.
- `devc-sandbox/schema/policy.schema.json`, `devc-sandbox/schema/fixtures/` — shared with Deno.
- `devc-bridge/builtin/gh-push` (the "content policy" block) — the rule to match; read it.
- devc-sandbox-cli's config resolution (`devc-sandbox/cli/`), once it has landed.

## Contracts

### Policy

```json
"emeraldwalk/devc-tools": { "push": [ … ], "workflows": false }
```

- `workflows`: boolean, default `false`. The policy schema stays version 1: the key is optional.
  Its default tightens existing policies (today workflow changes go through); that is intended.
- Global config (`~/.config/devc-sandbox/config.jsonc`): the same key on a repo entry, passed
  through unchanged.

### What is checked

Guarded paths: `.github/workflows` and `.github/actions` (every file below them, any depth).

For each command in a push to a repo with `workflows: false`, after every cheaper check passed:

- **Branch delete:** no check.
- **Branch create or update, tag create or move**, new commit `N`:
  - `D` = the default branch's tip in the check clone (after its fetch);
  - `R` = the remote ref's current tip (the command's old value), absent for a create.
  - List guarded paths that differ between `D` and `N` (plumbing tree diff: `diff-tree -r
    --no-renames --name-only -z`, never `git diff`, no external diff or textconv).
  - Each listed path must be identical in `N` and `R` (blob id and mode, or absent in both). With no
    `R`, any listed path refuses.
  - So a branch may keep a workflow change it already carries on GitHub, and may pick up the
    default branch's, but nothing new comes in through this push. Same rule as `gh-push`.
- A command whose `N` is a tag object is checked against the commit it peels to; a non-commit
  target is checked as having no tree (no guarded paths).

Only tree ids are compared, so the blobless check clone needs no blob fetches. Only the pushed tip
is checked, not intermediate commits: GitHub runs workflows from the tip.

### Refusals

Reported like the other push refusals (report-status `ng`, all or nothing). Reasons, after
`devc-sandbox: `:

- `<ref> changes <path> (workflow files are not allowed in <owner/repo>)` — first path only, plus
  ` and <n> more` when there are others.
- `could not check workflow files in <ref>: <short error>` — any failure of the check refuses.

Log line: the ref entry's `reason` carries the same text; a new top-level `"workflows": ["<path>",
…]` field lists the offending paths (paths only, never contents).

## Concept boundaries

- The proxy's **check clone** is where the check runs; nothing is read from the sandbox's repo.
- **Workflows** here is the policy key and the guarded paths; it is not GitHub's `workflow` OAuth
  scope (which the real token usually has and which does not protect against this).

## .gitignore

Nothing new.

## Tests

- Fixtures in `fixtures/workflows/`: extend `cases.json` with an optional per-case
  `"guarded": {"<N>": {"vs_default": ["<path>"], "same_as_remote": ["<path>"]}}` or another shape
  the agent prefers (record it); cases: unchanged workflows allowed; new workflow file on a new
  branch refused; edit on an existing branch refused; branch already carrying the change on GitHub
  allowed; rebased onto a default branch whose workflows changed allowed; `.github/actions/x/action.yml`
  refused; `workflows: true` allows all of these; delete never checked; tag at a commit with a
  changed workflow refused.
- Go integration test (real git through the proxy, git-http-backend upstream): new workflow refused
  with the reason in git's stderr; the same push allowed after `workflows: true` and a reload; a
  force push under a `force: true` rule still checked.
- Deno: config with `workflows` resolves into the policy; a non-boolean is exit 2.

## Validation

- `cd devc-sandbox/proxy && gofmt -l . && go vet ./... && staticcheck ./... && go test ./...`.
- `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sandbox/cli/` if
  it exists.

## Implementation notes

Implemented unattended (no Docker, no `gh`). Choices made where the plan left one open:

- **Checker shape.** `policy.Checker` gained `GuardedDiff(ref, old, new, def) (vsDefault,
  vsRemote []string, err)`: the raw tree diffs (`D`→`N` and `R`→`N`, guarded paths only). The rule
  itself is the pure `policy.NewGuardedPaths` (paths in both lists; all of `vsDefault` when there is
  no `R`), so the fixtures exercise it. `policy.WorkflowPaths` holds the two guarded paths.
- **Order.** In `Decide`'s expensive phase, a command's ancestry check (when needed) runs first,
  then its workflow check; the first refusal stops. The default branch is looked up for tag
  commands too (needed for `D`); a failed lookup refuses as `could not check workflow files in
  <ref>: could not look up the default branch of …`.
- **Reasons name the full ref** (`refs/heads/feat`, `refs/tags/v1`), so branches and tags read
  apart: `devc-sandbox: <ref> changes <path>[ and <n> more] (workflow files are not allowed in
  <owner/repo>)`. Paths are reported in diff-tree's order. `RefVerdict.Workflows` (not serialized
  per ref) feeds the top-level `"workflows"` log field.
- **Check session.** `clones.isAncestor` became a per-push `checkSession` (`clones.open`): repo
  lock taken, clone fetched and the pack indexed into the quarantine once, on the first question
  that needs it, for every command of the push; released when `Decide` returns. So the pack is
  indexed whenever any check needs the new commit, `force: true` rules included.
- **`R` verification.** For a branch update, `old` must be the check clone's value of the branch
  (else "moved on GitHub; fetch and retry"), as for ancestry. For a tag move the check clone has no
  tags, so `R` is the command's old value as sent (GitHub's receive-pack refuses an update whose
  old value is not current); its tree is read through the clone, lazily fetched from GitHub when
  needed. `R` is only peeled when `D`→`N` lists something.
- **Edge cases.** `N` that is not (and does not peel to) a commit: no files, allowed. `R` that
  exists but is not a commit: compared as the empty tree (stricter). A missing object is an error
  (refuses). No default branch in the clone (empty repo): `D` is the empty tree, so every guarded
  file in `N` is listed. Deletions of guarded files count as changes (diff-tree lists them), as in
  `gh-push`.
- **Fixture format.** `cases.json` entries take an optional `"guarded"`, keyed `"<old>..<new>"`
  like `ancestry`, each value `{"vs_default": [...], "vs_remote": [...]}` (paths that differ
  between `D` and `N`, and between `R` and `N`) or `"moved"` / `"error"`. A `GuardedDiff` call not
  in the case fails the test (that is how "delete never checked" and "workflows: true, unchecked"
  are asserted). The existing fixture policies (`branch-rules`, `default-branch`, `tag-rules`) set
  `"workflows": true` so they keep testing only their own rules. New invalid policy:
  `invalid/workflows-not-boolean.json`.
- **CLI.** `workflows` on a repo entry (boolean; anything else exit 2 naming the key), resolved as
  `workflows: false` when absent (every default filled). The starter config documents it in its
  commented example; `status`/`up`'s summary adds "workflow changes allowed" for a pushable repo
  with `true`.

Validation run here: in `devc-sandbox/proxy/`, `gofmt -l .` empty, `go vet ./...` and
`staticcheck ./...` clean, `go test ./...` (also with `-race`) passes: 22 top-level tests (6
fixture subtests), among them the new `TestWorkflowsThroughProxy` (new workflow refused with the
reason in git's stderr and the log's `workflows` field; allowed after `workflows: true` and a
reload; kept on a fast-forward; a force push under `force: true` refused; a local action refused;
the default branch's change picked up; annotated tags refused/allowed; a tag move whose old value
is a tag only on GitHub; delete unchecked; no quarantine left), `TestWorkflowsKey`,
`TestNewGuardedPaths` and 18 `fixtures/workflows` cases. In `devc-sandbox/cli/`, `deno fmt
--check`, `deno lint`, `deno task check` clean; `deno task test` 59 passed, 1 ignored (the e2e).
Host checks: none new (the proxy image build is unchanged).
