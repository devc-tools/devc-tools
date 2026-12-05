# devc-sandbox-cli — `devc-sandbox up [folder]`: proxy sidecar, folder mount, clones volume

The Deno CLI of devc-sandbox (design: `.plans/design/devc-sandbox.md`). `devc-sandbox up` in a
folder (cwd by default) resolves the one global config into the proxy's policy file, reads the
host's `gh` token into a credential file, creates an internal network, starts the proxy sidecar
(from devc-sandbox-proxy-git) and the sandbox container on it, mounts the folder with every repo's
git metadata frozen, and gives the sandbox a clones volume. `down` runs a git metadata audit of
the folder. After devc-sandbox-proxy-git.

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
  `.plans/design/devc-sandbox.md`.

## Checklist

- [ ] `devc-sandbox/cli/` Deno package (`deno.json` with `check`, `test`), entry `main.ts`, using
      `@devc-tools/core`
- [ ] Config: read and validate `~/.config/devc-sandbox/config.jsonc`; `devc-sandbox init` writes a
      commented starter
- [ ] Resolve config → `policy.json`; validate against `devc-sandbox/schema/policy.schema.json`
      and the shared fixtures' policies
- [ ] Credential file from `gh auth token`
- [ ] Sandbox id, network, proxy container, proxy cache volume
- [ ] Folder discovery (files only, never git) and the mount set
- [ ] Refusals for folders that cannot be protected
- [ ] Clones volume per `clones` config
- [ ] Sandbox container via devc-core's merged config and devcontainer runner: default image,
      agents, herdr, CA trust, proxy env, git config, agent note
- [ ] Audit snapshot at `up`; `devc-sandbox audit`; audit at `down`
- [ ] `down`, `status`, `reload`, `exec`
- [ ] Image: build `devc-sandbox-proxy:dev` from the checkout when missing
- [ ] `devc-sandbox/README.md` (written for someone new to containers)
- [ ] Profile-ready seams (see "Profiles, later")
- [ ] Tests

## Existing touchpoints

- `devc-core/devcontainer.ts` — `DevcontainerRunner` / `nodeDevcontainerRunner`: runs the embedded
  devcontainer CLI for `up`.
- `devc-core/merged_config.ts`, `devc-core/merge.ts` — how devc layers a merged config under
  `~/.cache/devc/`. devc-sandbox builds its own config the same way, under `~/.cache/devc-sandbox/`,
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
devc-sandbox init                               # write a starter ~/.config/devc-sandbox/config.jsonc (never overwrites)
devc-sandbox up [folder]                        # folder defaults to cwd
devc-sandbox down [folder] [--accept-audit]     # stop and remove containers + network, then audit
devc-sandbox status [folder]                    # containers, folder repos, clones volume, policy summary, audit state
devc-sandbox audit [folder] [--accept]          # compare git metadata with the snapshot
devc-sandbox reload [folder]                    # re-resolve policy + credential, SIGHUP the proxy
devc-sandbox exec [folder] [-- <cmd…>]          # a shell (or cmd) in the sandbox
devc-sandbox version
```

Exit codes: 0 ok; 1 runtime failure; 2 bad arguments, config, or a folder that cannot be protected;
3 Docker or `gh` missing, not running, or not logged in; 4 audit found changes.

### Global config — `~/.config/devc-sandbox/config.jsonc`

The only configuration read. Nothing in the folder is read as configuration.

```jsonc
{
  "github": { "repos": { … }, "unlisted": "refuse" },   // as in devc-sandbox-proxy-git
  "egress": { "mode": "open", "allow": [] },
  "clones": {
    "path": "/clones",                 // container path; absolute, not "/", not inside the folder's target
    "volume": "per-sandbox"            // "per-sandbox" | "shared" | a Docker volume name
  },
  "agents": ["claude"],                // agent CLIs installed in the sandbox
  "herdr": true,
  "image": "mcr.microsoft.com/devcontainers/base:ubuntu"   // default image; features below it
}
```

- `clones.volume`: `per-sandbox` → `devc-sandbox-<id>-clones`; `shared` →
  `devc-sandbox-default-clones` (every sandbox sees the same clones; named for the profile, see
  "Profiles, later"); any other value must match Docker's
  volume-name syntax (`[a-zA-Z0-9][a-zA-Z0-9_.-]*`). A value that looks like a host path (starts
  with `/`, `~` or `.`) is exit 2: clones on the host disk would put a writable `.git` there.
- Unknown keys, a repo key not shaped `owner/repo`, or a `default: true` rule with `*` in `branch`
  → exit 2 naming the key.
- Missing file → exit 2 suggesting `devc-sandbox init`.

### Sandbox id and resources

- `<id>`: first 12 hex of sha256 of the folder's real path.
- Network `devc-sandbox-<id>-int`, created `--internal`.
- Proxy container `devc-sandbox-<id>-proxy`, network alias `devc-sandbox-proxy`, on the internal
  network and the default bridge. Labels `devc-sandbox.id=<id>`, `devc-sandbox.role=proxy`.
- Sandbox container on the internal network only. Labels `devc-sandbox.id=<id>`,
  `devc-sandbox.role=sandbox`, `devc-sandbox.folder=<real path>`, `devc-sandbox.profile=default`
  (both containers carry the profile label).
- Volume `devc-sandbox-proxy-cache` (all sandboxes) at `/var/lib/devc-sandbox` in the proxy.
- Host state `~/.cache/devc-sandbox/<id>/`: `policy.json` (0644), `secrets/github-token` (0600, dir
  0700), `ca.crt`, `git-audit.json`, the merged devcontainer config. Only the proxy mounts
  `policy.json` (ro, `/etc/devc-sandbox/policy.json`) and `secrets/` (ro, `/run/devc-sandbox/`).
  **The sandbox mounts neither.**
- `down` removes the containers and the network, never a volume. `down --volumes` is not offered
  in this plan.

### Policy

Resolution fills defaults, generates a fresh `placeholder` on every `up` (kept across `reload`),
and writes `policy.json` (schema version 1, devc-sandbox-proxy-git).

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
or contains `~/.config/devc-sandbox` or `~/.cache/devc-sandbox`; more than 500 repos + worktrees
(`--max-repos` raises it).

### Clones volume

Mounted at `clones.path`, writable. Empty at first; anyone in the sandbox clones into it
(`git clone https://github.com/<owner>/<repo>`), which goes through the proxy and so obeys the
rules. Kept across `up`/`down`. Never on the host disk.

### Sandbox container

- Built from `image` plus devc-sandbox's own features for `agents` and `herdr` (reuse the existing
  `features/agents` and herdr setup where they install cleanly without devc's bridge). devc's
  overlays and the folder's `.devcontainer/` are **not** read.
- Env: `HTTPS_PROXY=HTTP_PROXY=http://devc-sandbox-proxy:3128` (and lowercase),
  `NO_PROXY=localhost,127.0.0.1`, `GH_TOKEN=<placeholder>`, `DEVC_SANDBOX_TOKEN=<placeholder>`,
  `DEVC_SANDBOX_CLONES=<clones.path>`.
- CA: the proxy's public cert (`devc-sandbox-proxy ca-cert`) at `/etc/devc-sandbox/ca.crt` (ro),
  added to the system trust store before any user process runs, plus `NODE_EXTRA_CA_CERTS` to the
  same file. `SSL_CERT_FILE` must **not** point at the bare CA (it would replace the store and break
  tunneled hosts).
- `/etc/gitconfig`: a credential helper for `https://github.com` answering
  `username=x-access-token`, `password=$DEVC_SANDBOX_TOKEN`;
  `url."https://github.com/".insteadOf` for `git@github.com:` and `ssh://git@github.com/`.
- Agent note: a short file the agents read (for Claude, `~/.claude/CLAUDE.md` in the container)
  saying: new clones go in `$DEVC_SANDBOX_CLONES`; pushes and `gh` go through the proxy, which
  refuses with `devc-sandbox: <reason>` — report a refusal, do not work around it.
- Workspace folder: `<F>`.

### Audit

Snapshot `~/.cache/devc-sandbox/<id>/git-audit.json`, written at `up` before the sandbox starts:

```json
{
  "version": 1, "folder": "<F>", "taken": "<RFC3339>",
  "entries": [
    { "path": "<abs>", "kind": "gitdir|gitfile",
      "config": "<sha256|null>", "configWorktree": "<sha256|null>",
      "hooks": { "<name>": "<sha256>" },
      "gitdirPointer": "<text|null>", "commondir": "<text|null>",
      "worktrees": { "<name>": { "gitdir": "<text>", "commondir": "<text>" } } }
  ]
}
```

- Built by reading files only. The walk covers **every** directory under `<F>` except the insides
  of `.git` directories, plus the `.git` of any primary outside `<F>`; no other skips (a skipped
  `node_modules/` would be a hiding place).
- `devc-sandbox audit` output, one line per finding, then a total: `new .git: <path>`,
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
- Containers carry `devc-sandbox.profile=default`; `reload` re-resolves by that label, not by
  assuming `default`.
- The shared clones volume is already named `devc-sandbox-default-clones`.
- Do not use `-p` / `--profile` for anything else. `extends` and a `profiles/` directory are not
  read yet; `extends` in `config.jsonc` is an unknown-key error for now.

## Concept boundaries

- devc-sandbox resources are never named `devc-…` alone: `devc down`/`devc status` must not pick
  them up, and devc-sandbox must not touch devc's containers. Filter by the `devc-sandbox.id` label.
- `~/.config/devc-sandbox/` vs `~/.config/devc/`: separate. devc's overlays, `bridgeRepoAllow` and
  `--bridge-allow` do not apply.
- The **placeholder** is not the devc-bridge token; the sandbox gets no devc-bridge `gh-*` grants.
- **Freeze** is devc's git protection applied to every repo under the folder, not a new mechanism;
  keep "git protection" for devc's existing per-row feature. The **audit** is new and is neither
  `devc status`'s `protected` check nor git-protect-live-check's mount-table check.
- **Clones volume** (the sandbox's) vs **check clones** (the proxy's, in `devc-sandbox-proxy-cache`).

## .gitignore

Nothing new (state lives in `~/.cache/devc-sandbox/`).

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
- End-to-end behind an env flag (`DEVC_SANDBOX_E2E=1`; needs Docker and `gh`, so it is written
  here and skipped, and run by the user as a host check): `up` on a temp folder holding one test
  repo; inside, writing `.git/config`, `.git/hooks/pre-push`, a worktree's `.git` file and its
  `commondir` all fail; `git init` at the folder's top fails; `git clone` of an allowed repo into
  the clones volume works and of an unlisted one prints `devc-sandbox:`; an allowed push succeeds
  and a refused one prints `devc-sandbox:`; `docker inspect` of the sandbox shows no real token;
  `git init` inside the repo is reported by `down`'s audit.

## Validation

- `deno fmt --check`, `deno lint`, `deno task check`, `deno task test` in `devc-sandbox/cli/`.
## Host checks (the user, on the host, after the plan)

- `DEVC_SANDBOX_E2E=1 deno task test` in `devc-sandbox/cli/`.
- Manual on a real code folder: `devc-sandbox up`, commit and push from a repo and a worktree
  inside, clone another allowed repo into `/clones`, `env | grep -i token` shows only the
  placeholder, `down` reports a clean audit.

## Implementation notes
