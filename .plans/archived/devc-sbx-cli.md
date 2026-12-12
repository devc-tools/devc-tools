---
status: done
completed: 2026-12-05
---

# devc-sbx-cli — `devc-sbx up [folder]`: proxy sidecar, folder mount, clones volume

The Deno CLI of devc-sbx (design: `.plans/design/devc-sbx.md`). `devc-sbx up` in a
folder (cwd by default) resolves the one global config into the proxy's policy file, reads the
host's `gh` token into a credential file, creates an internal network, starts the proxy sidecar
(from devc-sbx-proxy-git) and the sandbox container on it, mounts the folder with every repo's
git metadata frozen, and gives the sandbox a clones volume. `down` runs a git metadata audit of
the folder. After devc-sbx-proxy-git.

Audience: users who do not use devc and do not know containers. They need Docker and `gh`; every
error says what to do in those terms.

## Running unattended

This plan is implemented without the user present, in a devcontainer that has Go, git and `deno`
but **no Docker and no `gh`**. So:

- Everything under Validation must pass here. Steps under "Host checks" need Docker and are run
  later by the user on the host; they do not block completing the plan. Write the code and tests
  they exercise anyway.
- Where the plan leaves a choice open, choose, record it under "Implementation notes" at the end
  of this file, and go on. Stop only for something that would weaken the threat model in
  `.plans/design/devc-sbx.md`.

## Checklist

- [x] `devc-sbx/cli/` Deno package (`deno.json` with `check`, `test`), entry `main.ts`, using
      `@devc-tools/core`
- [x] Config: read and validate `~/.config/devc-sbx/config.jsonc`; `devc-sbx init` writes a
      commented starter
- [x] Resolve config → `policy.json`; validate against `devc-sbx/schema/policy.schema.json`
      and the shared fixtures' policies
- [x] Credential file from `gh auth token`
- [x] Sandbox id, network, proxy container, proxy cache volume
- [x] Folder discovery (files only, never git) and the mount set
- [x] Refusals for folders that cannot be protected
- [x] Clones volume per `clones` config
- [x] Sandbox container via devc-core's merged config and devcontainer runner: default image,
      agents, herdr, CA trust, proxy env, git config, agent note
- [x] Audit snapshot at `up`; `devc-sbx audit`; audit at `down`
- [x] `down`, `status`, `reload`, `exec`
- [x] Image: build `devc-sbx-proxy:dev` from the checkout when missing
- [x] `devc-sbx/README.md` (written for someone new to containers)
- [x] Profile-ready seams (see "Profiles, later")
- [x] Tests

## Existing touchpoints

- `devc-core/devcontainer.ts` — `DevcontainerRunner` / `nodeDevcontainerRunner`: runs the embedded
  devcontainer CLI for `up`.
- `devc-core/merged_config.ts`, `devc-core/merge.ts` — how devc layers a merged config under
  `~/.cache/devc/`. devc-sbx builds its own config the same way, under `~/.cache/devc-sbx/`,
  from its defaults plus the global config — **no** devc overlays, no project `.devcontainer/`.
- `devc-core/mounts.ts` — `gitProtectMounts`, `gitDirProtectMounts`, `gitDirTarget`: today's
  freeze per repo. Reuse; extend only if nested targets need it.
- `devc-core/overlay.ts` — `classifyGitRows`, `worktreeCommonDirRow`: telling a primary `.git` dir
  from a worktree's `.git` file, and mounting a worktree's primary.
- `devc-core/worktree.ts` (`resolveWorktree`), `devc-core/repo.ts` (`statKind`, `findRepoRoot`):
  file-only reads of git layout.
- `devc/web/git_repo.ts`, `devc/bridge.ts:555` — the existing defensive checks of `gitdir:` and
  `commondir` pointers; match their rules.
- `devc-core/exec.ts` — `output` / `status` for `docker` and `gh` calls.
- devc-core's container exec path — `exec` and every in-container command go through it (devc
  web's single connection path rule; do not add a second `docker exec` builder).
- `.plans/git-protect-live-check.md` — a read-only file mount can vanish when the host rewrites the
  file (Docker Desktop). The audit is what catches that here; if that plan lands, use its
  mount-table check in `status` too.
- `install.sh`, `.github/workflows/release.yml` — **not** changed in this plan.

## Contracts

### CLI

```
devc-sbx init                               # write a starter ~/.config/devc-sbx/config.jsonc (never overwrites)
devc-sbx up [folder]                        # folder defaults to cwd
devc-sbx down [folder] [--accept-audit]     # stop and remove containers + network, then audit
devc-sbx status [folder]                    # containers, folder repos, clones volume, policy summary, audit state
devc-sbx audit [folder] [--accept]          # compare git metadata with the snapshot
devc-sbx reload [folder]                    # re-resolve policy + credential, SIGHUP the proxy
devc-sbx exec [folder] [-- <cmd…>]          # a shell (or cmd) in the sandbox
devc-sbx version
```

Exit codes: 0 ok; 1 runtime failure; 2 bad arguments, config, or a folder that cannot be protected;
3 Docker or `gh` missing, not running, or not logged in; 4 audit found changes.

### Global config — `~/.config/devc-sbx/config.jsonc`

The only configuration read. Nothing in the folder is read as configuration.

```jsonc
{
  "github": { "repos": { … }, "unlisted": "refuse" },   // as in devc-sbx-proxy-git
  "egress": { "mode": "open", "allow": [] },
  "clones": {
    "path": "/clones",                 // container path; absolute, not "/", not inside the folder's target
    "volume": "per-sandbox"            // "per-sandbox" | "shared" | a Docker volume name
  },
  "agents": ["claude"],                // agent CLIs installed in the sandbox
  "herdr": true,
  "git": { "name": "…", "email": "…" },   // optional commit identity; default: the host's global user.name/email
  "image": "mcr.microsoft.com/devcontainers/base:ubuntu"   // default image; features below it
}
```

- `clones.volume`: `per-sandbox` → `devc-sbx-<id>-clones`; `shared` →
  `devc-sbx-default-clones` (every sandbox sees the same clones; named for the profile, see
  "Profiles, later"); any other value must match Docker's
  volume-name syntax (`[a-zA-Z0-9][a-zA-Z0-9_.-]*`). A value that looks like a host path (starts
  with `/`, `~` or `.`) is exit 2: clones on the host disk would put a writable `.git` there.
- Unknown keys, a repo key not shaped `owner/repo`, or a `default: true` rule with `*` in `branch`
  → exit 2 naming the key.
- Missing file → exit 2 suggesting `devc-sbx init`.

### Sandbox id and resources

- `<id>`: first 12 hex of sha256 of the folder's real path.
- Network `devc-sbx-<id>-int`, created `--internal`.
- Proxy container `devc-sbx-<id>-proxy`, network alias `devc-sbx-proxy`, on the internal
  network and the default bridge. Labels `devc-sbx.id=<id>`, `devc-sbx.role=proxy`.
- Sandbox container on the internal network only. Labels `devc-sbx.id=<id>`,
  `devc-sbx.role=sandbox`, `devc-sbx.folder=<real path>`, `devc-sbx.profile=default`
  (both containers carry the profile label).
- Volume `devc-sbx-proxy-cache` (all sandboxes) at `/var/lib/devc-sbx` in the proxy.
- Host state `~/.cache/devc-sbx/<id>/`: `policy.json` (0644), `secrets/github-token` (0600, dir
  0700), `ca.crt`, `git-audit.json`, the merged devcontainer config. Only the proxy mounts
  `policy.json` (ro, `/etc/devc-sbx/policy.json`) and `secrets/` (ro, `/run/devc-sbx/`).
  **The sandbox mounts neither.**
- `down` removes the containers and the network, never a volume. `down --volumes` is not offered
  in this plan.

### Policy

Resolution fills defaults, generates a fresh `placeholder` on every `up` (kept across `reload`),
and writes `policy.json` (schema version 1, devc-sbx-proxy-git).

### Folder mount

`<F>` = the folder's real path. It is mounted **at the same path** in the container, so absolute
`gitdir:` pointers keep working. Discovery walks `<F>` reading files only.

If `<F>` is itself a repo or worktree, it is the only "repo" at the top; otherwise:

```
<F>                                            → <F>                          ro
for each primary repo P under <F> (a dir with a .git directory), and <F> itself if it is one:
  <P>                                          → <P>                          rw
  <P>/.git                                     → <P>/.git                     rw   (mountpoint: no rename/swap)
  <P>/.git/config                              ro
  <P>/.git/hooks                               ro   (created empty on the host first if missing)
  <P>/.git/config.worktree (if present)        ro
for each linked worktree W under <F>, primary P:
  <W>                                          → <W>                          rw
  <W>/.git            (the gitdir: file)       ro
  <P>/.git/worktrees/<name>/gitdir             ro
  <P>/.git/worktrees/<name>/commondir          ro
  <P>/.git/worktrees/<name>/config.worktree (if present) ro
  if P is outside <F>: <P>/.git → <P>/.git rw, with config and hooks ro as above (devc's worktree
  primary mount, `worktreeCommonDirRow`)
```

- A non-repo `<F>` is read-only at its top level: the agent cannot create a repo or worktree beside
  the existing ones (including inside `<repo>.worktrees/`). New repos go in the clones volume.
- `git init` or `git worktree add` inside a writable repo is possible; the audit reports it.

**Refusals** (exit 2, naming the path): a worktree whose `commondir`/`gitdir` do not point back at
each other (the checks in `devc/web/git_repo.ts`); a path containing a comma; `<F>` is `/`, `$HOME`,
or contains `~/.config/devc-sbx` or `~/.cache/devc-sbx`; more than 500 repos + worktrees
(`--max-repos` raises it).

### Clones volume

Mounted at `clones.path`, writable. Empty at first; anyone in the sandbox clones into it
(`git clone https://github.com/<owner>/<repo>`), which goes through the proxy and so obeys the
rules. Kept across `up`/`down`. Never on the host disk.

### Sandbox container

- Built from `image` plus devc-sbx's own features for `agents` and `herdr` (reuse the existing
  `features/agents` and herdr setup where they install cleanly without devc's bridge). devc's
  overlays and the folder's `.devcontainer/` are **not** read.
- Env: `HTTPS_PROXY=HTTP_PROXY=http://devc-sbx-proxy:3128` (and lowercase),
  `NO_PROXY=localhost,127.0.0.1`, `GH_TOKEN=<placeholder>`, `DEVC_SBX_TOKEN=<placeholder>`,
  `DEVC_SBX_CLONES=<clones.path>`.
- CA: the proxy's public cert (`devc-sbx-proxy ca-cert`) at `/etc/devc-sbx/ca.crt` (ro),
  added to the system trust store before any user process runs, plus `NODE_EXTRA_CA_CERTS` to the
  same file. `SSL_CERT_FILE` must **not** point at the bare CA (it would replace the store and break
  tunneled hosts).
- `/etc/gitconfig`: a credential helper for `https://github.com` answering
  `username=x-access-token`, `password=$DEVC_SBX_TOKEN`;
  `url."https://github.com/".insteadOf` for `git@github.com:` and `ssh://git@github.com/`;
  `user.name` / `user.email` from the global config's `"git": { "name", "email" }` when set, else
  the host's own `git config --global --get user.name|user.email` (values only; nothing else of
  the host's git config is copied). Neither found → `up` prints a notice and continues.
- Both proxy variables are set in upper and lower case: git (libcurl) and `gh` (Go) between them
  read `https_proxy`, `HTTPS_PROXY` and `HTTP_PROXY`. Anything that ignores them cannot reach out
  at all (the network is internal), so a tool fails closed rather than bypassing the proxy.
- Agent note: a short file the agents read (for Claude, `~/.claude/CLAUDE.md` in the container)
  saying: new clones go in `$DEVC_SBX_CLONES`; pushes and `gh` go through the proxy, which
  refuses with `devc-sbx: <reason>` — report a refusal, do not work around it.
- Workspace folder: `<F>`.

### Audit

Snapshot `~/.cache/devc-sbx/<id>/git-audit.json`, written at `up` before the sandbox starts:

```json
{
  "version": 1,
  "folder": "<F>",
  "taken": "<RFC3339>",
  "entries": [
    {
      "path": "<abs>",
      "kind": "gitdir|gitfile",
      "config": "<sha256|null>",
      "configWorktree": "<sha256|null>",
      "hooks": { "<name>": "<sha256>" },
      "gitdirPointer": "<text|null>",
      "commondir": "<text|null>",
      "worktrees": { "<name>": { "gitdir": "<text>", "commondir": "<text>" } }
    }
  ]
}
```

- Built by reading files only. The walk covers **every** directory under `<F>` except the insides
  of `.git` directories, plus the `.git` of any primary outside `<F>`; no other skips (a skipped
  `node_modules/` would be a hiding place).
- `devc-sbx audit` output, one line per finding, then a total: `new .git: <path>`,
  `removed .git: <path>`, `changed config: <path>`, `changed hook <name>: <path>`,
  `new hook <name>: <path>`, `changed pointer: <path>`. Exit 0 clean, 4 changed. `--accept`
  rewrites the snapshot.
- `down` runs it after the containers stop and prints findings prominently; they do not block
  `down`, and nothing is deleted. `up` on a folder whose last audit has unaccepted findings prints
  them and continues.

### Profiles, later

Named profiles are deferred (design doc, "Later"). Only `default` exists now, but build so they
drop in without a migration:

- One function resolves the config for a profile name (`"default"` → `config.jsonc`); nothing else
  reads the path.
- Containers carry `devc-sbx.profile=default`; `reload` re-resolves by that label, not by
  assuming `default`.
- The shared clones volume is already named `devc-sbx-default-clones`.
- Do not use `-p` / `--profile` for anything else. `extends` and a `profiles/` directory are not
  read yet; `extends` in `config.jsonc` is an unknown-key error for now.

## Concept boundaries

- devc-sbx resources are never named `devc-…` alone: `devc down`/`devc status` must not pick
  them up, and devc-sbx must not touch devc's containers. Filter by the `devc-sbx.id` label.
- `~/.config/devc-sbx/` vs `~/.config/devc/`: separate. devc's overlays, `bridgeRepoAllow` and
  `--bridge-allow` do not apply.
- The **placeholder** is not the devc-bridge token; the sandbox gets no devc-bridge `gh-*` grants.
- **Freeze** is devc's git protection applied to every repo under the folder, not a new mechanism;
  keep "git protection" for devc's existing per-row feature. The **audit** is new and is neither
  `devc status`'s `protected` check nor git-protect-live-check's mount-table check.
- **Clones volume** (the sandbox's) vs **check clones** (the proxy's, in `devc-sbx-proxy-cache`).

## .gitignore

Nothing new (state lives in `~/.cache/devc-sbx/`).

## Tests

- Config: defaults, each error, `clones.volume` forms (host-path-looking values refused),
  placeholder shape; each shared fixture policy validates.
- Resource naming and labels from a folder path.
- Discovery and mount set over fixture trees: a folder that is a repo; a folder of repos with
  `<repo>.worktrees/`; a worktree folder whose primary is outside; a bare repo; a nested repo;
  mismatched pointers (refused); commas (refused); `$HOME` (refused).
- The merged config: env, mounts (no secrets mount in the sandbox), network, no folder
  `.devcontainer/` read even when present.
- Audit: each finding kind, `node_modules/x/.git` found, clean exits 0, `--accept`.
- End-to-end behind an env flag (`DEVC_SBX_E2E=1`; needs Docker and `gh`, so it is written
  here and skipped, and run by the user as a host check): `up` on a temp folder holding one test
  repo; inside, writing `.git/config`, `.git/hooks/pre-push`, a worktree's `.git` file and its
  `commondir` all fail; `git init` at the folder's top fails; `git clone` of an allowed repo into
  the clones volume works and of an unlisted one prints `devc-sbx:`; an allowed push succeeds
  and a refused one prints `devc-sbx:`; `docker inspect` of the sandbox shows no real token;
  `git init` inside the repo is reported by `down`'s audit.

## Validation

- `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sbx/cli/`.

## Host checks (the user, on the host, after the plan)

- `DEVC_SBX_E2E=1 deno task test` in `devc-sbx/cli/`.
- Manual on a real code folder: `devc-sbx up`, commit and push from a repo and a worktree
  inside, clone another allowed repo into `/clones`, `env | grep -i token` shows only the
  placeholder, `down` reports a clean audit.

## Implementation notes

Implemented unattended (no Docker, no `gh`). Choices made where the plan left one open:

- **devc-core extension** (its own commit): `buildUpArgs` takes `idLabels` (`--id-label`
  pairs) and `parseUpOutcome` is exported (startContainer uses it). The sandbox is started with
  `--id-label devc-sbx.id=<id> --id-label devc-sbx.role=sandbox`, which replaces the CLI's
  own `devcontainer.local_folder`/`config_file` labels, so devc's commands never find it;
  `devc-sbx.folder` and `.profile` go on as `runArgs` labels. Container name
  `devc-sbx-<id>-sandbox`.
- **Devcontainer runner:** devc's own self-exec runner (`devc/devcontainer_selfexec.ts`,
  imported from source; `main.ts` dispatches the hidden `__devcontainer` first). devc-core's Node
  runner needs a `node` binary. The e2e test points the same `devcontainerArgv` at `main.ts`
  (under `deno test` the main module is the test file).
- **Exec path:** devc-core's `dockerExecArgv` (+ `loginShellArgv` for the default shell), with the
  `ContainerInfo` saved at `up` in `~/.cache/devc-sbx/<id>/connection.json` and the live
  container id from `docker ps` by label. `connectionFor` was not used: it re-reads devc's merged
  config for the folder.
- **Merged config:** `mergeConfigs` over a defaults layer (build, Features) and a sandbox layer
  (mounts, env, network, labels), written to `~/.cache/devc-sbx/<id>/devcontainer/` with a
  generated `Dockerfile` (`FROM <image>`, `USER root`, the proxy CA copied into
  `/usr/local/share/ca-certificates` and `update-ca-certificates` at build time — so it is trusted
  before any process runs; an image without that tool fails the build with a message — and
  `mkdir -p <clones.path> && chmod 1777` so a fresh clones volume is writable by any user). The
  build context holds only `Dockerfile`, `ca.crt` and `devcontainer.json`, never `secrets/`.
  `--config` (zero-config mode), `--remove-existing-container`, explicit `workspaceMount` and
  `workspaceFolder`, `--mount-git-worktree-common-dir` not passed (the mount set covers it).
  `mountSpecProblems` checks the mounts before `up`.
- **Env** is `containerEnv` (so every `docker exec` has it with no remoteEnv to re-derive):
  the proxy variables in both cases, `NO_PROXY`/`no_proxy`, `GH_TOKEN`, `DEVC_SBX_TOKEN`,
  `DEVC_SBX_CLONES`, `NODE_EXTRA_CA_CERTS`. `/etc/gitconfig`, the CA (`/etc/devc-sbx/ca.crt`)
  and the agent note are read-only binds of files in the host state dir; the note is mounted at
  `/home/vscode/.claude/CLAUDE.md` (the agents Feature's literal path) only when `claude` is an
  agent. The credential helper answers only `get`. Git identity is per field: the config's
  `git.name`/`git.email`, else the host's `git config --global --get`, run with `-C
  ~/.cache/devc-sbx` so git's start-up repo discovery never lands in a folder the sandbox can
  write.
- **Features:** `ghcr.io/devc-tools/features/agents:0` with `install<Agent>Cli` per `agents`
  (`claude`, `copilot`, `pi`, `opencode`) and `installHerdr`; the devcontainers `node:1` Feature
  when `pi` is listed. No other devc Features (bash-config, git-container-config need devc's
  mounts). The agents Feature declares its own `devc-${devcontainerId}-…` volumes; devc's
  commands do not manage volumes, so they are left as the Feature names them.
- **`up` on a running sandbox** (both containers running) prints "already up" and changes
  nothing; otherwise leftover containers are removed and both are recreated. A failed
  `devcontainer up` leaves the proxy running and says `down` removes it.
- **Proxy start:** CA via a one-shot `docker run --rm devc-sbx-proxy:dev ca-cert` on the cache
  volume; then `docker run -d` on the internal network with alias `devc-sbx-proxy`, then
  `docker network connect bridge`. On a Linux engine that is not Docker Desktop
  (`docker info` OperatingSystem), the proxy runs as `--user <uid>:<gid>` so it can read the 0600
  credential, after a one-shot root `chown -R` of the cache volume; on Docker Desktop the image's
  own user. Rootless Docker and Podman are untested.
- **Files written in place** (same inode): `policy.json` and the token, so the proxy's bind mounts
  see `reload`'s rewrite. `reload` re-resolves `github` and `egress` only, keeps the placeholder,
  refreshes the token, then `docker kill -s HUP`; other settings need `down`/`up`.
- **Discovery** walks directory listings (no symlink followed, nothing skipped except `.git`
  insides and bare repos' insides); an unreadable directory is refused. Beyond the plan's table:
  a `.git` file that is not a worktree (submodule, `--separate-git-dir`) is a "linked" checkout,
  its git dir mounted at its own path and frozen; a bare repo on the read-only top stays read-only
  whole, one inside a repo (or used by a worktree here) is frozen; every
  `<gitdir>/worktrees/*/{gitdir,commondir,config.worktree}` is frozen, including worktrees
  outside the folder (host git follows them too). Extra refusals: a `.git` symlink, a primary
  `.git` with a `commondir`, a `.git` file that does not resolve to a git dir, paths with `"` or a
  control character, outside git dirs that overlap devc-sbx's own dirs. `clones.path` is
  also refused when it overlaps the folder, an outside git dir, `/etc/devc-sbx` or
  `/etc/gitconfig`.
- **Schema check:** a small validator for exactly the keywords `policy.schema.json` uses (unknown
  keyword = error, no dependency), run on every resolved policy and in tests over the shared
  fixtures and `invalid/`; the duplicate-case repo rule is checked by hand (and in the config
  validator, which names the key). Egress hosts are lower-cased.
- **Audit:** hooks are the top-level entries of `hooks/` (a symlink hashed by its target); an
  extra finding kind `removed hook <name>`; a worktree's own dir is not an entry (its common dir's
  `worktrees` map covers it); git dirs reached through a `.git` file are added when outside the
  folder or inside a `.git` (submodules). At `up`, a stored snapshot with findings is reported and
  **kept** (so findings repeat until `audit --accept`); otherwise a fresh one is taken. `down`
  exits 4 when there are findings (after removing everything), 0 with `--accept-audit`. `audit`
  with no snapshot is exit 2 unless `--accept`.
- `status` needs Docker (exit 3 without it). `version` prints `devc-sbx 0.1.0`.
- E2E env: `DEVC_SBX_E2E=1`, `DEVC_SBX_E2E_REPO=<owner>/<repo>` (pushable; a branch
  `devc-sbx-e2e-<random>` is pushed and deleted), optional `DEVC_SBX_E2E_UNLISTED`
  (default `octocat/Hello-World`). It writes its config to a temp home; `docker`/`gh` use the real
  one.

Validation run here: in `devc-sbx/cli/`, `deno fmt --check`, `deno lint`, `deno task check`
clean; `deno task test` 58 passed, 1 ignored (the e2e). devc-core: `deno task check` clean,
`deno task test` 513 passed, 2 failed — the same two fail on the commit before this work in this
container (`default_config_test` materialized config, `git_dirs_test` cliWorktreeMounts vs the
pinned CLI). Smoke-run of `main.ts` here: `init`, `audit --accept`, `version`, refusals (exit 2)
and "Docker is not installed" (exit 3). Host checks not run.

## Outcome

the Deno CLI of devc-sbx
(`devc-sbx/cli/`, on devc-core): `init`, `up [folder]`, `down`, `status`, `audit`,
`reload`, `exec`. One global `~/.config/devc-sbx/config.jsonc` (validated, keys named in
errors) resolved to the proxy's `policy.json` (checked against the shared schema) with a fresh
placeholder; the `gh auth token` in a 0600 file only the proxy mounts. Internal network, proxy
sidecar (built from the checkout when missing), CA trusted at image build, the folder mounted at
its own path (read-only top, each repo and worktree writable, `.git/config`, hooks and worktree
pointers frozen; found by reading files only), clones volume, git metadata audit at `up`/`down`.
The sandbox carries its own `--id-label`s (devc-core's `buildUpArgs` gained `idLabels`), so devc
never sees it; exec goes through devc-core's `dockerExecArgv`. Unit tests over a fake runner (58
pass). Host e2e passed on 2026-12-05 (`DEVC_SBX_E2E=1` against a throwaway repo: 60 pass).
Manual `up` on a folder with a repo and worktree passed 2026-12-05 (clone into `/clones`,
pushes per the rules, placeholder-only `env`, freezes). **Still to run by the user:** a manual
`up` on a real folder (commit and push from a repo and a worktree, clone into `/clones`, only the
placeholder in `env`, clean audit at `down`).
