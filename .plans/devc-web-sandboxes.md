# devc-web-sandboxes — devc-sbx sandboxes as a devc web environment kind

devc web gains a third environment kind, `sandbox`, beside `container` and `host`: devc-sbx
sandboxes listed, started and stopped from the page, their terminals, files, language servers,
git status, PR review and Push working like a devc container's — with GitHub reached only through
the sandbox's proxy. devc web uses devc-sbx as a program; when devc-sbx cannot be found there is
no sandbox kind and nothing else changes.

Design: [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md) (decisions 1, 2, 7, 8).

**Status: not ready** — after [devc-sbx-json-surface](devc-sbx-json-surface.md) (the JSON it
reads) and [devc-web-hc](devc-web-hc.md) (terminals through herdr-core; the sandbox's machine is
`devc-sbx-<name>`, which devc-sbx already adds). The contracts below are settled; the terminal
side waits for devc-web-hc. Re-check the Environment interface against devc-web-hc's result
before building.

## Decided (2026-12-10)

1. **devc-sbx as a program.** devc web runs `devc-sbx ls --json`, `devc-sbx connection --name N`,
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
   `pin(root)` offers a repo when its GitHub remote is in `connection`'s `githubRepos`; grants are
   every PR capability — the proxy's `allow` groups decide what GitHub actually accepts, and a
   refusal comes back as the recipe's error.
8. **Push:** `git push` of the pinned branch in the sandbox; the proxy's push, tag and workflow
   rules decide. No devc web gate.
9. **Start / stop:** `up` and `build` run in the `devcd` host terminal like container starts
   (`host_starts.ts`, or its devc-web-hc successor), so a start outlives a devc web restart.
   `caps`: `stop: true` (`devc-sbx down`), `down: false` (`devc-sbx rm` asks and lists unpushed
   work; it stays in the terminal), `containerPaths: true`.
10. **Finding devc-sbx:** `$DEVC_SBX` if set (an argv prefix, e.g.
    `deno run -A /path/devc-sbx/cli/main.ts`), else `devc-sbx` on `PATH`. (Today devc-sbx is a
    shell function from `scripts/bash_aliases.sh`, which devc web cannot see; the user sets
    `DEVC_SBX` or installs a compiled `devc-sbx` — see open question 1.)

## Open questions

1. A compiled `devc-sbx` binary and `install.sh` installing it next to `devc`, so no `DEVC_SBX`
   is needed — in this plan or its own.
2. Starting a sandbox that has no record yet (a home made by `init` but never `up`): offered from
   the page (needs a list of homes devc web can see), or only after a first `devc-sbx up`.
3. `show` and `task-add` from sandboxes wait for [devc-web-outbox](devc-web-outbox.md).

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

To be completed with devc-web-hc. At least: `deno fmt --check`, `deno lint`, `deno task check`,
`deno task test` in `devc/`, with a fake `devc-sbx` (a script printing fixture JSON) for the
source's tests; host checks on the Mac: a host-mode and a volume-mode sandbox listed, started,
terminals, files, git status, PR review of a listed repo, a refused push, stopped.
