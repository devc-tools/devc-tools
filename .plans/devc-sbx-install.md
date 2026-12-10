# devc-sbx-install — devc-sbx as a compiled, released, installable binary

Today devc-sbx runs only from a checkout (`deno run … devc-sbx/cli/main.ts`, or the shell
function in `scripts/bash_aliases.sh`), and its proxy image is built from the checkout's
`devc-sbx/proxy/`. After this plan devc-sbx is a `deno compile` binary released with devc-tools,
its proxy a prebuilt image the release publishes,
installed by **its own installer** (for people who use only devc-sbx) and by **devc-tools'
installer** (`install.sh`), which installs it by default because devc web's sandbox support uses
it ([devc-web-sandboxes](devc-web-sandboxes.md)).

Design: [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md) (decision 1). After
[shared-devcontainer-selfexec](shared-devcontainer-selfexec.md) (the compiled binary embeds the
devcontainer CLI through that module).

**Status: ready** (2026-12-10), D1 decided; defaults D2–D3, which the user may change before it is
built.

## Decisions (defaults, 2026-12-10)

- **D1. The proxy is a prebuilt image the release publishes** (decided with the user
  2026-12-10): `ghcr.io/devc-tools/devc-sbx-proxy:<version>`, multi-arch (`linux/amd64`,
  `linux/arm64`; the proxy always runs in a Linux container, whatever the host). It is an image,
  not a bare binary, because the proxy needs `git` and CA certificates beside it (the
  Dockerfile's alpine stage). A compiled devc-sbx uses the image of its own version, pulling it
  when absent; it never builds the proxy. From a checkout, devc-sbx builds `devc-sbx-proxy:dev`
  from source as today (the source-hash label and rebuild stay, for development only).
- **D2. One installer script, two entry points.** `install.sh` gains the tool `sbx`. The release
  also publishes `install-devc-sbx.sh`: the same script, stamped at release time so its default
  tool set is `sbx` alone and its messages name devc-sbx. One source, one test harness.
  Every installer that installs `devc` installs `devc-sbx` too by default (devc-tools'
  `install.sh`); `DEVC_TOOLS` can still leave it out.
- **D3. Versions move in lockstep with the release tag**, like devc and devc-bridge: devc-sbx's
  `VERSION` (`devc-sbx/cli/commands.ts`) joins the release workflow's version guard and is set
  to the current devc version when this plan lands. The proxy image is tagged with the same
  version and built with it as its `VERSION` build arg, so a devc-sbx and its proxy always agree
  on the policy schema.

## Checklist

- [ ] `devc-sbx/cli/deno.json`: `build` (local, with build info like devc's) and
      `build:release` (`--target $DEVC_TARGET`, output `../../dist/devc-sbx/devc-sbx`) tasks;
      permissions as `run`; `--include build_info.json` for the local build (no proxy source)
- [ ] `VERSION` moved to `devc-sbx/cli/version.ts` (`export const VERSION = '…';`, the shape
      the guard greps), set to devc's version; `devc-sbx version` and `--version` print it, with
      build info when present (`version-info/` as devc does)
- [ ] Proxy image by origin (D1): a compiled devc-sbx (`Deno.build.standalone`) uses
      `ghcr.io/devc-tools/devc-sbx-proxy:<VERSION>`, `docker pull`ing it when not present (pull
      progress on stderr; a failed pull is exit 1 naming the image); from a checkout, the local
      build as today. `up`, `build`, `status` and `policy` (which runs `devc-sbx-proxy rules`)
      all use the chosen image. The "needs build" rule for a proxy whose source changed applies
      only to the local build; for the released image, a different version is the change
- [ ] Release: build and push the proxy image (`docker buildx`, both platforms, `VERSION`
      build arg) in `release.yml`'s publish job, only on a real release (a dry run builds it
      without pushing); OCI labels for source and version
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
- `devc-sbx/cli/proxy_image.ts` — the local image (`devc-sbx-proxy:dev`), its source hash label
  over `proxy/` and the schema, the build. Gains the released image's name and the choice
  between the two.
- `devc-sbx/proxy/Dockerfile` — the image; unchanged.
- `.github/workflows/publish-feature.yml` — already publishes to `ghcr.io/devc-tools/…`
  (Features): the registry login pattern to follow.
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
- Proxy image: `ghcr.io/devc-tools/devc-sbx-proxy:<version>` (no `v`), platforms
  `linux/amd64` and `linux/arm64`, public. A compiled devc-sbx of version `X` uses exactly
  `…:X`.

## Concept boundaries

- `install-devc-sbx.sh` is not a second installer to maintain: it is `install.sh`, stamped.
- The **released proxy image** (`ghcr.io/…:<version>`, pulled) vs. the **local proxy image**
  (`devc-sbx-proxy:dev`, built from a checkout, its `devc-sbx.source` hash label deciding
  rebuilds). A compiled devc-sbx never touches the local one.

## Validation

- In `devc-sbx/cli/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`,
  `deno task build`, then `./devc-sbx --version` and `./devc-sbx __devcontainer --version`
  (embedded CLI, `0.88.0`). Remove the built binary if untracked.
- `bash tests/install_test.sh install.sh` passes, including the new cases.
- `actionlint` on `release.yml` if available; otherwise a careful read and a
  `workflow_dispatch` dry run noted as a host check.

## Host checks (add to `.plans/devc-sbx-host-tests.md`)

- [ ] Release dry run (`workflow_dispatch`, `dry_run`): devc-sbx assets for all four targets and
      `install-devc-sbx.sh` among the artifacts; the proxy image built for both platforms
- [ ] After the first real release: the `devc-sbx-proxy` package on ghcr.io is public
      (`docker pull` works logged out)
- [ ] On the Mac, `install-devc-sbx.sh` from the dry run's artifacts (`DEVC_RELEASE_BASE`): only
      `devc-sbx` installed; `devc-sbx up` in a home pulls the proxy image and starts the
      sandbox (after a real release; before one, the pull fails with the image's name)
