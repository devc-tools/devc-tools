---
status: pending
---

# devc-sbx-update — `devc-sbx update`: install the latest release of devc-sbx over itself

`devc-sbx update` replaces the running devc-sbx binary with the latest release, by running that
release's own `install-devc-sbx.sh`. It does not touch sandboxes: afterwards it lists the
running ones whose proxy now needs `devc-sbx build`.

## Decided with the user (2026-12-15)

1. **Refuse to update a devc-sbx that is not a release build.** A from-source run (`deno run`,
   `deno task run`) or a local build (`deno task build`, which embeds `build_info.json`) exits
   with an error and changes nothing. Only a release binary is replaced.
2. **Only devc-sbx is updated.** If `devc` is installed in the same folder, `update` leaves it
   alone and prints a warning with the full `install.sh` line that updates everything.
3. **Only the latest release.** No `--version`, no pinning, no downgrades. The latest tag comes
   from the redirect GitHub serves for `https://github.com/devc-tools/devc-tools/releases/latest`
   (no API call, no rate limit, no token). If it equals `VERSION`, `update` reports "already up
   to date" and exits 0.
4. **Running sandboxes are listed, never rebuilt.** After the update, `update` lists running
   sandboxes whose proxy container runs a different image than the new version's, and suggests
   `devc-sbx build`.
5. **Keep it simple.** The installer already verifies every binary against the release's
   `checksums.txt` before installing it; `update` adds no verification of its own. The installer
   script is downloaded from the tag found in step 3
   (`…/releases/download/<tag>/install-devc-sbx.sh`), not from `latest`, so the version checked
   is the version installed even if a release lands in between.

## Running unattended

No Docker or network access to GitHub in the devcontainer is assumed: the unit tests stub
`fetch` and the runner. The real update of an installed binary is a host check (Validation, "On
a host") added to [devc-sbx-host-tests](devc-sbx-host-tests.md). Choices the plan leaves open
are made and recorded under "Implementation notes" at the end of this file.

## Checklist

- [ ] `version_info.ts` (shared): expose how the running tool was built, so `update` can refuse
      anything but a release (Contracts, "Build kind")
- [ ] `devc-sbx/cli/update.ts`: the latest-tag lookup, the installer run, the `devc` warning,
      the needs-build list (Contracts, "update")
- [ ] `devc-sbx/cli/main.ts`: `update` in `USAGE`, `USAGE_LINE`, `COMMAND_HELP` and the
      dispatch `switch`; takes no arguments beyond `--help`
- [ ] `Deps` gains what `update` needs that it lacks (Contracts, "Deps")
- [ ] `devc-sbx/README.md`: `update` in "Install" (instead of "Run the same line again to
      upgrade" being the only way) and in "Commands"
- [ ] `.plans/design/devc-sbx-cli-surface.md`: an `## update` section (before `## version`)
      showing its output for up to date, updated with the `devc` warning and the needs-build
      list, and each refusal; `update` in its `## Help` listing
- [ ] Host checks added to `.plans/devc-sbx-host-tests.md` (Validation, "On a host")
- [ ] Tests (Validation, "Automated")

## Existing touchpoints

- `devc-sbx/cli/main.ts` — help text and dispatch. Add `update` after `exec`/`connection`,
  before `version`, in `USAGE`; its `USAGE_LINE` is `Usage: ${PROG} update`.
- `devc-sbx/cli/commands.ts` — `Deps` and `defaultDeps()`. `Deps` already has `fetch`, `env`,
  `standalone`, `runner`, `home`, `out`, `err`. `ls` shows how to list sandboxes and their
  containers (`listSandboxEntries`, `docker.containers`, `byRole`); `proxyImageItem` is the
  existing "proxy runs another image" check, which compares against the _running_ binary's
  version and so cannot be reused as is (see Concept boundaries).
- `devc-sbx/cli/proxy_image.ts` — `RELEASED_PROXY_REPO` (`ghcr.io/devc-tools/devc-sbx-proxy`);
  the released image of version `X.Y.Z` is `${RELEASED_PROXY_REPO}:X.Y.Z` (no `v`).
- `devc-sbx/cli/version.ts` — `VERSION` (no `v`), equal to the release tag minus its `v`.
- `version-info/version_info.ts` — `versionLine` already tells release / local build / source
  apart (standalone + no embedded `build_info.json` = release). Shared by devc and devc-bridge:
  any change there must keep their `--version` output identical.
- `devc-sbx/cli/version_info.ts` — devc-sbx's wrapper, resolving `build_info.json` against its
  own entry point.
- `devc-sbx/cli/runner.ts` — `Runner.run(cmd, args, { inherit })`. It has no `env` option; pass
  the installer's variables with `env NAME=VALUE … sh <script>`, or add an `env` option to
  `RunOptions` (and devc-core's real runner) if that is cleaner. Either is fine.
- `install.sh` — the installer. Relevant knobs: `DEVC_INSTALL_DIR`, `DEVC_TOOLS` (`sbx`),
  `DEVC_RELEASE_BASE` (tests). It installs by `mv -f` over the target, so replacing the binary
  that is running is safe on macOS and Linux. Not changed by this plan.

## Contracts

### Build kind

A function, in `version-info/version_info.ts` (or beside it), returning how the running tool was
built:

```ts
export type BuildKind = 'release' | 'local build' | 'source';
export function buildKind(buildInfo: URL): BuildKind;
```

- `source` when `!Deno.build.standalone`.
- `local build` when standalone and `buildInfo` can be read.
- `release` when standalone and it cannot.

`versionLine` uses it, so the two never disagree. devc-sbx's `version_info.ts` exports a
no-argument wrapper the way it does for `versionLine`. `update` reads it through `Deps` (below)
so tests can choose it.

### update

`devc-sbx update` (no arguments; anything else is a usage error, exit 2):

1. **Build kind.** Not `release` → `SandboxError` (exit 1):
   `update only replaces a release build; this is a <kind> (<path>)` — plus a hint: from source,
   `git pull`; a local build, `deno task build` again. Nothing else runs.
2. **Latest tag.** `fetch('https://github.com/devc-tools/devc-tools/releases/latest',
   { redirect: 'manual' })`. Expect a 3xx whose `Location` ends in `/releases/tag/<tag>`, with
   `<tag>` matching `^v\d+\.\d+\.\d+$`. Anything else (network error, other status, no or odd
   `Location`) → `SandboxError` (exit 1) naming what was received. The base URL is a constant;
   `DEVC_RELEASE_BASE` (same name and meaning as the installer's: `…/releases` with no trailing
   slash) overrides it, for tests and mirrors.
3. **Up to date.** `<tag>` without `v` equals `VERSION` → print
   `devc-sbx is up to date (<VERSION>)` and exit 0. Older or newer both proceed to install; there
   is no version ordering (the release's `latest` is authoritative).
4. **Install.** Download `<base>/download/<tag>/install-devc-sbx.sh` to a temp file (non-2xx →
   error, exit 1). Run it with `sh` and the environment:
   - `DEVC_INSTALL_DIR` = the directory of `Deno.execPath()` (the real binary, after any symlink
     such as `sbx`);
   - `DEVC_TOOLS=sbx`;
   - `DEVC_RELEASE_BASE` passed through when set.

   Its output streams to stderr (`inherit: 'stderr'`). Exit non-zero → `SandboxError` (exit 1):
   `the installer failed (exit <n>); devc-sbx was not updated`. Remove the temp file either way.
   Print `devc-sbx updated: <VERSION> → <tag without v>` on stdout.
5. **devc warning.** If `<install dir>/devc` exists, print a warning (via `warning()` in the
   existing style) on stderr:
   `devc in <dir> was not updated; to update devc-tools together, run:` followed by the
   `curl -fsSL https://github.com/devc-tools/devc-tools/releases/latest/download/install.sh | sh`
   line. A `devc-bridge` there is covered by the same line and needs no separate warning.
6. **Needs build.** If Docker is not running, skip this step silently (the update itself
   succeeded). Otherwise, for each sandbox `listSandboxEntries` returns (skip `older` ones) whose
   proxy container is running and whose image is not `${RELEASED_PROXY_REPO}:<new version>`,
   list it. When the list is non-empty, print, in the style of the existing `needs build:` and
   hint output:

   ```
   Running sandboxes still on the old proxy:
     <name>   (<home, tilde path>)
   Run "devc-sbx build --name <name>" for each, when it is safe to replace its container.
   ```

   `DEVC_SBX_PROXY_IMAGE` set → skip this step: the user chose the image themselves.
7. Exit 0.

`update` uses `PROG` in its messages like every other command, so an `sbx` alias shows `sbx`.

### Deps

`update` needs, through `Deps` so tests can fake them:

- the build kind (`buildKind: BuildKind`);
- the binary's path (`execPath: string`, `Deno.execPath()`);
- whether a file exists (or reuse whatever file-system seam `Deps` already has);
- a temp file to write the installer to (or `runner` writes it; implementer's choice).

`fetch`, `env`, `runner`, `out`, `err`, `home` already exist.

## Concept boundaries

- **`update` vs `up` vs `build`.** `up` brings a _sandbox_ in line with the config; `build`
  replaces a sandbox's containers; `update` replaces the _devc-sbx binary_ and never touches a
  sandbox. The help text for `update` says so in one line.
- **`proxyImageItem` / `needs build:` in `status` and `up`** compare a running proxy with the
  image of the _running_ devc-sbx (`proxyImageRef`). After `update` the running process is still
  the old version, so step 6 compares with the _new_ version's image instead. Don't call
  `proxyImageRef` there.
- **`DEVC_RELEASE_BASE`** keeps the installer's meaning exactly; `update` passes it through so
  a mirror serves both the redirect and the assets.
- **`latest`** is GitHub's latest release, which excludes pre-releases and drafts. That is
  intended.

## Validation

### Automated

- [ ] `buildKind`: source, local build, release (standalone faked or the function's inputs
      factored so it is testable); `versionLine` output unchanged for devc, devc-sbx and
      devc-bridge.
- [ ] `update`, against a fake `fetch` and runner:
  - source and local build refuse with exit 1 and make no `fetch` call;
  - the redirect parsed for a good `Location`; errors for a 200, a 404, a network error, a
    `Location` that is not a `…/releases/tag/vX.Y.Z`;
  - same version → "up to date", no installer download;
  - new version → the installer is fetched from `…/download/<tag>/install-devc-sbx.sh` (not
    `latest`) and run by `sh` with `DEVC_INSTALL_DIR` = the exec path's directory,
    `DEVC_TOOLS=sbx`, and `DEVC_RELEASE_BASE` passed through when set;
  - installer failure → exit 1 and the "was not updated" message;
  - `devc` beside the binary → the warning with the `install.sh` line; absent → no warning;
  - needs-build: a running sandbox on the old image is listed, one on the new image and a
    stopped one are not; Docker not running → no list, exit 0; `DEVC_SBX_PROXY_IMAGE` set → no
    list.
- [ ] `main.ts`: `update --help`, `help update`, `update extra` → exit 2.
- [ ] `deno task check` and `deno task test` in `devc-sbx/cli` pass; `deno fmt --check` and
      `deno lint` clean.

### On a host

Added to [devc-sbx-host-tests](devc-sbx-host-tests.md):

- [ ] With an older release installed by `install-devc-sbx.sh`, `devc-sbx update` installs the
      latest; `devc-sbx --version` then prints it.
- [ ] Run as an `sbx` symlink: it updates `devc-sbx` beside the symlink's target, and messages
      say `sbx`.
- [ ] With `devc` installed by `install.sh` in the same folder: the warning is printed and `devc
      --version` is unchanged.
- [ ] A running sandbox started by the old version is listed; `devc-sbx build --name <it>` moves
      it to the new proxy, and `update` run again says up to date and lists nothing.
- [ ] Run from a `deno task build` binary: refused, nothing installed.
