# devc-sbx-install — devc-sbx as a compiled, released, installable binary

Today devc-sbx runs only from a checkout (`deno run … devc-sbx/cli/main.ts`, or the shell
function in `scripts/bash_aliases.sh`), and its proxy image is built from the checkout's
`devc-sbx/proxy/`. After this plan devc-sbx is a `deno compile` binary released with devc-tools,
installed by **its own installer** (for people who use only devc-sbx) and by **devc-tools'
installer** (`install.sh`), which installs it by default because devc web's sandbox support uses
it ([devc-web-sandboxes](devc-web-sandboxes.md)).

Design: [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md) (decision 1). After
[shared-devcontainer-selfexec](shared-devcontainer-selfexec.md) (the compiled binary embeds the
devcontainer CLI through that module).

**Status: ready** (2026-12-10), with the defaults D1–D3; the user may change them before it is
built.

## Decisions (defaults, 2026-12-10)

- **D1. The proxy image is built locally from source embedded in the binary**, as from a
  checkout today: `deno compile --include` carries `devc-sbx/proxy/` and `devc-sbx/schema/`; a
  compiled devc-sbx copies them to `~/.cache/devc-sbx/proxy-src/<source hash>/` and builds there
  (Docker's Go build stage, so the host needs no Go). No registry, nothing published. Publishing
  `ghcr.io/devc-tools/devc-sbx-proxy` stays a later option (design doc § Later).
- **D2. One installer script, two entry points.** `install.sh` gains the tool `sbx`. The release
  also publishes `install-devc-sbx.sh`: the same script, stamped at release time so its default
  tool set is `sbx` alone and its messages name devc-sbx. One source, one test harness.
  Every installer that installs `devc` installs `devc-sbx` too by default (devc-tools'
  `install.sh`); `DEVC_TOOLS` can still leave it out.
- **D3. Versions move in lockstep with the release tag**, like devc and devc-bridge: devc-sbx's
  `VERSION` (`devc-sbx/cli/commands.ts`) joins the release workflow's version guard and is set
  to the current devc version when this plan lands. The proxy image's `VERSION` build arg is
  the same version.

## Checklist

- [ ] `devc-sbx/cli/deno.json`: `build` (local, with build info like devc's) and
      `build:release` (`--target $DEVC_TARGET`, output `../../dist/devc-sbx/devc-sbx`) tasks;
      permissions as `run`; `--include ../proxy --include ../schema` (and `build_info.json` for
      the local build)
- [ ] `VERSION` moved to `devc-sbx/cli/version.ts` (`export const VERSION = '…';`, the shape
      the guard greps), set to devc's version; `devc-sbx version` and `--version` print it, with
      build info when present (`version-info/` as devc does)
- [ ] Proxy source in a compiled binary (D1): when `Deno.build.standalone`, `proxySource` is the
      extracted copy under `~/.cache/devc-sbx/proxy-src/<hash>/` (written once per hash, then
      reused; a partial copy is never used); from a checkout, unchanged. The image's `VERSION`
      build arg is devc-sbx's version
- [ ] `.github/workflows/release.yml`: check and test devc-sbx (`deno task check`,
      `deno task test` in `devc-sbx/cli`; `go vet`, `go test ./...` in `devc-sbx/proxy`); its
      VERSION in the guard; build it for every target; asset
      `devc-sbx-$VERSION-$DEVC_TARGET.tar.gz`; `install-devc-sbx.sh` stamped and uploaded beside
      `install.sh`; a Linux leg runs the built binary's `version`
- [ ] `install.sh`: tool `sbx` (macOS and Linux), in the default set on both; installs
      `devc-sbx` into `DEVC_INSTALL_DIR`; the stamping that makes `install-devc-sbx.sh` (D2);
      `tests/install_test.sh` covers both entry points and `DEVC_TOOLS=sbx`
- [ ] `devc-sbx/README.md`: install section (standalone one-liner; included in devc-tools'
      installer); running from a checkout moves under "Developing"
- [ ] Root `README.md` and `devc/README.md`: devc-sbx in the list of what the installer installs
- [ ] `scripts/bash_aliases.sh`: unchanged behavior; its comment says the installed binary is
      the normal way
- [ ] Validation passes

## Existing touchpoints

- `devc-sbx/cli/main.ts` — dispatch, including the `__devcontainer` self-exec child; `version`.
- `devc-sbx/cli/commands.ts` — `VERSION`; `defaultDeps()` (`proxySource` from `import.meta.url`,
  `self` from `Deno.execPath()`/`Deno.mainModule`, already right for a compiled binary).
- `devc-sbx/cli/proxy_image.ts` — the image's source hash over `proxy/` and the schema; the
  build. The hash is computed the same way over the extracted copy.
- `devc/deno.json` — `build`, `build:release`, `build:info`: the pattern to copy.
- `version-info/` — build info stamping.
- `install.sh`, `tests/install_test.sh` — tool selection (`select_tools`), per-tool install
  slots, release identity stamping.
- `.github/workflows/release.yml` — version guard, check/test jobs, the per-target build matrix,
  asset packaging, release upload.

## Contracts

- Release assets added: `devc-sbx-<version>-<target>.tar.gz` (holding `devc-sbx`) for the four
  targets devc builds; `install-devc-sbx.sh`.
- `install.sh`: `DEVC_TOOLS` accepts `sbx`; default tools become `devc sbx bridge client`
  (macOS) and `devc sbx client` (Linux). `install-devc-sbx.sh`'s default is `sbx`.
- `devc-sbx --version` / `devc-sbx version`: `devc-sbx <version>` (plus build info on a local
  build), exit 0.
- Extracted proxy source: `~/.cache/devc-sbx/proxy-src/<hash>/proxy/…` and
  `…/<hash>/schema/policy.schema.json`, mirroring the checkout's layout so
  `schemaPathFor` keeps working.

## Concept boundaries

- `install-devc-sbx.sh` is not a second installer to maintain: it is `install.sh`, stamped.
- devc-sbx's **version** (the release) vs. the proxy image's **source hash** label
  (`devc-sbx.source`, which decides rebuilds): both stay.
- `~/.cache/devc-sbx/proxy-src/` is not sandbox state (`~/.cache/devc-sbx/<name>/`); sandbox
  names cannot be `proxy-src` (check `names.ts`'s rules; refuse the name if they allow it).

## Validation

- In `devc-sbx/cli/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`,
  `deno task build`, then `./devc-sbx --version` and `./devc-sbx __devcontainer --version`
  (embedded CLI, `0.88.0`). Remove the built binary if untracked.
- `bash tests/install_test.sh install.sh` passes, including the new cases.
- `actionlint` on `release.yml` if available; otherwise a careful read and a
  `workflow_dispatch` dry run noted as a host check.

## Host checks (add to `.plans/devc-sbx-host-tests.md`)

- [ ] Release dry run (`workflow_dispatch`, `dry_run`): devc-sbx assets for all four targets and
      `install-devc-sbx.sh` among the artifacts
- [ ] On the Mac, `install-devc-sbx.sh` from the dry run's artifacts (`DEVC_RELEASE_BASE`): only
      `devc-sbx` installed; `devc-sbx up` in a home builds the proxy image from the extracted
      source and starts the sandbox
