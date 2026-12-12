---
status: done
completed: 2026-12-10
---

# devc-sbx-install — devc-sbx as a compiled, released, installable binary

Today devc-sbx runs only from a checkout (`deno run … devc-sbx/cli/main.ts`, or the shell
function in `scripts/bash_aliases.sh`), and its proxy image `devc-sbx-proxy:dev` is built from
the checkout's `devc-sbx/proxy/`. After this plan:

- devc-sbx is a `deno compile` binary released with devc-tools for the four targets devc builds;
- its proxy is a **prebuilt image the release publishes**, which a compiled devc-sbx pulls;
- it is installed by **its own installer** (`install-devc-sbx.sh`, for people who use only
  devc-sbx) and by **devc-tools' installer** (`install.sh`), which installs it by default.

Design: [design/devc-web-sandboxes.md](../design/devc-web-sandboxes.md) (decision 1). **After
[shared-devcontainer-selfexec](shared-devcontainer-selfexec.md)** (done, 2026-12-10):
check that `grep -rn "\.\./devc/" devc-sbx/` finds nothing before starting; if it finds anything, stop.

**Status: done** (2026-12-10). D1 decided with the user; D2–D3 were defaults the user could
change before it was built; built as written.

## Decisions

- **D1. The proxy is a prebuilt image the release publishes** (decided with the user
  2026-12-10): `ghcr.io/devc-tools/devc-sbx-proxy:<version>`, for `linux/amd64` and
  `linux/arm64` (the proxy always runs in a Linux container, whatever the host). An image, not a
  bare binary: the proxy needs `git` and CA certificates beside it (`devc-sbx/proxy/Dockerfile`'s
  alpine stage). A compiled devc-sbx uses the image of its own version and pulls it when absent;
  it never builds the proxy. From a checkout nothing changes: `devc-sbx-proxy:dev`, built from
  source, rebuilt when its source hash label differs.
- **D2. One installer script, two entry points** (default). `install.sh` gains the tool `sbx`.
  The release also publishes `install-devc-sbx.sh`: `install.sh` stamped at release time so its
  default tool set is `sbx` alone. One source, one test harness.
- **D3. Versions in lockstep with the release tag** (default), like devc and devc-bridge:
  devc-sbx's `VERSION` joins the release workflow's version guard and is set to devc's current
  version (`devc/help.ts`) when this plan lands.

## Checklist

### devc-sbx

- [x] `devc-sbx/cli/version.ts` with `export const VERSION = '<devc's version>';` (exactly the
      line shape the release guard's `sed` reads); `commands.ts` imports it instead of declaring
      `VERSION` (keep re-exporting it if other modules import it from `commands.ts`)
- [x] Build info like devc's: `devc-sbx version` / `--version` print `devc-sbx <VERSION>`, plus
      the `git describe` build info on a local build (`version-info/`, as `devc/version_info.ts`
      and `devc/help.ts` do it)
- [x] `devc-sbx/cli/deno.json` tasks `build:info`, `build` (output `devc-sbx` in `devc-sbx/cli/`,
      `--include build_info.json`) and `build:release` (`--target $DEVC_TARGET`, output
      `../../dist/devc-sbx/devc-sbx`), with the `run` task's permissions; copy the shape of
      `devc/deno.json`'s three. New `devc-sbx/cli/.gitignore` with `/devc-sbx` and
      `/build_info.json`, like `devc/.gitignore`
- [x] `Deps` gains `standalone: boolean` (`Deno.build.standalone` in `defaultDeps()`; `false` in
      the tests' `fakeDeps`), so the image choice is testable
- [x] Proxy image choice (Contracts, "Proxy image"): `proxyImageRef(deps)` in
      `devc-sbx/cli/proxy_image.ts`; every use of `PROXY_IMAGE` in `commands.ts` (the chown run,
      `ca-cert`, the proxy container, `policy`'s `rules` runs) uses the resolved ref
- [x] `ensureProxyImage` (`commands.ts`) by origin: the local image as today; a released or
      overridden ref is pulled when `docker image inspect` does not find it (stderr:
      `Pulling the proxy image <ref>…`), never built
- [x] `Docker.pull(ref)` in `devc-sbx/cli/docker.ts`; a failed pull is a `SandboxError` naming
      the ref (exit 1)
- [x] A running sandbox whose proxy container runs another image than the resolved ref gets a
      `needs build:` item `proxy image` in `up` and `status` (after an upgrade, `build` moves it
      to the new proxy; until then the old proxy keeps running)
- [x] Tests (fake runner): ref choice for checkout / standalone / override; standalone pulls
      when missing and does not when present, never builds; checkout builds as today; pull
      failure message; the `proxy image` needs-build item
- [x] `devc-sbx/README.md`: an "Install" section first (the two one-liners, Contracts); running
      from a checkout moves under a "Developing" heading; `DEVC_SBX_PROXY_IMAGE` documented there

### Installer

- [x] `install.sh`: tool `sbx` (macOS and Linux) — `select_tools` accepts it and it is in both
      default sets; `main` stages and installs `devc-sbx-<version>-<target>.tar.gz` (binary
      `devc-sbx`) into `$INSTALL_DIR` through its own `stage` slot, like `devc`; the header
      comment's `DEVC_TOOLS` list includes it
- [x] A second stamp line inside the `devc:stamp` fence, `DEVC_DEFAULT_TOOLS=''` (empty: the
      per-OS default), read by `select_tools` when `DEVC_TOOLS` is unset; the release sets it to
      `sbx` for `install-devc-sbx.sh`
- [x] `tests/install_test.sh`: fixture assets for devc-sbx; cases: default install includes
      devc-sbx (Linux and macOS), `DEVC_TOOLS=sbx` installs only it, a copy with
      `DEVC_DEFAULT_TOOLS='sbx'` installs only it by default; the workflow cross-check at the end
      lists the four devc-sbx assets

### Release workflow (`.github/workflows/release.yml`)

- [x] `gate`: devc-sbx's `version.ts` in the version guard (four VERSIONs now); its checks:
      `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sbx/cli`
- [x] `build` matrix: every leg runs `deno task build:release` in `devc-sbx/cli` and packages
      `devc-sbx-$VERSION-$DEVC_TARGET.tar.gz` (holding `devc-sbx`) beside devc's; the two Linux
      legs run the built `devc-sbx --version`
- [x] `publish`: the expected asset list gains the four devc-sbx assets (and its error message's
      count); the install.sh stamp step also writes `dist/release/install-devc-sbx.sh` (both
      stamp lines set, `grep`-checked and `sh -n` checked like `install.sh`)
- [x] New job `sandbox-proxy-image` (Contracts, "Image publishing"), `needs: [gate,
      sandbox-proxy]`; `publish` needs it too
- [x] Update the `sandbox-proxy` job's comment ("the image is not published yet")
- [x] `bash tests/workflow_guards_test.sh` still passes; extend it if it asserts the job list

### Docs

- [x] Root `README.md` and `devc/README.md` where they list what the installer installs
- [x] `scripts/bash_aliases.sh` header comment: the installed binary is the normal way; the
      alias is for running from a checkout
- [x] `.plans/design/devc-sbx.md` "Later": the image publishing item is done by this plan
- [x] Host checks below added to `.plans/devc-sbx-host-tests.md`
- [x] Validation passes

## Existing touchpoints

- `devc-sbx/cli/main.ts` — dispatch (`FLAGS`), the `__devcontainer` self-exec child, `version`.
- `devc-sbx/cli/commands.ts` — `VERSION` (near the top, after the imports); `Deps`;
  `defaultDeps()` (`proxySource` from `import.meta.url`, `self` from
  `Deno.execPath()`/`Deno.mainModule`, already right for a compiled binary);
  `ensureProxyImage(deps, docker)` (near the end of the file); the `PROXY_IMAGE` uses in `up`
  and `policy`.
- `devc-sbx/cli/resources.ts` — `PROXY_IMAGE = 'devc-sbx-proxy:dev'`.
- `devc-sbx/cli/proxy_image.ts` — `LABEL_SOURCE`, `schemaPathFor`, `proxySourceHash`.
- `devc-sbx/cli/docker.ts` — `Docker` (`imageExists`, `imageLabel`, `build`, `inspect`, …; no
  `pull` yet).
- `devc-sbx/cli/config_diff.ts` — the `needs build:` items `up` and `status` share.
- `devc-sbx/cli/tests/helpers.ts` — `fakeDeps`.
- `devc/deno.json`, `devc/version_info.ts`, `devc/help.ts`, `version-info/` — the build-info
  pattern.
- `install.sh` — `select_tools`, `want`, `stage`, `install_binary`, `check_prereqs` (docker),
  `main`, the `devc:stamp` fence (`DEVC_RELEASE_VERSION`). `tests/install_test.sh` — fixtures
  (`make_release`), `run_install` cases, the workflow asset cross-check at the end.
- `.github/workflows/release.yml` — jobs `gate` (version guard, checks), `sandbox-proxy` (Go
  checks), `build` (per-target matrix on `ubuntu-latest` / `ubuntu-24.04-arm`, packaging),
  `publish` (asset list, checksums, install.sh stamp, dry-run artifact vs. `gh release create`),
  `cleanup`.

## Contracts

### Proxy image

`proxyImageRef(deps)` returns, in order:

1. `deps.env('DEVC_SBX_PROXY_IMAGE')` when set and non-empty — any image ref, used as is and
   pulled when missing (to test a locally compiled build before a release exists);
2. `ghcr.io/devc-tools/devc-sbx-proxy:<VERSION>` when `deps.standalone` (no leading `v`);
3. `PROXY_IMAGE` (`devc-sbx-proxy:dev`) otherwise — the checkout's local build, as today.

Only case 3 is ever built, and only case 3 uses the `devc-sbx.source` label.

### Image publishing (job `sandbox-proxy-image`)

- Builds `devc-sbx/proxy/` with `--build-arg VERSION=$VERSION` natively per platform:
  `linux/amd64` on `ubuntu-latest`, `linux/arm64` on `ubuntu-24.04-arm` (the runners `build`
  already uses; no QEMU). Then one multi-arch tag from the two with
  `docker buildx imagetools create`.
- Tag `ghcr.io/devc-tools/devc-sbx-proxy:$VERSION`; OCI labels
  `org.opencontainers.image.source` (this repo) and `org.opencontainers.image.version`.
- Pushes **only** under the condition of the `Publish release` step: a `refs/tags/v*` ref and
  not `inputs.dry_run`. A dry run builds both platforms and pushes nothing.
- Uses the `docker` CLI already on the runners and `docker login ghcr.io` with `GITHUB_TOKEN`,
  not third-party actions (the file prefers CLIs over actions in the publishing path; any action
  it does use is pinned by SHA, as the others are). Job-level
  `permissions: { contents: read, packages: write }`.
- Prerelease tags (`v0.14.0-rc.1`) publish `…:0.14.0-rc.1`; no `latest` tag.

### Release assets

Added: `devc-sbx-<version>-<target>.tar.gz` for `x86_64-unknown-linux-gnu`,
`aarch64-unknown-linux-gnu`, `x86_64-apple-darwin`, `aarch64-apple-darwin`; and
`install-devc-sbx.sh`.

### Installer

- `DEVC_TOOLS` accepts `sbx`. Defaults: `devc sbx bridge client` (macOS), `devc sbx client`
  (Linux). `install-devc-sbx.sh`: `sbx`.
- README one-liners:
  `curl -fsSL https://github.com/devc-tools/devc-tools/releases/latest/download/install-devc-sbx.sh | sh`
  and devc-tools' existing `install.sh` line.

### Version

`devc-sbx --version` and `devc-sbx version`: `devc-sbx <VERSION>`, plus build info on a local
build; exit 0.

## Concept boundaries

- **Released proxy image** (`ghcr.io/devc-tools/devc-sbx-proxy:<version>`, pulled, never built)
  vs. **local proxy image** (`devc-sbx-proxy:dev`, built from a checkout, its `devc-sbx.source`
  label deciding rebuilds). A compiled devc-sbx never builds; a checkout never pulls unless
  `DEVC_SBX_PROXY_IMAGE` is set.
- `install-devc-sbx.sh` is `install.sh` stamped, not a second script to maintain.
- devc-sbx's own version vs. the proxy's (`devc-sbx-proxy version`, from its build arg): equal
  for a release.

## Validation

In this devcontainer (no Docker: image pulls are covered by the fake-runner tests):

- `devc-sbx/cli/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`;
  `deno task build`, then `./devc-sbx --version` and `./devc-sbx __devcontainer --version`
  (prints `0.88.0`: the embedded devcontainer CLI). Remove the binary afterwards.
- `bash tests/install_test.sh install.sh` → `ALL PASS`.
- `bash tests/workflow_guards_test.sh` passes.
- `actionlint .github/workflows/release.yml` if `actionlint` is available; otherwise say in the
  plan's notes that it was not run.
- `devc/`: `deno task check`.

## Notes (implementation, 2026-12-10)

- Validation run in the devcontainer: `devc-sbx/cli` `deno fmt --check`, `deno lint`,
  `deno task check`, `deno task test` (277 passed, 5 ignored); `deno task build`, then
  `./devc-sbx --version` (`devc-sbx 0.13.0+297.gabc9c0c.dirty (local build)`) and
  `./devc-sbx __devcontainer --version` (`0.88.0`); `deno task build:release` for
  `x86_64-unknown-linux-gnu` printed exactly `devc-sbx 0.13.0` (binaries removed afterwards);
  `bash tests/install_test.sh install.sh` ALL PASS; `bash tests/workflow_guards_test.sh` ALL
  PASS; `devc/` `deno task check` passes. `actionlint` is not installed here and was **not
  run**; instead the workflow was parsed as YAML, every `run:` block passed `bash -n`, and the
  version guard, `Collect + checksums` and `Stamp install.sh` steps were run locally against
  fixtures.
- Image publishing is two jobs, not one: `sandbox-proxy-image` (a matrix leg per platform on
  `ubuntu-24.04` / `ubuntu-24.04-arm`, the runners `build` actually uses, builds, smoke-tests
  `devc-sbx-proxy version` and the architecture, and pushes `:<v>-amd64` / `:<v>-arm64`), then
  `sandbox-proxy-image-tag` (`docker buildx imagetools create` of `:<v>` from the two). A
  matrix job cannot run a step after both legs, and `imagetools create` needs its inputs in the
  registry, so the per-platform tags stay published beside `:<v>`. `publish` needs both.
  Every login/push/imagetools step is gated like `Publish release`;
  `tests/workflow_guards_test.sh` checks the four by name and counts registry writes in
  `release.yml` so a fifth cannot be added unguarded.
- The `needs build:` item reads `proxy image is <ref>; the sandbox's proxy runs <ref>`, from the
  proxy container's `.Config.Image` (unknown or equal: no item). A checkout always resolves to
  `devc-sbx-proxy:dev`, so a source rebuild never produces it (as before).
- Beyond the checklist, for D3's lockstep to survive the next release: `scripts/bump-version.sh`
  and `scripts/preflight-core-publish.sh` handle the fourth VERSION (`devc-sbx/cli/version.ts`),
  and `docs/maintainers/releasing.md` says four binaries, twelve archives, `install-devc-sbx.sh`
  and the proxy image (make the package public once). The bump script was run on a scratch copy
  (0.13.0 → 0.14.0 moved all four consts).
- `docs/install.md` also lists devc-sbx and `install-devc-sbx.sh`. The from-source shell
  function is `sbx2` (scripts/bash_aliases.sh); its header and devc-sbx/README.md said
  `devc-sbx2`, now corrected.

## Host checks (add to `.plans/devc-sbx-host-tests.md`)

- [~] Release dry run (`workflow_dispatch`, `dry_run`): the `release-<tag>` artifact holds the
  four devc-sbx assets and `install-devc-sbx.sh`; `sandbox-proxy-image` built both platforms
  and pushed nothing
- [~] After the first real release: make the `devc-sbx-proxy` package public on ghcr.io (the
  first push creates it private); `docker pull ghcr.io/devc-tools/devc-sbx-proxy:<v>` works
  logged out, on the Mac (arm64) and on an amd64 host
- [~] On the Mac: `install-devc-sbx.sh` installs only `devc-sbx`; in a home, `devc-sbx up` pulls
  the image and starts the sandbox; `devc-sbx policy` works
- [~] Before a release exists: a locally built binary with
  `DEVC_SBX_PROXY_IMAGE=devc-sbx-proxy:dev` (built once from the checkout) starts a sandbox

## Outcome

devc-sbx as a `deno compile`
binary released with devc-tools for the four targets (VERSION in lockstep, `--version` with
build info); `install.sh` installs it by default (`sbx`) and the release publishes
`install-devc-sbx.sh` (the same script stamped `DEVC_DEFAULT_TOOLS='sbx'`). The release
builds and pushes `ghcr.io/devc-tools/devc-sbx-proxy:<version>` (amd64 and arm64, jobs
`sandbox-proxy-image` and `sandbox-proxy-image-tag`), which a compiled devc-sbx pulls and
never builds (`DEVC_SBX_PROXY_IMAGE` overrides); a running proxy on another image is a
`needs build:` item. Release-side checks in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md).
