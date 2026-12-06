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
- **Nothing in the folder configures it.** Settings live only in
  `~/.config/devc-sbx/config.jsonc` on your computer, which the sandbox cannot see.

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
devc-sbx init          # writes ~/.config/devc-sbx/config.jsonc
# edit it: list the GitHub repos the agent may use (see below)
cd ~/code/my-project
devc-sbx up            # start the sandbox for this folder
devc-sbx exec          # open a shell inside it; run your agent there (e.g. `claude`)
devc-sbx down          # stop it and check your repos' git settings
```

## The config file

`~/.config/devc-sbx/config.jsonc` is the only file devc-sbx reads. It applies to every
sandbox. Comments are allowed.

```jsonc
{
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
  },
  "egress": {
    "mode": "open", // "allowlist": only GitHub and "allow" hosts
    "private": "deny", // never your machine or local network; "allow" opens them
    "allow": [], // e.g. "registry.npmjs.org", "host.docker.internal:5432" (an exception)
    "deny": [] // always refused, e.g. "*.example.net", "metrics.example.org:443"
  },
  "clones": { "path": "/clones", "volume": "per-sandbox" },
  "agents": ["claude"], // any of "claude", "copilot", "pi", "opencode"
  "herdr": true, // the Herdr terminal multiplexer
  "git": { "name": "Your Name", "email": "you@example.com" }, // optional
  "image": "mcr.microsoft.com/devcontainers/base:ubuntu" // optional
}
```

- **Always installed:** git and the GitHub CLI (`gh`). `gh` is given the stand-in token, so its
  calls go through the proxy too. The GitHub API is refused for now, so `gh` commands that use it
  (nearly all of them, `gh pr` and `gh issue` among them) fail with a `devc-sbx:` message. That
  includes `gh repo clone`, which looks the repo up through the API before cloning: until the API
  opens, clone with `git clone https://github.com/<owner>/<repo>`.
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

## Commands

```
devc-sbx init                               write a starter config (never overwrites)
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

`reload` applies `github` and `egress` changes to a running sandbox. Changes to agents, Herdr,
git identity, image or clones need `down` and `up`.

## The folder

The folder is mounted at its own path in the sandbox. It can be one repo, or a folder holding many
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

- `~/.config/devc-sbx/config.jsonc` — your settings.
- `~/.cache/devc-sbx/<id>/` — one sandbox's state: the resolved rules (`policy.json`), your
  token (`secrets/github-token`, readable only by you, seen only by the proxy), the proxy's
  certificate, the audit snapshot and the generated container config. `<id>` comes from the
  folder's path.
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
