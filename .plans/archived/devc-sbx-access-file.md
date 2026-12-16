---
status: done
completed: 2026-12-16
---

# devc-sbx-access-file — agents read their current access from `/etc/devc-sbx/policy.txt`

Inside a sandbox an agent learns what it may do only by being refused. The agent note
(`/etc/claude-code/CLAUDE.md`) lists no rules and still says "The GitHub API is refused for now",
which stopped being true when per-repo API groups arrived: an agent that believes it avoids `gh`
where it would work.

## Decided with the user (2026-12-16)

1. **The rules go in a file, not in the note.** Claude Code reads the note once, at session
   start; `up` applies policy changes to a running sandbox, so rules in the note would go stale
   in a running session. The note only says where to look, which never goes stale.
2. **The file is always current:** `up` writes it whenever it writes `policy.json`, at start and
   on every live policy change, in place (same inode), so a bind-mounted read sees the latest.
3. **The note's stale GitHub API line is replaced** by one that is true for every config.
4. **Not in this plan:** a pointer to the file in the proxy's refusal messages (a proxy change;
   a later plan if agents miss the note).

## Contracts

### The file

- **In the sandbox:** `/etc/devc-sbx/policy.txt`, read-only, a bind of the state file
  `~/.cache/devc-sbx/<name>/policy.txt` (beside `policy.json`). Mode `0644`.
- **Written:** by `up` at every point it writes `policy.json` (sandbox start, and the live apply
  on a running sandbox), with the same policy, in place. When `policy.json` is unchanged the
  file is not rewritten.
- **Content:** UTF-8, `\n` line ends, exactly:

  ```
  # What this sandbox may do. Written by devc-sbx on the user's computer from the user's
  # rules, and rewritten when they change: read it again rather than remembering it.
  # Anything not listed is refused; a refusal's message starts with "devc-sbx:".
  updated: <the time it was written, RFC 3339 UTC, e.g. 2026-12-16T15:04:05Z>

  policy:
  <the lines status prints under "  policy:", with their first two spaces removed>

  services:
  <the lines status prints under "  services:", with their first two spaces removed>
  ```

  The `services:` block (header included) is left out when `status` prints none. The lines are
  produced by the same functions `status` uses (`policyEntries` / `serviceStatusLines`), so the
  two never disagree. No credential, placeholder value or secret path appears: tests assert it.

### The agent note

The bullet starting "The GitHub API is refused for now" is replaced, word for word, by:

```
- What this sandbox may do (GitHub repos, pushes, `gh` API groups, other services, websites) is
  in `/etc/devc-sbx/policy.txt`, kept current by the user's devc-sbx. Read it before relying on
  some access, and again after a refusal: the user may have changed the rules since you last
  looked. Use `git clone https://github.com/<owner>/<repo>`, not `gh repo clone`, unless the
  file gives that repo `repo.read`.
```

The note's other bullets are unchanged.

### An existing sandbox

The file is a new bind mount, so a sandbox built before this needs `devc-sbx build` to get it.
`applied.json` records it (a new boolean, set when a build or create mounts the file). A sandbox
without it lists, under `needs build:` in `up` and `status`:

```
policy file at /etc/devc-sbx/policy.txt
```

Until then `up` still writes the state file (harmless: nothing mounts it). The note is rewritten
at start as now, so an existing sandbox's note changes only when it is next started; until the
build it points at a file that is not there, which the note's "read it" handles (missing file,
same as no access listed).

## Checklist

- [x] State path `policy.txt` beside `policy.json`; the target constant `/etc/devc-sbx/policy.txt`
- [x] The read-only bind in the sandbox layer
- [x] The text builder (format above), from the functions `status` uses
- [x] Written at sandbox start and on the live policy apply, in place, only when `policy.json`
      is written
- [x] Agent note: the bullet replaced (text above)
- [x] `applied.json` flag and the `needs build:` item
- [x] README: the "Seeing the policy" section says agents see `/etc/devc-sbx/policy.txt`; the
      "What is where" list gains the state file and the mount
- [x] Tests (below)

## Validation

From `devc-sbx/cli`.

- [x] `deno task check` and `deno task test` pass
- [x] A unit test of the text: a config with listed repos (one with `pushDefaultBranch`, one fetch
      only), account API groups, an egress allowlist and a Jira service gives the exact file
      above; with no services, no `services:` block
- [x] A test that the text holds no placeholder (`devcsbx_`), no credential value and no
      `secrets/` path
- [x] An `up` test: the state file exists after start and equals the text for the applied policy
- [x] A live-apply test: on a running sandbox, a config change to a repo's push rules rewrites
      the file (new content, same inode); `up` with no policy change leaves its mtime unchanged
- [x] A sandbox-config test: the generated devcontainer config binds the state file read-only
      at `/etc/devc-sbx/policy.txt`
- [x] An agent-note test: the note holds the new bullet verbatim and not "refused for now"
- [x] A `status` test: a sandbox whose `applied.json` lacks the flag lists
      `policy file at /etc/devc-sbx/policy.txt` under `needs build:`
- [x] `deno fmt --check` on every touched file; `deno task plans check` (repo root) passes
- [~] Host check (deferrable): in a built sandbox, `cat /etc/devc-sbx/policy.txt` shows the
  rules; editing a repo's rules and running `up` changes what `cat` shows without a rebuild

## Relevant Files

- `devc-sbx/cli/resources.ts` — the `/etc/devc-sbx/policy.txt` constant
- `devc-sbx/cli/paths.ts` — the state file path
- `devc-sbx/cli/sandbox_config.ts` — the bind mount; the agent note text
- `devc-sbx/cli/policy.ts` — the text builder (or `commands.ts`, beside `serviceStatusLines`, at
  the implementer's discretion)
- `devc-sbx/cli/commands.ts` — writing the file at start and on live apply; the `applied.json`
  flag when a build mounts it
- `devc-sbx/cli/config_diff.ts` — the `needs build:` item
- `devc-sbx/cli/tests/policy_test.ts`, `devc-sbx/cli/tests/commands_test.ts`,
  `devc-sbx/cli/tests/sandbox_config_test.ts` — the tests above
- `devc-sbx/README.md` — "Seeing the policy" and "What is where"

## Outcome

Built as planned. The text builder is `policyFileText` in `commands.ts`, beside
`serviceStatusLines` (policy.ts cannot import from commands.ts). `up` writes `policy.txt` right
after `policy.json` at start, and in the converge path only when `policy.json` changed, with
env names from the config the sandbox was built with (`appliedAfterLive`). `applied.json` gains
`policyFile`. The host check is in [devc-sbx-host-tests](../devc-sbx-host-tests.md).

Follow-up, same day (asked by the user): the note is no longer rewritten only at start. `up` on
a running sandbox rewrites it in place when it differs, from what the sandbox was built with
(`applied.json` gains `userMountsFrozen`; an older record uses the user file's mounts now), and
prints `agent note updated (new agent sessions read it)`. So a running sandbox loses the stale
"refused for now" bullet on its next `up`; the `policy.txt` mount still takes a `build`.
