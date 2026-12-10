# core-git-files-split — git-as-data helpers out of devc-core's bridge module

`devc-core/bridge.ts` is devc-bridge's policy and pin code, but it also holds general helpers
that read a repo's git files as data and classify GitHub remotes. devc web's git status and
worktree code import them from there, and will keep needing them after devc-bridge is gone. This
plan moves them to their own core module, so `bridge.ts` holds only bridge code and can later be
deleted with the bridge without touching anything else.

No behavior changes. Design: [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md)
(decision 6).

**Status: ready** (2026-12-10).

## Checklist

- [ ] New `devc-core/git_files.ts` holding the moved exports (Contracts), with their private
      helpers; its header says what it is (reads git files as data, never runs git) and that it
      is not devc-bridge's
- [ ] `devc-core/bridge.ts` imports what it still uses from `./git_files.ts` and no longer
      exports the moved names
- [ ] Importers switch to `@devc-tools/core/git_files.ts` for the moved names:
      `devc/bridge.ts`, `devc/git_push.ts`, `devc/web/pr_host.ts`, `devc/web/git_status.ts`,
      `devc/web/git_worktree.ts`
- [ ] Tests for the moved functions move from `devc-core/tests/bridge_test.ts` to
      `devc-core/tests/git_files_test.ts`
- [ ] `devc-core/mod.ts` exports `./git_files.ts` too (with a one-line comment like its
      neighbours); `devc-core/deno.json` `check` task lists `git_files.ts`
- [ ] Validation passes

## Existing touchpoints

- `devc-core/bridge.ts` — the source. Its header ("the pure half of devc-bridge's per-container
  identity … Nothing here runs git") stays true for what remains.
- `devc-core/mod.ts` — `export * from './bridge.ts'`; the npm package's surface.
- Importers listed in the checklist (found with `grep -rlw <name> --include=*.ts`).

## Contracts

Moved to `devc-core/git_files.ts`, names and signatures unchanged:

| Export                              | Kind           |
| ----------------------------------- | -------------- |
| `isGitHubRemote(url)`               | function       |
| `gitHubRepoOf(url)`                 | function       |
| `HeadRef`, `parseHead(text)`        | type, function |
| `parseGitdirPointer(text)`          | function       |
| `OriginUrl`, `parseOriginUrl(text)` | type, function |

Stay in `bridge.ts` (bridge-specific): everything about paths, capabilities, policy lines and
pins, including `parsePrHead`, `resolvePin`, `enablesWorktreeConfig` and
`WORKTREE_CONFIG_REASON` (pin refusal rules).

No re-exports from `bridge.ts` for the moved names: every importer is in this repo and is
updated.

## Concept boundaries

- `git_files.ts` is not `repo.ts` (devc-core's repo discovery for devc's own config) nor
  `devc/web/git_repo.ts` (devc web's reads of HEAD and upstream for its sidebar, which may now
  import from `git_files.ts` but is not merged with it).

## Validation

- In `devc-core/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`,
  `npm run portability-check`, `npm run build` (the npm bundle still builds; remove `dist/`
  changes if `dist/` is tracked and was not before).
- In `devc/`: `deno task check`, `deno task test`.
- In `devc-bridge/host/`: `deno task check` (it imports core's bridge module).
