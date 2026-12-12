---
status: ready
depends_on: [devc-show, devc-web-commit-diffs]
---

# devc-show-local-diff — `show --changes`: diffs of local work

After [devc-show](devc-show.md) and [devc-web-commit-diffs](archived/devc-web-commit-diffs.md). An agent shows
a file's **local** diff: its uncommitted changes, or everything the branch changed against another
ref, with or without a pull request. This adds a third content source to the diff tile, beside a PR
and a commit, and a `--changes` option to `devc-bridge show` / `devc show`. `--diff` keeps meaning
the PR diff.

Changed 2026-11-01: this plan used to add a `LocalDiffRef` and a `local-diff` tile kind. It now uses
the `diff` tile and `DiffRef`, and the non-PR path `devc-web-commit-diffs` builds, so tile handling
isn't written twice. "Local diff tile" below means a diff tile whose source is `'changes'`.

Changed 2026-11-04: [devc-web-uncommitted-files](archived/devc-web-uncommitted-files.md) builds the
`'changes'` source first, for `changes: 'HEAD'` only: `DiffRef.changes`, `diffSource`'s
`'changes'`, the tile's loading, title, Whole file and a 15 s self-reload (which
replaces the reload-on-change below: there is no file-change signal to reuse), and the
`uncommitted_diff` / `uncommitted_file_at` messages run in the repo's environment. This plan adds
refs other than `HEAD` to those (an optional `ref` on both messages, the base from `merge-base`)
instead of a separate `local_diff` request, and the `show --changes` command line. Where the
contracts below and that plan's differ for `HEAD`, that plan's win.

## Checklist

- [ ] `devc-core/show_request.ts`: `--changes [<ref>]` parsing and `target.kind: "changes"` (see
      Contracts)
- [ ] `devc-bridge/client/devc-bridge.ts`, `devc/help.ts`: usage lines gain `--changes`
- [ ] `devc/web/protocol.ts`, `devc/web/server.ts`, `devc/web/git_uncommitted.ts`: an optional
      `ref` on `uncommitted_diff` / `uncommitted_file_at` (from devc-web-uncommitted-files), with
      the base from `merge-base` (see Contracts)
- [ ] `devc/web/show.ts`: resolve `"changes"` targets
- [ ] `devc/web/static/lib/layout_state.js`, `tiles.js`: `DiffRef.changes` values other than
      `'HEAD'` (title `· since <ref>`, passed as `ref`), and `show`'s reveal and highlight on the
      `'changes'` source devc-web-uncommitted-files built
- [ ] `skills/devc-show/SKILL.md`, `devc/README.md`, `devc-bridge/README.md`: `--changes`
- [ ] Tests listed under Relevant Files

## Contracts

### Command line

```
show [--diff [--side LEFT|RIGHT] | --changes [<ref>] [--side LEFT|RIGHT]] <path>[:<line>[-<end>]]
```

- `--changes` without a ref: the file's uncommitted changes (working tree against `HEAD`).
- `--changes <ref>`: the working tree against `git merge-base <ref> HEAD`. So `--changes main`
  shows everything the branch changed since it left `main`, committed or not, and `--changes HEAD`
  equals the bare form. `<ref>` is any name `git rev-parse --verify <ref>^{commit}` accepts.
- Parsing: `--changes` takes the next argument as `<ref>` only when another argument follows it
  (the last argument is always the target). So `show --changes a.ts:4` has no ref and
  `show --changes main a.ts:4` has ref `main`.
- `--diff` and `--changes` together → exit 2. `--side` applies to either; line numbers count lines
  in the working-tree version (`RIGHT`) by default, as in `--diff`.
- Success output: `shown <path>[:<line>[-<end>]] (changes since <ref or HEAD>)`.
- Exit 3 (target errors) adds: `unknown ref <ref>`, `<path> has no changes since <ref or HEAD>`.
  A file that is new (untracked, or added since the base) is a valid target: everything is an
  added line. A file deleted in the working tree is valid: everything is a deleted line, and
  `RIGHT` lines are not found.

### Request target

```json
{
  "kind": "changes",
  "path": "/workspaces/app/src/a.ts",
  "ref": "main",
  "line": 40,
  "end": 58,
  "side": "RIGHT"
}
```

`ref` is omitted for the bare form. `request.version` stays 1: an older devc web that doesn't know
`"changes"` answers `ok: false`, exit 3, `this devc web is older than the caller — restart devc web`.
Phase 1's resolver must already reject unknown `target.kind` this way; add that to phase 1's code
if it does not.

### The local diff

- The server computes it in the repo's environment (container or host), from the repo root:
  - base: `git rev-parse --verify <ref or HEAD>^{commit}`, then for a ref,
    `git merge-base <that> HEAD`.
  - patch: `git diff --no-color --no-ext-diff -U3 <base> -- <path>`. For an untracked file (not
    in `git ls-files`), `git diff --no-index --no-color -U3 /dev/null <path>` (exit 1 means
    "differs" and is success).
  - old text: `git show <base>:<path>` (empty when the path is absent at base); new text: the
    working-tree file (empty when deleted).
- The tile shows `base` as a short sha in its header, beside the ref as asked.
- Binary files: the tile says `Binary file — no text diff`, as the PR diff tile does.

### The tile

- **Ref** (saved with the layout): a `DiffRef` with `changes`, the ref to compare with:

  ```js
  /** @typedef {{localFolder: string, root: string, path: string, sha?: string, changes?: string}} DiffRef */
  ```

  The bare form is `changes: 'HEAD'`, since `--changes HEAD` equals it. A ref has `sha` or `changes`,
  never both: `diffRefFromState` drops a state with both, or with an empty `changes`. `diffSource`
  gives `'changes'`. `sameDiff`, the tile keys and `tileContent` carry `changes` as they do `sha`.
  The base is re-resolved every time the tile loads, so a saved tile shows today's diff.
- **Title**: `<basename> · changes` for `HEAD`, `<basename> · since <ref>` otherwise.
- **Same as the PR diff tile**: the hunk/Whole file toggle, the side-by-side/unified choice,
  syntax colours, word-level change spans, Find.
- **Not in it**: threads, comments, **Viewed**, **Since viewed**, the github.com link, Ask agent's
  PR context. The tile's menu has **Reload** and **Open file**.
- **Reload**: the menu's **Reload**, and automatically when the tile comes forward after its file
  changed on disk (the same change signal file tiles use for reloads).
- `show` placement, focus, reveal, highlight and `pendingLines` behaviour are phase 1's, on the same
  `DiffRef` path. Two local diff tiles are the same target when `sameDiff` says so:
  `localFolder`, `root`, `path` and `changes` all match.

## Implementation notes / gotchas

- Run git with `-c core.quotePath=false` and pass the path after `--`, relative to the repo root,
  so names with spaces or non-ASCII characters work.
- `git merge-base` can print nothing and exit 1 (unrelated histories): exit 3 with
  `<ref> shares no history with HEAD`.
- The diff tile's renderer takes a parsed patch plus the head text for **Whole file**
  (`devc-web-diff-whole-file`). Feed it the local patch and the working-tree text. The PR-only parts
  (threads, viewed state, `pr` header) already ask `diffSource` for `'pr'`, so this source gets none
  of them, and the renderer isn't forked.
- A commit diff never changes, so `devc-web-commit-diffs` has no reload-on-change. That belongs to
  this source only.

## Relevant Files

- `devc-core/show_request.ts`, `devc-core/tests/show_request_test.ts`
- `devc-bridge/client/devc-bridge.ts`: usage line
- `devc/help.ts`, `devc/tests/help_test.ts` (if it pins usage text)
- `devc/web/show.ts`, `devc/tests/web_show_test.ts`
- `devc/web/protocol.ts`, `devc/web/server.ts`: `local_diff`
- `devc/web/git_repo.ts`: the git invocations (or wherever repo git commands live by then)
- `devc/tests/web_local_diff_test.ts` (new): the git commands against temp repos
- `devc/web/static/lib/layout_state.js`, `devc/tests/web_layout_state_test.ts`
- `devc/web/static/lib/view.js`
- `devc/web/static/tiles.js`
- `skills/devc-show/SKILL.md`: the `--changes` form
- `devc/README.md`, `devc-bridge/README.md`
- `.plans/PLAN.md`

## Validation

- [ ] `cd devc-core && deno test -A tests/show_request_test.ts`: `--changes a.ts` → no ref;
      `--changes main a.ts:4` → ref `main`, line 4; `--diff --changes a.ts` → usage error
- [ ] `cd devc && deno test -A tests/web_local_diff_test.ts` (temp git repos):
  - An edited tracked file → the patch, old text from `HEAD`, new text from disk
  - `ref` = a branch the repo forked from, with one commit and one uncommitted edit since → both
    in the patch
  - An untracked file → all lines added; a deleted file → all lines removed
  - Unknown ref → exit 3 `unknown ref`; no changes → exit 3 `has no changes`; unrelated history →
    exit 3 `shares no history`
  - A path with a space and one with `é` work
- [ ] `cd devc && deno test -A tests/`: a layout with a local diff tile round-trips; `sameDiff` tells
      `changes` values apart; a state with both `sha` and `changes` is dropped; an older
      `"changes"` target is refused with the restart message (phase 1 resolver test)
- [ ] `deno fmt --check`, `deno lint` and `deno task check` pass in `devc`, `devc-core`,
      `devc-bridge/client`
- [ ] Manual (a repo on a branch with one commit and an uncommitted edit, no PR):
  - `devc-bridge show --changes <file>:<line>` → a local diff tile beside the terminal with only
    the uncommitted edit, the line highlighted, focus still in the terminal
  - `devc-bridge show --changes main <file>` → a second tile titled `· since main` with both
    changes; the first tile stays (different target)
  - Edit the file, bring the tile forward → it shows the edit
  - Reload the page → both tiles come back and re-read their diffs
