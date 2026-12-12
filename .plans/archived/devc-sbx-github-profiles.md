---
status: done
completed: 2026-12-10
---

# devc-sbx-github-profiles — named repo rule sets, and `owner/prefix*` repo keys

Today every repo under `services.github.repos` has its own entry. A user often has one or two
rule sets that apply to many repos, and sometimes wants to cover every repo in an organization
without listing each one. This plan adds two things:

1. **Profiles**: named rule sets under `services.github.profiles`. A repo entry names a profile
   and can override individual keys. This is CLI only: profiles are expanded before the policy
   is compiled, so `policy.json` and the proxy never see them.
2. **Wildcard repo keys**: `"acme/*"` and `"acme/svc-*"`. The proxy has to support these,
   because the repos they match are only known at request time.

Designed with the user on 2026-12-10. **Status: ready.**

Phases 1 and 2 are committed separately. Phase 1 is useful on its own, and phase 2 changes the
proxy's repo lookup, which is security-sensitive and should be reviewed by itself.

## Checklist

Phase 1 — profiles (CLI only)

- [x] `services.github.profiles` parsed and validated in `cli/config.ts` (Contracts: Config)
- [x] Repo entries as a string (a profile name), as an object with `use` plus overrides, or as
      today's plain object; expanded to a full `RepoEntry` that records its `profile`
- [x] `mergeConfigRaw`: each `services.github.profiles.<name>` is replaced whole; profile names
      are resolved after the merge (Contracts: Layering)
- [x] `up` and `status` note a profile that a home's config redefines over the global one
- [x] The policy view adds the profile beside a repo, and each group's `config` key points
      where the group is set (Contracts: Display)
- [x] The `init --global` starter text shows a `profiles` block and a repo using it; the
      `init --host` starter's comment mentions profiles
- [x] Unit tests (Validation)
- [x] README (Contracts: Docs; the profiles part)
- [x] Commit phase 1

Phase 2 — wildcard repo keys (proxy and CLI)

- [x] Repo keys may end in `*` in config (`config.ts`) and in `policy.json` (`policy.go`,
      `schema/policy.schema.json`) (Contracts: Wildcard keys)
- [x] `Policy.Repo()` matches the exact name first, then the longest matching prefix pattern;
      the entry it returns carries the repo's real name and the pattern it matched
- [x] Refusal and log messages name the pattern (`acme/foo (via acme/*)`)
- [x] Code that lists every repo handles pattern keys: `anyRepoGroup`, `ruleset.go`, the
      services summary, `policyChanges`, and the volume-mode clone hint
- [x] A TS matcher in the CLI with the same rules as Go's, tested against the same cases
- [x] Go and TS unit tests (Validation)
- [x] README (Contracts: Docs; the wildcard part, including what a wildcard costs)
- [x] Host checks added to [devc-sbx-host-tests.md](../devc-sbx-host-tests.md)
- [x] Commit phase 2

- [x] Validation passes

## Existing touchpoints

- `devc-sbx/cli/config.ts`
  - `readGitHub` (allowed keys `credential`, `allow`, `repos`; `REPO_KEY_RE`; the error for a
    name listed twice in different case) and `readRepo` (keys `push`, `tags`, `workflows`,
    `allow`; a `"default": true` rule must name its branch exactly). Profiles are validated
    with `readRepo`.
  - `GitHubService`, `RepoEntry`: the validated shapes.
  - `mergeConfigRaw` / `replacedWhole`: how a home's config is merged over the global one.
    Today each `services.github.repos.<key>` and each service's `credential` is replaced whole.
  - `loadSandboxConfig` (around line 889) returns `LoadedConfig {config, files}`. It validates
    each file alone first, then the merge. A home file's own error is thrown only when the merge
    also fails (`throw homeAlone ?? …`), and an error that only appears after the merge is
    labeled `config.jsonc + <home file>`.
  - The starter texts written by `init --global` (around line 963) and `init --host` (around
    line 1128).
- `devc-sbx/cli/policy.ts`: `resolvePolicy` turns `RepoEntry`s into `policy.json` repos and
  sets `unlisted`.
- `devc-sbx/cli/policy_view.ts`: renders `devc-sbx-proxy rules` output. `annotate()` adds what
  only the CLI knows, such as each group's `config` key from `repoAllowKey(repo)`
  (`services.github.repos."acme/api".allow`). `RulesetRepo {repo, git, groups}` is the per-repo
  row.
- `devc-sbx/cli/commands.ts`
  - `servicesSummary`: `github (2 repos, 5 groups)`, printed by `up` (around line 1541).
  - `status` prints `homeLine(…, loaded.files, …)` (around line 2305) after
    `sandboxConfig(deps, sandboxHome)`.
  - `policyChanges`: the per-repo change lines printed by `up` on a running sandbox.
  - The volume-mode `git clone` hint, which uses the first repo key.
- `devc-sbx/cli/config_diff.ts`: `Applied.config` (a `SandboxConfig` stored in
  `<state>/applied.json` at `up`) and `liveChanges`, which compares `gw.repos` with `gn.repos` by
  key and only on `push`, `tags`, `workflows` and `allow`. This works on expanded entries, so
  editing a profile reports every repo that uses it, which is the intended behavior. The new
  `profile` field is not compared, so moving an inline entry into an identical profile is not a
  change.
- `devc-sbx/proxy/internal/policy/policy.go`
  - `Repo` struct (`Name` is the key as written).
  - `repoKeyRe`; the loading loop that fills `p.repos` (a map keyed by the lowercased name).
  - `(*Policy).Repo(ownerRepo)`: the **only** place an entry is looked up by name. `repo.Name`
    is used two ways (about 56 uses): in refusal text, and functionally (`s.clones.warm(repo.Name, …)`
    and `pushChecker{repo: repo.Name}` in `proxy/github.go` and `proxy/push.go`). Its callers
    are `proxy/github.go` (git), `ghapi/ghapi.go` (REST), `ghapi/graphql.go` (GraphQL and node
    ids) and `ghapi/search.go` (`repo:` qualifiers).
- `devc-sbx/proxy/internal/policy/rules.go`: `MatchBranch` / `matchScore`. Unchanged; listed
  for reference on how patterns are scored.
- `devc-sbx/proxy/internal/ghapi/graphql.go`: `anyRepoGroup` loops over `p.GitHub.Repos`.
- `devc-sbx/proxy/internal/proxy/log.go`: the log `entry` (`Repo string`, `Reason string`, …).
- `devc-sbx/proxy/internal/ruleset/ruleset.go`: builds the `rules` view per repo key, filling
  `{owner}` and `{repo}` into group paths.
- `devc-sbx/schema/policy.schema.json`: `github.repos` `propertyNames.pattern`.
- `devc-sbx/README.md`: "The config file" (the example block and the `services.github` bullets)
  and "Sandbox homes" (merge rules).

## Contracts

### Config (phase 1)

```jsonc
"services": {
  "github": {
    "profiles": {
      "work": {
        "push": [
          { "branch": "*", "force": true },
          { "branch": "main", "default": true },
          { "branch": "master", "default": true }
        ],
        "allow": ["repo.read", "pr.create", "pr.comment"]
      },
      "readonly": { "allow": ["repo.read"] }
    },
    "repos": {
      "acme/api": "work",
      "acme/infra": { "use": "work", "workflows": true },
      "your-name/scratch": { "push": [{ "branch": "*" }] },
      "your-name/other": {}
    }
  }
}
```

- `services.github` accepts the keys `credential`, `allow`, `profiles` and `repos`.
- **`profiles`**: an object. Each key is a profile name matching `^[a-z][a-z0-9-]*$`. Each
  value is validated exactly like a repo entry by `readRepo` (keys `push`, `tags`, `workflows`,
  `allow`), so it **cannot contain `use`**. A profile cannot build on another profile.
- **A repo entry** is one of:
  - **a string**: the name of a profile. The repo gets that profile's keys.
  - **an object containing `use`**: `use` names a profile, and the object's other keys
    (`push`, `tags`, `workflows`, `allow`) each **replace** that key from the profile. They are
    never concatenated.
  - **an object without `use`**: today's behavior, unchanged (`{}` = fetch only).
- **Errors**, in the existing `fail(key, msg)` style:
  - `services.github.repos."acme/api": no profile "wrok" (profiles: readonly, work)`
  - `… : no profile "x" (no profiles defined)`
  - `services.github.profiles."Work": a profile name is lower-case letters, digits and -`
  - `services.github.profiles.work.use: …`, through `onlyKeys`.
- **Validated shape**: `RepoEntry` gains `profile?: string`, set when the entry came from a
  profile (by either form). `GitHubService` gains `profiles: Record<string, RepoEntry>`. After
  `validateConfig`, `repos` holds fully expanded entries. `resolvePolicy` and `policy.json` are
  **unchanged**: the `profile` field is not sent to the proxy.
- A profile that no repo uses is valid. Defining one ahead of time, or in the global file for
  some homes only, is normal.

### Layering (phase 1)

- `replacedWhole` also returns true for path `['services', 'github', 'profiles', <name>]`. So
  the `profiles` object is merged key by key, and each profile is replaced whole.
- Profile names are resolved on the **merged** config. A home's `"acme/new": "work"` can use
  the global `work` profile. A missing name that is only missing after the merge is labeled
  `config.jsonc + <home file>`, like the other errors that appear only after the merge.
- **Validating the home file alone** (`validateConfig(homeRaw, { homeConfig: true })`) must
  **not** fail on a profile name the home file doesn't define. Otherwise, when the merge fails
  for some unrelated reason, `throw homeAlone ?? …` would report the wrong error ("no profile
  work") instead of the real one. When validating the home file alone, check names only for
  syntax; resolve them only for the global file alone and for the merge. Pass this as an option
  to `validateConfig`, or some equivalent.
- When a home's config defines a profile name that the global config also defines, `up` and
  `status` print one line for each such name:
  `profile "work" redefined by <home>/.devc-sbx/config.jsonc` (with the path shortened to `~`
  as other lines do). It is not a warning: overriding a profile per home is a legitimate thing
  to do. `LoadedConfig` gains `redefinedProfiles: string[]` (sorted; `[]` without a home file),
  filled by `loadSandboxConfig` from the two raw objects. `up` prints the lines after its
  `services:` line; `status` prints them after its `homeLine`, with the same indentation.
- **Older `applied.json`** files have no `services.github.profiles` and no `profile` on repos.
  Code that reads `Applied.config` must accept that (treat missing as `{}` / absent).

### Display (phase 1)

- `RulesetRepo` gains `profile?: string`, documented as CLI-added like `config`. `annotate()`
  sets it from `config.services.github.repos[r.repo].profile` (`config` may be null: then
  nothing is added). The policy view text (`devc-sbx policy github`) shows the repo heading as
  `acme/api (profile work)`; `--json` carries `"profile": "work"`.
- A group's `config` key names the place that turns it on: `repoAllowKey(repo)` when the repo
  entry has no profile or sets its own `allow` override, otherwise
  `services.github.profiles.<name>.allow`. Telling those apart needs the raw entry's form, so
  `RepoEntry` also records `allowFrom: 'repo' | 'profile'` when `profile` is set (CLI-only, like
  `profile`; it doesn't go into `policy.json` and `liveChanges` doesn't compare it).
- `servicesSummary` is unchanged in phase 1 (it counts expanded repos).

### Wildcard keys (phase 2)

- **Key syntax** (config and `policy.json`): `owner/repo` as today, or `owner/<prefix>*`, where
  `<prefix>` may be empty and uses the characters a repo name allows. `*` appears **once and
  only at the end**. The owner is always written out. Refused, with
  `not owner/repo or owner/<prefix>*`: `*/*`, `*/x`, `acme/*-svc`, `acme/a*b`, `acme/**`.
  - TS: `REPO_KEY_RE` stays for exact names; add a `REPO_PATTERN_RE`, or extend the regex, as
    the implementer prefers.
  - Go: `repoKeyRe` is likewise extended; `policy.schema.json`'s `propertyNames.pattern` too.
- **Matching** (case-insensitive throughout, as today):
  1. If an exact key matches, use it.
  2. Otherwise, of the pattern keys whose prefix (in lower case) starts the name, use the one
     with the **longest** prefix. Two different prefixes that both match one name always differ
     in length, so there are no ties.
  3. Otherwise there is no entry; the name is unlisted and `unlisted` applies, as today.
- **Entries are not merged.** The chosen entry is used whole. `acme/infra` gets nothing from
  `acme/*`.
- **Duplicates**: the existing case-insensitive duplicate check applies to pattern keys too
  (`acme/*` and `ACME/*` is an error).
- **The `Repo` struct** (Go) gains `Pattern string` (`json:"-"`): the key it was matched
  through, empty for an exact match. For a pattern match, `Repo()` returns a **copy** of the
  entry with `Name` set to `ownerRepo` as it was requested and `Pattern` set to the key. It
  never modifies the shared entry. Per-repo work the proxy already does by name (the
  default-branch lookup, clone mirrors) keys on that real name, so each matched repo gets its own.
- **Messages**: add `func (r *Repo) Label() string`, which returns `Name` for an exact match
  and `"acme/foo (via acme/*)"` for a pattern match. Change uses of `repo.Name` in **refusal and
  reason text** to `repo.Label()`. **Keep `repo.Name`** wherever it identifies the repo:
  `clones.warm`, `pushChecker.repo`, API calls, default-branch lookups, and the log `entry.Repo`.
  The log `entry` gains a `Via` string (JSON `via`, omitted when empty) holding the pattern.
- **Code that lists every repo**:
  - `anyRepoGroup` includes pattern entries.
  - `ruleset.go` gives a pattern key its own row with `Repo: "acme/*"`. `{repo}` in group paths
    is filled with `*`, giving `/repos/acme/*/**`; that is acceptable as display.
  - `servicesSummary`: `github (2 repos, 1 pattern, 5 groups)`, with the pattern count left out
    when it is 0.
  - `policyChanges` treats pattern keys like any other key (`acme/* added (…)`).
  - The volume-mode clone hint uses the first **exact** key, falling back to `OWNER/REPO`.
- **TS matcher**: an exported pure function in `config.ts` (or a small new module):
  `matchRepo(repos: Record<string, RepoEntry>, name: string): { key: string; entry: RepoEntry } | null`,
  following the same rules. Nothing in the CLI needs it today besides tests and any caller
  added later. Go and TS test the same table of cases.
- **Out of scope**: an `org:acme` search qualifier being allowed by `acme/*`. Searches across a
  whole org still need `search.read`.

### Docs

- README "The config file": the example gains `profiles` and one repo entry in each form. The
  `services.github` bullets gain:
  - **Profiles**: the three entry forms, overrides replacing keys, no profile building on
    another, and a profile with both `main` and `master` `"default": true` rules covering
    repos with either default branch. A profile whose default rule names a different branch
    than a repo's actual default means pushes to that default branch are refused (fail closed),
    with the existing message saying what to add.
  - **Wildcards** (phase 2): syntax, precedence (exact, then longest prefix, entries used whole)
    and their **cost**. `acme/*` sends your token to every repo of `acme` that the token can
    reach, private ones included, and to repos created in or transferred into `acme` later.
    The profile is what limits it, so pair `*` with a narrow profile such as `readonly`.
- README "Sandbox homes": a home's config replaces a profile whole and can use the global
  profiles by name.

## Concept boundaries

- **GitHub's own "rulesets"** (branch protection on github.com) are unrelated. Don't name
  anything in the code `ruleset` for this feature.
- **`proxy/internal/ruleset`** is the proxy's `rules` view, not profiles. Phase 2 only touches
  how it lists pattern keys.
- **Branch and tag patterns** (`MatchBranch`, `matchScore`: `*` anywhere, scored by literal
  characters) are not repo-key patterns (one trailing `*`, longest prefix wins). Don't reuse
  `matchScore` for repo keys: they have different rules on purpose.
- **`unlisted`** (`refuse` / `anonymous`) still means "no entry matched", now including "no
  pattern matched".
- **`devc-sbx-json-surface`'s `githubRepos`** (a pending plan, run after this one;
  devc-web-sandboxes uses it to offer repos by their remote) lists repo keys as written, so it
  will include pattern keys. Its Contracts already state that and the yes/no matching rule for
  consumers; nothing in this plan builds it.
- **`profile`** on `RepoEntry` is CLI-only metadata. It is not a `policy.json` field.

## Validation

- In `devc-sbx/cli/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`.
- In `devc-sbx/proxy/`: `gofmt -l .` prints nothing, `go vet ./...`, `go test ./...`.
- Phase 1 unit tests (`cli/tests`):
  - each of the three entry forms
  - an override replacing `allow`
  - a misspelled profile, and no profiles defined
  - `use` inside a profile refused
  - a bad profile name
  - a home config using a global profile
  - a home redefining one (the merged result, and the `up` / `status` line)
  - a name missing only after the merge (`config.jsonc + …` label)
  - a home file using a global profile while the merge fails for another reason: the error
    reported is the real one, not "no profile"
  - `liveChanges` with an older `applied.json` (no `profiles`, no `profile`): no spurious change
  - the group `config` key: from the repo with an `allow` override, from the profile without one
  - `resolvePolicy` output identical for a profile-based config and the same config written
    out in full
  - the policy view's `profile` and `config` keys
- Phase 2 unit tests:
  - Go `policy`: key syntax accepted and refused; exact over pattern; longest prefix wins;
    case-insensitive matching; the duplicate check on pattern keys; the returned copy carries
    `Name` and `Pattern`; the shared entry is unchanged after a lookup; `Label()`.
  - Go `proxy`/`ghapi`: a push, REST call, GraphQL repo read and `repo:` search on a repo that
    only a pattern covers are judged by the pattern's entry; a repo no pattern matches follows
    `unlisted`; refusal text shows `(via acme/*)`.
  - `ruleset`: a pattern row.
  - TS: `matchRepo` on the same case table as Go; `servicesSummary` with patterns; config
    errors for bad pattern keys.
- Host checks, added to [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) under a new
  "GitHub profiles and wildcards" heading:
  - a profile used by two repos; push allowed and refused as its rules say
  - `"acme/*": "readonly"` with a real org: fetching and `gh repo view` an unlisted org repo
    work, a push is refused with `(via acme/*)`
  - an exact entry overriding the pattern for one repo

## Outcome

named repo rule
sets under `services.github.profiles`; a repo entry names one (`"acme/api": "work"`) or uses one
with overrides that replace its keys (`{ "use": "work", "workflows": true }`), expanded in the
CLI so `policy.json` never sees them. Names resolve on the merged config (a home may use a
global profile; a home file alone is checked for syntax only); a home's profile replaces the
global one whole and `up`/`status` print `profile "work" redefined by …`. The policy view shows
`acme/api (profile work)` and points group `config` keys at the profile's `allow`. Then repo
keys ending in `*` (`acme/*`, `acme/svc-*`): the proxy's `Policy.Repo()` takes the exact key,
else the longest matching prefix, returning a copy named for the requested repo; refusals say
`(via acme/*)`, log lines and API verdicts carry `via`. CLI `matchRepo` runs the same shared
`repo-keys` fixture; `servicesSummary` counts patterns. README covers profiles and the cost of
a wildcard; host checks added to devc-sbx-host-tests.md (none run).
