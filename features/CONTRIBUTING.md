# Contributing to the Features collection

How to build and test the Features in `features/`. Everything a _consumer_ of a Feature
needs is in [README.md](README.md) and each Feature's own README. Versioning and
publishing are maintainer steps, covered in
[docs/maintainers/publishing-features.md](../docs/maintainers/publishing-features.md).

## Layout

`features/` is a devcontainer Feature **collection**: each `features/<id>/` is one
Feature published as its own OCI artifact. Adding a directory here is the whole of
adding a Feature — [`publish-feature.yml`](../.github/workflows/publish-feature.yml)
derives its publish matrix from the collection rather than naming its members, and so
does [`tests/features_test.sh`](../tests/features_test.sh), the guard it runs.

```
features/
  PUBLISH_ALLOWLIST.txt         # ids allowed to publish — see below
  <id>/
    devcontainer-feature.json   # id must equal the directory name
    install.sh                  # runs as root at image build time
    README.md                   # user-facing: what a bare `{}` gives you, plus any mount recipe
    post-create.sh              # optional; create-time hook
    post-start.sh               # optional; start-time hook
    test/
      test.sh                   # the default `devcontainer features test` scenario
      scenarios.json            # optional; extra scenarios, one <name>.sh each
      run-features-test.sh      # wrapper for the above (see below)
      *_test.sh                 # offline harnesses over blocks of install.sh
```

Each Feature is **self-contained** — that is what `devcontainer features publish`
packages, and there is deliberately no `features/common/`. Two Features that both
append to `~/.bashrc` duplicate those lines instead of sharing them; a shared directory
would either be missing from both artifacts or duplicated into both, and the second is
at least honest about it. The same applies to the shared shapes several `install.sh`
files carry — `bake()`, the CSV splitter, the option-validation `case` — they are
copied, not extracted.

## Mounts a Feature may and may not declare

A Feature declares **no host bind mounts** — but it may declare **named volumes**, and
three do (`agents`, `node-nvmrc`, `podman-as-docker`).

No bind mounts, because a Feature cannot declare a read-only one (the published Feature
schema's `Mount` has no `readonly`) and cannot create a bind source (Features cannot
declare `initializeCommand`). Anything host-coupled belongs to the consumer's
`devcontainer.json`, so each Feature's README carries the bind line to paste. See
[`../.plans/design/devc-feature-split.md`](../.plans/design/devc-feature-split.md) for
the reasoning, and `devc-bridge/README.md` for the shape.

Named volumes are different: nothing host-side has to exist first, and
`${devcontainerId}` keys one per devcontainer. Three constraints govern any Feature that
wants one:

- **Only `devcontainer.json` variables substitute** — `${devcontainerId}`,
  `${localWorkspaceFolderBasename}`, `${containerWorkspaceFolder}`, `${localEnv:*}`. A
  Feature's **own option** does not, and neither does `${containerEnv:*}`. Both fail
  _hard_: the literal string reaches Docker, which rejects it and fails
  `devcontainer up`. Loud, not silent — but it means a mount target can never depend on
  how the Feature was configured, and can never name the remote user's home.
- **A declared mount is unconditional.** There is no way to gate one on an option, so
  declare a volume only where every consumer of the Feature wants it.
- **A consumer cannot remove one, only override it.** Mounts merge keyed on **target**,
  consumer config last, so the same target in a `devcontainer.json` wins with no
  duplicate and no error. Say so in the Feature's README; it is the only opt-out there
  is.

Always key a volume on `${devcontainerId}`, never `${localWorkspaceFolderBasename}` — a
`<repo>.worktrees/<branch>` layout names the workspace folder after the branch, so
worktrees called `main` in three different repos share one basename and would share one
volume.

## Versions

Each Feature has its own `version` in `devcontainer-feature.json`, and its published tag
tracks it: `:0` while that Feature is pre-1.0, `:1` at its first 1.x release.

**In a PR, leave `version` as it is.** The maintainer bumps it when publishing. A new
Feature starts at `0.1.0` and stays off ghcr.io until the maintainer adds it to
[`PUBLISH_ALLOWLIST.txt`](PUBLISH_ALLOWLIST.txt).

If your change adds a declared mount or otherwise changes what every consumer gets,
say so in the PR description so it gets the right bump.

## Release pins

A Feature that downloads a release asset bakes `DEVC_TOOLS_RELEASE='<tag>'` into its
`install.sh`, naming the devc-tools release it fetches from — **not its own version**;
the two are independent. It is duplicated out of the manifest because the manifest is
JSON and no `jq` is guaranteed in an arbitrary base image. Only `devc-bridge` has one
today. **Do not add one to a Feature that fetches nothing** — a Feature that downloads
nothing must not be made to invent a version.

`bash tests/features_test.sh --check-release-pins` asserts every pinned release exists,
which the old tag trigger used to guarantee by accident: publishing from `main` otherwise
lets a Feature ship pinned to a release nobody has tagged yet.

## Guarding the collection

```sh
bash tests/features_test.sh                       # the whole collection, offline
bash tests/features_test.sh --feature node-nvmrc  # one Feature
bash tests/features_test.sh --check-release-pins  # + the release-pin check (needs gh)
```

Per Feature it checks that `id` equals the directory name (`features package` names the
artifact from it, and a mismatch surfaces as a baffling packaging error), that `version`
parses as semver (the whole tag set is derived from it), and that `name` and
`description` are non-empty (`features package` refuses the Feature otherwise, far from
the cause). It walks the collection, reports every offender, and fails on an empty
glob — a guard that finds nothing to check must not pass.

`publish-feature.yml` runs it three times: once over the whole collection before the
matrix, once per Feature with `--feature` so one Feature's failed guard cannot fail
another Feature's publish, and once more in the `collection-index` job.

## Running a Feature's tests

Every Feature has `test/run-features-test.sh`, and it is the same file in each one:

```sh
bash features/<id>/test/run-features-test.sh
```

It needs **Docker** (and a network, if the Feature downloads anything), so it is run
deliberately and not from `deno task test`.

Left unset, `devcontainer features test`'s own `--base-image`/`-i` defaults to
`ubuntu:focal` (20.04, no `curl` preinstalled) — but that flag only ever reaches the
autogenerated default scenario (`test.sh`); every named scenario in `scenarios.json` pins
its own `"image"` regardless. The wrapper defaults it instead, unless the caller already
passed one, to `mcr.microsoft.com/devcontainers/base:ubuntu`, the floating tag every named
scenario in this collection already uses — so `test.sh` builds against the same base a
Feature is actually meant to run on. Pass `--base-image`/`-i` yourself to override it, the
way `test-podman-as-docker.yml`'s default-scenario job does.

The wrapper exists because `devcontainer features test` insists on a collection laid out
as `<project>/src/<id>/` + `<project>/test/<id>/`, while `publish` wants the flat
`features/<id>/` this repo keeps. Rather than split one Feature across two trees, the
wrapper stages a throwaway copy in a tempdir: the whole Feature directory minus its
`test/`, plus the whole `test/` minus the wrapper itself, in the place the command looks
for it. Both copies are wholesale on purpose — a per-file list drops a Feature's
`scripts/` from the build, or its `scenarios.json` from the test run, and both failures
surface far from the omission. Copy it into a new Feature unchanged — it derives the id
from its own path and has nothing per-Feature in it.

A Feature with a `test/scenarios.json` gets those scenarios run too, each from its own
`test/<name>.sh`. A scenario may name external Features by their full `ghcr.io/...` ref,
and its own `onCreateCommand` runs before **every** `postCreateCommand` — which is the
only way to have a workspace fixture in place before a Feature's own create-time hook
looks for one, since the command generates the workspace folder itself.

Most Features also have offline harnesses under `test/` that extract a fenced block from
the real `install.sh` and run it directly. Those need no Docker and are the ones to reach
for first.

### Per-Feature test inventory

**agents** — offline: `devc/tests/seed_link_test.sh features/agents/post-create.sh` (the
shared harness, run against the `devc:seed-link` fence),
`features/agents/test/herdr_seed_link_test.sh` (the same technique, against this
Feature's own `devc:herdr-seed-link` fence — no second copy elsewhere to share a harness
with, unlike claude-seed),
`features/agents/test/post_create_test.sh` (the whole `post-create.sh` against a fake
`$HOME`: the unconditional `devc:seed-cleanup` block, which lives outside the
`devc:seed-link` fence and so is unreachable from the shared harness, and the `claudeSeed`
guard's default-off arm — with no `claude-seed.conf` installed the script links nothing),
`features/agents/test/install_options_test.sh` (the real `install.sh` with `curl`,
`runuser` and `npm` stubbed: the two fixed paths, the already-installed idempotent skip, a
failed download or `npm install` failing the build, both `piPackages`/`herdrPlugins` `die`
paths, that a non-empty value is persisted verbatim to its `.conf` file for post-create.sh
rather than installed at build time, and `agentBrowserChrome`'s three values reaching the
fake `agent-browser` binary — or not, when `installAgentBrowser` is left at its default
false, which is a documented ignore rather than a `die`),
`features/agents/test/create_time_plugins_test.sh` (the real `create-time-plugins.sh`
sourced directly against fake `pi`/`herdr` binaries: comma-splitting/trimming, the
`--yes` flag, a failed entry warning and continuing rather than aborting, and the
missing-binary skips — this is what `install_options_test.sh` used to cover before
`piPackages`/`herdrPlugins` moved from build time to create time).

With Docker: the default scenario is the bare `{}` case. `scenarios.json` adds
`with_seed`, `with_copilot`, `with_pi`, `with_opencode`, `with_herdr`, `with_pi_packages`,
`with_herdr_plugins`, `with_agent_browser` and `with_agent_browser_chrome`. The last four
hit the network by design; `with_agent_browser_chrome` is by far the slowest in the
collection — it downloads ~185 MB of Chrome for Testing and apt-installs ~36 packages, and
also runs a live headless-launch check (`agent-browser doctor`) to settle whether Chrome's
sandbox needs `--no-sandbox` in an unprivileged container, rather than guessing.

Two `grep`s in `install_options_test.sh` assert that the seed path `install.sh` creates
and the one `post-create.sh` reads are still the same string — that is what replaced the
bake guard when the path options were removed.

**bash-config** — offline: `init_test.sh` (the sourcing logic), `install_options_test.sh`
(the option and the block), `post_create_test.sh` (the symlink, `env.sh`, the refusal
path).

With Docker: the default scenario is the bare `{}` case, plus `bare_no_env`, `both_dirs`
and `live_edit`. The default scenario is also what **measures** two things the offline
harnesses cannot: the cwd a Feature-declared `postCreateCommand` is given, and the
`chown` of `dirs/` to the remote user.

**devc-bridge** — offline: `install_link_test.sh` (the symlink block extracted from the
real `install.sh`), `install_download_test.sh` (arch → asset mapping, and the failure
paths — bad checksum, missing asset, unsupported arch — that must abort with nothing
installed, against a fixture release served over `file://`).

With Docker and a network, but **no host bridge**, since nothing is mounted: builds a
real container and asserts the client is installed, root-owned, on PATH and reports the
expected version.

**devc-config** — offline, and the most important tests for this Feature:
`devc/tests/devc_config_test.sh features/devc-config/post-create.sh` (eight cases: a
`.devc/` hook running, a `.devcontainer/` hook running when `.devc/` is absent, `.devc/`
winning when both exist, a non-executable `.devc/` failing create without falling
through, a dangling symlink graded as a failure rather than an absence, neither path
present being a silent no-op, a hook exiting non-zero failing the block, and the hook's
cwd being the project root) and
`devc/tests/bashrc_additions_test.sh features/devc-config/post-create.sh` (the marker
landing in a fresh `~/.bashrc`, existing content surviving, idempotence, the
`DEVC_ATTACH` guard, and a whole-file case proving the two fences run in order).

With Docker: the default bare `{}` case with no hook fixture, plus `with_hook` and
`devcontainer_dir_hook`. The five failure paths are **not** container scenarios,
deliberately: `devcontainer features test` has no way to assert that a create genuinely
_failed_, since a failing `postCreateCommand` aborts the run it would report from.

**git-container-config** — offline: `git_config_test.sh` runs the real, installed
`post-create.sh` against a temp `HOME` with `GIT_CONFIG_GLOBAL` pointed into it and a
temp `SHARE_DIR`. Covers the identity include set and skipped, the defaults landing,
`safeDirectory: ""` omitting the setting, a second run being idempotent, the
missing-identity warning on **stderr** with exit `0`, `git-lfs` absent warning while
the other settings still apply, and the single-file-mount warning firing for a file-bound
identity and not for a directory-bound one (against a stand-in `mountinfo`).

With Docker: the bare `{}` case asserting the settings land in the **remote user's**
`~/.gitconfig` and not `/root/`'s, plus `with_git_lfs`, `mounted_identity`, and
`identity_replaced` (the file swapped by rename after create still resolves).

**godot** — offline: `install_options_test.sh` (version resolution — latest via a
non-redirecting `file://` fixture standing in for the releases/latest redirect, a bare version
and its `-stable` tag resolving identically, architecture mapping for both arches from one
host — the values that must fail the build, a checksum mismatch aborting with nothing
installed, an asset or checksums-entry missing aborting the same way, `installDependencies`
toggling the `fontconfig` install, the `fixGodotDirOwnership` bake into `post-create.sh`, and
the manifest declaring no mount), `post_create_test.sh` (the chown of every mount point named
`.godot`, found through a mountinfo fixture — several projects, escaped paths, mounts already
the user's skipped, look-alike names ignored — and its `fixGodotDirOwnership`/no-`sudo`/refusing-
`sudo` edge cases, against a hand-baked hook rather than a real `install.sh` run — the real run
needs a network download this harness deliberately does not perform).

With Docker: the default scenario is the bare `{}` case, resolving `"latest"` for real and
asserting `godot --version`/`godot --headless --version` succeed identically with no display
server in the image, `fontconfig` installed, and no mount at the workspace's `.godot`.
`scenarios.json` adds `pinned_version` (a bare `4.7.2`, asserting the _installed_ binary reports
exactly that version regardless of what "latest" resolves to that day) and `user_mounts` (two
projects, each with a volume the consumer declares at its `.godot`, both coming up owned by the
remote user).

**micro** — offline: `install_options_test.sh` (version resolution — latest via a
non-redirecting `file://` fixture standing in for the releases/latest redirect, and a pinned
version with and without its `v` — architecture mapping for `x86_64`, `aarch64` and `arm64` from
one host, the values that must fail the build, and a missing release, a checksum mismatch or a
tarball without `micro` failing with nothing installed).

With Docker: the default scenario is the bare `{}` case, resolving `"latest"` for real and
asserting, as the remote user, that `micro -version` runs from `/usr/local/bin/micro` and
`EDITOR` is left alone. `scenarios.json` adds `pinned_version` (`2.0.15`, asserting the
installed binary reports exactly that).

**node-nvmrc** — offline: `install_options_test.sh` (all four options through to the baked
`post-create.sh`, the values that must fail the build, the ones that must survive
verbatim, the empty-`projectDir` distinction, the user-owned `pin/`, that no startup file
is written under any option combination, and that all four files naming
`/usr/local/share/devc-features/node-nvmrc` still agree), `post_create_test.sh` (the
symlink and its idempotency, every `projectDir` resolution, and the grading of each
failure path).

With Docker: the default scenario is the bare `{}` case on a base image with **no nvm in
it**, which is the hostile one. `scenarios.json` adds `with_nvmrc`, `no_nvmrc`,
`project_subdir` and `pin_outranks_current` — that last one is the only test that can
isolate the `containerEnv` merge ordering, since every other scenario would pass even if
this Feature's PATH entry landed _behind_ `$NVM_DIR/current/bin`. `with_nvmrc` also keeps
checking that two consecutive `npm ci` runs work over the mounted volume, since nothing
pins npm.

**podman-as-docker** — offline: `install_options_test.sh` runs the real `install.sh`
against temp directories with `apt-get` stubbed: every option's effect on the generated
config files, the validation guards, subuid/subgid handling, and the mutual-exclusion
check.

With Docker, and needing a base image that actually carries a podman package:

```sh
bash features/podman-as-docker/test/run-features-test.sh \
  --base-image mcr.microsoft.com/devcontainers/base:ubuntu-24.04
```

The default scenario is the strongest claim this Feature makes: `docker run` has to work
with **zero** `runArgs`. `scenarios.json` adds `with_tun`, `with_socket`, `with_volume`
and `no_shim`.

**typescript-lsp** — offline: `launcher_test.sh` (the real `devc-lsp-typescript describe`
against fixture projects built in a temp directory, each `node_modules/typescript` a bare
`package.json`, with a `PATH` of only `node`, `git` and, where a row wants one, a fake `deno`:
root detection — the topmost marker of the nearest kind, stopping before the other kind, `--root`
and its refusal, no repo, no marker — the server each root gets, the Bun suffix, the TypeScript 7
native-binary fallback and its forced-server refusal, baked and per-project options and their
precedence, the invalid-`--options` exits, the `options` subcommand, and `serve` running the
server in the root with nothing of its own on stdout), `install_options_test.sh` (the real
`install.sh` with `curl`, `apt-get`, `tar`, `sha256sum`, `npm` and `uname` stubbed and
`SHARE_DIR`/`BIN_DIR` in a temp directory: `settings` and `server` refused before anything lands
in `BIN_DIR`, the architecture mapping, a checksum mismatch, `npm ci --omit=dev` with the private
Node's npm, and both bakes surviving quotes and a 2,000-character value).

With Docker: the default scenario is the bare `{}` case on a base with no Node — the private
Node and vtsls installed, `describe` on a generated project, and `serve --root` answering an
`initialize` frame as vtsls within 30 s. `scenarios.json` adds `with_settings` (the baked
`settings` reaching `describe` and `options`). Running a real server against a real project
(web-client-ui, a Deno repo, TypeScript 7) is in the plan's manual items, since it needs
installed `node_modules`.

**xvfb** — offline: `install_options_test.sh` (the real `install.sh` with `apt-get` and
`apt-cache` stubbed, the latter answering from a fixture list of the names one base knows:
each group's effect on the one resolved `apt-get install`, all groups off still installing the
always-set, the README's VS Code / Electron `extraPackages` string — read out of the README
itself — resolving on both a 24.04 and a pre-`t64` fixture, the `t64` fallback one name at a
time, the `extraPackages`/`display`/`screen` values that must fail the build, every bake into
`xvfb-ensure` and `post-start.sh`, the baked hook's on/off/failure paths, and the Aseprite
list staying a subset of a bare `{}`), `xvfb_ensure_test.sh` (the real `xvfb-ensure` against
fake `Xvfb` and `xdpyinfo` scripts on PATH and a scratch directory in place of `/tmp`: stdout
being exactly one `export` line on every success path and empty on every failure, the
reuse order, stale / unremovable / live-held locks, a failed start falling through to the next
candidate, `--status` never starting, `--stop` touching only its own pidfiles and never a
recycled pid, and argument validation). The fake server is a real detached process, so "it
outlives the caller" is exercised for real.

With Docker: the default scenario is the bare `{}` case — the default groups installed,
nothing started and no `DISPLAY` set, then `xvfb-ensure` yielding a display `xdpyinfo`
accepts with GLX, a second call reusing it, `xvfb-run -a` working alongside, and `--stop`.
`scenarios.json` adds `minimal` (every group off), `start_on_container_start` (the server
found already up, which is what proves it outlived the `postStartCommand` hook),
`godot_render` (this Feature beside `godot`, asserting a `--write-movie` frame is **not one
flat colour** — a blank frame is the typical silent failure, so a file existing proves
nothing) and `debian` (bookworm, with the README's Electron list — the `t64` fallback on a
real base).

## Per-Feature notes

### agents

`post-create.sh`'s `devc:seed-link` block is byte-identical to devc's own copy apart from
its two parameterizing assignments, which is what lets `devc/tests/seed_link_test.sh` run
against both unmodified. Keep it self-contained: parameterized only by `SEED` and
`CLAUDE_DIR`, no `sudo`, no paths outside them.

A fence may be **wrapped by a guard from outside the markers** — `agents`' `claudeSeed`
option does exactly that, with `if`/`fi` above the `(start)` and below the `(end)` line.
Two rules follow, and both are requirements rather than style. The `if` and its `fi` must
sit _outside_ the markers, or `awk` extracts a block with no `fi`. And the fence body
stays **unindented**, because the harness re-points it with `sed` on the line-start
anchors `^SEED=` / `^CLAUDE_DIR=`. An unindented `if` body is valid `bash`; leave a
comment saying why, or the next reader reindents it.

Logic that has to run whether or not the guard is true goes in its own block _above_ the
fence, even when that duplicates a few lines from inside it — `agents`' `devc:seed-cleanup`
block is the worked example. Hoisting shared code out of a fence would need a third
parameterized variable, which breaks the two-variable contract above.

The declared `~/.claude` volume targets the literal `/home/vscode/.claude`, because no
`devcontainer.json` variable names the remote user's home. `post-create.sh` warns when
the real home differs and still exits `0`.

### devc-bridge

**Do not add a `mounts` key to `devcontainer-feature.json`.** It would reintroduce the
off-schema string-mount dependency this Feature was rewritten to shed _and_ collide with
the consumer's own mount. `devc/tests/default_config_test.ts` asserts the key is absent.

`DEVC_TOOLS_RELEASE` in `install.sh` is not this Feature's version. Bump `version` when
this Feature changes; bump `DEVC_TOOLS_RELEASE` when you want a newer client — which is
itself a Feature change, so it bumps both.

### devc-config

`post-create.sh` holds two fenced blocks — `devc:devc-config` and
`devc:bashrc-additions` — and `devc/tests/devc_config_test.sh` and
`devc/tests/bashrc_additions_test.sh` each extract their own fence and run it against the
file directly. **Nothing inside either fence may be reformatted, reworded, or have a
comment dropped for tidiness**; every line inside them is load-bearing for one of the
cases those harnesses assert. `BASHRC=` is the second fence's one parameter and must stay
a bare assignment at the start of a line, because the harness re-points it with `sed`.

This Feature has no options on purpose. The candidate hook paths are hardcoded inside a
fence, so making either an option would mean rewriting a line inside it. And a
`projectDir` option could not be usefully set by devc anyway: measured against
`@devcontainers/cli` 0.88.0, `--additional-features` JSON is stored raw from argv and
never passes through the CLI's substitution pass, while a config's own `features` block
is substituted along with the rest — so devc could not pass `${containerWorkspaceFolder}`
through an option here even if one existed.

`devc up` contributes this Feature to every container it starts via
`--additional-features`; devc's bundled `devcontainer.json` does not declare it. See
`devc-core/overlay.ts`'s `DEVC_CONFIG_FEATURE` and `withBaselineFeatures`. devc matches
by Feature _name_, not exact id string, so a consumer declaring it under any tag replaces
devc's entry rather than adding a second — which matters because the devcontainer CLI
dedupes `--additional-features` against a config's `features` by exact id string, and two
tags of the same Feature would both install.

### godot

The `"latest"` resolution deliberately follows the `releases/latest` redirect
(`curl -fsSL -o /dev/null -w '%{url_effective}'`) rather than calling
`api.github.com/.../releases/latest`: the redirect needs no auth and does not share GitHub's
much lower unauthenticated API rate limit, which every image build on a shared CI runner would
otherwise compete for. Do not "simplify" this to the API call without re-deriving that trade.

This Feature has **no `DEVC_TOOLS_RELEASE`-style pin**. That convention names a _devc-tools_
release this repo controls; `version: "latest"` here tracks an _upstream_ project's own
releases instead, which is what the `version` option is for — see [Release pins](#release-pins). It also
declares no `installsAfter`: unlike `node-nvmrc` (which orders behind a Node Feature it does not
install), this Feature installs the one thing it needs itself and has nothing else to order
behind.

`SHA512-SUMS.txt`'s format was confirmed against the `4.7.2-stable` release: two-space
separated, no `sha512sum -b`-style `*` prefix. The `*` is stripped defensively anyway, the way
`devc-bridge/install.sh`'s `checksums.txt` parse already does, in case a future release changes
that.

### micro

micro's release tags are `v2.0.15` while its asset names carry the bare `2.0.15`; `install.sh`
accepts either form for `version` and derives both. Each asset has a `.sha` beside it (one line,
`<sha256>  <asset>`), which `install.sh` checks before unpacking. `"latest"` follows the
`releases/latest` redirect for the same reason `godot`'s does. Both Linux assets used are
statically linked, so unlike a glibc-linked release there is no musl check.

### node-nvmrc

The path `/usr/local/share/devc-features/node-nvmrc` appears in four places: the
manifest's `containerEnv` PATH entry, the manifest's `postCreateCommand`, `install.sh`'s
`SHARE_DIR` default, and `post-create.sh`'s own default. Nothing but
`test/install_options_test.sh` catches a rename.

`installsAfter` names the node Feature rather than `dependsOn`, because `dependsOn` would
install it with _this_ Feature choosing its `version`, `pnpmVersion` and `nvmVersion`.
The ordering also puts this Feature's `ENV` line after the node Feature's, which is what
lands `pin/bin` ahead of `$NVM_DIR/current/bin` — `pin_outranks_current` is the only test
that catches a regression there.

### podman-as-docker

The manifest declares `capAdd: ["SYS_ADMIN"]` and three `securityOpt` flags
unconditionally. Each was found by hitting its own specific failure, not added
speculatively:

1. `SYS_ADMIN` and `systempaths=unconfined` — measured on Docker Desktop's LinuxKit VM,
   which runs with no seccomp filter and no AppArmor profile applied. That made the
   original finding true there and silently untested against what a stock Linux host adds
   on top.
2. `apparmor=unconfined` (0.1.1) — the `docker-default` AppArmor profile's blanket
   `deny mount,` rule blocking Podman's own storage setup.
3. `seccomp=unconfined` (0.1.2) — the `docker-default` seccomp profile blocking the
   `keyctl()` syscall `crun` uses to create the container's session keyring.

Both of the last two were found by
[`.github/workflows/test-podman-as-docker.yml`](../.github/workflows/test-podman-as-docker.yml)
(`workflow_dispatch`, manual), which runs on a GitHub-hosted `ubuntu-latest` runner — a
real Linux Docker Engine host — and first asserts the `docker-default` seccomp and
AppArmor profiles are actually enforced there before running all five Docker scenarios.
With both privilege walls down it also surfaced a third, unrelated bug: the API socket's
directory is owned by a UID the devcontainer CLI's post-build UID remap never repairs (it
only repairs `$HOME`). Fixed in 0.1.2 by `post-start.sh`'s ownership repair.

All five scenarios pass on that runner as of 0.1.2. "Measured on two hosts" is not
"proven for all hosts" — the manifest could plausibly need a fourth thing on an
environment neither Docker Desktop nor a GitHub Actions runner represents. **Still not
run against SELinux** (a Fedora/RHEL/CentOS host); some upstream "podman in a
devcontainer" examples also carry `--security-opt label=disable`, and nobody has
confirmed whether it is actually needed.

`privileged` is never declared. That is the line this Feature exists not to cross. If
that trade is unacceptable for a given container, the dind-rootless sidecar recipe in
[`../.plans/design/devcontainer-agent-sandbox-hardening.md`](../.plans/design/devcontainer-agent-sandbox-hardening.md)
is the right answer instead.

Podman config key names are confirmed against both major versions this Feature was
measured on: 4.9.3 (Ubuntu 24.04, default rootless backend `slirp4netns`) and 5.7.0
(Ubuntu 26.04, default `pasta`). `[containers] netns` and
`[network] default_rootless_network_cmd` exist unchanged on both.

### typescript-lsp

**A private Node, never the image's.** vtsls, the launcher and TypeScript 7's `bin/tsc` shim
are Node scripts, and they run on the Node 24.22.1 this Feature unpacks under
`/usr/local/share/devc-features/typescript-lsp/node/` (sha256 pinned in `install.sh`, not
fetched). Nothing is added to `PATH` and the image's Node, if any, is neither used nor changed.
`deno` is the one exception: a Deno project uses the `deno` on the user's login `PATH`, because
`deno lsp` has to match the project's Deno. vtsls comes from `vtsls/package-lock.json` by
`npm ci`, so its transitive dependencies can't drift between builds; regenerate the lock with
Node 24.22.1's npm when bumping it.

**No workspace writes.** The launcher reads `node_modules` and never installs into it. A project
without one gets vtsls on its bundled TypeScript; a TypeScript 7 `node_modules` installed on a
macOS host (no `@typescript/typescript-linux-<arch>`) falls back the same way under `auto`.

**The topmost-marker rule.** The nearest marker decides the kind (Deno or Node), but the root is
the **topmost** directory of that kind up to the repo top, stopping before the other kind.
web-client-ui has a `tsconfig.json` in each of its 37 packages; rooting at the nearest would
start 37 tsserver sessions where one at the root `package.json` is what tsserver expects. The
server is decided from the root alone, so `serve --root` repeats `describe`'s choice exactly.

### xvfb

**No `containerEnv`, deliberately — do not add `DISPLAY` to the manifest.** A Feature's
`containerEnv` cannot be conditional on an option (`podman-as-docker` documents the same
limit, and lives with an unconditional `DOCKER_HOST`). An unconditional `DISPLAY` would point
every process in every consumer's container at a display that, by default, does not exist —
and where one does exist, GUI prompts (credential helpers, `xdg-open`, editors) would open
invisibly on it instead of failing fast. Programs opt in per command with
`eval "$(xvfb-ensure)"`; the README carries the `remoteEnv` line for a consumer who wants it
global.

**The `t64` fallback is for `extraPackages`, and none of the built-in groups uses it.** Ubuntu
24.04 renamed several libraries with a `t64` suffix; Ubuntu 22.04 and Debian bookworm only have
the old names. `install.sh` installs a name ending in `t64` as written if `apt-cache show`
knows it and without the suffix otherwise. It looks unused if you only read the group lists.
It is what keeps one application list — the README's Electron one — portable across bases, and
the `debian` scenario is pinned to **bookworm** rather than the floating `debian` tag because
trixie has the `t64` names and would pass without exercising it.

**Groups are for the display, not for applications.** A group belongs here only if it serves
"use this display" for _any_ client: the display itself, the generic X client side, software
rendering into it, fonts, and tools that operate on the display. Electron's runtime list (GTK,
NSS, ALSA, CUPS, …) is needed with any display, not Xvfb's, so it is a README `extraPackages`
recipe and not a group. `godot`'s `installDependencies` is likewise independent of this
Feature's groups; neither Feature installs or requires the other.

The `display` option reaches `install.sh` as `$DISPLAY` — the variable X clients read. Nothing
in `install.sh` is an X client, so it is harmless there, but it is why the offline harness
unsets its own `$DISPLAY` before every run.

`xvfb-ensure` passes `+extension GLX` and `-noreset`. GLX is already the default on Debian and
Ubuntu's Xvfb; it is named because Mesa clients render nothing without it. `-noreset` is not
cosmetic: without it the server resets whenever its last client disconnects, which for a
display shared across separate commands is after every command.
