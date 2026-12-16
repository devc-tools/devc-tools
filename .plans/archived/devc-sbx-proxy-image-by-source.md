---
status: done
completed: 2026-12-16
---

# devc-sbx-proxy-image-by-source — the released proxy image is tagged by its source, so a release that leaves the proxy alone pulls nothing

Today a compiled devc-sbx uses `ghcr.io/devc-tools/devc-sbx-proxy:<its version>`, and every
release pushes a new image under that tag even when `devc-sbx/proxy/` did not change. After an
upgrade, every running sandbox lists its proxy under `needs build:`, and the next start pulls
the new image. That image's `apk add` layer is rebuilt without cache in CI, so it is a new
download too.

## Decided with the user (2026-12-16)

1. **Images are tagged by the proxy's source hash**, not by the devc-sbx version. A release
   whose proxy source is unchanged pushes nothing and adds no package version.
2. **No `:<version>` tag for new releases.** Old binaries keep working: their own
   `:<version>` images stay. Nothing is ever deleted (no pruning, in this plan or later).
3. **A running proxy is current when its image's source label matches**, whatever ref it was
   started from, so moving from `:<version>` refs to `:src-…` refs flags each sandbox once at
   most (images released before this plan carry no label).
4. **Layer reuse when the proxy does change:** base images pinned by digest and BuildKit inline
   cache from the previous build of the same architecture, so a code change downloads the binary
   layer and not the `apk` layer.

## Contracts

### The source hash and the tag

- The hash is `proxySourceHash` (`devc-sbx/cli/proxy_image.ts`) of `devc-sbx/proxy/`,
  unchanged: 64 lower-case hex. It already covers `proxy/Dockerfile`, so changing a pinned
  base digest changes the hash.
- The tag is `src-` followed by the hash's first 16 hex characters, e.g.
  `ghcr.io/devc-tools/devc-sbx-proxy:src-3f2a9c01d4e5b6a7`.
- A new script, `devc-sbx/cli/write_proxy_source.ts [OUT]`, computes the hash of
  `../proxy` relative to the script (`new URL('../proxy', import.meta.url)`), prints the full
  hash and a newline on stdout, and, given `OUT`, writes `{"hash":"<64 hex>"}\n` there.
  Permissions: `--allow-read`, plus `--allow-write=<OUT>` when `OUT` is given.

### The binary

- `build:release` (and `build`) in `devc-sbx/cli/deno.json` first run
  `deno run --allow-read --allow-write=proxy_source.json write_proxy_source.ts proxy_source.json`,
  then compile with `--include proxy_source.json` (beside `build_info.json` for `build`).
  `proxy_source.json` is gitignored like `build_info.json`.
- At startup the binary reads `new URL('./proxy_source.json', import.meta.url)`. Missing or
  unreadable: null (a from-source run, or a binary built without it). This is a new `Deps`
  field (for example `releasedProxyHash: string | null`), filled in `defaultDeps()` and set by
  tests.
- `proxyImageRef`: `DEVC_SBX_PROXY_IMAGE` when set and non-empty (unchanged); else, for a
  compiled devc-sbx, `ghcr.io/devc-tools/devc-sbx-proxy:src-<16 hex>` when the hash is known
  and `…:<VERSION>` when it is not (a binary built before this plan's tasks ran); else
  `devc-sbx-proxy:dev` (unchanged).

### Whether a running proxy is current (`needs build:`)

`proxyImageItem` (`commands.ts`) decides by source when it can:

- **The wanted hash:** the embedded hash for a compiled devc-sbx using the released image;
  `proxySourceHash(deps.proxySource)` for the checkout's local image (when the source is
  there); none when `DEVC_SBX_PROXY_IMAGE` is set.
- **The running hash:** the proxy container's `devc-sbx.source` label (`LABEL_SOURCE`).
  Container labels include the image's labels, so `docker.containerLabel(id, LABEL_SOURCE)`
  reads it; `''` means the image has none.
- **With a wanted hash:** no item when the two are equal; otherwise the item, worded as today:
  `proxy image is <wanted ref>; the sandbox's proxy runs <running ref>`.
- **Without one:** compare refs, as today.

A local checkout whose proxy source changed now flags running sandboxes too. That is intended:
until now a rebuilt `devc-sbx-proxy:dev` was never noticed.

### The image

- `devc-sbx/proxy/Dockerfile` pins both bases by digest (`golang:1.27-alpine@sha256:…`,
  `alpine:3.22@sha256:…`, the current digests when implemented), keeping the tag for
  readability.
- The release build labels the image `devc-sbx.source=<64 hex>`, as the local build already
  does.
- The proxy's own version stamp (`--build-arg VERSION`) is the tag, `src-<16 hex>`, so
  `docker run --rm <image> version` prints `devc-sbx-proxy src-<16 hex>`. Nothing in devc-sbx
  reads the proxy's version (checked: only the release smoke test does).

### The release workflow (`.github/workflows/release.yml`)

- **gate** gains two outputs: `proxy_hash` (from `write_proxy_source.ts`) and `proxy_tag`
  (`src-<first 16 of proxy_hash>`).
- **sandbox-proxy-image** (per architecture), first step: does `$IMAGE:$PROXY_TAG` exist?
  `docker buildx imagetools inspect "$IMAGE:$PROXY_TAG" >/dev/null 2>&1` (the package is
  public: no login). This runs in dry runs too. When it exists, every later step of the job is
  skipped, and the job logs `proxy unchanged: $IMAGE:$PROXY_TAG already published`.
- Otherwise it builds with
  `--build-arg VERSION=$PROXY_TAG --build-arg BUILDKIT_INLINE_CACHE=1 --cache-from $IMAGE:cache-$ARCH --label devc-sbx.source=$PROXY_HASH`
  plus the existing OCI labels, as `$IMAGE:$PROXY_TAG-$ARCH`. A missing cache image is not an
  error (the first build). The smoke test expects `devc-sbx-proxy $PROXY_TAG`, and the
  architecture check is unchanged. The push sends `$IMAGE:$PROXY_TAG-$ARCH` and the same image
  as `$IMAGE:cache-$ARCH`. That is the same manifest under a second tag: moving the cache tag
  adds no package version.
- **sandbox-proxy-image-tag:** when the image already existed, it does nothing and logs why.
  Otherwise it runs
  `docker buildx imagetools create -t "$IMAGE:$PROXY_TAG" "$IMAGE:$PROXY_TAG-amd64" "$IMAGE:$PROXY_TAG-arm64"`.
  No `:$VERSION` tag. The dry-run message names the tag it would create, or says the image
  already exists.
- **build** (the binary legs): after `deno task build:release` for devc-sbx, a step checks
  that `devc-sbx/cli/proxy_source.json`'s hash equals the gate's `proxy_hash` and fails the
  release otherwise. A binary and its image come from one commit, and this proves it.
- How the existence check works across jobs is the implementer's choice (a job output from
  sandbox-proxy-image, or the same `imagetools inspect` repeated in the tag job), but a
  release must never push `:$PROXY_TAG` twice from different builds.

## Checklist

- [x] `write_proxy_source.ts`; `proxy_source.json` gitignored
- [x] `build` and `build:release` tasks write and include `proxy_source.json`
- [x] The embedded hash read at startup into `Deps`; `proxyImageRef` uses the `src-` tag
- [x] `proxyImageItem` compares source labels when a wanted hash is known
- [x] Dockerfile bases pinned by digest
- [x] release.yml: gate outputs, the existence check, the build with label, cache and stamp,
      the push of the cache tag, the tag job without `:$VERSION`, and the hash check in the
      binary legs
- [x] README ("Install" paragraph on the proxy image and upgrades; "Developing" on
      `DEVC_SBX_PROXY_IMAGE` unchanged), `docs/install.md` and
      `docs/maintainers/releasing.md`: the `:src-<hash>` tag instead of `:<version>`
- [x] Host checks added to `.plans/devc-sbx-host-tests.md`
- [x] Tests (below)

## Validation

From `devc-sbx/cli` unless noted.

- [x] `deno task check`, `deno lint` and `deno task test` pass
- [x] `deno run --allow-read write_proxy_source.ts` prints exactly `proxySourceHash` of
      `../proxy` (a test runs the script and compares)
- [x] `proxyImageRef` tests: compiled with a hash → `…:src-<16>`; compiled without →
      `…:<VERSION>`; the override env wins over both; from source → `devc-sbx-proxy:dev`
- [x] `needs build:` tests (`up` on a running sandbox, and `status`): a proxy container whose
      `devc-sbx.source` label equals the wanted hash gives no item even though its ref is
      `…:0.19.0`; a different label gives the item naming both refs; no label gives the item;
      with `DEVC_SBX_PROXY_IMAGE` set, refs are compared as before
- [x] A local-checkout test: a running proxy whose label differs from the checkout's current
      source hash is a `needs build:` item
- [x] After `deno task build`, `proxy_source.json` holds the hash `write_proxy_source.ts`
      prints
- [x] `deno fmt --check` on touched files; `deno task plans check` (repo root) passes
- [~] Release dry run (CI, deferrable): with the proxy unchanged since the last published
  image, the image jobs log "already published" and push nothing; with a proxy change, both
  architectures build, smoke test `devc-sbx-proxy src-…`, and the binary legs' hash check
  passes (not run here: needs a CI run; in devc-sbx-host-tests.md)
- [~] Host check (deferrable): after the first release with this plan, a sandbox started on
  the previous release lists `needs build:` once; after `build`, a following release with
  no proxy change gives no `needs build:` and `docker pull` is not run by `up` (not run here: needs a
  release and a Docker host; in devc-sbx-host-tests.md)

## Relevant Files

- `devc-sbx/cli/write_proxy_source.ts` (new)
- `devc-sbx/cli/proxy_image.ts` — `proxyImageRef`, the tag prefix
- `devc-sbx/cli/commands.ts` — `Deps`, `defaultDeps()`, `proxyImageItem`
- `devc-sbx/cli/docker.ts` — only if `containerLabel` needs a change for this use
- `devc-sbx/cli/deno.json` — `build`, `build:release`
- `devc-sbx/cli/.gitignore` or the repo `.gitignore` (wherever `build_info.json` is listed)
- `devc-sbx/cli/tests/commands_test.ts` — the proxy image ref and `needs build:` tests live
  here
- `devc-sbx/proxy/Dockerfile`
- `.github/workflows/release.yml`
- `devc-sbx/README.md`, `docs/install.md`, `docs/maintainers/releasing.md`
- `.plans/devc-sbx-host-tests.md`

## Outcome

Built as specified. `write_proxy_source.ts` prints the proxy source hash and writes
`proxy_source.json`, which `build` and `build:release` (via a new `build:proxy-source` task)
embed; `defaultDeps()` reads it into `Deps.releasedProxyHash`, and a compiled devc-sbx uses
`ghcr.io/devc-tools/devc-sbx-proxy:src-<16 hex>` (`:<VERSION>` without a hash). `proxyImageItem`
compares the running proxy's `devc-sbx.source` label with the wanted hash (the embedded one, or
the checkout's) and falls back to refs with `DEVC_SBX_PROXY_IMAGE` or no known hash. The
Dockerfile pins both bases by digest. release.yml: the gate outputs `proxy_hash`/`proxy_tag`;
both image jobs check `imagetools inspect $IMAGE:$PROXY_TAG` first (the tag job repeats it, so
`:$PROXY_TAG` is never created twice) and skip when it exists; the build stamps
`VERSION=$PROXY_TAG`, labels the hash, uses inline cache from `:cache-<arch>` and pushes that tag
too; the binary legs check `proxy_source.json` against the gate. Verified here: unit tests, and
a locally compiled binary pulling `:src-…` against a fake docker. Not run: the release dry run and
the host checks (listed in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md)).
