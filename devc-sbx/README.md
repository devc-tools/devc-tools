# devc-sbx

A safe place to let a coding agent work on your code. `devc-sbx up` starts a sandbox — a
container, which is like a small separate computer running on yours — whose workspace is a
Docker volume of its own; `devc-sbx up PATH` starts one around a folder of yours instead (see
[the workspace](#the-workspace-bind-or-volume)). Each sandbox has a name (`default`, or the
folder's). The agent can edit the files there, run commands and use git and GitHub, but:

- **It never holds your GitHub credential.** It gets a stand-in token that only works through a
  proxy devc-sbx runs beside it. The proxy holds your real token and uses it only for what your
  rules allow: fetching the repos you list, and pushing to the branches you list. Your Claude
  token can be held the same way ([Claude without a login](#claude-without-a-login)).
- **It cannot change the git settings of your repos.** In a volume sandbox (the default) nothing
  it writes is on your computer at all; its work leaves only by `git push`. In a sandbox on a
  folder (bind mode) every repo's `.git/config` and `.git/hooks` are read-only inside the
  sandbox; what it creates or writes in the folder is on your computer, so look before you run
  git or project code there (see [Bind mode](#bind-mode)).
- **Nothing it can write configures it.** Settings live in `~/.config/devc-sbx/` on your
  computer (`config.jsonc`, and optionally your own devcontainer settings in `devc.jsonc`), and
  for a [sandbox home](#sandbox-homes) in that folder's `.devc-sbx/`, beside the folder the
  sandbox mounts, never in it. The sandbox cannot see or change any of them.

You do not need to know Docker or devcontainers to use it.

## What you need

- **Docker Desktop** (or Docker on Linux), installed and running:
  <https://www.docker.com/products/docker-desktop/>.
- **The GitHub CLI**, logged in: install it from <https://cli.github.com>, then run
  `gh auth login` once. devc-sbx reads your token from it each time a sandbox starts. (Or point
  `services.github.credential` at an environment variable, a file or another command; see
  [the GitHub credential](#the-github-credential).)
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
devc-sbx up            # start the sandbox "default": a Docker volume, nothing of yours mounted
devc-sbx exec -- git clone https://github.com/<owner>/<repo> /workspaces/<repo>
devc-sbx exec          # open a shell inside it; run your agent there (e.g. `claude`)
devc-sbx down          # stop it (the volume keeps the work)

devc-sbx up ~/code/my-project   # or a sandbox on a folder, named "my-project"
cd ~/code/my-project && devc-sbx exec   # commands without a NAME use the folder's sandbox
devc-sbx ls            # every sandbox: name, mode, state, workspace
```

## The config file

`~/.config/devc-sbx/config.jsonc` holds devc-sbx's settings; your own devcontainer settings go in
[the user devcontainer file](#your-own-devcontainer-settings-devcjsonc) beside it. Both apply to
every sandbox; a [sandbox home](#sandbox-homes) can add its own on top. Comments are allowed.

The file has two parts: the **sandbox** settings first (alphabetical), then **`services`**, one block per service
whose credential the proxy holds (`github` first; see [Services](#services)). `devc-sbx init` writes a commented starter in
this order.

```jsonc
{
  // ---- Sandbox ----
  "agents": ["claude"], // any of "claude", "copilot", "pi", "opencode"
  "egress": {
    "allow": ["*"], // "*": any public host; a list without "*" is an allowlist
    "deny": [] // always refused, e.g. "*.example.net", "metrics.example.org:443"
  },
  "git": { "name": "Your Name", "email": "you@example.com" }, // optional
  "herdr": "prompt", // the default: up asks before adding the Herdr machine; "auto", "off"
  "image": "mcr.microsoft.com/devcontainers/base:ubuntu", // optional
  "workspace": { "target": "/workspaces", "maxRepos": 500 }, // the defaults; see "The workspace"

  // ---- Services ----
  "services": {
    "github": {
      "credential": { "source": { "command": ["gh", "auth", "token"] } }, // the default
      "allow": ["user.read"], // GitHub API groups naming no repo; see "GitHub API groups"
      "repos": {
        "your-name/your-repo": {
          "push": [
            { "branch": "*", "force": true }, // any branch except the default one
            { "branch": "main", "default": true } // the default branch needs its own rule
          ],
          "tags": [{ "tag": "v*" }], // create tags; "force"/"delete" to move/remove
          "workflows": false, // true: allow pushing new workflow and local action files
          "allow": ["repo.read", "pr.create", "pr.comment"] // what gh may do; none: no API
        },
        "your-name/other-repo": {} // listed: fetch with your token, no pushes
      } // repos not listed follow "egress" (see "services.github" below)
    },
    "claude": { // optional; see "Claude without a login"
      "credential": { "source": { "file": "~/.config/devc-sbx/claude-token" } }
    },
    "jira": { // optional; see "Jira"
      "credential": { "source": { "file": "~/.config/devc-sbx/jira-token" } },
      "site": "yourcompany.atlassian.net",
      "email": "you@example.com",
      "allow": ["issue.read"] // groups; none listed: no access; see "Jira groups"
    },
    "sentry": { // any other name: your own service; see "Your own services"
      "credential": {
        "source": { "env": "SENTRY_AUTH_TOKEN" },
        "target": { "env": "SENTRY_AUTH_TOKEN", "auth": "bearer" }
      },
      "hosts": ["sentry.io"],
      "allow": [{ "methods": ["GET"], "paths": ["/api/0/**"] }]
    }
  }
}
```

- **git in the sandbox** trusts every repo (`safe.directory = *` in its `/etc/gitconfig`): on
  Docker Desktop your mounted repos show your Mac user as owner, which git would otherwise refuse
  as "dubious ownership". It protects nothing here: everything in the sandbox is the agent's, and
  your machine is protected by the read-only `.git/config` and `.git/hooks`.
- **Always installed:** git and the GitHub CLI (`gh`). `gh` is given the stand-in token, so its
  calls go through the proxy too. What `gh` (the GitHub API) may do is opt-in, per repo, by
  group (see [GitHub API groups](#github-api-groups)); anything else fails with a `devc-sbx:`
  message. `gh repo clone` looks the repo up through the API first, so it needs `repo.read`;
  `git clone https://github.com/<owner>/<repo>` needs only the repo listed.
- **`services.github`**: where your GitHub token comes from (`"credential"`, below), the GitHub
  repos the sandbox may use, with their rules. A listed repo can always be fetched with your
  token; with no other keys (`{}`) it is fetch only.
- **Repos not listed follow `egress`.** With `"*"` in `egress.allow`, public ones can be cloned
  and fetched without your token, like any public site (their archives on
  `codeload.github.com` already can be downloaded); with an allowlist they are refused. Private
  ones fail either way, and pushes to a repo not listed are always refused. `up` and `status`
  say which applies.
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
- **`egress`** is about every other website. `"allow": ["*"]` (the default) lets the sandbox
  reach any public host (never with your GitHub token); a list without `"*"` is an allowlist:
  only GitHub and the hosts listed. Entries in `"allow"` and `"deny"` are a host —
  `"example.com"`, `"*.example.com"`, `"10.0.0.5"`, `"[fd00::5]"` — optionally with a port:
  `"example.com:8443"`. No port means every port. `"*"` takes no port.
  - **Your machine and local network are refused**, whatever `"allow"` says (`"*"` and `*.`
    wildcards never match them): your Mac
    or PC through Docker (`host.docker.internal`), the Docker networks and other containers, your
    LAN (`10.x`, `172.16–31.x`, `192.168.x`, IPv6 local addresses), carrier-grade NAT and cloud
    metadata (`169.254.169.254`). The check is on the address actually connected to, so a name
    that resolves there (now or later) is refused too. The refusal says what to add, e.g.
    `devc-sbx: host.docker.internal is the Docker host or this machine; add
    "host.docker.internal:8000" to egress.allow to open it`.
  - **Exceptions:** an `"allow"` entry with an exact host **and** a port, such as
    `"host.docker.internal:5432"`, opens that one host and port (with or without `"*"`). Entries
    with `*.` or without a port never open a private address.
  - **Never reachable**, whatever the settings: loopback (`localhost`, `127.x`, `::1`: inside the
    proxy's container that is the proxy itself), `0.0.0.0`, multicast and broadcast.
  - **`"deny"`** refuses its entries whatever `"allow"` says, before anything else. It cannot
    name `github.com`, `api.github.com` or `uploads.github.com` (the repo rules govern those), or
    be `"*"`. Nor can it cover a configured service's hosts (`api.anthropic.com` with
    `services.claude`, `api.atlassian.com` and the site with `services.jira`, a custom service's
    `hosts`): the service's own rules govern those, and an allowlist need not list them.
- **`workspace`**: where the workspace is in the sandbox (`target`), and the most repos and
  worktrees `up PATH` freezes in a folder (`maxRepos`, default 500); see
  [the workspace](#the-workspace-bind-or-volume). Whether a sandbox mounts a folder is not a
  setting: `up PATH` does, `up` alone does not (in a [sandbox home](#sandbox-homes), its
  `workspace.source` folder decides; only a home's config may set `source`).
- **`git`**: the name and email for commits made in the sandbox. Without it, your own git config's
  `user.name` and `user.email` are used.

A mistake in the file stops `up` with a message naming the setting.

## Services

Each block under `services` is a service whose credential the proxy holds; the sandbox only ever
gets a stand-in (a placeholder), which the proxy swaps for the real value on that service's own
hosts, in the form the service expects, on requests its `allow` lets through. Everything else on
those hosts is refused by the proxy (`{"message":"devc-sbx: services.<name>: GET /… is not
allowed"}`), with or without the stand-in. The proxy judges requests only: what an allowed request
gets back reaches the sandbox as the service sent it, never filtered.

- **Built-ins** are named: `github` (always present), `claude` and `jira`. devc-sbx knows their
  hosts and how their credential is sent; their `credential` has only a `source`.
- **Any other name** (lower-case letters, digits and `-`) is **your own service**: you give its
  `hosts`, how its credential is sent (`credential.target`) and what it may do (`allow` rules).
  See [your own services](#your-own-services).
- **`credential.source`** says where `up` reads the value on your machine, as for
  [the GitHub credential](#the-github-credential): exactly one of `command`, `env` or `file`. The
  file never holds the value itself.
- **`allow` is opt-in.** Nothing is allowed until named: GitHub repos are listed and take API
  groups ([GitHub API groups](#github-api-groups)), Jira takes groups ([Jira groups](#jira-groups)), your own services take method and path rules. Claude is the exception:
  every request to `api.anthropic.com` is allowed.
- **`up` on a running sandbox** applies `source` values, `hosts` and `allow` live. Adding or
  removing a service, or changing a `target`, takes `devc-sbx build` (the sandbox's environment is
  set when it is built).

Inside the sandbox each service's stand-in is also in `/run/devc-sbx/services/<name>` (one
read-only file per service), for tools that read a token from a file.

### Seeing the policy

`devc-sbx policy` shows the rules the sandbox's proxy enforces, in each API's own terms: per
service, the groups applied with their methods and paths, GraphQL fields and git rules, then
egress. The proxy prints them (`devc-sbx-proxy rules`): a running proxy its own, a stopped
sandbox the proxy image's on the policy last applied. It reads no credential.

```
$ devc-sbx policy
sandbox: acme · applied Dec 8 14:02

github · api.github.com, uploads.github.com · token: command gh auth token
  user.read
      GET,HEAD  /
      GET,HEAD  /user
      GET,HEAD  /rate_limit
      QUERY     viewer  (identity fields only)
  repo.read  acme/api, acme/web
      ⚠ every GET under the repo, incl. Actions logs
      GET,HEAD  /repos/{repo}/**
      QUERY     repository  node  nodes
      QUERY     search  (repo: qualifiers within listed repos)
  pr.comment  acme/api
      MUTATION  addComment  addPullRequestReviewThreadReply  updateIssueComment  (on PullRequest)
  also: always, viewer, node ids, in-repo reads, nested reads, search scope, ref writes (devc-sbx policy github)

github · github.com (git) · token: command gh auth token
  acme/api     fetch · push main (default), feature/* (force) · tags v* · workflows refused
  acme/web     fetch · no push
  web pages    the listed repos, without the token
  other repos  refused

jira · yourco.atlassian.net, api.atlassian.com · token: file ~/.config/devc-sbx/jira-token · cloudId 3f2a…
  (public)  (no token)
      GET  /acli/api/v1/version
  issue.read
      ⚠ every Jira read your token can, all projects
      GET,HEAD,OPTIONS  /ex/jira/{cloudId}/**
      …
  comment.add
      POST  /cli/{cloudId}/api/v1/jira/issue/comment

egress   pypi.org (without a token)
private  refused (this machine and the local network)
```

- **`policy SERVICE`** (`github`, `claude`, `jira`, `egress` or one of your own) lists every group
  the service has, applied or not, each with its description and rules, the applied ones marked
  `✓`: what each group you could add would let through. `policy github` adds each repo's git
  rules and the checks that are not a method and path (GraphQL nested reads, node ids, search
  scope, ref writes), with the field lists the proxy uses. A service not configured is listed
  with how to add it.
- **`--config`** shows the rules `config.jsonc` would give at `devc-sbx up`, with no sandbox (the
  Jira cloud id is not known yet: paths keep `{cloudId}`).
- **`--json`** prints the same rules as data: every group of every service with `applied`, the
  config key that turns it on, and each service's credential source.
- **`--name NAME`** picks the sandbox (default: the one for the current folder, else `default`).
- `⚠` lines are the catalogs' notes on groups that reach further than their name suggests;
  groups, descriptions and notes are in [proxy/catalog/](proxy/catalog/). An unknown group in
  `allow` ends with the `devc-sbx policy` command that lists them.

### The GitHub credential

`services.github.credential.source` says where `up` reads your GitHub token, on your
machine. The file never holds the token itself. Exactly one of:

- `{ "command": ["gh", "auth", "token"] }` — the default: a command run without a shell (no `~`
  or `$VAR` expansion; write `["sh", "-c", "…"]` if you need one) whose output is the token. Any
  program works: a second `gh` account (`["gh", "auth", "token", "--user", "work"]`), the macOS
  keychain (`["security", "find-generic-password", "-s", "devc-sbx-github", "-w"]`), Linux's
  `secret-tool lookup …`, a password manager's CLI. A non-zero exit or no output stops `up`; its
  output is never printed.
- `{ "env": "GH_SBX_TOKEN" }` — an environment variable of the terminal you run `devc-sbx` in.
  Unset or empty stops `up`.
- `{ "file": "~/.config/devc-sbx/github-token" }` — a file (`~` expands; otherwise an absolute
  path). It must be readable and writable by you only: `up` refuses it otherwise and says to run
  `chmod 600 <path>`. Missing or empty stops `up`.

The value must be one word (surrounding whitespace and the final newline are trimmed). It goes
only to the proxy (`secrets/github-token`); the sandbox gets the stand-in. `up` on a running
sandbox reads it again (`credential updated: github`), so a rotated token reaches it without a
rebuild.

### GitHub API groups

`gh` and anything else using `api.github.com` (and `uploads.github.com` for release assets) gets
only what a listed group allows; nothing passes by default. A repo not listed under `repos` gets
no API access at all, whatever `egress` says. Each request is judged by the proxy:

- **REST**: by method and path.
- **GraphQL**: by parsing the document. It must hold one operation, and the proxy resolves every
  object id with your token to the repo and type it belongs to.

Account-level groups, in `services.github.allow` (they name no repo):

| Group         | Allows                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `user.read`   | who you are: `GET /user`, `GET /`, `rate_limit`, GraphQL `viewer` (login, name, id, url, avatar only). `gh auth status` and `gh api user` need it       |
| `search.read` | a search not scoped by `repo:` to listed repos (`gh status`, `gh search …` without `--repo`): it sees everything your token can, private repos included |

Per-repo groups, in `services.github.repos."<owner>/<repo>".allow`:

| Group              | `gh` commands                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `repo.read`        | every read of the repo: `repo view`, `pr list/view/diff/checks/status`, `issue list/view/status`, `run list/view` and logs, `workflow list/view`, `release list/view/download`, labels, a search scoped by `repo:` |
| `pr.create`        | `pr create`                                                                                                                                                                                                        |
| `pr.edit`          | `pr edit` (title, body, base, labels), `pr ready` and `--undo`                                                                                                                                                     |
| `pr.comment`       | `pr comment` (and `--edit-last`), replies to review threads                                                                                                                                                        |
| `pr.review`        | `pr review`, pending reviews and their threads, resolve/unresolve, files viewed                                                                                                                                    |
| `pr.merge`         | `pr merge` (also `--auto`, `--disable-auto`, `--delete-branch`)                                                                                                                                                    |
| `pr.close`         | `pr close` (also `--comment`, `--delete-branch`), `pr reopen`                                                                                                                                                      |
| `issue.create`     | `issue create`                                                                                                                                                                                                     |
| `issue.edit`       | `issue edit` (title, body, labels, assignees)                                                                                                                                                                      |
| `issue.comment`    | `issue comment` (and `--edit-last`)                                                                                                                                                                                |
| `issue.close`      | `issue close` (also `--comment`, `--reason`), `issue reopen`                                                                                                                                                       |
| `issue.delete`     | `issue delete`                                                                                                                                                                                                     |
| `actions.rerun`    | `run rerun` (also `--failed`, `--job`)                                                                                                                                                                             |
| `actions.cancel`   | `run cancel`                                                                                                                                                                                                       |
| `actions.dispatch` | `workflow run`                                                                                                                                                                                                     |
| `actions.delete`   | `run delete`                                                                                                                                                                                                       |
| `release.create`   | `release create`, `release upload`                                                                                                                                                                                 |
| `release.edit`     | `release edit`                                                                                                                                                                                                     |
| `release.delete`   | `release delete` (also `--cleanup-tag`), `release delete-asset`                                                                                                                                                    |

`devc-sbx policy github` lists these groups with their rules, the ones your config allows
marked (see [Seeing the policy](#seeing-the-policy)).

- **List `repo.read` alongside write groups.** A write group does not include reads, and `gh`
  reads before nearly every write (it looks the PR up before commenting on it).
- **A write that changes a ref needs the git rule a push would:**
  - **Merges** (`gh pr merge`, also `--auto`) push to the PR's base branch. They need a `push`
    rule for the base (`"default": true` for the default branch). With `"workflows": false`, a
    PR that brings new workflow or local action files is refused.
  - **`--delete-branch`** needs a push rule for the branch with `"delete": true`.
  - **Releases:** a release whose tag does not exist yet creates it, so it needs a `tags` rule
    (and, with `"workflows": false`, a target that brings no new workflow files).
    `--cleanup-tag` needs a tag rule with `"delete": true`.
- **No group, so refused** (ask for one if you need it):
  - Writing files or refs through the API: contents, git data, the merges API,
    `update-branch`, and GraphQL `createRef` or `createCommitOnBranch`. Push with git instead.
  - Repo settings, secrets, deploy keys, webhooks, branch protection, collaborators.
  - Notifications and events, so `gh status` shows only its search part.
  - The viewer's own repos and organizations (`gh repo list`).
- **Linked objects in other repos.** Below a listed repo's PR or issue, links to objects in
  other repos (a cross-referenced issue, a parent issue, an author) show only identity fields:
  number, title, state, url, name, login. Never their body or comments.
- **Refusals** are GitHub's own error shape, so `gh` prints them:
  `devc-sbx: addComment on an issue in acme/api needs issue.close or issue.comment (groups:
  repo.read, pr.comment)`.

### Claude without a login

By default Claude Code logs in inside each sandbox (`/login`), and its token sits in
`~/.claude/.credentials.json` there, where the agent can read it and send it anywhere. With `services.claude` set, the proxy holds your Claude token instead, as it does your
GitHub token: the sandbox gets a stand-in, and the proxy swaps it for the real token on
`api.anthropic.com` only. `/login` is not needed in the sandbox, and the agent can use Claude
through the proxy but cannot take the token.

1. On your computer, create a long-lived token (about a year) once:

   ```sh
   claude setup-token
   ```

2. Save what it prints where only you can read it, e.g. a file:

   ```sh
   touch ~/.config/devc-sbx/claude-token && chmod 600 ~/.config/devc-sbx/claude-token
   # then paste the token into that file with your editor
   ```

   or an environment variable of the terminal you run `devc-sbx` in.

3. Point `services.claude.credential.source` at it, in `~/.config/devc-sbx/config.jsonc`:

   ```jsonc
   "services": {
     "github": { … },
     "claude": {
       "credential": { "source": { "file": "~/.config/devc-sbx/claude-token" } }
       // or "source": { "env": "CLAUDE_SBX_TOKEN" }
       // or a keychain or password manager, run without a shell:
       // "source": { "command": ["security", "find-generic-password", "-s", "devc-sbx-claude", "-w"] }
     }
   }
   ```

   The forms and their checks are those of [the GitHub credential](#the-github-credential)
   (a `file` must be `chmod 600`; a `command`'s output is never printed). devc-sbx never creates
   a token and never reads Claude Code's own login on your computer (it refreshes and rotates).

4. `devc-sbx build` (or `up`, if it is not running). The summary's `services:` line lists
   `claude`, and `devc-sbx status` lists it under `services:` with its host, how the token is
   sent (`Authorization: Bearer`, or the `x-api-key` header for an API key) and the sandbox's
   variable names.

- **A Console API key** (`sk-ant-api03-…`) works the same way. devc-sbx tells the two apart by
  their prefix (`sk-ant-oat01-` is a setup token); anything else stops `up` (exit 2, the value
  never shown).
- **Which agents:** with a setup token, Claude Code (`CLAUDE_CODE_OAUTH_TOKEN`) and pi
  (`ANTHROPIC_OAUTH_TOKEN`); opencode reads no such token and keeps its own login. With an API
  key, all three (`ANTHROPIC_API_KEY`). `services.claude` needs one of `claude`, `pi`,
  `opencode` in `agents`.
- **`up` on a running sandbox** reads the credential again, so a new token reaches it
  (`credential updated: claude`). Switching between a setup token and an API key, or adding or
  removing `services.claude`, takes `devc-sbx build` (the sandbox's environment is set when it
  is built); `up` lists it under `needs build:` and the running proxy keeps the old one until
  then.
- **What a setup token cannot do:** it is for using Claude (inference) only. Features that need
  your full claude.ai login (claude.ai connectors, Claude in Chrome, plan and usage details) do
  not work with it.
- **A mounted Claude home** (below) with an old `/login` in it: Claude Code prefers the setup
  token from devc-sbx to that login, but the login's token is still there for the agent to read;
  delete its `.credentials.json`.
- The stand-in starts with the real prefix (`sk-ant-oat01-DEVCSBX_…`), since Claude Code and pi
  look at it; sent anywhere but `api.anthropic.com` it is just a string.

### Jira

With `services.jira` set, the sandbox gets Atlassian's own CLI, `acli`, logged in to your Jira
Cloud site, and the proxy holds your Atlassian API token: acli is logged in with a stand-in, and
the proxy swaps it for the real token on `api.atlassian.com`, only on the requests the groups in
`allow` name. With no group, nothing gets through.

1. Create an API token at
   [id.atlassian.com/manage-profile/security/api-tokens](https://id.atlassian.com/manage-profile/security/api-tokens):
   **Create API token** (the classic kind, not "with scopes": acli refuses scoped and
   service-account tokens, and says so only when it logs in).
2. Save it where only you can read it, e.g. a file:

   ```sh
   touch ~/.config/devc-sbx/jira-token && chmod 600 ~/.config/devc-sbx/jira-token
   # then paste the token into that file with your editor
   ```

3. Add the block, in `~/.config/devc-sbx/config.jsonc`:

   ```jsonc
   "services": {
     "github": { … },
     "jira": {
       "credential": { "source": { "file": "~/.config/devc-sbx/jira-token" } },
       "site": "yourcompany.atlassian.net",
       "email": "you@example.com", // your Atlassian account's email (often not your git email)
       "allow": ["issue.read"] // the groups (see "Jira groups"); none (the default): no access
     }
   }
   ```

   The credential forms and their checks are those of
   [the GitHub credential](#the-github-credential). `site` is the host only (no `https://`).
   `egress.deny` may not cover `api.atlassian.com` or the site; under an `egress` allowlist the
   site is added for you (acli reads the cloud id there).

4. `devc-sbx build` (or `up`, if it is not running). `up` reads the site's cloud id from
   `https://<site>/_edge/tenant_info`, installs acli in the image (from Atlassian's apt
   repository: the image needs `apt-get`, as the default Ubuntu image has), and runs
   `acli jira auth login` in the sandbox with the stand-in (not while `allow` is empty: the
   login's own check would be refused). The summary's `services:` line lists
   `jira (issue.read)`, and `devc-sbx status` lists it under `services:` with the site, the host,
   `Authorization: Basic (user <email>)` and its groups.

Then, in the sandbox: `acli jira workitem search --jql 'project = AB' --limit 10`,
`acli jira workitem view AB-123`, and so on.

- **What may pass** is the groups in `allow`: see [Jira groups](#jira-groups).
- **A refusal shows only acli's own message**, such as `✗ Error: failed to fetch work item
  details`: acli does not print the proxy's reason. The proxy's log has it
  (`docker logs devc-sbx-<name>-proxy`, a line with `"op":"jira"`, the method, path and reason,
  e.g. `services.jira: POST /ex/jira/…/rest/api/3/issue is not allowed`).
- **Only an API token.** acli's browser login (`acli jira auth login --web`) refreshes and
  rotates its tokens, which the proxy cannot follow; it is not supported.
- **`up` on a running sandbox** reads the token, the cloud id and `allow` again; a new `site` or
  `email`, or a first group, logs acli in again. Adding or removing `services.jira` takes `devc-sbx build` (acli is
  part of the image); `up` lists it under `needs build:`.
- **acli's own traffic**: it checks for updates on `api.atlassian.com` (no token; the proxy lets
  that one request through without a credential, whatever `allow` says), sends usage
  analytics to `as.atlassian.com` on every command and error reports to Sentry. These are
  ordinary hosts: with an allowlist they are refused unless you list them (reads work without
  them); `as.atlassian.com` was not tried refused.
- The stand-in is a plain `DEVCSBX_…` string; acli's stored login
  (`~/.config/acli/jira_config.yaml` in the sandbox) holds only it.

### Jira groups

`acli` (and `curl` with the stand-in) gets only what a listed group allows on your site's Jira
paths: `/ex/jira/<cloud id>/rest/api/3/…` (Jira's REST API) and acli's own
`/cli/<cloud id>/api/v1/jira/…`, both on `api.atlassian.com`. Each request is judged by method
and path. The groups are defined in [proxy/catalog/jira.json](proxy/catalog/jira.json), built
into the proxy; the paths are those acli 1.3.42 was seen to use.

| Group               | `acli jira workitem …` commands (REST where acli has none)                                                |
| ------------------- | --------------------------------------------------------------------------------------------------------- |
| `issue.read`        | every read: `view`, `search`, the `list` commands, … (see below)                                          |
| `issue.create`      | `create` (also a sub-task, `--parent`), `create-bulk`, `clone`                                            |
| `issue.edit`        | `edit` (summary, description, labels added and removed), `assign` (also `--remove-assignee`)              |
| `issue.transition`  | `transition`                                                                                              |
| `issue.delete`      | `delete`                                                                                                  |
| `issue.archive`     | `archive`, `unarchive`                                                                                    |
| `comment.add`       | `comment create`                                                                                          |
| `comment.edit`      | `comment update`, `comment create --edit-last`                                                            |
| `comment.delete`    | `comment delete`                                                                                          |
| `worklog.add`       | none in acli: REST `POST …/rest/api/3/issue/<key>/worklog`                                                |
| `worklog.edit`      | none in acli: REST `PUT …/rest/api/3/issue/<key>/worklog/<id>`                                            |
| `worklog.delete`    | none in acli: REST `DELETE …/rest/api/3/issue/<key>/worklog/<id>`                                         |
| `attachment.add`    | none in acli: REST `POST …/rest/api/3/issue/<key>/attachments` (multipart, `X-Atlassian-Token: no-check`) |
| `attachment.delete` | `attachment delete`                                                                                       |
| `watcher.delete`    | `watcher remove` (acli has no command to add a watcher)                                                   |
| `link.add`          | `link create` (`--type` takes the link type's name, e.g. `Blocks`)                                        |
| `link.delete`       | `link delete`                                                                                             |

`devc-sbx policy jira` lists these groups with their rules, the ones your config allows marked
(see [Seeing the policy](#seeing-the-policy)).

- **`issue.read`** passes `GET`, `HEAD` and `OPTIONS` on both prefixes, and the three `POST`s a
  search sends (`…/rest/api/3/jql/parse`, `…/issue/search/jql`,
  `…/issue/search/approximate-count`).
- **List `issue.read` alongside write groups** when a command looks issues up first: every
  `--jql` or `--filter` form (`edit`, `assign`, `transition`, `delete`, `archive`, `clone`,
  `comment create`) searches before it writes. A command on given keys makes no read first.
- **A group allows many issues at once.** acli sends one request with every key (a `--jql`
  form included) to the same path as for one key, so a group cannot keep bulk changes out.
- **Deletes are ordinary groups**, off until listed: `issue.delete`, `comment.delete`,
  `worklog.delete`, `attachment.delete`, `watcher.delete`, `link.delete`.
- **Comment edits and deletes are not limited to your own comments** by the proxy (the path
  names only the issue and the comment); Jira's permissions decide.
- **Jira still decides.** A group lets a request through the proxy; your project permissions
  may still refuse it. A group covers a kind of operation, not content (`issue.edit` can blank
  a field).
- **Refused:** anything in no group, such as Jira's REST writes other than worklogs and
  attachments (`POST …/rest/api/3/issue` and the like; use acli), and every request on another
  site's cloud id.

### Your own services

Any name under `services` other than `github`, `claude` and `jira` is a service of your own: an
HTTPS API on hosts you name, whose token the proxy holds.

```jsonc
"services": {
  "github": { … },
  "sentry": {
    "credential": {
      "source": { "env": "SENTRY_AUTH_TOKEN" }, // where up reads it, as for GitHub
      "target": {
        "env": "SENTRY_AUTH_TOKEN", // the sandbox's variable(s) holding the stand-in
        "auth": "bearer" // the default; or { "header": "X-Api-Key" }, { "basic": "user" }
      }
    },
    "hosts": ["sentry.io", "us.sentry.io"], // exact names, port 443
    "allow": [
      { "methods": ["GET", "HEAD"], "paths": ["/api/0/**"] },
      { "methods": ["POST"], "paths": ["/api/0/projects/*/*/releases/"] }
    ]
  }
}
```

- **`credential.target`** is required (`{}` is enough): `env` is a name or a list of names the
  sandbox gets with the stand-in (none: only the file in `/run/devc-sbx/services/<name>`). A name
  devc-sbx sets (`GH_TOKEN`, the proxy and certificate variables, …), one that changes how
  programs run (`PATH`, `LD_*`, `NODE_OPTIONS`, …) or another service's is refused.
- **`auth`** is how the token is sent: `"bearer"` (`Authorization: Bearer <token>`),
  `{ "header": "X-Api-Key" }` (the token as that header's value), or `{ "basic": "user" }`
  (`Authorization: Basic` with that user and the token as the password). The sandbox sends the
  stand-in the same way; the proxy swaps it only there, and refuses a request with the stand-in
  anywhere else (another header, the URL).
- **`hosts`** are exact lower-case names (no port, no `*.`; port 443). GitHub's, Claude's and
  Jira's hosts, and another service's, are refused.
- **`allow`** lists rules; a request passes when its method and path match one. No `allow`: no
  access (`sentry (no access)`). `methods` are upper-case (`"*"` for any); `paths` start with `/`
  and are matched by segment, decoded, case-sensitive, without the query: `*` is exactly one
  segment, a final `/**` is the path, the path with a trailing `/`, and anything below it.
  `/a/b` does not match `/a/b/`. A path with `..`, `.`, `//`, an encoded `/` or `\` is refused
  on these hosts whatever the rules.
- The summary's `services:` line shows `sentry (2 rules)`; `devc-sbx status` lists the hosts, the
  auth form (never a value), the variable names and every rule.

## Your own devcontainer settings: `devc.jsonc`

For the usual devcontainer knobs — Features (e.g. Docker inside the sandbox), extra mounts,
`postCreateCommand`, `remoteUser`, VS Code customizations, a Claude home —
write a devcontainer.json-style file at `~/.config/devc-sbx/devc.jsonc` (`devc-sbx init` writes a
commented one). It is added to every sandbox, between devc-sbx's own defaults and the sandbox's
own settings, which always win.

- **One file.** devc-sbx looks for `devc.jsonc`, `devc.json`, `devcontainer.jsonc` and
  `devcontainer.json` in `~/.config/devc-sbx/`; with more than one, `up` stops and asks you to
  keep one. An empty or comment-only file adds nothing. `devc-sbx status` names the file in use.
- **devcontainer.json keys only.** devc's own settings (`baselineFeatures`, `gitProtect`,
  `bridgeClientMount`, `$replace`) are refused: devc-sbx does not read devc's settings or its
  `~/.config/devc/` files, and never the folder's `.devcontainer/`.
- **`${localWorkspaceFolder}` is the sandbox's folder** (bind mode), which the agent can write.
  In a volume sandbox it is the sandbox's own state directory
  (`~/.cache/devc-sbx/<name>/devcontainer`), which a mount may not reach. Keep files this file
  points at (a seccomp profile, a script) in `~/.config/devc-sbx/` and reference them as
  `${localEnv:HOME}/.config/devc-sbx/…`.
- **Bind mount sources must exist.** `up` stops before starting anything when one does not, and
  says what to create; devc-sbx never creates them for you.
- Changes to this file take `devc-sbx build`: `up` on a running sandbox lists
  `devc.jsonc changed since the sandbox was built` under `needs build:`.

### Claude home

Where Claude Code keeps its login, settings and sessions (`~/.claude` in the sandbox) is up to
you, as ordinary mounts in `devc.jsonc`. Nothing on your computer runs anything from it.

- **None (the default):** each sandbox keeps its own `~/.claude` in a Docker volume (the agents
  Feature's), so you log in once per sandbox, unless
  [`services.claude`](#claude-without-a-login) holds your token, when there is no login at all.
- **One host folder per sandbox:** e.g. `~/.config/devc-sbx/claude-myproject`, mounted in a
  profile or swapped in by hand. Its sessions stay with that sandbox.
- **One folder shared by all sandboxes:** log in once for all of them.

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

Your mount replaces the per-sandbox volume on that path. The trade-offs of sharing: an agent in
any sandbox can write hooks, status line commands, settings, skills and `CLAUDE.md` into the
shared home, which then run in every other sandbox, and it can read the other sandboxes' session
history, and any login in it (`.credentials.json`): with
[`services.claude`](#claude-without-a-login) set, no sandbox needs one, so a shared home carries
only settings and history. Keep any Claude home a sandbox writes **out of your host's own config** (`~/.claude`,
devc's `~/.config/devc/.claude`) unless you accept that what the sandbox writes there runs in
your less restricted Claude sessions and devc containers. devc-sbx's note to the agent is at
`/etc/claude-code/CLAUDE.md` (Claude Code reads it in addition to `~/.claude/CLAUDE.md`), so it
never covers your own.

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
that declared it) and the setting. None can be lifted. They are checked in your file and again in
the devcontainer CLI's merged configuration, which adds what Features and the image declare.

- `runArgs` `--network` / `--net` (any form);
- `runArgs` `--privileged`; `"privileged": true`;
- `--cap-add` / `capAdd` with `SYS_ADMIN` or `ALL`;
- a mount of the Docker or Podman socket, or of `/`, `/var`, `/var/run` or `/run`;
- a mount of `~/.config/devc-sbx` (or a folder holding it), of `config.jsonc`, the user file or
  `profiles` in it, or of anything in `~/.cache/devc-sbx`;
- a mount source devc-sbx cannot resolve (a variable left, a relative path);
- `GH_TOKEN`, `DEVC_SBX_*`, the proxy variables (any case), `NODE_EXTRA_CA_CERTS`, and the
  Claude ones (any case: `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`,
  `ANTHROPIC_OAUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR`, whether or not
  `services.claude` is set; the Claude home is always `/home/vscode/.claude`, so mount yours
  there) in `containerEnv`, `remoteEnv` or `-e`; `--env-file`;
- `image`, `build`, `dockerFile`, `context`, `workspaceMount`, `workspaceFolder`,
  `dockerComposeFile`, `service`, `runServices`; `--name`; `devc-sbx.*` labels, also in a
  `--label-file`;
- a mount on the folder, a repo, inside any `.git`, on or inside the volume workspace's target, or
  on `/etc/devc-sbx`, `/etc/gitconfig`, `/etc/claude-code`; also on or inside the git metadata
  frozen for one of your own mounts (see [Your mounts of git repos](#your-mounts-of-git-repos-frozen));
- a writable mount of your home folder;
- a writable bind mount a Feature (or the image) declares whose source is a git repo or holds one:
  `Feature <id>: mount …: <source> is (or holds) the git repo <repo>; devc-sbx cannot freeze a
  Feature's mounts`. Its mounts are known only after the merge, so they cannot be frozen.

### Your mounts of git repos: frozen

A writable bind mount in your file (`mounts`, `runArgs` `-v` or `--mount`) whose source is a git
repo, or a folder holding repos, gets the same freezes as the sandbox's folder: `up` walks the
source as it walks the folder, and mounts every repo's, worktree's and bare repo's `.git/config`,
`hooks` and worktree pointers read-only, at their paths under the mount's target. Your mount itself
stays as you wrote it. `up` and `status` show one line for each:

```
  mount ~/work/web at /workspaces/web · 1 repo frozen
```

The folder's refusals apply, naming your file and the mount: a `.git` that is a link, a worktree
whose pointers disagree, more than `workspace.maxRepos` repos in the source, and, when the target
is not the source's own path, a git dir outside the source or an absolute worktree pointer (mount
the source at its own path, `target` = `source`, to keep absolute pointers working). A mount inside
a repo (a home directory that is a dotfiles repo, say) is not frozen: only that repo's working tree
is reachable, and changes there show in `git diff`. A `readonly` mount needs no freezes.

A `--label-file` is read on your computer (its path substituted as mount sources are) and refused
when it sets a `devc-sbx.*` label, or when it cannot be read and so cannot be checked.

Everything else passes: `securityOpt` and `--security-opt` of any value, other capabilities
(`NET_ADMIN`), other mounts (a `node_modules` volume inside a repo is fine), Features, lifecycle
commands (`initializeCommand` runs on your computer, from a file only you write), `remoteUser`,
`containerUser`, `customizations`, `forwardPorts`. Subfolders of `~/.config/devc-sbx` other than
the files above, such as `claude/`, may be mounted.

For nested containers, use
[podman-as-docker](#example-docker-inside-the-sandbox-podman-as-docker) rather than the host's
Docker socket; to reach a service on your computer, add `host.docker.internal:<port>` to
`egress.allow`.

### Risky settings: warned, not refused

These weaken the sandbox but have real uses, so they pass, and `up` (also when the sandbox is
already up) and `status` name each one every run:

```
devc-sbx: warning: devc.jsonc weakens the sandbox: --pid=host (the sandbox sees and can signal this machine's processes)
```

- `runArgs` `--pid=host`, `--userns=host`, `--ipc=host`, `--uts=host`, `--cgroupns=host`,
  `--volumes-from`;
- `--device` other than `/dev/net/tun` and `/dev/fuse` (also a device a Feature declares, named
  `[Feature <id>]`);

A mount of a git repo is not one of these: your own are frozen, a Feature's are refused (above).

## Herdr

Every sandbox is a machine that herdr-core (`hc`) on your computer can add, so the Herdr app shows the sandbox's terminals. Nothing Herdr is installed in
the image: your own `hc` copies itself in, through `devc-sbx exec`, so there is no SSH server, no
published port and no egress entry. Install `hc` on your computer from
<https://releases.herdr.dev/core/install.sh>, or with the Herdr app.

A sandbox's Herdr machine is `devc-sbx-<name>` (`devc-sbx-default`, `devc-sbx-my-project`).
`up` (and `build`) asks your `hc` whether it is added (`hc machine ls --json`: a `--via` machine
with that name whose command execs this sandbox), and acts on the `herdr` key of
`config.jsonc`:

- **`"prompt"`** (the default): on a terminal, `up` asks
  `Add this sandbox to Herdr as devc-sbx-<name>? [Y/n]`; yes (or Enter) runs
  `hc machine add --name devc-sbx-<name> --install --via '<devc-sbx> exec <name> -- sh -c'` and
  prints `herdr: added as devc-sbx-<name>`. No (or no terminal): the command is printed as a
  hint, and `up` asks again next time.
- **`"auto"`:** `up` adds it without asking.
- **`"off"`:** never; the `hc machine add …` command is printed as a hint after each start.

Once added, a rebuilt sandbox has no `hc` in it, so after every start `up` runs
`hc machine update devc-sbx-<name>` itself (`herdr: updated devc-sbx-<name>`). On a sandbox that
is already running, `up` adds a missing machine again (asking, with `"prompt"`) and leaves an
added one alone. `hc` not on `PATH`, or its answer unreadable: nothing is printed. A failing
`hc machine add` or `update` is a warning followed by the command to run by hand; nothing `hc`
does changes `up`'s exit code. `devc-sbx rm` removes the machine (`hc machine rm`) with the
sandbox. A newer `hc` never updates a machine on its own: the app says
`run hc machine update <machine>` when it needs it.

- **State:** the core's state in the sandbox (terminal records, history, saved screens, and the
  app's spaces, tabs and splits for that machine) is on a Docker volume,
  `devc-sbx-<name>-herdr-core`, at `/home/vscode/.local/state/herdr-core`. `down` keeps it;
  `devc-sbx rm` removes it.
- **What survives a rebuild:** that state and the app's layout. Running programs do not: kept
  terminals come back as a fresh shell in their folder (programs that resume themselves, like pi,
  pick up where they were).
- **`/home/vscode`:** the volume is mounted there whatever the image. With an image whose remote
  user's home is elsewhere, nothing uses it and the state is lost on a rebuild.
- **The sandbox's environment in Herdr terminals:** herdr-core starts programs with only what a
  login shell exports, not the container's environment. So `up` also writes devc-sbx's own
  variables (the proxy, the stand-in tokens, `NODE_EXTRA_CA_CERTS`, `CLAUDE_CONFIG_DIR`, the
  Claude stand-in) as `export` lines to `/etc/profile.d/devc-sbx-env.sh` (read-only), which
  `sh`/`bash` login shells read, and hooks it into zsh's `zshenv` when the image has zsh. Not
  carried: `containerEnv` from `devc.jsonc`, and fish.
- **Nothing on stdout at login:** the connection is a byte stream over `devc-sbx exec`, so the
  remote user's login must print nothing to stdout.
- **Call-backs:** opening sandbox terminals from the app gives the sandbox no reach into your
  computer. But a terminal on your computer that started work in the sandbox (say, a host agent
  running `hc run --on devc-sbx-<name> …`) can be typed into, read and waited on from the sandbox.

## Commands

```
devc-sbx init                       write starter config.jsonc and devc.jsonc (never overwrites)
devc-sbx up [PATH] [--name NAME]    start a sandbox (PATH: on that folder; none: a volume), or
                                    bring a running one in line with the config
devc-sbx build [PATH] [--name NAME] rebuild a sandbox (up, replacing a running one)
devc-sbx down [NAME]                stop a sandbox (its volumes and state are kept)
devc-sbx rm [NAME] [--yes]          remove a sandbox with its volumes and state (asks first)
devc-sbx status [NAME]              a sandbox, its workspace, its policy and what it does not match yet
devc-sbx ls                         every sandbox: name, mode, state, workspace
devc-sbx policy [SERVICE] [--name NAME] [--config] [--json]
                                    the rules the proxy enforces (SERVICE: every group, applied marked)
devc-sbx exec [NAME] [-- cmd…]      a shell (or a command) in a sandbox
devc-sbx version                    the version (also --version)
```

`devc-sbx --help` (or `-h`, `help`) lists the commands; `devc-sbx <command> --help` (or
`help <command>`) shows one command's usage and what it does. An unknown command or option prints
the error, the usage line and where the help is, on stderr (exit 2).

**Names.** A sandbox is its name: its containers, network and volumes are `devc-sbx-<name>-…`,
its state `~/.cache/devc-sbx/<name>/`, its hostname `<name>` and its Herdr machine
`devc-sbx-<name>`. `up` without PATH is the volume sandbox `default` (in a
[sandbox home](#sandbox-homes): the home's sandbox, named after the home); `up PATH` is a sandbox on
that folder named after it (lowercased, characters other than `a-z0-9.-` as `-`, leading ones
that are not a letter or digit dropped, at most 23); `--name NAME` picks another (`a-z`, `0-9`,
`.` and `-`, starting with a letter or digit, at most 23). Two sandboxes may mount the same
folder (`up . --name acme-2`).

Whether a sandbox mounts a folder, and which, is fixed when it is created. `up` (or
`up --name NAME`) without PATH restarts it as it was; `up` with another PATH for a name that has
a folder, or with any PATH for a volume sandbox, is refused (exit 2): pick another name, or
`devc-sbx rm` it first. `up` refuses a sandbox whose folder is gone, too.

The other commands take a NAME (`policy` as `--name NAME`: its argument is a service). Without
one, they use the sandbox on a folder holding the current
folder (the deepest, if folders are nested; two sandboxes on that same folder need a NAME), else
`default`. A NAME with no sandbox is exit 2 (`no sandbox named <name>; "devc-sbx ls" lists them`).

Exit codes: 0 ok (also `rm` declined); 1 something failed; 2 bad arguments, config, or a folder
that cannot be protected, or a credential file others can read; 3 Docker or `gh` missing, not
running, or not logged in, or the GitHub credential not found (unset variable, missing file,
failing command).

### Output

Results go to stdout, under a heading naming the sandbox: `Up:`, `Already up:`, `Rebuilt:`,
`Down:`, `Not running:`, `Removed:`, `Status:`. Progress (`Building the proxy image (first run
only)…`, `Starting the sandbox…`, the image and devcontainer build logs) goes to stderr, as do
warnings (`devc-sbx: warning: …`) and errors (`devc-sbx: …`), so `devc-sbx up | cat` shows only
the result. What to run next is a blank line and `command   note` rows:

```
$ devc-sbx up ~/code/acme
Starting the sandbox…                                   # stderr
Up: acme
  bind ~/code/acme at /workspaces · 2 repos, 1 worktree frozen
  services: github (2 repos), claude, jira (issue.read)
  herdr: added as devc-sbx-acme

  devc-sbx exec acme    open a shell
  devc-sbx status acme  rules, mounts and services in full
```

`up` prints a short summary: the workspace, each of your `devc.jsonc` mounts whose repos it froze
(`mount ~/work/web at /workspaces/web · 1 repo frozen`), the services and Herdr. The full policy is
in `status`.

### `up` on a running sandbox

`up` never restarts a running sandbox. It brings it in line with the config and prints only what
it changed:

- **Applied to the running proxy:** `egress`, `services.github` (repos and their rules, the
  credential, both `allow`s), every service's `credential.source`, Jira's `site`, `email` and `allow`, your own
  services' `hosts` and `allow`, and any credential whose value changed. `policy.json` and the
  credential files are rewritten in place and the proxy reloads them (`policy updated: acme/api
  now pushes feature/*`, `policy updated: services.sentry now allows 2 rules`,
  `credential updated: jira`); a new Jira `site` or `email`, or a first group, logs acli in
  again.
- **A missing Herdr machine** is added again (see [Herdr](#herdr)).
- **Changes that need a new container** are listed under `needs build:`, with
  `devc-sbx build` as the hint: `agents`, `git`, `image`, `workspace.target`, a service added or
  removed, a service's `credential.target` changed, the Claude credential switched between a
  setup token and an API key, `devc.jsonc`, and repos or worktrees added to or removed from a
  mounted folder. Until then the running proxy keeps that service as it was.

`build` is `up` that replaces a running sandbox: it reads your tokens first, then removes the
containers and starts new ones, so a token that cannot be read leaves the running sandbox as it
was. Volumes and the network are kept, as by `down`. Running programs in the sandbox are lost.

`status` shows the same two lists for a running sandbox, without reading any credential:
`config changed:` (what `up` would apply, as key paths such as
`services.github.repos."acme/api".push`) and `needs build:`. They are measured against
`~/.cache/devc-sbx/<name>/applied.json`, what the sandbox was built and last brought in line
with.

`rm` removes what `down` does, then every Docker volume labelled with the sandbox's name (the
volume workspace, the herdr-core state) and its state in `~/.cache/devc-sbx/<name>/`. It never
touches a sandbox's folder, the proxy's shared `devc-sbx-proxy-cache` or a volume without the label. It
also removes the sandbox's Herdr machine. It first lists what goes; for a volume workspace, the
unpushed branches and uncommitted files in it when the sandbox is running (otherwise it says to
`up` first to see them). Then it asks `Remove these? [y/N]`; anything but yes removes nothing
(`Nothing removed.`, exit 0). `--yes` skips the listing and the question, and is needed when not
run from a terminal.

## The workspace: bind or volume

```sh
devc-sbx up                    # volume: the sandbox's own Docker volume (the default)
devc-sbx up ~/code-sbx         # bind: that folder
```

Agents can do all their work in the sandbox either way: clone, branch, add worktrees, commit and
push through the proxy. The modes differ in where the files live. The mode is the sandbox's,
fixed when `up` creates it; `config.jsonc` only says where the workspace is (`workspace.target`).

|                     | **bind** (`up PATH`)                                                                                                                                                                                                                                                                                                                  | **volume** (`up`, the default)                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Where the files are | Your folder, mounted read-write: what the agent writes is on your computer                                                                                                                                                                                                                                                            | A Docker volume per sandbox (`devc-sbx-<name>-workspace`); nothing of your computer is mounted or read, whichever folder you run `up` in |
| Your editor         | Works on the folder as usual                                                                                                                                                                                                                                                                                                          | Only inside the sandbox (`devc-sbx exec`)                                                                                                |
| How work gets out   | It is already in the folder; and `git push`                                                                                                                                                                                                                                                                                           | `git push` (or `docker cp`); `down` keeps the volume, `devc-sbx rm` deletes it                                                           |
| What protects you   | Your credential stays in the proxy; push rules; nothing on your computer outside the folder is reachable; the repos, worktrees and git dirs there at `up` keep `.git/config`, `.git/hooks` and worktree links read-only                                                                                                               | All of bind's that apply, and nothing the agent writes reaches your disk                                                                 |
| What does not       | The agent can write anything else in the folder: new repos and worktrees (not frozen until the next `up`), files git ignores (`node_modules`, `build`), `.git/info/`, a `.gitmodules` and submodule link — some of which your own git, editor or shell prompt would act on. Look before using the folder on your computer (see below) | Code you pull from the sandbox's pushes runs wherever you run it                                                                         |

### Bind mode

The folder is mounted at `/workspaces` (or another target, or at its own path; see
[below](#where-the-folder-is-in-the-sandbox-workspacetarget)). It can be one repo, or a folder
holding many repos and their worktrees (`my-repo.worktrees/feature`). devc-sbx finds every repo
in it by reading files — it never runs git on your computer in a folder the sandbox could change.

- The whole folder is writable, its top level included: agents add worktrees
  (`git worktree add ../my-repo.worktrees/x`), clone and `git init` new repos beside yours.
- In each repo, worktree and git dir found at `up`, `.git/config`, `.git/hooks` and the worktree
  link files are read-only. Commits, branches, fetches and pushes all work. Repos and worktrees
  made in the sandbox are frozen from the next `up`.

What bind mode protects: the git config, hooks and worktree links of the repos there at `up`
are read-only in the sandbox, and your credentials stay in the proxy. What it does not: anything
the agent creates or writes in the folder lands on your computer — new repos and worktrees,
`.git/info/`, a `.gitmodules` and submodule entries, files git ignores — and your own git,
editor or shell prompt may act on it. Do not run git or project code from the folder on your
computer without looking first (see below). Volume mode keeps what the agent writes off your
computer.

`up` refuses (exit 2, naming the path): `/`, your home folder, a folder holding devc-sbx's
own files, a path with a comma, a `.git` that is a link, a worktree whose link files do not
point at each other (`git worktree repair` fixes it), and more than 500 repos and worktrees
(`workspace.maxRepos` in `config.jsonc` raises the limit).

### Using the folder from your Mac

In bind mode the folder is shared with the agent, and some tools on your computer run code from
a folder's git setup or project files on their own. While a sandbox uses the folder:

- **Turn off your shell prompt's git status there.** Prompts that show git status (starship,
  oh-my-zsh, powerlevel10k) run `git status` in every repo you `cd` into, and a submodule the
  agent planted makes `git status` run that submodule's own git settings (its `core.fsmonitor`
  is a command). E.g. powerlevel10k: `POWERLEVEL9K_VCS_DISABLED_WORKDIR_PATTERN='~/code-sbx(|/*)'`;
  starship: `ignore_submodules = true` under `[git_status]` (that covers submodules only).
  Do not change the repos' `.git/config` from your computer while the sandbox runs: git
  replaces the file, which can drop its read-only mount in the sandbox.
- **Turn off your editor's git integration for it.** VS Code: open it in a profile with
  `"git.enabled": false`, or a `.code-workspace` file kept **outside** the folder with that
  setting (a `.vscode/settings.json` inside the folder is the agent's to write).
- **Look before any git command in it on your computer**: new repos and worktrees, `.gitmodules`
  and submodule links, `.git/info/` files. git acts on them, and nothing checks them for you.
- **Do not run its project code on your computer** (`npm test`, `make`, a `.envrc` direnv would
  load): the agent may have changed it. Run it in the sandbox.

### Volume mode

```sh
devc-sbx up                    # the sandbox "default"
devc-sbx up --name my-task     # another one
```

`up` creates the volume `devc-sbx-<name>-workspace` (empty at first, open to every user) and
mounts it at the target (`/workspaces` unless `workspace.target` says otherwise); nothing of
your computer is mounted, and the folder you run `up` in plays no part. Fill the volume by
cloning inside the sandbox through the proxy:

```sh
devc-sbx exec -- git clone https://github.com/<owner>/<repo> /workspaces/<repo>
```

There is no freeze (nothing in the volume is ever read on your computer). `down` keeps the volume, so the next `up` finds the
work where it was. `status` lists, when the sandbox is running, each repo in the volume with
unpushed commits, branches never pushed and uncommitted files under `not pushed:`
(`not pushed: unknown (the sandbox is not running)` otherwise). `devc-sbx rm` deletes the volume after showing the same list. With
`workspace.target` `"host"`, `up` refuses a volume sandbox (exit 2): `"host"` is for a folder.

### Where the folder is in the sandbox: `workspace.target`

```jsonc
"workspace": { "target": "/workspaces" } // the default; "host": the folder at its own path
```

For a volume sandbox the target is where the volume is mounted (a path; `"host"` is refused).
The rest of this section is about bind mode.

- **A path** (`"/workspaces"`, the default): the folder given to `up` is mounted at the
  target, and everything in it at `<target>/<its path in the folder>`. `up ~/code-sbx`
  holding `aaa`, `aaa.worktrees/x`, `tools/bbb` and `tools/bbb.worktrees/y` gives
  `/workspaces/aaa`, `/workspaces/aaa.worktrees/x`, `/workspaces/tools/bbb` and
  `/workspaces/tools/bbb.worktrees/y`; the shell starts in `/workspaces`. `/workspaces` is where
  devc mounts projects, so agents that key their sessions by folder (Claude Code does) see the
  same paths in a sandbox and in a devc container.
- **`"host"`**: the folder, its repos and worktrees are at the same paths as on your computer
  (`/Users/you/code-sbx/aaa`). Works with any repo layout, including git's default absolute
  worktree links.

Every repo and worktree is found and frozen the same way in both.

The target must be an absolute path without `//`, `.` or `..` (a trailing `/` is dropped), with
no comma, quote or control character, and not `/` or under `/bin`, `/boot`, `/dev`, `/etc`,
`/home`, `/lib*`, `/opt`, `/proc`, `/root`, `/run`, `/sbin`, `/sys`, `/tmp`, `/usr` or `/var`
(the container's own trees, the sandbox user's home and devc-sbx's own files). Any other string
than an absolute path or `"host"` is refused.

A target (the default included) needs **relative worktree links**, since your computer's paths
do not exist in the sandbox. git writes absolute ones by default; switch a repo with
`git worktree repair --relative-paths` (git 2.48 or later; `git config worktree.useRelativePaths
true` for new worktrees), or set `"workspace": { "target": "host" }`. With a target, `up` refuses
(exit 2, naming the worktree and the file, and suggesting both fixes): a worktree or submodule in
the folder whose `.git` link, `gitdir` or `commondir` file holds an absolute path, and a git dir
outside the folder (a worktree's main repo or a submodule's git dir) — it has no place under the
target; give `up` a folder that holds both, or use `"host"`. `up` and `status` print where the
folder is in the sandbox; `status` also says when the running sandbox was started with another
layout (`devc-sbx build` applies it).

In the sandbox, git makes relative worktrees by default (`worktree.useRelativePaths` is set in
its `/etc/gitconfig`). That needs `core.repositoryformatversion = 1` and
`extensions.relativeWorktrees = true` in the repo's `.git/config`, which is read-only in the
sandbox, so in a repo without them `git worktree add` fails there, at once and leaving nothing but
a `-b` branch. devc-sbx never changes them on its own. With a target, `up` lists the frozen repos
(the folder's and your `devc.jsonc` mounts') that lack them and, on a terminal, asks:

```
"git worktree add" fails in the sandbox in these repos until relative worktrees are enabled in them: app, tools/bbb
Enable them now? This sets core.repositoryformatversion = 1 and extensions.relativeWorktrees = true in each repo's .git/config (git older than 2.48 can no longer read the repo). [y/N]
```

Yes writes both, in place, from your computer (`relative worktrees: enabled in 2 repos (…)`). No
(the default) is remembered in the sandbox's state, so those repos are not asked about again; a
repo found later is. Off a terminal, or with git older than 2.48 (or none) on your computer,
nothing is asked or written. Every repo still without them is named in one warning each `up`,
with the commands that enable them by hand, in this order (the extension alone, with format
version 0, makes git refuse the repo):

```
git config core.repositoryformatversion 1 && git config extensions.relativeWorktrees true
```

## Sandbox homes

A sandbox home is a folder that holds a sandbox's own settings beside the files it works on:

```
~/some-sbx
  .devc-sbx/
    config.jsonc      ← merged over ~/.config/devc-sbx/config.jsonc
    devc.jsonc        ← layered over ~/.config/devc-sbx/devc.jsonc
  mount/              ← workspace.source: mounted at workspace.target (/workspaces)
    aaa/
    aaa.worktrees/
    bbb/
```

`devc-sbx up` (no PATH) anywhere under `~/some-sbx` starts the sandbox `some-sbx`. It mounts
`mount/` as in [bind mode](#bind-mode) (repos frozen, worktrees beside their repo), and nothing
else of the home: `.devc-sbx/` is never in a sandbox. Without `mount/` when the sandbox is first
created, it uses a volume as in [volume mode](#volume-mode). Either file in `.devc-sbx/` may be
left out; so may the global config, when the home has one.

- **How the home's `config.jsonc` combines with yours.** Settings merge key by key; a list or a
  single value in the home's file replaces yours. A repo under `services.github.repos` and a
  service's `credential` are replaced whole, never merged. `devc-sbx policy` shows the result;
  an error names the file it is in.
- **`workspace.source`** (home config only): the folder to mount, relative to the home; default
  `"mount"`. It is fixed when the sandbox is created: a change is reported by `up` and `status`,
  not applied (`devc-sbx rm`, then `up`).
- **The config is the sandbox's.** The home is recorded when the sandbox is created, so `status`,
  `policy`, `exec` and `up --name some-sbx` read the same layered config from anywhere, and
  `status` / `exec` without a name find it from anywhere in the home. `up` and `status` print
  `home: ~/some-sbx (config: config.jsonc + .devc-sbx/config.jsonc)`.
- **A home owns its whole tree.** `up PATH` with PATH the home or anything inside it is refused
  (exit 2). A second sandbox from the same home is `devc-sbx up --name NAME` there. In a home,
  an existing `--name` is used as it was created; a new one is made from the home.
- **What protects the settings.** A home inside a folder some sandbox mounts writable (its bind
  folder, or a `devc.jsonc` bind) is refused: a sandbox could have written its `.devc-sbx/`. No
  sandbox may mount a known home's `.devc-sbx/`, read-only included. A `.devc-sbx/` an agent
  makes inside its folder is not a home and is ignored.

## What is where

- `~/.config/devc-sbx/config.jsonc` — your settings; `devc.jsonc` — your devcontainer settings.
- `<home>/.devc-sbx/` — a [sandbox home](#sandbox-homes)'s own `config.jsonc` and `devc.jsonc`.
- `~/.cache/devc-sbx/<name>/` — one sandbox's state: its record (`sandbox.json`: its name, mode
  and, in bind mode, its folder; for a sandbox from a home, the home; written once, when `up`
  creates it), the resolved rules
  (`policy.json`), your
  token (`secrets/github-token`, readable only by you, seen only by the proxy), every other
  service's credential (`secrets/services/<name>`, the same), their stand-ins
  (`services/<name>`, mounted read-only in the sandbox at `/run/devc-sbx/services`), the proxy's
  certificate, the risky settings found at the last `up` (`warnings.json`), what the running
  sandbox was built and last brought in line with (`applied.json`, no secrets),
  the workspace it mounted and the folders its `devc.jsonc` binds write to (`workspace.json`), the repos whose relative-worktree question you
  answered no (`relative-worktrees-declined.json`), the sandbox's environment for login shells
  (`login-env.sh`) and the generated container config (`devcontainer/`, also a volume sandbox's
  `${localWorkspaceFolder}`).
- Docker: containers `devc-sbx-<name>-proxy` and `devc-sbx-<name>-sandbox`, network
  `devc-sbx-<name>-int` (no route to the internet; only the proxy has one, and it listens only on
  this network, not on the default one it uses to reach the internet), volumes
  `devc-sbx-proxy-cache` (the proxy's certificate and its own copies of your repos, used to
  check pushes), in volume mode `devc-sbx-<name>-workspace`, and
  `devc-sbx-<name>-herdr-core` (Herdr's state). Each carries the label `devc-sbx.name=<name>`
  (containers also `devc-sbx.mode`, in bind mode `devc-sbx.folder`, and from a home `devc-sbx.home`). `down` removes containers and the
  network, never volumes; `devc-sbx rm` also removes the sandbox's labelled volumes and state.

## Tests

```sh
cd devc-sbx/cli
deno fmt --check && deno lint && deno task check && deno task test
```

The unit tests need no Docker or `gh`: they run against a fake. The end-to-end tests (bind mode,
the default target, volume mode, `services.claude` with a fake token, or a real one in
`DEVC_SBX_E2E_CLAUDE_TOKEN`) need both and
a GitHub repo you can push to; it pushes a branch named `devc-sbx-e2e-<random>` and deletes
it:

```sh
DEVC_SBX_E2E=1 DEVC_SBX_E2E_REPO=<owner>/<repo> deno task test
```

The `services.jira` end-to-end test also needs a real Atlassian API token and runs only when all
four variables are set (with `allow: ["issue.read"]`, it reads, and checks a write is refused;
it creates nothing):

```sh
DEVC_SBX_E2E=1 DEVC_SBX_E2E_REPO=<owner>/<repo> \
  DEVC_SBX_E2E_JIRA_TOKEN_FILE=~/.config/devc-sbx/jira-token \
  DEVC_SBX_E2E_JIRA_SITE=<name>.atlassian.net DEVC_SBX_E2E_JIRA_EMAIL=<you@example.com> \
  DEVC_SBX_E2E_JIRA_PROJECT=<KEY> deno task test
```

The proxy is documented in [proxy/README.md](proxy/README.md).
