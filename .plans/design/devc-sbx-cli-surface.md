# devc-sbx CLI surface (target)

The target input and output of each command. Lines marked `# stderr` go to stderr. `# exit N`
gives the exit code when it is not 0.

Examples use two sandboxes:

- `default`: volume mode, started with `devc-sbx up`.
- `acme`: bind mode on `/Users/ana/code/acme`, which holds the repos `api` and `web` and one
  worktree of `api`. Started with `devc-sbx up ~/code/acme`.

## Sandboxes and names

```
devc-sbx up                      # volume sandbox "default": nothing of this machine mounted
devc-sbx up ~/code/acme          # bind sandbox "acme" (named after the folder)
devc-sbx up . --name acme-2      # bind sandbox "acme-2"
devc-sbx up --name scratch       # volume sandbox "scratch"
```

- A sandbox is identified by its name. Its containers, network and volumes are
  `devc-sbx-<name>-…`, and its Herdr machine is `devc-sbx-<name>`.
- Without `--name`: a volume sandbox is `default`, and a bind sandbox is named after the folder
  (lowercased, with characters other than `a-z0-9.-` turned into `-`).
- The mode is fixed when the sandbox is created. Running `up` again without a PATH restarts it as
  it was.
- Other commands take `[NAME]`. Without a NAME, they use the bind sandbox whose folder holds the
  current folder, and `default` otherwise.

## Help

```
$ devc-sbx --help                    # also -h, help
devc-sbx — a sandbox for coding agents; a proxy holds the credentials for the services
they use (GitHub, Jira, Claude) and applies your rules to every request

Usage: devc-sbx <command> [options]

Commands:
  init                                write starter config files to ~/.config/devc-sbx/
  up      [PATH] [--name NAME]
                                      start a sandbox, or bring a running one in line with the config
                                      (PATH: mount that folder; none: a volume of its own)
  build   [PATH] [--name NAME]
                                      rebuild a sandbox (up, replacing a running one)
  clone   [NAME]                      clone the repos in workspace.repos a sandbox lacks
  down    [NAME]                      stop a sandbox (its volumes and state are kept)
  rm      [NAME] [--yes]              remove a sandbox with its volumes and state
  status  [NAME]                      show a sandbox, its workspace and its policy
  ls                                  list sandboxes
  policy  [SERVICE] [--name NAME] [--config] [--json]
                                      show the rules the proxy enforces (SERVICE: every
                                      group it has, the applied ones marked)
  exec    [NAME] [-- cmd…]            open a shell (or run a command) in a sandbox
  pull                                get the proxy image this devc-sbx uses
  version                             print the version (also --version)

Options for every command:
  -h, --help                          show the command's help

NAME defaults to the sandbox for the current folder, else "default".
Run "devc-sbx help <command>" or "devc-sbx <command> --help" for details.

Exit codes: 0 ok, 1 failure, 2 bad arguments, config or folder,
3 Docker or gh missing, not running or not logged in.
```

```
$ devc-sbx start
devc-sbx: unknown command "start"                                    # stderr
Usage: devc-sbx <command> [options]                                  # stderr
Run "devc-sbx --help" for the list of commands.                      # stderr
                                                                     # exit 2
$ devc-sbx up --force
devc-sbx: unknown option "--force" for up                            # stderr
Usage: devc-sbx up [PATH] [--name NAME]                              # stderr
Run "devc-sbx up --help" for details.                                # stderr
                                                                     # exit 2
```

```
$ devc-sbx init --help
Usage: devc-sbx init

Writes starter files to ~/.config/devc-sbx/ and never overwrites one that exists:
  config.jsonc   the services the sandbox may use (GitHub repos, Jira, Claude) and their
                 rules, egress, agents, workspace (target, maxRepos), herdr
  devc.jsonc     your own devcontainer additions (Features, mounts, settings)

$ devc-sbx up --help
Usage: devc-sbx up [PATH] [--name NAME]

Starts a sandbox. Without PATH, its workspace is a Docker volume of its own and nothing
on this machine is mounted. With PATH, that folder is mounted read-write as the
workspace; the git settings of its repos are made read-only.

If the sandbox is already running, brings it in line with the config: service rules
and credentials are applied to the running proxy, and its Herdr machine is added again
if it is missing. Changes that need a new container are listed; "devc-sbx build"
applies them.

Options:
  --name NAME      the sandbox's name (default: the folder's name with PATH,
                   "default" without); its Herdr machine is devc-sbx-NAME

Needs Docker running, and "gh auth login" for GitHub.

$ devc-sbx build --help
Usage: devc-sbx build [PATH] [--name NAME]

Like up, but replaces a running sandbox. Use it after changing agents, git, image,
workspace target, services added or removed, or devc.jsonc, or after adding or removing
repos in a mounted folder.

$ devc-sbx down --help
Usage: devc-sbx down [NAME]

Stops a sandbox and removes its containers. Volumes and state are kept;
"devc-sbx up" starts it again.

$ devc-sbx rm --help
Usage: devc-sbx rm [NAME] [--yes]

Removes a sandbox with its volumes, state and Herdr machine, after listing them and
asking. A mounted folder is never touched.

Options:
  --yes   do not ask (required when not run from a terminal)

$ devc-sbx status --help
Usage: devc-sbx status [NAME]

Shows a sandbox's containers, workspace, repos and policy, and anything in the config it
does not match yet.

$ devc-sbx ls --help
Usage: devc-sbx ls

Lists every sandbox on this machine: name, mode, state and workspace.

$ devc-sbx policy --help
Usage: devc-sbx policy [SERVICE] [--name NAME] [--config] [--json]

Shows the rules the sandbox's proxy enforces, in each API's own terms: per service, the
groups applied with their methods and paths, GraphQL fields and git rules; then egress.
With SERVICE (github, claude, jira, egress or one of your own services), every group
that service has, each with what it lets the agent do and its rules, the applied ones
marked ✓. The proxy prints the rules: a running sandbox's, else its image's from the
policy last applied.

Options:
  --name NAME   the sandbox (default: the one for the current folder, else "default")
  --config      the rules config.jsonc would give at "devc-sbx up", without a sandbox;
                reads no credential
  --json        the rules as JSON: every group of every service, "applied" flagged

Needs Docker running.

$ devc-sbx exec --help
Usage: devc-sbx exec [NAME] [-- cmd…]

Opens a login shell in a sandbox. With "-- cmd…", runs cmd and exits with its exit code.
```

## init

```
$ devc-sbx init
Wrote /Users/ana/.config/devc-sbx/config.jsonc
Wrote /Users/ana/.config/devc-sbx/devc.jsonc

  edit config.jsonc     list the services the sandbox may use
  devc-sbx up           then start a sandbox

$ devc-sbx init
Kept  /Users/ana/.config/devc-sbx/config.jsonc (exists)
Wrote /Users/ana/.config/devc-sbx/devc.jsonc

  devc-sbx up           start a sandbox

$ devc-sbx init
Kept  /Users/ana/.config/devc-sbx/config.jsonc (exists)
Kept  /Users/ana/.config/devc-sbx/devc.jsonc (exists)
devc-sbx: nothing written; edit the files in /Users/ana/.config/devc-sbx/ instead   # stderr, exit 2
```

## up

`up` prints what happened and what needs you. The full policy, mounts and services are in
`status`.

Volume (the default):

```
$ devc-sbx up
Building the proxy image (first run only)…                           # stderr
Starting the sandbox…                                                # stderr
  … devcontainer build log …                                         # stderr
Up: default
  volume devc-sbx-default-workspace at /workspaces (empty)
  services: github (2 repos), claude
  herdr: added as devc-sbx-default

  devc-sbx exec         open a shell
  devc-sbx exec -- git clone https://github.com/acme/api /workspaces/api
                        clone a repo into it
```

Bind, with a frozen extra mount from devc.jsonc:

```
$ devc-sbx up ~/code/acme
Starting the sandbox…                                                # stderr
Up: acme
  bind ~/code/acme at /workspaces · 2 repos, 1 worktree frozen
  mount ~/work/web at /workspaces/web · 1 repo frozen
  services: github (2 repos), claude, jira (issue.read, comment.add)
  herdr: added as devc-sbx-acme

  devc-sbx exec acme    open a shell
  devc-sbx status acme  rules, mounts and services in full
```

Claude not configured (left out of `services:`), the Herdr machine updated after a rebuild:

```
$ devc-sbx up --name scratch
Up: scratch
  volume devc-sbx-scratch-workspace at /workspaces
  services: github (2 repos)
  herdr: updated devc-sbx-scratch

  devc-sbx exec scratch
                        open a shell
```

### Names and modes

```
$ devc-sbx up --name acme            # acme exists (bind): restarted as it was
Up: acme
  bind ~/code/acme at /workspaces · 2 repos, 1 worktree frozen
  …

$ devc-sbx up ~/other/acme
devc-sbx: sandbox "acme" mounts /Users/ana/code/acme; use --name for another sandbox           # exit 2

$ devc-sbx up . --name default       # default exists (volume)
devc-sbx: sandbox "default" is a volume sandbox; "devc-sbx rm default" first, or pick another name   # exit 2
```

### Herdr

`herdr` in config.jsonc: `"prompt"` (default) | `"auto"` | `"off"`.

```
$ devc-sbx up                        # "herdr": "prompt"
Up: default
  …
Add this sandbox to Herdr as devc-sbx-default? [Y/n] y
  herdr: added as devc-sbx-default

  devc-sbx exec         open a shell

$ devc-sbx up                        # "herdr": "prompt", answered n (asked again at the next up)
Up: default
  …
Add this sandbox to Herdr as devc-sbx-default? [Y/n] n

  devc-sbx exec         open a shell
  hc machine add --name devc-sbx-default --install --via '/usr/local/bin/devc-sbx exec default -- sh -c'
                        add it to Herdr

$ devc-sbx up                        # "herdr": "off": the same hint, no question
$ devc-sbx up                        # "herdr": "auto": "herdr: added as devc-sbx-default", no question
```

### Already running

`up` brings the sandbox in line with the config and prints only what it changed.

```
$ devc-sbx up                        # nothing changed
Already up: default

$ devc-sbx up                        # repo rules changed in config.jsonc
Already up: default
  policy updated: acme/api now pushes feature/*, release/*

$ devc-sbx up                        # a credential changed
Already up: default
  credential updated: jira

$ devc-sbx up                        # after an upgrade that changed the proxy
Already up: default
  proxy replaced: ghcr.io/devc-tools/devc-sbx-proxy:src-3f2a9c01d4e5b6a7 → ghcr.io/devc-tools/devc-sbx-proxy:src-8b1e04c2f97a5d36

$ devc-sbx up                        # the Herdr machine is missing; "herdr": "prompt"
Already up: default
Add this sandbox to Herdr as devc-sbx-default? [Y/n] y
  herdr: added as devc-sbx-default

$ devc-sbx up                        # changes that need a new container
Already up: default
  needs build:
    workspace.target is /work in config.jsonc; the sandbox has /workspaces
    services.jira was added to config.jsonc

  devc-sbx build        rebuild with these changes
```

### Warnings and errors

```
$ devc-sbx up
devc-sbx: warning: devc.jsonc weakens the sandbox: --pid=host (the sandbox sees and can signal this machine's processes)   # stderr
devc-sbx: warning: no git user.name/email in config.jsonc or your git config; set "git" in config.jsonc to commit in the sandbox   # stderr
Up: default
  …
```

```
$ devc-sbx up ~
devc-sbx: refusing to mount your home folder /Users/ana; mount a project folder inside it      # exit 2
$ devc-sbx up /
devc-sbx: refusing to mount / (the whole disk)                                                  # exit 2
$ devc-sbx up ~/code
devc-sbx: /Users/ana/code holds 612 git repos (more than 500); mount a smaller folder or raise workspace.maxRepos in config.jsonc   # exit 2
$ devc-sbx up
devc-sbx: no config at /Users/ana/.config/devc-sbx/config.jsonc; run "devc-sbx init"            # exit 2
$ devc-sbx up
devc-sbx: config.jsonc: services.github.repos."acme": not owner/repo                            # exit 2
$ devc-sbx up --name "my box"
devc-sbx: --name: "my box" may hold only a-z, 0-9, "." and "-"                                 # exit 2
$ devc-sbx up
devc-sbx: Docker is installed but not running. Start Docker Desktop and try again.              # exit 3
$ devc-sbx up
devc-sbx: Docker is not installed. Install Docker Desktop (https://www.docker.com/products/docker-desktop/), start it, and try again.   # exit 3
$ devc-sbx up
devc-sbx: gh is not logged in. Run "gh auth login" and try again.                               # exit 3
$ devc-sbx up
devc-sbx: the sandbox did not start: <reason>. The proxy is still running; "devc-sbx down" removes it.   # exit 1
$ devc-sbx up
devc-sbx: services.jira: acli login failed: ✗ Error: authentication failed                     # exit 1; the sandbox stays up, the next up logs in again
$ devc-sbx up
devc-sbx: the sandbox's state is missing or damaged; run "devc-sbx build"                       # exit 1
```

## build

```
$ devc-sbx build
Starting the sandbox…                                                # stderr
Rebuilt: default
  volume devc-sbx-default-workspace at /workspaces
  services: github (2 repos), claude

  devc-sbx exec         open a shell
```

## clone

Clones what `workspace.repos` lists and the workspace lacks, one at a time, in the running sandbox
(git's own output on stderr; on a terminal, git gets it). It reads the config as it is now, never
touches what is there, and goes on after a failure; Ctrl-C stops the rest. Exit 1 when a repo is
still missing or something that is no git repo is in its place.

```
$ devc-sbx clone
Cloning acme/api into /workspaces/tools/api…                         # stderr
Repos: default
  cloned acme/api at /workspaces/tools/api
  left as it is: /workspaces/web (origin https://github.com/me/web), not acme/web
  not cloned: acme/docs at /workspaces/docs (something else is there)
  12 repos already there
                                                                     # exit 1
$ devc-sbx up                        # and build: only a count
Up: default
  …
  workspace.repos: 3 of 14 not cloned

  devc-sbx exec         open a shell
  devc-sbx clone        clone the missing repos
```

Without `workspace.repos`: exit 2 saying what to add. A sandbox that is not running: as `exec`.

## down

```
$ devc-sbx down
Down: default (volumes and state kept)

  devc-sbx up           start it again

$ cd ~/code/acme/api && devc-sbx down
Down: acme (volumes and state kept)

  devc-sbx up --name acme
                        start it again

$ devc-sbx down scratch
Not running: scratch
```

## rm

```
$ devc-sbx rm
This removes the sandbox default:
  container devc-sbx-default-proxy (running)
  container devc-sbx-default-sandbox (running)
  network   devc-sbx-default-int
  volume    devc-sbx-default-workspace
    not pushed:
      /workspaces/api: 2 commits on feature/login; scratch has no upstream; 4 uncommitted files
      /workspaces/web: main's upstream is gone
  volume    devc-sbx-default-herdr-core
  herdr     devc-sbx-default
  state     /Users/ana/.cache/devc-sbx/default
Remove these? [y/N] y
Removed: default
```

```
$ devc-sbx rm acme
This removes the sandbox acme:
  container devc-sbx-acme-proxy (exited)
  volume    devc-sbx-acme-herdr-core
  state     /Users/ana/.cache/devc-sbx/acme
The folder /Users/ana/code/acme is not touched.
Remove these? [y/N] n
Nothing removed.
```

```
$ devc-sbx rm scratch                # stopped
This removes the sandbox scratch:
  volume    devc-sbx-scratch-workspace
    not pushed: unknown (the sandbox is not running; "devc-sbx up --name scratch" to check first)
  …

$ devc-sbx rm nope
devc-sbx: no sandbox named nope; "devc-sbx ls" lists them           # stderr, exit 2

$ devc-sbx rm < /dev/null
This removes the sandbox default:
  …
devc-sbx: not a terminal; rerun with --yes to remove these           # stderr, exit 2

$ devc-sbx rm --yes
Removed: default
```

## ls

```
$ devc-sbx ls
NAME      MODE    STATE     WORKSPACE
acme      bind    running   /Users/ana/code/acme
default   volume  running   devc-sbx-default-workspace
scratch   volume  stopped   devc-sbx-scratch-workspace

$ devc-sbx ls
No sandboxes.

  devc-sbx up           start one
```

## policy

```
$ devc-sbx policy
sandbox: acme · applied Dec 8 14:02

github · api.github.com, uploads.github.com · token: command gh auth token
  repo.read  acme/api
      ⚠ every GET under the repo, incl. Actions logs
      GET,HEAD  /repos/{repo}/**
      QUERY     repository  node  nodes
      QUERY     search  (repo: qualifiers within listed repos)
  also: always, viewer, node ids, in-repo reads, nested reads, search scope, ref writes (devc-sbx policy github)

github · github.com (git) · token: command gh auth token
  acme/api     fetch · push main (default) · workflows refused
  web pages    the listed repos, without the token
  other repos  refused

claude · api.anthropic.com · token: file ~/.config/devc-sbx/claude-token
  (all)
      *  every request

egress   any host, without a token
private  refused (this machine and the local network)

Run "devc-sbx policy SERVICE" for every group a service has, the applied ones marked.

$ devc-sbx policy jira --config
config.jsonc (not applied yet)

jira · not configured

    (public)  (no token)
      GET  /acli/api/v1/version
    issue.read  view and search issues, comments, boards, filters, dashboards
      ⚠ every Jira read your token can, all projects
      GET,HEAD,OPTIONS  /ex/jira/{cloudId}/**
      …

Writes on many issues at once (--jql) also need issue.read.

Add "services.jira" to config.jsonc (site, email, credential, allow); see the README's "Jira".

$ devc-sbx policy linear
devc-sbx: no service "linear" in this policy (services: github, claude, jira, egress)   # stderr
Usage: devc-sbx policy [SERVICE] [--name NAME] [--config] [--json]                    # stderr
Run "devc-sbx policy --help" for details.                                             # stderr
                                                                                      # exit 2
```

The rules come from the proxy (`devc-sbx-proxy rules`, proxy/internal/ruleset): a running
sandbox's proxy through `docker exec` on its own policy file; otherwise the proxy image, run with
the policy document as an argument (`--policy-json`; nothing mounted). A running proxy from
before `rules` existed: the current image's rules, with a note on stderr. The shape and text:
[devc-sbx-policy-cmd.md](../archived/devc-sbx-policy-cmd.md). It replaced `devc-sbx service`
([archived/devc-sbx-service-cmd.md](../archived/devc-sbx-service-cmd.md)).

## status

```
$ devc-sbx status acme
Status: acme
  sandbox: running (devc-sbx-acme-sandbox)
  proxy: running (devc-sbx-acme-proxy)
  workspace: /Users/ana/code/acme mounted at /workspaces (files agents write land on this machine)
  repos: 2 repos, 1 worktree (git settings read-only)
  devc.jsonc: /Users/ana/.config/devc-sbx/devc.jsonc
  services:
    claude (a "claude setup-token" token):
      hosts: api.anthropic.com
      auth:  Authorization: Bearer
      env:   CLAUDE_CODE_OAUTH_TOKEN
      allow: * /**
  herdr: devc-sbx-acme
  policy:
    acme/api: fetch; push feature/*
    acme/web: fetch only
    other GitHub repos: public ones, without your credential
    other sites: open
    this machine and local network: refused
```

Running, with config changes not applied yet:

```
$ devc-sbx status
Status: default
  sandbox: running (devc-sbx-default-sandbox)
  proxy: running (devc-sbx-default-proxy)
  workspace: volume devc-sbx-default-workspace at /workspaces (nothing written to this machine)
    not pushed:
      /workspaces/api: 2 commits on feature/login; 4 uncommitted files
  devc.jsonc: none
  herdr: not added
  policy:
    …
  config changed:
    services.github.repos."acme/api".push
  needs build:
    workspace.target is /work in config.jsonc; the sandbox has /workspaces

  devc-sbx up           apply the policy change and add it to Herdr
  devc-sbx build        rebuild with all changes
```

Stopped, with a config that does not parse:

```
$ devc-sbx status scratch
Status: scratch
  sandbox: stopped
  proxy: stopped
  workspace: volume devc-sbx-scratch-workspace at /workspaces (nothing written to this machine)
    not pushed: unknown (the sandbox is not running)
  config: config.jsonc line 12: unexpected "}"
  policy: (from the last up)
    …

  devc-sbx up --name scratch
                        start it
```

## exec

```
$ devc-sbx exec
vscode@default:/workspaces$

$ cd ~/code/acme && devc-sbx exec -- git -C api status -s
 M src/server.ts

$ devc-sbx exec scratch -- false
                                                                     # exit 1 (the command's)
$ devc-sbx exec scratch
devc-sbx: scratch is not running; start it with "devc-sbx up --name scratch"                   # exit 1
```

## pull

Gets the proxy image this devc-sbx uses, as `up` would, and nothing else: no sandbox, config or
credential is read. The installer runs it when Docker is running (`DEVC_NO_PULL=1` skips it), so
the next `up` does not wait for the download.

```
$ devc-sbx pull                      # compiled, the image missing
Pulling the proxy image ghcr.io/devc-tools/devc-sbx-proxy:src-3f2a9c01d4e5b6a7…   # stderr
proxy image: ghcr.io/devc-tools/devc-sbx-proxy:src-3f2a9c01d4e5b6a7 (pulled)

$ devc-sbx pull                      # again
proxy image: ghcr.io/devc-tools/devc-sbx-proxy:src-3f2a9c01d4e5b6a7 (already here)

$ devc-sbx pull                      # from a checkout whose proxy source changed
Rebuilding the proxy image (its source changed)…                     # stderr
proxy image: devc-sbx-proxy:dev (built)

$ devc-sbx pull
devc-sbx: Docker is installed but not running. Start Docker Desktop and try again.   # exit 3
```

A failed pull or build is exit 1 with the message `up` prints, naming the ref.

## version

```
$ devc-sbx version                   # also --version
devc-sbx 0.1.0
```

## Open questions

- `devc-sbx status --json` and `devc-sbx ls --json`, for devc web and devc desktop?
- `devc-sbx exec git status`, without the `--`?
- `devc-sbx up --rebuild` instead of `build`?
- `devc-sbx down --all` and `devc-sbx rm --all`?
