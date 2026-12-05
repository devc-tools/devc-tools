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

- [ ] Schema: `workflows` on a repo entry (`devc-sandbox/schema/policy.schema.json`); Go type and
      loader; `TestSchemaMatchesStructs` stays green
- [ ] Push check (Contracts) in `devc-sandbox/proxy/internal/proxy/push.go`, run in the check clone
- [ ] The pushed pack is indexed into the quarantine whenever the check needs the new commit, even
      under a `force: true` rule (today force skips it)
- [ ] Refusal reasons and log fields
- [ ] Fixtures (`devc-sandbox/schema/fixtures/workflows/`) and the fixture format extension
- [ ] Integration test cases (Tests)
- [ ] Deno side: devc-sandbox-cli's config accepts and passes `workflows` through; its tests
- [ ] Docs: `devc-sandbox/proxy/README.md`, `devc-sandbox/README.md` (if devc-sandbox-cli has
      landed), the design doc's config example
- [ ] `.plans/design/devc-sandbox.md`: move "workflow files" out of "Later"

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
