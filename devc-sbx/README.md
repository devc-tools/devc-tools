# devc-sbx

A safe place to let a coding agent work on your code. `devc-sbx up` starts a sandbox — a
container, which is like a small separate computer running on yours — around one folder. The
agent can edit the files in that folder, run commands and use git and GitHub, but:

- **It never holds your GitHub credential.** It gets a stand-in token that only works through a
  proxy devc-sbx runs beside it. The proxy holds your real token and uses it only for what your
  rules allow: fetching the repos you list, and pushing to the branches you list.
- **It cannot plant code your own git would run.** Every repo's `.git/config` and `.git/hooks`
  are read-only inside the sandbox, and when you stop it, devc-sbx checks that none of your
  repos' git settings changed.
- **Nothing in the folder configures it.** Settings live only in `~/.config/devc-sbx/` on your
  computer (`config.jsonc`, and optionally your own devcontainer settings in `devc.jsonc`), which
  the sandbox cannot see.

You do not need to know Docker or devcontainers to use it.

## What you need

- **Docker Desktop** (or Docker on Linux), installed and running:
  <https://www.docker.com/products/docker-desktop/>.
- **The GitHub CLI**, logged in: install it from <https://cli.github.com>, then run
  `gh auth login` once. devc-sbx reads your token from it each time a sandbox starts.
- **Deno**, to run devc-sbx from this repo: <https://deno.com>.

To run it as `devc-sbx`, add an alias from a checkout of this repo:

```sh
alias devc-sbx="deno run --allow-run --allow-read --allow-write --allow-env --allow-sys --allow-net $PWD/devc-sbx/cli/main.ts"
```

If you already source `scripts/bash_aliases.sh` for this repo's other tools, it defines
`devc-sbx2`, the same command run from source.

The first `up` also builds the proxy (a small program in a container image) from
`devc-sbx/proxy/`, which takes a minute or two. The image is labelled with a hash of its source
(`devc-sbx/proxy/` and `devc-sbx/schema/policy.schema.json`); `up` rebuilds it whenever the
checkout's source no longer matches.

## Quick start

```sh
devc-sbx init          # writes ~/.config/devc-sbx/config.jsonc and devc.jsonc
# edit it: list the GitHub repos the agent may use under services.github (see below)
cd ~/code/my-project
devc-sbx up            # start the sandbox for this folder
devc-sbx exec          # open a shell inside it; run your agent there (e.g. `claude`)
devc-sbx down          # stop it and check your repos' git settings
```

## The config file

`~/.config/devc-sbx/config.jsonc` holds devc-sbx's settings; your own devcontainer settings go in
[the user devcontainer file](#your-own-devcontainer-settings-devcjsonc) beside it. Both apply to
every sandbox. Comments are allowed.

The file has two parts: the **sandbox** settings first (alphabetical, except `unsafe`, which is
last on purpose: each entry weakens the sandbox), then **`services`**, one block per service
whose credential the proxy holds (`github` first). `devc-sbx init` writes a commented starter in
this order.

```jsonc
{
  // ---- Sandbox ----
  "agents": ["claude"], // any of "claude", "copilot", "pi", "opencode"
  "clones": { "path": "/clones", "volume": "per-sandbox" },
  "egress": {
    "mode": "open", // "allowlist": only GitHub and "allow" hosts
    "private": "deny", // never your machine or local network; "allow" opens them
    "allow": [], // e.g. "registry.npmjs.org", "host.docker.internal:5432" (an exception)
    "deny": [] // always refused, e.g. "*.example.net", "metrics.example.org:443"
  },
  "git": { "name": "Your Name", "email": "you@example.com" }, // optional
  "herdr": true, // the Herdr terminal multiplexer
  "image": "mcr.microsoft.com/devcontainers/base:ubuntu", // optional
  "workspace": { "target": "/workspaces" }, // the default; "host": the folder at its own path
  "unsafe": [], // optional; see "Lifting a refusal" below

  // ---- Services ----
  "services": {
    "github": {
      "repos": {
        "your-name/your-repo": {
          "push": [
            { "branch": "*", "force": true }, // any branch except the default one
            { "branch": "main", "default": true } // the default branch needs its own rule
          ],
          "tags": [{ "tag": "v*" }], // create tags; "force"/"delete" to move/remove
          "workflows": false // true: allow pushing new workflow and local action files
        },
        "your-name/other-repo": {} // fetch only, no pushes
      },
      "unlisted": "refuse" // or "anonymous": public repos not listed can be cloned
    }
  }
}
```

**Upgrading an older config:** a top-level `"github"` block now goes under
`"services": { "github": … }` with the same contents, and `"paths": { "target": … }` is now
`"workspace": { "target": … }`. `up` refuses the old keys (exit 2) and says where each went;
nothing is moved for you. Without a `workspace` key the folder is now at `/workspaces` (it used to
be at its own path): add `"workspace": { "target": "host" }` to keep that (see
[the workspace](#where-the-folder-is-in-the-sandbox-workspace)).

- **Always installed:** git and the GitHub CLI (`gh`). `gh` is given the stand-in token, so its
  calls go through the proxy too. The GitHub API is refused for now, so `gh` commands that use it
  (nearly all of them, `gh pr` and `gh issue` among them) fail with a `devc-sbx:` message. That
  includes `gh repo clone`, which looks the repo up through the API before cloning: until the API
  opens, clone with `git clone https://github.com/<owner>/<repo>`.
- **`services.github`**: the GitHub repos the sandbox may use, with their rules, and what
  happens to repos not listed (`"unlisted"`).
- **Push rules.** No rules means no pushes. `*` matches any characters, `/` included. A branch
  with no matching rule is refused. Your repo's default branch (usually `main`) is only matched by
  a rule naming it with `"default": true`, so `*` never lets the agent push to it. `"force": true`
  allows rewriting history (a non-fast-forward push); `"delete": true` allows deleting the branch.
- **Workflow files.** GitHub runs a pushed commit's own `.github/workflows/` files, and the local
  actions under `.github/actions/` they use, with your repo's secrets, on any branch. So by
  default (`"workflows": false`) a push (branch or tag) is refused when it brings a version of a
  file there that is neither the default branch's nor the one the ref already has on GitHub. A
  branch can keep a workflow change you pushed yourself, and pick up the default branch's. Set
  `"workflows": true` on a repo to allow such pushes.
- **Refusals** reach the agent as git errors starting `devc-sbx:`, e.g.
  `! [remote rejected] main -> main (devc-sbx: main is the default branch of …)`.
- **`egress`** is about every other website. `"open"` lets the sandbox reach them (never with your
  GitHub token); `"allowlist"` allows only GitHub and the hosts in `"allow"`. Entries in
  `"allow"` and `"deny"` are a host — `"example.com"`, `"*.example.com"`, `"10.0.0.5"`,
  `"[fd00::5]"` — optionally with a port: `"example.com:8443"`. No port means every port.
  - **Your machine and local network are refused** (`"private": "deny"`, the default): your Mac
    or PC through Docker (`host.docker.internal`), the Docker networks and other containers, your
    LAN (`10.x`, `172.16–31.x`, `192.168.x`, IPv6 local addresses), carrier-grade NAT and cloud
    metadata (`169.254.169.254`). The check is on the address actually connected to, so a name
    that resolves there (now or later) is refused too. The refusal says what to add, e.g.
    `devc-sbx: host.docker.internal is the Docker host or this machine; add
    "host.docker.internal:8000" to egress.allow to open it`.
  - **Exceptions:** an `"allow"` entry with an exact host **and** a port, such as
    `"host.docker.internal:5432"`, opens that one host and port (in either mode). Entries with
    `*.` or without a port never open a private address. `"private": "allow"` opens them all.
  - **Never reachable**, whatever the settings: loopback (`localhost`, `127.x`, `::1`: inside the
    proxy's container that is the proxy itself), `0.0.0.0`, multicast and broadcast.
  - **`"deny"`** refuses its entries in any mode, before anything else. It cannot name
    `github.com`, `api.github.com` or `uploads.github.com` (the repo rules govern those).
- **`clones`**: where the agent can clone other repos. It is a Docker volume, not a folder on your
  disk, so a cloned repo's git settings can never be run by your own git. `"per-sandbox"` gives
  each folder its own; `"shared"` one for all sandboxes; any other value names a volume.
- **`git`**: the name and email for commits made in the sandbox. Without it, your own git config's
  `user.name` and `user.email` are used.

A mistake in the file stops `up` with a message naming the setting.

## Your own devcontainer settings: `devc.jsonc`

For the usual devcontainer knobs — Features (e.g. Docker inside the sandbox), extra mounts,
`postCreateCommand`, `remoteUser`, VS Code customizations, a Claude login shared by every sandbox —
write a devcontainer.json-style file at `~/.config/devc-sbx/devc.jsonc` (`devc-sbx init` writes a
commented one). It is added to every sandbox, between devc-sbx's own defaults and the sandbox's
own settings, which always win.

- **One file.** devc-sbx looks for `devc.jsonc`, `devc.json`, `devcontainer.jsonc` and
  `devcontainer.json` in `~/.config/devc-sbx/`; with more than one, `up` stops and asks you to
  keep one. An empty or comment-only file adds nothing. `devc-sbx status` names the file in use.
- **devcontainer.json keys only.** devc's own settings (`baselineFeatures`, `gitProtect`,
  `bridgeClientMount`, `$replace`) are refused: devc-sbx does not read devc's settings or its
  `~/.config/devc/` files, and never the folder's `.devcontainer/`.
- **`${localWorkspaceFolder}` is the sandboxed folder**, which the agent can write. Keep files
  this file points at (a seccomp profile, a script) in `~/.config/devc-sbx/` and reference them as
  `${localEnv:HOME}/.config/devc-sbx/…`.
- **Bind mount sources must exist.** `up` stops before starting anything when one does not, and
  says what to create; devc-sbx never creates them for you.
- `reload` does not re-read this file (nor `unsafe`): changes take `down` and `up`.

### A Claude home shared by every sandbox

By default each sandbox has its own `~/.claude` (a Docker volume), so you log in to Claude once per
sandbox. To log in once for all of them, mount a host folder **as** `~/.claude`:

```sh
mkdir -p ~/.config/devc-sbx/claude
```

```jsonc
{
  "mounts": [
    "type=bind,source=${localEnv:HOME}/.config/devc-sbx/claude,target=/home/vscode/.claude"
  ]
}
```

Your mount replaces the per-sandbox volume on that path. Use a **sandbox-only** folder like this
one, not devc's `~/.config/devc/.claude`: an agent in the sandbox can write hooks, status line
commands, skills and settings into its Claude home, and those would then run in your less
restricted devc containers. devc-sbx's note to the agent is at `/etc/claude-code/CLAUDE.md`
(Claude Code reads it in addition to `~/.claude/CLAUDE.md`), so it never covers your own.

### Example: Docker inside the sandbox (podman-as-docker)

Copy the Feature's [`seccomp-podman.json`](../features/podman-as-docker/seccomp-podman.json) to
`~/.config/devc-sbx/`, then:

```jsonc
{
  "features": { "ghcr.io/devc-tools/features/podman-as-docker:0": {} },
  "runArgs": [
    "--security-opt",
    "seccomp=${localEnv:HOME}/.config/devc-sbx/seccomp-podman.json",
    "--device=/dev/net/tun" // only for private nested networking; see the Feature's README
  ]
}
```

Images pull through the proxy like any other download. See
[features/podman-as-docker](../features/podman-as-docker/README.md) for what it costs.

### What is refused

These would silently undo the sandbox, so `up` stops (exit 2) and names the file (or the Feature
that declared it) and the setting. They are checked in your file and again in the devcontainer
CLI's merged configuration, which adds what Features and the image declare.

| Refused                                                                                                                                                                                | Lifted by `unsafe` |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `runArgs` `--network` / `--net` (any form)                                                                                                                                             | `"network"`        |
| `runArgs` `--privileged`; `"privileged": true`                                                                                                                                         | `"privileged"`     |
| `--cap-add` / `capAdd` with `SYS_ADMIN` or `ALL`                                                                                                                                       | `"sys-admin"`      |
| A mount of the Docker or Podman socket, or of `/`, `/var`, `/var/run` or `/run`                                                                                                        | `"docker-socket"`  |
| A mount of `~/.config/devc-sbx` (or a folder holding it), of `config.jsonc`, the user file or `profiles` in it, or of anything in `~/.cache/devc-sbx`                                  | never              |
| A mount source devc-sbx cannot resolve (a variable left, a relative path)                                                                                                              | never              |
| `GH_TOKEN`, `DEVC_SBX_*`, the proxy variables (any case), `NODE_EXTRA_CA_CERTS` in `containerEnv`, `remoteEnv` or `-e`; `--env-file`                                                   | never              |
| `image`, `build`, `dockerFile`, `context`, `workspaceMount`, `workspaceFolder`, `dockerComposeFile`, `service`, `runServices`; `--name`; `devc-sbx.*` labels, also in a `--label-file` | never              |
| A mount on the folder, a repo, the clones path, inside any `.git`, or on `/etc/devc-sbx`, `/etc/gitconfig`, `/etc/claude-code`                                                         | never              |

A `--label-file` is read on your computer (its path substituted as mount sources are) and refused
when it sets a `devc-sbx.*` label, or when it cannot be read and so cannot be checked.

Everything else passes: `securityOpt` and `--security-opt` of any value, other capabilities
(`NET_ADMIN`), other mounts (a `node_modules` volume inside a repo is fine), Features, lifecycle
commands (`initializeCommand` runs on your computer, from a file only you write), `remoteUser`,
`containerUser`, `customizations`, `forwardPorts`. Subfolders of `~/.config/devc-sbx` other than
the files above, such as `claude/`, may be mounted.

### Lifting a refusal: `unsafe`

```jsonc
// in config.jsonc
"unsafe": ["docker-socket"]
```

Each value lifts one refusal from the table: `"network"` (the sandbox can bypass the proxy),
`"privileged"` (it can take over the Docker host), `"sys-admin"` (it can remount and escape more
easily), `"docker-socket"` (it controls Docker on your computer and can read your credentials).
While any is set, `up` and `status` print, every time:

```
devc-sbx: WARNING: sandbox protections are off (config "unsafe"): docker-socket (the sandbox controls Docker on this machine and can read your credentials)
```

### Risky settings: warned, not refused

These weaken the sandbox but have real uses, so they pass, and `up` (also when the sandbox is
already up) and `status` name each one every run:

```
devc-sbx: WARNING: the user devcontainer weakens the sandbox: --pid=host (the sandbox sees and can signal this machine's processes)
```

- `runArgs` `--pid=host`, `--userns=host`, `--ipc=host`, `--uts=host`, `--cgroupns=host`,
  `--volumes-from`;
- `--device` other than `/dev/net/tun` and `/dev/fuse` (also a device a Feature declares, named
  `[Feature <id>]`);
- a mount whose source is a git repo or holds one, naming the repo: `mount <source> (is the git
  repo <repo>: its git metadata is writable, no freezes)` or `(contains the git repo <repo>: …)`,
  where that repo's git settings and hooks are writable in the sandbox, with no freezes and no
  audit. A mount inside a repo (a home directory that is a dotfiles repo, say) gives no warning:
  only that repo's working tree is reachable, and changes there show in `git diff`.

## Commands

```
devc-sbx init                               write starter config.jsonc and devc.jsonc (never overwrites)
devc-sbx up [folder] [--max-repos N]        start the sandbox (folder: here by default)
devc-sbx down [folder] [--accept-audit]     stop and remove it, then check git settings
devc-sbx status [folder]                    what is running, repos, clones, rules, audit
devc-sbx audit [folder] [--accept]          check git settings against the snapshot
devc-sbx reload [folder]                    apply changed repo rules and a new gh login
devc-sbx exec [folder] [-- command…]        a shell (or a command) in the sandbox
devc-sbx version
```

Exit codes: 0 ok; 1 something failed; 2 bad arguments, config, or a folder that cannot be
protected; 3 Docker or `gh` missing, not running, or not logged in; 4 the audit found changes.

`reload` applies `services.github` and `egress` changes to a running sandbox. Changes to agents,
clones, git identity, Herdr, image, `workspace`, `unsafe` or `devc.jsonc` need `down` and `up`.

## The folder

The folder is mounted at `/workspaces` in the sandbox (or at another path you pick, or at its own
path, see [below](#where-the-folder-is-in-the-sandbox-workspace)). It can be one repo, or a folder holding many
repos and their worktrees (`my-repo.worktrees/feature`). devc-sbx finds every repo in it by
reading files — it never runs git on your computer in a folder the sandbox could change.

- If the folder is a repo (or a worktree), it is writable.
- Otherwise its top level is **read-only**, and each repo and worktree in it is writable. The agent
  cannot create new repos beside yours; it clones into `/clones` instead.
- In each repo, `.git/config`, `.git/hooks` and the worktree link files are read-only. Commits,
  branches, fetches and pushes all work.

`up` refuses (exit 2, naming the path): `/`, your home folder, a folder holding devc-sbx's
own files, a path with a comma, a `.git` that is a link, a worktree whose link files do not
point at each other (`git worktree repair` fixes it), and more than 500 repos and worktrees
(`--max-repos` raises the limit).

### Where the folder is in the sandbox: `workspace`

```jsonc
"workspace": { "target": "/workspaces" } // the default; "host": the folder at its own path
```

- **A path** (`"/workspaces"`, the default): the folder you run `up` in is mounted at the
  target, and everything in it at `<target>/<its path in the folder>`. `up` in `~/code-sbx`
  holding `aaa`, `aaa.worktrees/x`, `tools/bbb` and `tools/bbb.worktrees/y` gives
  `/workspaces/aaa`, `/workspaces/aaa.worktrees/x`, `/workspaces/tools/bbb` and
  `/workspaces/tools/bbb.worktrees/y`; the shell starts in `/workspaces`. `/workspaces` is where
  devc mounts projects, so agents that key their sessions by folder (Claude Code does) see the
  same paths in a sandbox and in a devc container.
- **`"host"`**: the folder, its repos and worktrees are at the same paths as on your computer
  (`/Users/you/code-sbx/aaa`). Works with any repo layout, including git's default absolute
  worktree links.

Every repo and worktree is found, frozen and audited the same way in both.

The target must be an absolute path without `//`, `.` or `..` (a trailing `/` is dropped), with
no comma, quote or control character, and not `/` or under `/bin`, `/boot`, `/dev`, `/etc`,
`/home`, `/lib*`, `/opt`, `/proc`, `/root`, `/run`, `/sbin`, `/sys`, `/tmp`, `/usr` or `/var`
(the container's own trees, the sandbox user's home and devc-sbx's own files). It must not
overlap `clones.path`. Any other string than an absolute path or `"host"` is refused.

A target (the default included) needs **relative worktree links**, since your computer's paths
do not exist in the sandbox. git writes absolute ones by default; switch a repo with
`git worktree repair --relative-paths` (git 2.48 or later; `git config worktree.useRelativePaths
true` for new worktrees), or set `"workspace": { "target": "host" }`. With a target, `up` refuses
(exit 2, naming the worktree and the file, and suggesting both fixes): a worktree or submodule in
the folder whose `.git` link, `gitdir` or `commondir` file holds an absolute path, and a git dir
outside the folder (a worktree's main repo or a submodule's git dir) — it has no place under the
target; run `up` in a folder that holds both, or use `"host"`. `up` and `status` print where the
folder is in the sandbox; `status` also says when the running sandbox was started with another
layout (`down` and `up` apply it). The audit and the clones volume are the same either way.

## The audit

When a sandbox starts, devc-sbx records every repo's git settings, hooks and links. When it
stops, it compares them and prints each change:

```
new .git: /Users/me/code/app/vendor/x/.git
changed hook pre-push: /Users/me/code/app/.git
```

A change means something in the sandbox (or you, meanwhile) made or altered a repo's git setup.
Look at it before running git in that repo on your computer — git settings and hooks can run
programs. When you are satisfied, `devc-sbx audit --accept` records the current state. Until
then, every `audit` and `up` reports the changes again.

## What is where

- `~/.config/devc-sbx/config.jsonc` — your settings; `devc.jsonc` — your devcontainer settings.
- `~/.cache/devc-sbx/<id>/` — one sandbox's state: the resolved rules (`policy.json`), your
  token (`secrets/github-token`, readable only by you, seen only by the proxy), the proxy's
  certificate, the audit snapshot, the risky settings found at the last `up` (`warnings.json`)
  and the generated container config. `<id>` comes from the folder's path.
- Docker: containers `devc-sbx-<id>-proxy` and `devc-sbx-<id>-sandbox`, network
  `devc-sbx-<id>-int` (no route to the internet; only the proxy has one, and it listens only on
  this network, not on the default one it uses to reach the internet), volumes
  `devc-sbx-proxy-cache` (the proxy's certificate and its own copies of your repos, used to
  check pushes) and the clones volume. `down` removes containers and the network, never volumes.

## Tests

```sh
cd devc-sbx/cli
deno fmt --check && deno lint && deno task check && deno task test
```

The unit tests need no Docker or `gh`: they run against a fake. The end-to-end test needs both and
a GitHub repo you can push to; it pushes a branch named `devc-sbx-e2e-<random>` and deletes
it:

```sh
DEVC_SBX_E2E=1 DEVC_SBX_E2E_REPO=<owner>/<repo> deno task test
```

The proxy is documented in [proxy/README.md](proxy/README.md).
