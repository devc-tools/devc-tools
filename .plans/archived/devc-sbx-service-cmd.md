---
status: done
completed: 2026-12-08
---

# devc-sbx-service-cmd — `devc-sbx service [NAME]`: a service's settings and what it may be allowed

**Ready, after [devc-sbx-jira-groups](devc-sbx-jira-groups.md)** (so every Jira group exists when
the descriptions are written). Shape agreed with the user 2026-12-08 as a starting point; they may
tweak it in use.

A new command shows, from `~/.config/devc-sbx/config.jsonc` (no sandbox needed), one service's
current settings and every group its `allow` can hold, the allowed ones marked; with no NAME, one
line per service. Each catalog gains one-line group descriptions, shared by the proxy (which
ignores them) and the CLI.

## Checklist

- [x] Catalogs: a top-level `"descriptions"` map in `proxy/catalog/jira.json` and `github.json`,
      one line per group
- [x] Proxy catalog loader accepts `descriptions` (ignored by matching); loading fails if a group
      has no description or a description names no group
- [x] CLI: catalog types carry `descriptions`; a helper returns a group's description
- [x] CLI: `service [NAME]` command (dispatch, `--help`, the `USAGE` command list, `USAGE_LINE`)
- [x] CLI: no-NAME listing
- [x] CLI: per-service views: `github`, `jira`, `claude`, a custom service, a built-in not
      configured
- [x] CLI: the unknown-group error (`services.ts`, both GitHub levels and Jira) ends with the
      pointer line
- [x] `init`'s starter config: a comment beside the `allow` keys pointing at `devc-sbx service`
- [x] Tests (Go and Deno), below
- [x] README: the command in the command list and a "Seeing a service's options" paragraph; the
      GitHub and Jira group sections point at it
- [x] Design docs: `.plans/design/devc-sbx-config.md` (the command, read-only view of the config);
      `.plans/design/devc-sbx-services.md` § The catalog (`descriptions`)
- [x] Host test case in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Credentials and
      `services`

## Contracts

### Catalog `descriptions`

```json
{ "params": { … }, "public": [ … ], "groups": { … },
  "descriptions": { "issue.read": "view and search issues, comments, boards, filters, dashboards" } }
```

- Exactly the catalog's group names as keys; each a non-empty string, one line (no `\n`), at most
  70 characters, lower-case first letter, no final period.
- The Go loader (`proxy/catalog/catalog.go`, which uses `DisallowUnknownFields`) adds the key to
  its raw struct and checks the two rules above (both directions) at load; matching never reads it.
- Write the text for the user, not the matcher: what the agent can do, naming acli/gh commands
  where that is clearer (e.g. `create issues and sub-tasks (also create-bulk, clone)`).

### Command

```
devc-sbx service [NAME]
```

- `USAGE_LINE`: `Usage: devc-sbx service [NAME]`. `USAGE` line (between `ls` and `exec`):
  `service [NAME]                      show a service's settings and what it may be allowed`.
- Reads and validates the config like the other commands (invalid config: exit 2, the same
  message). No config file: the defaults (as `up` would use them), so `github` shows its default
  credential and the built-ins show "not configured". Starts nothing, needs no Docker, reads no
  credential (never runs a `command` source, never opens a `file` one).
- NAME: `github`, `claude`, `jira` or a custom service's key in `services`. Anything else: exit 2,
  `devc-sbx: unknown service "NAME" (services: github, claude, jira[, custom…])`, then the usage
  line, as other usage errors.
- Exit 0 otherwise, configured or not.
- stdout only; plain text, no colour, no `--json`.

### Output: no NAME

One line per service, built-ins first (`github`, `claude`, `jira`), then custom services in config
order; name padded to the longest name + 2:

```
github    configured · 2 repos · 5 groups
claude    not configured
jira      configured · issue.read, comment.add
sentry    your own service · 2 rules

Run "devc-sbx service NAME" for one service's settings and what it may be allowed.
```

- github: `configured` always (it has defaults); `N repos` (`no repos`); `N groups` counts account
  groups plus every repo's (left out when 0), as `servicesSummary` counts them.
- jira: the allowed groups comma-separated, or `no access` when none.
- claude: `configured` / `not configured`, nothing more.
- custom: `your own service · N rules` (`no access` when none); `rule`/`rules` singular/plural.

### Output: one service

Blocks separated by one blank line. Settings lines are indented 2, label padded to the block's
widest label + 2. Group lines: `✓ name` or `name` (two spaces in place of `✓`), names
padded to the catalog's longest name + 2, then the description. Groups in catalog order
(`groups` key order in the JSON file). The last line is always:

```
Changes apply at "devc-sbx up"; "devc-sbx status" shows a running sandbox's policy.
```

Credential source text (never a value): `env NAME`, `file PATH` (as written, `~` kept),
`command ARGV` (argv joined with single spaces). A custom service's target: `target  env A, B ·
auth bearer` (the target's env names and auth form as configured).

**jira, configured:**

```
jira (configured)
  site        emeraldwalk.atlassian.net
  email       you@example.com
  credential  file ~/.config/devc-sbx/jira-token

allow (services.jira.allow):
  ✓ issue.read          view and search issues, comments, boards, filters, dashboards
    issue.create        create issues and sub-tasks (also create-bulk, clone)
    …

Writes on many issues at once (--jql) also need issue.read.

Changes apply at "devc-sbx up"; "devc-sbx status" shows a running sandbox's policy.
```

**jira, not configured:** first line `jira (not configured)`, no settings block, the `allow` block
with nothing marked, then:
`Add "services.jira" to config.jsonc (site, email, credential, allow); see the README's "Jira".`
before the last line.

**github:**

```
github (configured)
  credential  command gh auth token

account allow (services.github.allow):
  ✓ user.read           your profile and rate limit
    search.read         search code, issues and repos

repos (services.github.repos):
  your-name/your-repo
    push       * (force), main (default)
    tags       v*
    workflows  no
    allow:
      ✓ repo.read       read the repo: code, issues, PRs, …
        pr.create       open pull requests
        …
  your-name/other-repo
    fetch only · allow: none

Changes apply at "devc-sbx up"; "devc-sbx status" shows a running sandbox's policy.
```

- Repos in config order. `push`: each rule's branch, then in parentheses its flags that are true
  (`force`, `default`, `delete`, comma-separated); `push` line left out when none. `tags` the
  same with tag rules. `workflows` `yes`/`no` (left out when the repo sets neither it nor push).
- A repo with no `push`, `tags` or `allow`: the single line `fetch only · allow: none`.
- A repo with rules but no `allow`: its settings, then `allow: none`; one with `allow`: the
  repo-level groups (only `account: false` groups), marked, indented 6.
- No repos: `repos (services.github.repos): none`.

**claude:** `claude (configured)`, the credential line, then `No groups: the whole Anthropic API
with your token.` Not configured: `claude (not configured)` and `Add "services.claude" to
config.jsonc to hold your Claude token in the proxy; see the README's "Claude without a login".`

**custom service:**

```
sentry (your own service)
  credential  env SENTRY_AUTH_TOKEN
  target      env SENTRY_AUTH_TOKEN · auth bearer
  hosts       sentry.io

allow (services.sentry.allow):
  GET  /api/0/**

No groups: your own services take method-and-path rules.

Changes apply at "devc-sbx up"; "devc-sbx status" shows a running sandbox's policy.
```

Rules one per line: methods comma-separated, two spaces, paths comma-separated; `none` when the
list is empty.

### Unknown-group error

The existing message (`unknown group X (groups: …)`) gains a final line: `Run "devc-sbx service
jira" (or "service github") for each group's meaning.`, naming the service the key belongs to.

## Gotchas

- The CLI imports the catalogs as JSON modules (`services.ts`); their TS types must add
  `descriptions: Record<string, string>` or the import's inferred type check fails on access.
- `groups` key order is the JSON file's order in both Deno (object insertion order) and the
  output; do not sort.
- `✓` is U+2713; the tests compare exact strings.

## Relevant Files

- `devc-sbx/proxy/catalog/jira.json`, `devc-sbx/proxy/catalog/github.json` — `descriptions`.
- `devc-sbx/proxy/catalog/catalog.go`, `devc-sbx/proxy/catalog/catalog_test.go` — accept and check.
- `devc-sbx/cli/services.ts` — catalog types, description helper, the error's pointer line.
- `devc-sbx/cli/commands.ts` — the `service` command (reuse `servicesSummary`'s counting).
- `devc-sbx/cli/main.ts` — dispatch, `USAGE`, `USAGE_LINE`, `--help` text.
- `devc-sbx/cli/config.ts` — `STARTER_CONFIG` comment.
- `devc-sbx/cli/tests/commands_test.ts`, `devc-sbx/cli/tests/main_test.ts`,
  `devc-sbx/cli/tests/config_test.ts` (starter still validates) — tests.
- `devc-sbx/README.md` — command list, new paragraph, pointers from the group sections.
- `.plans/design/devc-sbx-config.md`, `.plans/design/devc-sbx-services.md`.
- `.plans/devc-sbx-host-tests.md` — one case.

## Validation

- [x] `go test ./...` in `devc-sbx/proxy`: catalogs load; a catalog with a group lacking a
      description, or a description for a missing group, fails to load (table test on modified
      copies)
- [x] `deno task test` in `devc-sbx/cli`, with cases for: the no-NAME listing (defaults only; a
      config with jira, claude and a custom service); `service jira` configured and not;
      `service github` with an account group, a repo with push/tags/allow and a fetch-only repo;
      `service claude` both ways; a custom service; unknown NAME (exit 2, message); invalid config
      (exit 2); `service --help`; the unknown-group error's last line; that no `command` source
      is run (fake runner records no call)
- [x] `deno task test` checks every group in both catalogs has a description and the starter
      config still parses to the defaults
- [x] `deno fmt --check` and `deno lint` on touched files; `gofmt -l` empty
- [~] By hand (host case): `devc-sbx service` and `devc-sbx service jira` against the user's real
  config read as above
  — **not run** (no host here); in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md)
  § Credentials and `services`

## As built (2026-12-08)

- Custom services are listed (and named in the unknown-NAME error) by name, not in the file's
  order: the validated config keeps them sorted, as the config contract orders `services`.
- The unknown-group pointer names only the key's service:
  `Run "devc-sbx service jira" for each group's meaning.` (`github` for a GitHub key, either
  level). A GitHub group named at the wrong level keeps its one-line message.
- Group names are padded to the longest name of the groups shown in that block (GitHub: of its
  level), so the account and repo blocks each align on their own.
- A custom target with no env names reads `no env · auth bearer`; auth forms as configured
  (`bearer`, `header X-Api-Key`, `basic <user>`).
- An unknown NAME prints the help pointer line after the usage line, like every other usage
  error.
- `.plans/design/devc-sbx-cli-surface.md` (the `--help` block the tests copy) gained the command
  too. Running `deno fmt` on `github.json` rewrapped its long rule lines.

## Outcome

`devc-sbx service
[NAME]` shows, from the config alone (the defaults with none; no Docker, no credential read),
one service's settings and every group its `allow` can hold, one line each with what it allows,
the allowed ones marked `✓`; no NAME lists the services. Both catalogs gain `descriptions` (one
line per group), which the proxy's loader checks (exactly the groups, one line, at most 70
characters, lower-case first, no final period) and matching ignores. An unknown group in
`allow` ends with `Run "devc-sbx service jira" for each group's meaning.` (`github` for GitHub);
the starter config points at the command beside the `allow` keys. README § Seeing a service's
options, the config contract, the services and CLI surface designs updated. Verified:
`gofmt -l`, `go vet`, `go test ./...` in `devc-sbx/proxy`; `deno fmt --check`, `deno lint`,
`deno task check`, `deno task test` in `devc-sbx/cli`. Not run: the by-hand check against the
real config, now under Credentials and `services` in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md).
