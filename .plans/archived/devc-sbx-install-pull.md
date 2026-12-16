---
status: done
completed: 2026-12-16
---

# devc-sbx-install-pull — `install.sh` pulls the proxy image while installing, through a new `devc-sbx pull`

Upgrading is running `install.sh` again (there is no `devc-sbx update`). The new proxy image is
pulled only by the next `up`, so the wait lands when you want to start working. This plan moves
it to install time: the installer asks the new devc-sbx to fetch its own image.

## Decided with the user (2026-12-16)

1. **The binary pulls, not the script.** `devc-sbx pull` knows its image ref and already has
   the pull and build logic. `install.sh` stays free of image refs, so changes to how the ref is
   chosen ([devc-sbx-proxy-image-by-source](devc-sbx-proxy-image-by-source.md)) never touch
   the script.
2. **Never fatal.** Docker missing or not running, an older binary without `pull`, or a failed
   pull each leave the install successful. The next `up` pulls as it does today.
3. **Skippable** with `DEVC_NO_PULL=1`.

## Contracts

### `devc-sbx pull`

- **Usage:** `devc-sbx pull`, no arguments or flags besides `--help`. Help text:
  `Usage: devc-sbx pull` then a blank line then
  `Gets the proxy image this devc-sbx uses, so the next "devc-sbx up" need not: pulls the released image when it is missing (from a checkout, builds the local one when its source changed). The installer runs it.`
  (wrapped as the other help texts are). It is listed in `USAGE` after `connection`, before
  `version`, as `pull                                get the proxy image this devc-sbx uses`
  (aligned with the others).
- **Behavior:** `Docker.assertRunning()` (exit 3 with its messages when Docker is missing or
  not running), then the same `ensureProxyImage` `up` uses. Its existing stderr lines
  (`Pulling the proxy image <ref>…`, `Building the proxy image…`) stay.
- **Output:** one stdout line, `proxy image: <ref> (<state>)`, where state is `already here`,
  `pulled` or `built`. `ensureProxyImage` reports which happened (its return value grows to
  say so; `up` ignores it).
- **Exit codes:** 0 on success; 3 for Docker missing or not running; 1 when the pull or build
  fails, with the existing message naming the ref.
- No sandbox, config or credential is read.

### `install.sh`

After the "installed" summary and before `check_path`, when `sbx` was installed:

1. If `DEVC_NO_PULL` is `1`, skip, silently.
2. If `docker` is not on `PATH`, skip, silently (`check_prereqs` already warns).
3. If `docker version --format '{{.Server.Version}}' >/dev/null 2>&1` fails, print
   `devc-tools: Docker is not running; the first devc-sbx up downloads the proxy image` and
   skip.
4. If `"$INSTALL_DIR/devc-sbx" pull --help >/dev/null 2>&1` fails (a release from before this
   plan, via `DEVC_VERSION`), skip, silently.
5. Print `devc-tools: getting the devc-sbx proxy image…` and run
   `"$INSTALL_DIR/devc-sbx" pull`, its output shown as is. On a non-zero exit print
   `devc-tools: could not get the proxy image; the next devc-sbx up tries again` (to stderr,
   via `warn`). The install still exits 0.

`install-devc-sbx.sh` is the same script and needs no change of its own.

### Docs

- `docs/install.md`: `DEVC_NO_PULL` in the options table: default unset, "`1`: do not
  download devc-sbx's proxy image while installing".
- `devc-sbx/README.md` "Install": the installer downloads the proxy image when Docker is
  running. `pull` in "Commands".
- `.plans/design/devc-sbx-cli-surface.md`: a `## pull` section before `## version`, showing
  the three states and the Docker-not-running refusal; `pull` in its `## Help` listing.

## Checklist

- [x] `pull` in `main.ts` (`USAGE`, `USAGE_LINE`, `COMMAND_HELP`, the dispatch) and its
      function in `commands.ts`
- [x] `ensureProxyImage` reports `already here`, `pulled` or `built`
- [x] `install.sh`: the step above
- [x] Docs (above)
- [x] Host checks added to `.plans/devc-sbx-host-tests.md`
- [x] Tests (below)

## Validation

- [x] From `devc-sbx/cli`: `deno task check`, `deno lint` and `deno task test` pass
- [x] `pull` tests (fake runner): the image present → `proxy image: <ref> (already here)`, no
      `docker pull`; missing (compiled) → one `docker pull <ref>` and `(pulled)`; the local
      image with a changed source → a build and `(built)`; Docker not running → exit 3 with
      the message; a failing pull → exit 1 naming the ref
- [x] `main_test.ts`: `pull --help` prints the help text; `USAGE` lists `pull`
- [x] `bash tests/install_test.sh install.sh` (repo root) passes, with new cases. The fake
      `devc-sbx` answers `pull --help` with exit 0 and records `pull` calls in a file in the
      test's HOME. A stub `docker` on `PATH` shadows the real one (CI runners have Docker), its
      `version` exit chosen per case:
  - Docker up: `pull` called once, the "getting" line printed, exit 0
  - `DEVC_NO_PULL=1`: not called, nothing printed about it
  - Docker not running: not called, the "not running" line, exit 0
  - `pull` exits 1: the warning on stderr, exit 0
  - A fake `devc-sbx` whose `pull --help` exits 2: not called, nothing printed
  - `DEVC_TOOLS=devc`: not called
- [x] `sh -n install.sh` and `shellcheck install.sh` (if the repo runs it) pass
- [x] `deno fmt --check` on touched files; `deno task plans check` (repo root) passes
- [~] Host check (deferrable): on the Mac with Docker running, the release's `install.sh`
  prints the "getting" line and `proxy image: … (pulled)`; running it again prints
  `(already here)`; the next `up` prints no `Pulling the proxy image` line

## Relevant Files

- `devc-sbx/cli/main.ts`
- `devc-sbx/cli/commands.ts` — `pull`, `ensureProxyImage`
- `devc-sbx/cli/tests/commands_test.ts`, `devc-sbx/cli/tests/main_test.ts`
- `install.sh`
- `tests/install_test.sh`
- `docs/install.md`
- `devc-sbx/README.md`
- `.plans/design/devc-sbx-cli-surface.md`
- `.plans/devc-sbx-host-tests.md`

## Outcome

Built as specified. `devc-sbx pull` asserts Docker is running (exit 3 otherwise), runs the same
`ensureProxyImage` as `up`, which now returns the ref with `already here`, `pulled` or `built`,
and prints `proxy image: <ref> (<state>)`; it reads no sandbox, config or credential. `install.sh`
gained `pull_proxy_image`, run after the "installed" summary when `sbx` was installed, with the
skips in the order specified (`DEVC_NO_PULL=1`, no `docker`, Docker not running, a devc-sbx
without `pull`); a failed pull only warns. `tests/install_test.sh` now shadows `docker` with a
stub in every case (default: running) and its fake `devc-sbx` answers `pull`/`pull --help`; case
14 covers the six scenarios. Verified here: the devc-sbx unit tests, `tests/install_test.sh`,
`sh -n install.sh`. `shellcheck` is not installed here and no workflow runs it, so it was not run.
Not run: the host check (listed in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md)).
