---
status: ready
---

# devc-sbx-git-dir-freezes — freeze `commondir`, `config.worktree` and worktree admin folders, so a frozen repo cannot be pointed at a config the agent wrote

**Repo:** `devc-tools`
**Run on:** any checkout for the code and offline tests; a host with Docker for the gated e2e and
the host checks.

## Decided with the user (2026-12-17)

- Today `up` freezes `.git/config`, `.git/hooks`, checkouts' `.git` link files and
  `worktrees/<name>/{gitdir,commondir}`, plus a `config.worktree` **only when it exists at `up`**
  (`devc-sbx/cli/folder.ts` `planFolder`). Everything else in a git dir stays writable.
- **The hole (verified with git 2.52):** git reads `<gitdir>/commondir` in every git dir, not only
  in worktree admin dirs. An agent that writes `.git/commondir` in a frozen primary, pointing at a
  git dir it made, makes host git take `config` and `hooks` from there:
  `git config --show-origin core.fsmonitor` names the planted config, and `git status` runs it.
  The same holds for bare repos and other standalone git dirs. Your shell prompt reaches it by
  `cd`-ing into a repo you trust.
- **The second hole:** a missing `config.worktree` (in a git dir or a `worktrees/<name>/`) can be
  created by the agent. Host git reads it when the repo has `extensions.worktreeConfig` set
  (`git sparse-checkout` sets it), so it becomes the same `core.fsmonitor` exec.
- **The fix:** `up` makes both files exist on the host before it starts the container, and mounts
  them read-only, as it already does for a missing `hooks` dir:
  - `commondir` holds `.` (this git dir itself): a no-op for git. Verified with git 2.52 on a repo
    whose `.git/commondir` is `.`: `rev-parse --git-dir/--git-common-dir`, commit, stash, rebase,
    `worktree add/move/remove/prune/repair/list`, a commit in a worktree, `config --worktree`,
    `gc` all behave as without it.
  - `config.worktree` is empty.
- **Worktree admin folders become mountpoints**, as `.git` already is, so the agent cannot rename
  `worktrees/<name>` away (taking its frozen files with it) and put a fake one in its place.
- Not in scope: worktrees and repos the agent **creates** during the session stay unfrozen until
  the next `up` (README already says so). devc containers share the `commondir` hole through
  `devc-core/mounts.ts` `gitProtectMounts`; that is a separate plan (§ Out of scope).

## Contract

### Files `up` creates on the host

For every git dir `up` freezes (each primary's `.git`, each bare repo, each standalone git dir a
worktree or linked checkout uses, in `mount/` and in the user file's mounts of repos):

| File                                | Created when missing, with | Never                      |
| ----------------------------------- | -------------------------- | -------------------------- |
| `<g>/commondir`                     | `.\n`, mode 0644           | overwritten when it exists |
| `<g>/config.worktree`               | empty, mode 0644           | overwritten when it exists |
| `<g>/worktrees/<n>/config.worktree` | empty, mode 0644           | overwritten when it exists |

They are created at the same point the missing `hooks` dirs are (before the container starts, for
`up` and `build`) and left in place afterwards (`down` and `rm` do not remove them, as with
`hooks`).

### Mounts

For each frozen git dir `<g>` at sandbox path `<G>`, in addition to today's mounts:

```
type=bind,source=<g>/commondir,target=<G>/commondir,readonly
type=bind,source=<g>/config.worktree,target=<G>/config.worktree,readonly
```

For each `<g>/worktrees/<n>/` (directory, not a link), the folder itself read-write **before** its
files, then its three files read-only (always three now, since `config.worktree` is created):

```
type=bind,source=<g>/worktrees/<n>,target=<G>/worktrees/<n>
type=bind,source=<g>/worktrees/<n>/gitdir,target=<G>/worktrees/<n>/gitdir,readonly
type=bind,source=<g>/worktrees/<n>/commondir,target=<G>/worktrees/<n>/commondir,readonly
type=bind,source=<g>/worktrees/<n>/config.worktree,target=<G>/worktrees/<n>/config.worktree,readonly
```

Order: a parent mount is declared before any mount under it (a primary's `.git` before its
`commondir`; a worktree folder before its files). `assertDistinctTargets` still passes.

### What `up` accepts

- A git dir whose `commondir` file's first line, with a trailing `\r` stripped, is exactly `.` is
  treated as having **no** `commondir`: it is accepted as a primary, a linked checkout's git dir,
  a bare repo, or a worktree's common dir. Any other `commondir` content in those places is
  refused exactly as today (same messages).
- A worktree admin dir's `commondir` (`../..` and friends) is unchanged.

### devc web

`devc/web/git_repo.ts` `resolveRepo` accepts a primary `.git` directory whose `commondir` first
line (trailing `\r` stripped) is exactly `.`, and returns `{ gitDir, commonDir: gitDir }` as for
one with no `commondir`. Any other `commondir` is still refused (`null`). Without this, every repo
in a sandbox home's `mount/` disappears from devc web after the first `up`.

### A running sandbox started before this change

`applied.json` gains `gitDirFiles: true` (written at start, like `policyFile`). A running sandbox
whose `applied.json` lacks it gets this `needs build:` item, from `up` and `status`:

```
commondir and config.worktree frozen
```

### README (`devc-sbx/README.md`)

- Host mode bullets and "What protects you" row: the frozen set is `.git/config`, `.git/hooks`,
  `.git/commondir`, `config.worktree` files and the worktree link files; worktree admin folders
  cannot be replaced.
- "Your mounts of git repos: frozen": the same list.
- One sentence where `up`'s host-side writes are described (or in Host mode): `up` creates
  `.git/commondir` (holding `.`, which changes nothing for git) and empty `config.worktree` files
  where missing, so they can be mounted read-only; they stay after `down`.
- "Using `mount/` from your Mac": "Do not change the repos' `.git/config` from your computer" also
  names `config.worktree` (`git config --worktree`, `git sparse-checkout`).
- In the sandbox, `git sparse-checkout` and `git config --worktree` fail in frozen repos (they
  write `config.worktree`); one line where the frozen set is described.

## Checklist

- [ ] `folder.ts`: `classify` and `resolveWorktreeCheckout` accept a `commondir` of exactly `.`
      (§ What `up` accepts); every other `commondir` is refused as today
- [ ] `folder.ts`: `planFolder` records the files to create (§ Files) beside `hooksToCreate`, and
      the create step makes them (never overwriting); both callers (`commands.ts`,
      `user_mounts.ts`) run it
- [ ] `folder.ts`: `planFolder` emits the new mounts (§ Mounts) for primaries, standalone git dirs,
      bare repos and every `worktrees/<n>/`, parent first
- [ ] `config_diff.ts`: `gitDirFiles` in `Applied` and `appliedAtStart`; the `needs build:` item
- [ ] `devc/web/git_repo.ts`: accept a `.` `commondir` (§ devc web)
- [ ] Unit tests (§ Validation), updating the existing `folder_test.ts` mount lists
- [ ] Gated e2e additions in `devc-sbx/cli/tests/e2e_test.ts` (§ Validation)
- [ ] `devc-sbx/README.md` (§ README)
- [ ] Host checks added to `.plans/devc-sbx-host-tests.md` under a new section
      `## Frozen commondir and config.worktree ([devc-sbx-git-dir-freezes](devc-sbx-git-dir-freezes.md))`

## Validation

- [ ] `deno task test` in `devc-sbx/cli` passes
- [ ] `folder_test.ts`: a repo with no `commondir`/`config.worktree` and one worktree: the plan's
      mounts are, in order, today's plus `ro(<a>/.git/commondir)`, `ro(<a>/.git/config.worktree)`,
      `rw(<a>/.git/worktrees/<n>)`, and `ro(<a>/.git/worktrees/<n>/config.worktree)`; the files to
      create list exactly those three missing files
- [ ] `folder_test.ts`: after the create step, `<a>/.git/commondir` reads `.\n`, both
      `config.worktree` files exist and are empty; an existing `config.worktree` with content and an
      existing `.` `commondir` are left byte-for-byte unchanged
- [ ] `folder_test.ts`: a primary `.git/commondir` of `.` (and `.\r\n`) is accepted; `./`,
      `../../b/.git` and an empty file are refused with today's `commondir` message (the existing
      "a primary .git with a commondir is refused" test still passes)
- [ ] `folder_test.ts`: a worktree whose common dir has a `.` `commondir` is accepted; a bare repo
      with a `.` `commondir` is frozen with the two new mounts
- [ ] `folder_test.ts`: `planFolder` run twice on the same folder (the second after the create step)
      gives the same mounts
- [ ] `devc/tests/web_git_repo_test.ts`: `resolveRepo` on a primary with `commondir` `.` returns
      `gitDir === commonDir === <main>/.git`; `../elsewhere` still returns `null`
- [ ] `deno task test` in `devc` passes (the `web_git_repo_test.ts` file at least)
- [ ] config diff test: an `applied.json` without `gitDirFiles` gives the item
      `commondir and config.worktree frozen`; one with it does not
- [ ] gated e2e (`DEVC_SBX_E2E=1`), in the "Frozen git metadata" list, each fails in the sandbox:
      `echo ../../x > .git/commondir`, `echo x >> .git/config.worktree`,
      `echo x >> .git/worktrees/wt/config.worktree`,
      `mv .git/worktrees/wt .git/worktrees/wt-moved`; and after them `git worktree add` of a new
      worktree and a commit in `app` still succeed (the existing asserts)
- [ ] `deno task plans check` ok; `deno fmt --check` on touched markdown and TS files
- [ ] Host check (in devc-sbx-host-tests.md; the user runs it): `up` a sandbox home whose `mount/`
      holds a repo with a worktree; on the Mac, `cat mount/<repo>/.git/commondir` is `.`; your
      shell prompt, VS Code's git and `git status` in that repo behave as before (starship uses
      gitoxide, not git: check it shows the branch)
- [ ] Host check: in the sandbox, `echo ../../x > /workspaces/<repo>/.git/commondir` and
      `mv /workspaces/<repo>/.git/worktrees/<n> /workspaces/<repo>/.git/worktrees/x` both fail
- [ ] Host check: a sandbox running from before this change: `up` lists
      `commondir and config.worktree frozen` under `needs build:`; `devc-sbx build` clears it

## Gotchas

- **`commondir` is resolved against the git dir, and `.` is a no-op only there.** Write exactly
  `.\n`. Do not write an absolute path: it would not exist in the sandbox under a target layout.
- **Accept `.` by its text, not by resolving it.** Comparing real paths would also accept
  `../.git` from inside `.git` and similar spellings the agent could plant before an `up`; the
  contract is the literal `.` only.
- **A file mount detaches when the host replaces the file** (git writes config by
  `*.lock` + rename; see [git-protect-live-check](git-protect-live-check.md)). `git config
  --worktree` or `git sparse-checkout` on the Mac drops the `config.worktree` freeze until the
  next `build`; the README line covers it. `commondir` is never rewritten by host git.
- **The worktree folder mount must be read-write and precede its files**, or the file mounts land
  on the host folder rather than the mountpoint and the rename stays possible. A mountpoint cannot
  be renamed (`EBUSY`); this is the same reason `gitProtectMounts` mounts `.git` read-write.
- **`git worktree remove`/`prune` in the sandbox of a worktree frozen at `up`** already fail (its
  files are mountpoints); the folder mount changes nothing there.
- `checkouts` in `applied.json` lists checkouts, not files, so creating the files does not show as
  `now holds …` drift.

## Out of scope

- **devc containers.** `devc-core/mounts.ts` `gitProtectMounts`/`gitDirProtectMounts` freeze the
  same set for devc's own bind mounts, so a devc container's agent can plant `.git/commondir` the
  same way. Changing them touches devc's `initializeCommand`, `gitProtectState`, `devc status` and
  devc-bridge's pointer checks (`devc-bridge` refuses any primary `commondir`), so it is its own
  plan. Do not change `gitProtectMounts` here: `folder.ts` adds the new mounts itself.
- Worktrees and repos the agent creates during the session (frozen from the next `up`, as today).

## Relevant Files

- `devc-sbx/cli/folder.ts` — `classify`, `resolveWorktreeCheckout`, `planFolder`, the create step
  (today `createHooksDirs`), `FolderPlan`
- `devc-sbx/cli/commands.ts` — calls the create step before start (line ~1563)
- `devc-sbx/cli/user_mounts.ts` — calls the create step for the user file's mounts (line ~181)
- `devc-sbx/cli/config_diff.ts` — `Applied.gitDirFiles`, `appliedAtStart`, the `needs build:` item
- `devc-sbx/cli/tests/folder_test.ts` — new cases; existing mount lists gain the new mounts
- `devc-sbx/cli/tests/user_mounts_test.ts` — existing mount lists gain the new mounts
- `devc-sbx/cli/tests/commands_test.ts` — the `needs build:` item (where the others are tested)
- `devc-sbx/cli/tests/e2e_test.ts` — the gated attack list
- `devc/web/git_repo.ts` — `resolveRepo`
- `devc/tests/web_git_repo_test.ts` — the `.` case
- `devc-sbx/README.md` — § README
- `.plans/devc-sbx-host-tests.md` — the host checks
- `.plans/PLAN.md` — regenerated by `deno task plans index`
