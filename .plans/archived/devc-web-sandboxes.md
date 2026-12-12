---
status: done
completed: 2026-12-11
---

# devc-web-sandboxes — devc-sbx sandboxes as a devc web environment kind

devc web gains a third environment kind, `sandbox`, beside `container` and `host`: devc-sbx
sandboxes listed, started and stopped from the page, their terminals, files, language servers,
git status, PR review and Push working like a devc container's — with GitHub reached only through
the sandbox's proxy. devc web uses devc-sbx as a program; when devc-sbx cannot be found there is
no sandbox kind and nothing else changes.

Design: [design/devc-web-sandboxes.md](../design/devc-web-sandboxes.md) (decisions 1, 2, 7, 8).

**Status: done** (2026-12-11). See "As built" and the checklist below; the host checks are in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § "devc web sandboxes".

Its prerequisites were done: [devc-sbx-json-surface](devc-sbx-json-surface.md) (the JSON it
reads; done 2026-12-11), [devc-sbx-install](devc-sbx-install.md) (a `devc-sbx` on `PATH`; done
2026-12-10) and [devc-web-hc](devc-web-hc.md) (terminals through herdr-core; the sandbox's machine is
`devc-sbx-<name>`, which devc-sbx already adds). The contracts below are settled; the terminal
side waits for devc-web-hc. Re-check the Environment interface against devc-web-hc's result
before building.

> **Implementing agent:** before building, check that devc-sbx-json-surface, devc-sbx-install
> and devc-web-hc are done (`.plans/archived/`). If any is not, stop and report. If they are,
> first update this plan's Touchpoints and the terminal side to what devc-web-hc built, and
> bring open question 1 to the user.

**Working on devc web:** load the `devc-web` skill first (a user-level skill; ask the user if it is not offered): the
user may be running `devc web --live` from this checkout, and the skill says which edits reach
their tab and in what order to make them. Server → page messages are specified in
[archived/devc-web.md](devc-web.md) § "Browser ⇄ server WebSocket protocol"; add new
ones there. `devc/web/protocol.ts` validates only browser → server messages.

## Decided (2026-12-10)

1. **devc-sbx as a program.** devc web runs `devc-sbx ls --json`, `devc-sbx connection N`,
   `devc-sbx up --path HOME`, `devc-sbx down N`, `devc-sbx build --path HOME`; it imports nothing
   from `devc-sbx/`. A `version` it does not know: the sandbox kind is off, with one error line.
2. **Discovery by label:** `docker ps` / `docker events` on `label=devc-sbx.role=sandbox`; a
   container event triggers `devc-sbx ls --json` for the records. The proxy container is not an
   environment.
3. **A sandbox project is its home.** `localFolder` is the sandbox's `home`;
   `projects.json` records `"environment": "sandbox"`. Two sandboxes from one home (`--name`)
   are two environments with the same home.
4. **Exec:** `dockerExecArgv` (devc-core) over `devc-sbx connection`'s fields, fetched on
   `prepare()` and again on Retry — the same path `devc-sbx exec` takes.
5. **Files, language servers:** exec-based, as `container_files.ts` does for containers. Works in
   both modes.
6. **Git status, changes, history:** read in the sandbox (`env.run`), in both modes. The host
   mirror (`git_status.ts`'s host reads) is not used for sandboxes; `repoSources()` is `[]`. The
   repos are found in the sandbox under `remoteWorkspaceFolder` (and `/host` in volume mode).
7. **PR review:** a `PrBackend` that runs the `gh-pr-*` recipes from `devc-bridge/builtin/` in
   the sandbox with its own `gh` (as `pr_host.ts` runs them on the host with the host's `gh`,
   including the per-run policy file it writes, here written into the sandbox's temp dir).
   `pin(root)` offers any repo with a GitHub remote (as built at first: only those matching
   `connection`'s `githubRepos`; that gate was removed, see As built); grants are
   every PR capability — the proxy's `allow` groups decide what GitHub actually accepts, and a
   refusal comes back as the recipe's error.
8. **Push:** `git push` of the pinned branch in the sandbox; the proxy's push, tag and workflow
   rules decide. No devc web gate.
9. **Start / stop:** `up` and `build` run in the `devcd` host terminal like container starts
   (`host_starts.ts`, or its devc-web-hc successor), so a start outlives a devc web restart.
   `caps`: `stop: true` (`devc-sbx down`), `down: false` (`devc-sbx rm` asks and lists unpushed
   work; it stays in the terminal), `containerPaths: true`.
10. **Finding devc-sbx:** `devc-sbx` on `PATH` (installed by
    [devc-sbx-install](devc-sbx-install.md); devc web also tries the login shell's `PATH`, as
    devc-desktop does for `devc`). `$DEVC_SBX`, when set, overrides it with an argv prefix (e.g.
    `deno run -A /path/devc-sbx/cli/main.ts`) for running devc-sbx from a checkout.

## Open questions

1. Starting a sandbox that has no record yet (a home made by `init` but never `up`): offered from
   the page (needs a list of homes devc web can see), or only after a first `devc-sbx up`.
   **As built (2026-12-11, the implementing agent, for the user to confirm):** only after a first
   `devc-sbx up` — devc web lists what `devc-sbx ls --json` lists and nothing more. Offering
   never-started homes needs a list of homes, which devc-sbx does not publish.
2. `show` and `task-add` are not offered in sandboxes (deferred:
   [devc-web-outbox](../devc-web-outbox.md)).

## As built (2026-12-11)

- **Kind and ids.** `EnvironmentKind` is `container | sandbox | host` (that order). A sandbox's
  environment id is `sbx-<name>` (stable across rebuilds), its `localFolder` its home, its herdr
  place `{session: default core, machine: devc-sbx-<name>}`. `EnvTerminals` never adds or
  updates a sandbox's machine (`hc_terminals.ts`'s C4 is skipped for the kind): devc-sbx owns it.
- **Finding devc-sbx** (`server.ts`'s `findSandboxCli`): `$DEVC_SBX` words, else `devc-sbx` on
  devc web's `PATH`, else on the login shell's (then run with that `PATH`). Probed once at
  startup with `ls --json`: not found is silent; a failure or an unknown `version` is one
  `devc web:` line and no kind. A later unknown version turns the source off with one error.
  Only when Docker is there.
- **Discovery** (`env_sbx.ts`'s `SandboxSource`): `containers.ts`'s `Discovery` was split so its
  `docker events` loop is the shared `DockerEvents`; the sandbox source runs it on
  `label=devc-sbx.role=sandbox`, and every event (debounced 300 ms) lists `devc-sbx ls --json`
  again. Running = `state: running` with a `containerId`; a new `containerId` (a rebuild) is a
  remove and an add. Older records are left out. `homes()` (running and stopped) makes a home's
  project `sandbox` in `effectiveEnvironment` (after a devcontainer, before the entry).
- **Exec:** `containerExecArgv` (devc-core's `dockerExecArgv`) over `devc-sbx connection NAME`,
  fetched at once for a running sandbox and again on `prepare()`.
- **Paths and repos.** `mounts()` is `docker inspect`'s binds; in volume mode the workspace volume
  becomes a bind of a synthetic host folder `/.devc-sbx/<name>/workspace` (`sandboxVolumeFolder`),
  which exists nowhere on the host, so every path map (`hostToContainerPath`) works unchanged.
  New optional `Environment.envRepos()`: the sandbox's repos found **in it**
  (`FIND_REPOS_SCRIPT`: `.git` under the workspace and, in volume mode, `/host`, depth 4, worktrees
  by their common dir), the home first; `loadRepos` uses it instead of `mountedRepos`. They are
  looked for again (at most every 30 s) when one of its agents goes idle or done.
- **Git** (new `git_env.ts`, rather than branches inside each `git_*.ts`): ↑↓ status
  (`readGitStateInEnv`; `unfetched` is always 0), the periodic and the page's Fetch (`fetchInEnv`:
  the sandbox's own `git fetch` of the upstream), Pull and Reset to PR (`moveInEnv`, reusing
  `git_fetch.ts`'s `MOVE_SCRIPT`), the Commits section (`readCommitHistoryInEnv`) and Push
  (`pushInEnv`: `git push -u origin <branch>` of the checked-out branch). `server.ts`'s
  `sandboxRepo(folder)` routes a sandbox folder there (or to nothing: a stopped sandbox's repo or
  a home is never read by the host). Changes to commit already ran in the environment; a sandbox
  gets the container's `timeout` wrapper.
- **Files:** a sandbox repo's `list_dir`, `read_file`, `preview_file` and `find_files` go
  through its `EnvFiles` (`execFiles`) and `git ls-files` in it; the home itself lists from the
  host (it is an ordinary folder, not `mount/`).
- **PR review** (`sandboxPrBackend`): `pin` reads the repo's `HEAD` and `config` in the sandbox
  as files and parses them with devc-core's `parseHead`/`parseOriginUrl`/`parsePrHead`; any
  GitHub `origin` is offered (the `githubRepos` gate first built here was removed the same day,
  at the user's word: the proxy alone decides, devc web grants nothing). Each run writes the
  pin file (the recipes' input, in the bridge's policy format) and the recipe (from `hostBuiltins`) to `/tmp/devc-web-pr/` in the sandbox (`0700`) and
  runs it there. Only `gh-pr-*` recipes run.
- **Push routes:** `sandboxPushRoute` — `now` while running (a branch tracking `origin/<branch>`
  or nothing), else `start the sandbox to push`; `pushRepo` calls the sandbox push, reads no
  policy, and the host's mirror is not refreshed after it.
- **Start / stop:** `startInDevcd` takes a `command`; `devc __web-start <folder> <runDir> --
  <argv…>` runs it (`runCommandLines`) in place of a container start. A sandbox start is
  `devc-sbx up --path HOME` there (or in devc web without herdr-core); a stop is `devc-sbx down
  NAME` for each running sandbox of that home. `down_project` is refused for a sandbox
  (`devc-sbx rm` stays in a terminal).
- **Page:** `projectActions('sandbox')` (Start sandbox / Stop sandbox…, no Remove),
  `environmentItem` offers no move for a sandbox, the env mark says "Runs in a devc-sbx
  sandbox", the not-running tile says "Sandbox stopped", and the orchestrator never picks a
  sandbox. `projects.json` keeps `"environment": "sandbox"`.
- **Follow-up, 2026-12-11 (the user asked for them built rather than left out):** a commit's
  files, diff and text (`git_commit.ts`'s `readCommit*InEnv`, the same reads behind a `GitRead`
  runner, by the sandbox's git); **New / Delete worktree…** (new `git_worktree_env.ts`: the
  dialog's branches from `git ls-remote origin` and PRs from `gh pr list` in the sandbox, the
  sandbox's own `git fetch`, `git worktree add --relative-paths`, the upstream by its own `git
  config`; offered by `sandboxWorktreesState` when `<repo>.worktrees` is on the workspace mount);
  a volume repo's file tiles are stat'ed and hashed in the sandbox every sweep
  (`sandboxFileOps`; a host-mode repo keeps the host's folder watch). Tests:
  `tests/web_sandbox_git_test.ts`. Still: two sandboxes from one home are two environments, but
  the project shows one repo list (the last read).

## Checklist

- [x] Prerequisites checked (devc-sbx-json-surface, devc-sbx-install, devc-web-hc in
      `archived/`); Environment interface re-checked against devc-web-hc (`HcPlace`)
- [x] `environment.ts`: `sandbox` kind, `ENVIRONMENT_KINDS` order, optional `envRepos()`
- [x] `projects.ts` / `projects_view.ts`: `"environment": "sandbox"`, sandbox homes in
      `effectiveEnvironment`
- [x] `containers.ts`: `DockerEvents` shared by both discoveries
- [x] `env_sbx.ts`: JSON parsing with the version rule, finding devc-sbx, `SandboxSource`,
      `SandboxEnvironment`, `sandboxPrBackend`, in-sandbox repo discovery and file list
- [x] `git_env.ts`: in-sandbox status, fetch, pull/reset, history, push
- [x] `granted_push.ts`: sandbox Push route and push
- [x] `host_starts.ts`: a start given as a command (`devc-sbx up`) in `devcd`
- [x] `hc_terminals.ts`: no machine management for sandboxes
- [x] `server.ts`: the third source and its wiring (repos, git, files, fetch/pull/reset, push,
      PR review, start/stop/down, `placeOf`)
- [x] Page: labels, env mark, tile message, orchestrator
- [x] Spec: `archived/devc-web.md`'s `containers` and `projects` rows
- [x] Tests: `tests/web_env_sbx_test.ts` (a fake `devc-sbx` script printing fixture JSON; the
      in-sandbox git scripts against real repos run locally), plus cases in
      `web_projects_test.ts`, `web_sidebar_test.ts`, `web_granted_push_test.ts`,
      `web_host_starts_test.ts`
- [x] Validation (below) passes, but for one pre-existing failure (below)
- [x] Host checks added to [devc-sbx-host-tests.md](../devc-sbx-host-tests.md)

## Touchpoints

- `devc/web/environment.ts` — `EnvironmentKind` gains `'sandbox'`; `ENVIRONMENT_KINDS` order
  (container, sandbox, host).
- New `devc/web/env_sbx.ts` — `SandboxSource` (`EnvironmentSource`) and `SandboxEnvironment`
  (`Environment`), `sandboxPrBackend`.
- `devc/web/containers.ts` — reuse `Discovery`'s ps/events pattern with the sandbox label (share
  it rather than copy it), `containerExecArgv`, `execFiles`.
- `devc/web/pr_host.ts` — the recipe runner and per-run policy, generalized so the sandbox
  backend runs the same code in the sandbox.
- `devc/web/granted_push.ts` — Push per kind (`HOST_PROJECT` message today; a sandbox kind runs
  `git push`).
- `devc/web/git_status.ts`, `git_changes.ts`, `git_history.ts`, `git_fetch.ts` — the in-env path
  for the sandbox kind.
- `devc/web/server.ts` — the third source; `projects_view.ts` — the kind on the wire and page.
- `devc/projects.ts` — `"environment": "sandbox"`.

## Concept boundaries

- **Sandbox** (devc-sbx, an environment of kind `sandbox`) vs. **container** (a devcontainer
  devc started, kind `container`). A sandbox is also a Docker container; code and messages say
  `sandbox` for the kind.
- `devc-sbx.home` / a sandbox **home** vs. devc web's **project** `localFolder`: for sandboxes
  they are the same path.
- The sandbox's **proxy** vs. **devc-bridge**: the sandbox kind never calls the bridge.

## Validation

`deno fmt --check` (repo root and `devc/`), `deno lint`, `deno task check`, `deno task test` in
`devc/`, with a fake `devc-sbx` (a script printing fixture JSON) for the source's tests; host
checks on the Mac: a host-mode and a volume-mode sandbox listed, started, terminals, files, git
status, PR review of a listed repo, a refused push, stopped
([devc-sbx-host-tests.md](../devc-sbx-host-tests.md)).

**Result (2026-12-11):** fmt clean; `deno task check` clean; `deno lint` adds nothing new (the
new files have only the repo-wide `jsr:` import findings every module has); `deno task test`:
1305 passed, 1 failed — `docker_exec_single_path_test.ts` flags
`devc-core/dist/container.d.ts`, a git-ignored build artifact in this checkout, not the change.
A smoke run of `devc web` against a stub `docker` and a fake `devc-sbx` showed the running and
stopped sandboxes as `sandbox` projects and the running one in `containers`.

## Outcome

devc web's third environment
kind, `sandbox`: devc-sbx sandboxes, found by `docker events` on `devc-sbx.role=sandbox` and
listed by `devc-sbx ls --json` (new `devc/web/env_sbx.ts`; the events loop is now
`containers.ts`'s shared `DockerEvents`), exec'd through `dockerExecArgv` over `devc-sbx
connection`, terminals on machine `devc-sbx-<name>` (which devc web never manages). A home is
the project; its repos are found and read in the sandbox in both modes (new
`devc/web/git_env.ts`: status, fetch, pull/reset, history, `git push`; a volume workspace gets
the synthetic folder `/.devc-sbx/<name>/workspace`), its files through `docker exec`, PR review
runs the `gh-pr-*` recipes in the sandbox (no devc web gate: the proxy decides), and Push is the sandbox's
own `git push` (the proxy decides). Start is `devc-sbx up --path HOME` in `devcd` (`__web-start
… -- <argv>`), stop `devc-sbx down NAME`. devc-sbx is `$DEVC_SBX`, else on `PATH`, else the
login shell's; none means no kind, silently. A commit's files and diffs, New / Delete worktree
(new `devc/web/git_worktree_env.ts`: fetch and `gh` in the sandbox) and volume file tiles
following changes (checked in the sandbox every sweep) were added the same day, and the
`githubRepos` PR gate removed. Host checks for the user are in
[devc-sbx-host-tests.md](../devc-sbx-host-tests.md).
