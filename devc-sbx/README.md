# devc-sbx

A safe place to let a coding agent work on your code. A sandbox — a container, which is like a
small separate computer running on yours — comes from a [sandbox home](#sandbox-homes): a folder
`devc-sbx init` makes, holding the sandbox's settings (`.devc-sbx/`) and a `mount/` folder for
the repos it works on. `devc-sbx up` in the home starts it, named after the home. In a host-mode
home `mount/` is the workspace; in a volume-mode home the workspace is a Docker volume of its own
and `mount/` is a folder for handing files back (see
[the workspace](#the-workspace-host-or-volume)). The agent can edit the files there, run commands
and use git and GitHub, but:

- **It never holds your GitHub credential.** It gets a stand-in token that only works through a
  proxy devc-sbx runs beside it. The proxy holds your real token and uses it only for what your
  rules allow: fetching the repos you list, and pushing to the branches you list. Your Claude
  token can be held the same way ([Claude without a login](#claude-without-a-login)).
- **It cannot change the git settings of your repos.** Every repo in the home's `mount/` has its
  `.git/config` and `.git/hooks` read-only inside the sandbox. What it writes in `mount/` is on
  your computer, so look before you run git or project code there (see
  [Host mode](#host-mode)). In a volume sandbox it works in the volume, and its work leaves by
  `git push` (or what it puts in `mount/`).
- **Nothing it can write configures it.** Settings live in `~/.config/devc-sbx/` on your
  computer (`config.jsonc`, and optionally your own devcontainer settings in `devc.jsonc`), and in
  each [sandbox home](#sandbox-homes)'s `.devc-sbx/`, beside the `mount/` folder the sandbox
  mounts, never in it. The sandbox cannot see or change any of them.

You do not need to know Docker or devcontainers to use it.

## Install

On macOS or Linux, just devc-sbx:

```sh
curl -fsSL https://github.com/devc-tools/devc-tools/releases/latest/download/install-devc-sbx.sh | sh
```

or devc-sbx with the rest of devc-tools (devc, and on macOS devc-bridge), which installs it by
default:

```sh
curl -fsSL https://github.com/devc-tools/devc-tools/releases/latest/download/install.sh | sh
```

Either puts `devc-sbx` in `~/.local/bin` (the installer prints the line to add if that is not on
your `PATH`; see [docs/install.md](../docs/install.md) for its options). Run the same line again
to upgrade.

To type a shorter name, add a symlink beside it (`ln -s devc-sbx ~/.local/bin/sbx`) or a shell
function that keeps the name (`sbx() { (exec -a sbx devc-sbx "$@"); }`). Keep `devc-sbx` itself:
devc looks for it by that name. devc-sbx's help and messages show the name it was started under,
so the commands they suggest are ones you can type (run from source with a plain `deno run`, it
shows `devc-sbx`).

devc-sbx runs its proxy (a small program in a container image,
`ghcr.io/devc-tools/devc-sbx-proxy:src-<hash>`, tagged by a hash of the proxy's source, the one
your devc-sbx was released with). When Docker is running, the installer downloads it
(`devc-sbx pull`; `DEVC_NO_PULL=1` skips that); otherwise the first `up` does. A release that
leaves the proxy alone ships the same image, so upgrading downloads nothing new. After an upgrade that changed the proxy, `devc-sbx status` lists
a running sandbox's proxy under `config changed:`, and the next `devc-sbx up` moves it to the new
one without a `build` (see [`up` on a running sandbox](#up-on-a-running-sandbox)).

## What you need

- **Docker Desktop** (or Docker on Linux), installed and running:
  <https://www.docker.com/products/docker-desktop/>.
- **The GitHub CLI**, logged in: install it from <https://cli.github.com>, then run
  `gh auth login` once. devc-sbx reads your token from it each time a sandbox starts. (Or point
  `services.github.credential` at an environment variable, a file or another command; see
  [the GitHub credential](#the-github-credential).)

## Quick start

```sh
devc-sbx init --global # writes ~/.config/devc-sbx/config.jsonc and devc.jsonc
# edit it: list the GitHub repos every sandbox may use under services.github (see below)

mkdir -p ~/sbx/acme && cd ~/sbx/acme
devc-sbx init --host   # a sandbox home: .devc-sbx/ (its settings) and mount/ (its workspace)
git clone https://github.com/<owner>/<repo> mount/<repo>
devc-sbx up            # start the sandbox "acme": mount/ at /workspaces, its repos' git config read-only
devc-sbx exec          # open a shell inside it; run your agent there (e.g. `claude`)
devc-sbx down          # stop it

devc-sbx init --volume --path ~/sbx/scratch   # or a home whose workspace is a Docker volume
devc-sbx up --path ~/sbx/scratch
devc-sbx ls            # every sandbox: name, mode, state, home
```

Commands without a NAME use the sandbox of the home holding the current folder.

## The config file

`~/.config/devc-sbx/config.jsonc` holds devc-sbx's settings; your own devcontainer settings go in
[the user devcontainer file](#your-own-devcontainer-settings-devcjsonc) beside it. Both apply to
every sandbox; a [sandbox home](#sandbox-homes) can add its own on top. Comments are allowed.

The file has two parts: the **sandbox** settings first (alphabetical), then **`services`**, one block per service
whose credential the proxy holds (`github` first; see [Services](#services)). `devc-sbx init --global` writes a commented starter in
this order.

```jsonc
{
  // ---- Sandbox ----
  "agents": ["claude"], // any of "claude", "copilot", "pi", "opencode"
  "egress": {
    "public": ["*"], // "*": any public host; a list without "*" is an allowlist
    "private": [], // VPN and local-network hosts, e.g. "*.corp.example", "host.docker.internal:5432"
    "deny": [] // always refused, e.g. "*.example.net", "metrics.example.org:443"
  },
  "git": { "name": "Your Name", "email": "you@example.com" }, // optional
  "herdr": "prompt", // the default: up asks before adding the Herdr machine; "auto", "off"
  "image": "mcr.microsoft.com/devcontainers/base:ubuntu", // optional
  "workspace": {
    "target": "/workspaces", // the default; see "The workspace"
    "maxRepos": 500, // the default
    "repos": { "your-name/your-repo": "tools/your-repo" } // optional; see "Cloning your repos"
  },

  // ---- Services ----
  "services": {
    "github": {
      "credential": { "source": { "command": ["gh", "auth", "token"] } }, // the default
      "allow": ["user.read"], // GitHub API groups naming no repo; see "GitHub API groups"
      "profiles": { // named rule sets repo entries use; see "Profiles" below
        "work": {
          "push": [{ "branch": "*", "force": true }], // any branch except the default one
          "pushDefaultBranch": { "branch": "main" }, // the default branch, while named main
          "allow": ["repo.read", "pr.create", "pr.comment"]
        },
        "readonly": { "allow": ["repo.read"] }
      },
      "repos": {
        "acme/api": "work", // the profile's rules
        "acme/infra": { "use": "work", "workflows": true }, // the profile, one key replaced
        "acme/legacy": {
          "use": "work",
          "pushDefaultBranch": { "branch": "master" }
        },
        "your-name/your-repo": {
          "push": [{ "branch": "*", "force": true }], // any branch except the default one
          "pushDefaultBranch": false, // the default: no pushes to the default branch
          "tags": [{ "tag": "v*" }], // create tags; "force"/"delete" to move/remove
          "workflows": false, // true: allow pushing new workflow and local action files
          "allow": ["repo.read", "pr.create", "pr.comment"] // what gh may do; none: no API
        },
        "your-name/other-repo": {}, // listed: fetch with your token, no pushes
        "${localEnv:GITHUB_USER}/fork": {}, // from a .env file; see "Variables in config"
        "acme/*": "readonly" // every acme repo not listed itself; see "Wildcards" below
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
    "gcloud": { // optional; see "Google Cloud"
      "projects": ["my-project"], // project IDs the agent may read; the first is the default
      "allow": ["logging.read"] // groups; none listed: no access; see "Google Cloud groups"
    },
    "cloudflare": { // optional; see "Cloudflare"
      "credential": {
        "source": { "file": "~/.config/devc-sbx/cloudflare-token" }
      },
      "account": "0123456789abcdef0123456789abcdef",
      "workers": { "my-app": ["worker.deploy"] }, // resources by name, each with its groups
      "kv": { "my-app-*": ["kv.read", "kv.write"] }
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
- **Profiles** (`services.github.profiles`): named rule sets, so one set of rules can serve many
  repos. A profile's name is lower-case letters, digits and `-`; it takes the keys a repo entry
  does (`push`, `tags`, `workflows`, `allow`). A repo entry is one of:
  - **a string**, the profile's name: `"acme/api": "work"` gets the profile's rules;
  - **an object with `"use"`** and some of the keys: `{ "use": "work", "workflows": true }`.
    Each key given **replaces** the profile's (an `"allow"` here is the repo's whole list, not
    added to the profile's);
  - **an object without `"use"`**: the repo's own rules, as above.

  A profile cannot use another profile; a profile no repo uses is fine. A name no profile has
  is refused (`no profile "wrok" (profiles: readonly, work)`). A profile's `pushDefaultBranch`
  names one branch: a repo whose default branch is named otherwise gets no pushes to it (fail
  closed; the refusal says what to set), so give such a repo its own
  (`{ "use": "work", "pushDefaultBranch": { "branch": "master" } }`). Profiles never reach the proxy: `up` writes each repo's rules
  out in full. `devc-sbx policy github` shows a repo's profile beside it
  (`acme/api (profile work)`), and editing a profile changes every repo that uses it on the next
  `up`.
- **Wildcards**: a repo key may end in `*`: `"acme/*"` (every repo of `acme`) or
  `"acme/svc-*"` (those whose name starts `svc-`). The owner is always written out, and `*`
  appears once, at the end (`*/*`, `acme/*-svc` and `acme/a*b` are refused). A repo uses its
  own key when it has one, else the wildcard key with the longest prefix that matches it
  (names ignore case); the entry chosen is used whole, never merged with another
  (`acme/infra` listed itself gets nothing from `acme/*`). A repo no key matches is not
  listed. Refusals name the key that matched: `no push rule for feat in acme/web (via acme/*)`.
  - **What a wildcard costs:** `acme/*` sends your token with requests for **every** repo of
    `acme` your token can reach, private ones included, and for repos created in or
    transferred into `acme` later, none of them named in your config. Only the entry's rules
    limit what the sandbox does there, so pair `*` with a narrow profile such as `readonly`
    and list the repos the agent should push to by name. A search across a whole organization
    (`org:acme`) still needs `search.read`; `acme/*` does not allow it.
- **Repos not listed follow `egress`.** With `"*"` in `egress.public`, public ones can be cloned
  and fetched without your token, like any public site (their archives on
  `codeload.github.com` already can be downloaded); with an allowlist they are refused. Private
  ones fail either way, and pushes to a repo not listed are always refused. `up` and `status`
  say which applies.
- **Push rules.** No rules means no pushes. `*` matches any characters, `/` included. A branch
  with no matching rule is refused. `"force": true` allows rewriting history (a non-fast-forward
  push); `"delete": true` allows deleting the branch. Push rules never match your repo's default
  branch (usually `main`), so `*` never lets the agent push to it.
- **The default branch: `pushDefaultBranch`.** `false` (the default) refuses every push to it.
  `{ "branch": "main" }` allows pushes while the default branch is named `main`; add
  `"force": true` to allow rewriting it (GitHub never deletes a default branch). It names the
  branch exactly, so renaming the default branch or switching it to another one takes access
  away, never adds it: pushes stop until you update the name. The old form, a push rule with
  `"default": true`, is refused, and the message gives the `pushDefaultBranch` to write instead.
- **Workflow files.** GitHub runs a pushed commit's own `.github/workflows/` files, and the local
  actions under `.github/actions/` they use, with your repo's secrets, on any branch. So by
  default (`"workflows": false`) a push (branch or tag) is refused when it brings a version of a
  file there that is neither the default branch's nor the one the ref already has on GitHub. A
  branch can keep a workflow change you pushed yourself, and pick up the default branch's. Set
  `"workflows": true` on a repo to allow such pushes.
- **Refusals** reach the agent as git errors starting `devc-sbx:`, e.g.
  `! [remote rejected] main -> main (devc-sbx: main is the default branch of …)`.
- **`egress`** is about every other website. An entry names hosts, not addresses, and whether a
  name is public or private is known only when it resolves, so there are two lists: `"public"`
  for hosts reached at public addresses and `"private"` for hosts on your VPN or local network.
  Entries in `"public"`, `"private"` and `"deny"` are a host — `"example.com"`,
  `"*.example.com"`, `"10.0.0.5"`, `"[fd00::5]"` — optionally with a port: `"example.com:8443"`.
  No port means every port. A `*.` entry covers names under the domain, not the domain itself.
  - **`"public"`:** `["*"]` (the default) lets the sandbox reach any public host (never with your
    GitHub token); a list without `"*"` is an allowlist: only GitHub and the hosts listed. `"*"`
    takes no port.
  - **Your machine and local network are refused** unless `"private"` lists the host: your Mac
    or PC through Docker (`host.docker.internal`), the Docker networks and other containers, your
    LAN and VPN (`10.x`, `172.16–31.x`, `192.168.x`, IPv6 local addresses), carrier-grade NAT and
    cloud metadata (`169.254.169.254`). The check is on the address actually connected to, so a
    name that resolves there (now or later) is refused too, whatever `"public"` says. The refusal
    says what to add, e.g. `devc-sbx: host.docker.internal is the Docker host or this machine; add
    "host.docker.internal:8000" to egress.private to open it`.
  - **`"private"`** opens what it lists, wildcards and port-less entries included:
    `"*.corp.example"` opens every host under `corp.example` on every port,
    `"host.docker.internal:5432"` one port of your computer. It never holds `"*"`. A host in
    `"private"` passes an allowlist, but reaches only private addresses: if it resolves to a public
    one, list it in `"public"` too (with `"*"` in `"public"` it is reached anyway).
  - **Never reachable**, whatever the settings: loopback (`localhost`, `127.x`, `::1`: inside the
    proxy's container that is the proxy itself), `0.0.0.0`, multicast and broadcast.
  - **`"deny"`** refuses its entries whatever the other lists say, before anything else. It cannot
    name `github.com`, `api.github.com` or `uploads.github.com` (the repo rules govern those), or
    be `"*"`. Nor can it cover a configured service's hosts (`api.anthropic.com` with
    `services.claude`, `api.atlassian.com` and the site with `services.jira`,
    `logging.googleapis.com` and the listed Maven repos' hosts with `services.gcloud`, `api.cloudflare.com` with `services.cloudflare`, a custom service's `hosts`): the service's own rules govern those, and an allowlist need not list them.
- **`workspace`**: where the workspace is in the sandbox (`target`), the most repos and
  worktrees `up` freezes in a home's `mount/` (`maxRepos`, default 500), the repos
  `devc-sbx clone` puts in it (`repos`; see [Cloning your repos](#cloning-your-repos-devc-sbx-clone)), and, in a
  [sandbox home](#sandbox-homes)'s config only, its `mode` (`"host"` or `"volume"`, required
  there; `devc-sbx init` writes it); see [the workspace](#the-workspace-host-or-volume).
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

- **Built-ins** are named: `github` (always present), `claude`, `jira`, `gcloud` and `cloudflare`. devc-sbx knows their
  hosts and how their credential is sent; their `credential` has only a `source`.
- **Any other name** (lower-case letters, digits and `-`) is **your own service**: you give its
  `hosts`, how its credential is sent (`credential.target`) and what it may do (`allow` rules).
  See [your own services](#your-own-services).
- **`credential.source`** says where `up` reads the value on your machine, as for
  [the GitHub credential](#the-github-credential): exactly one of `command`, `env` or `file`. The
  file never holds the value itself.
- **`allow` is opt-in.** Nothing is allowed until named: GitHub repos are listed and take API
  groups ([GitHub API groups](#github-api-groups)), Jira and Google Cloud take groups ([Jira groups](#jira-groups),
  [Google Cloud groups](#google-cloud-groups)), Cloudflare takes groups per listed resource
  ([Cloudflare groups](#cloudflare-groups)), your own services take method and path rules. Claude is the exception:
  every request to `api.anthropic.com` is allowed.
- **`up` on a running sandbox** applies `source` values, `hosts` and `allow` live. Adding or
  removing a service, or changing a `target`, takes `devc-sbx build` (the sandbox's environment is
  set when it is built).

Inside the sandbox each service's stand-in is also in `/run/devc-sbx/services/<name>` (one
read-only file per service, GitHub's as `github`), for tools that read a token from a file.

- **Only the stand-in is accepted** on a service's hosts (GitHub's `github.com`,
  `api.github.com` and `uploads.github.com` included). A request whose credential header holds
  anything else (another token, the right user with another password, the stand-in in another
  form) is refused before anything else is judged:
  `devc-sbx: services.jira: only the sandbox's placeholder is accepted here, as "Authorization: Bearer <placeholder>" (or Basic, with the account's email as the user); it is in /run/devc-sbx/services/jira`.
  The credential header is `Authorization`, or a custom service's own header. A request with
  no credential is still judged and forwarded, without one (git asks for credentials only after a
  401; anonymous reads stay possible).
- **Every response from those hosts says whether the proxy sent the real credential:**
  `Devc-Sbx-Credential: injected`, or `none`. A 401 with `none` means the request did not carry
  the stand-in; with `injected`, the service itself refused your token.
- **Agents see how to call each service** in `/etc/devc-sbx/services/<name>.txt` (read-only):
  its hosts, the stand-in's file, the header form, the base URL (Jira's with your cloud id), an
  example, and its groups with their exact rules (`devc-sbx policy <name>`, paths filled in),
  the allowed ones marked. Built from the sandbox's config: your Jira email and site, your
  Google Cloud projects. `up` rewrites them whenever it changes the policy, from the running
  proxy's own rules (a proxy that cannot list them leaves the files as they were and `up` says
  `service details not updated: <reason>`). They hold no credential or stand-in value. A
  sandbox built before them lists `service details at /etc/devc-sbx/services` under
  `needs build:`.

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

- **`policy SERVICE`** (`github`, `claude`, `jira`, `gcloud`, `cloudflare`, `egress` or one of your own) lists every group
  the service has, applied or not, each with its description and rules, the applied ones marked
  `✓`: what each group you could add would let through. `policy github` adds each repo's git
  rules and the checks that are not a method and path (GraphQL nested reads, node ids, search
  scope, ref writes), with the field lists the proxy uses. A service not configured is listed
  with how to add it.
- **`--config`** shows the rules `config.jsonc` would give at `devc-sbx up`, with no sandbox (the
  Jira cloud id is not known yet: paths keep `{cloudId}`).
- **`--json`** prints the same rules as data: every group of every service with `applied`, the
  config key that turns it on, and each service's credential source.
- **`--name NAME`** picks the sandbox (default: the one of the home holding the current folder).
  Outside every home, `--config` shows the global file alone.
- `⚠` lines are the catalogs' notes on groups that reach further than their name suggests;
  groups, descriptions and notes are in [proxy/catalog/](proxy/catalog/). An unknown group in
  `allow` ends with the `devc-sbx policy` command that lists them.

Agents in the sandbox see a summary of the same rules at `/etc/devc-sbx/policy.txt` (read-only):
the lines `devc-sbx status` prints under `policy:` and `services:`, each service with a
`token:` row naming its stand-in's file, a closing `details` list naming each service's details
file (see [Services](#services)), and when they were written.
`up` rewrites it whenever it changes the policy, on a running sandbox too, and the agent note
tells agents to read it before relying on some access and again after a refusal. It holds no
credential or placeholder. A sandbox built before the file existed lists it under
`needs build:` until `devc-sbx build`.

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
only to the proxy (`secrets/github-token`); the sandbox gets the stand-in (`$GH_TOKEN`, and
`/run/devc-sbx/services/github`). On GitHub's hosts only the stand-in is accepted: a request
with another token is refused (`devc-sbx: GitHub's hosts accept only the sandbox's placeholder
in Authorization …`), never forwarded with it. `up` on a running sandbox reads it again
(`credential updated: github`), so a rotated token reaches it without a rebuild.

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
    rule for the base (`pushDefaultBranch` naming it when it is the default branch). With `"workflows": false`, a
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
   `site` and `email` may come from a `.env` file: see [Variables in config](#variables-in-config).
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
into the proxy: acli's paths are those acli 1.3.42 was seen to use, and REST has the calls for the
same operations.

| Group               | `acli jira workitem …` commands                                    | REST, under `/ex/jira/<cloud id>/rest/api/3`                               |
| ------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `issue.read`        | every read: `view`, `search`, the `list` commands, …               | every `GET`, and the reads sent as `POST` (below)                          |
| `issue.create`      | `create` (also a sub-task, `--parent`), `create-bulk`, `clone`     | `POST /issue` (checked)                                                    |
| `issue.edit`        | `edit` (summary, description, labels), `assign`                    | `PUT /issue/<key>` (checked), `PUT /issue/<key>/assignee`                  |
| `issue.transition`  | `transition`                                                       | `POST /issue/<key>/transitions` (checked)                                  |
| `issue.delete`      | `delete`                                                           | `DELETE /issue/<key>`                                                      |
| `issue.archive`     | `archive`, `unarchive`                                             | `PUT /issue/archive`, `PUT /issue/unarchive`                               |
| `comment.add`       | `comment create`                                                   | `POST /issue/<key>/comment`                                                |
| `comment.edit`      | `comment update`, `comment create --edit-last`                     | `PUT /issue/<key>/comment/<id>`                                            |
| `comment.delete`    | `comment delete`                                                   | `DELETE /issue/<key>/comment/<id>`                                         |
| `worklog.add`       | none                                                               | `POST /issue/<key>/worklog`                                                |
| `worklog.edit`      | none                                                               | `PUT /issue/<key>/worklog/<id>`                                            |
| `worklog.delete`    | none                                                               | `DELETE /issue/<key>/worklog/<id>`                                         |
| `attachment.add`    | none                                                               | `POST /issue/<key>/attachments` (multipart, `X-Atlassian-Token: no-check`) |
| `attachment.delete` | `attachment delete`                                                | `DELETE /attachment/<id>`                                                  |
| `watcher.delete`    | `watcher remove`                                                   | `DELETE /issue/<key>/watchers?accountId=<id>`                              |
| `link.add`          | `link create` (`--type` takes the link type's name, e.g. `Blocks`) | `POST /issueLink` (checked)                                                |
| `link.delete`       | `link delete`                                                      | `DELETE /issueLink/<id>`                                                   |

`devc-sbx policy jira` lists these groups with their rules, the ones your config allows marked
(see [Seeing the policy](#seeing-the-policy)).

- **REST calls need no email**: send the stand-in as `Authorization: Bearer`, and the proxy
  sends Jira the Basic login it needs, with the `email` from your config. acli's own form (Basic
  with that email) works too; Basic with any other user is refused.
- **`issue.read`** passes `GET`, `HEAD` and `OPTIONS` on both prefixes, the three `POST`s an
  acli search sends (`…/rest/api/3/jql/parse`, `…/issue/search/jql`,
  `…/issue/search/approximate-count`), and REST's reads sent as `POST`
  (`…/rest/api/3/search/jql`, `…/search/approximate-count`, `…/issue/bulkfetch`,
  `…/issue/watching`, `…/issue/<key>/changelog/list`, `…/changelog/bulkfetch`, `…/comment/list`,
  `…/worklog/list`, `…/jql/match`), so a REST
  client can search with the stand-in on `https://api.atlassian.com/ex/jira/<cloud id>`.
  Your site's own URL (`https://<site>/rest/api/3/…`) never gets the token. Not included: the
  deprecated `POST …/rest/api/3/search` and `…/expression/eval`.
- **List `issue.read` alongside write groups** when a command looks issues up first: every
  `--jql` or `--filter` form (`edit`, `assign`, `transition`, `delete`, `archive`, `clone`,
  `comment create`) searches before it writes. A command on given keys makes no read first.
- **`issue.edit`'s REST edit is checked** beyond its path, so it edits fields and nothing else.
  `PUT …/rest/api/3/issue/<key>` (a key such as `DEV-12`, or an issue id) passes only with a
  body that is one JSON object of `fields` and `update`, neither naming `comment`, `worklog`,
  `issuelinks` or `attachment` (those have their own groups). Refused: `properties`,
  `historyMetadata`, `transition`, a key given twice, an encoded body, a body over 1 MiB, the
  `overrideScreenSecurity` and `overrideEditableFlag` flags, and `…/issue/archive` and
  `…/issue/unarchive` (`issue.archive`'s). The values aren't checked: any field your token may
  edit, set with any operation, and Jira's history records it. acli can't set custom fields, so
  this is how they are set; the sandbox's `/etc/devc-sbx/services/jira.txt` also lists how to
  find their ids and read them. For example, with
  `allow: ["issue.read", "issue.edit"]`:

  ```sh
  curl -H "Authorization: Bearer $(cat /run/devc-sbx/services/jira)" -X PUT \
    -H 'Content-Type: application/json' -d '{"fields": {"customfield_10042": "x"}}' \
    "https://api.atlassian.com/ex/jira/<cloud id>/rest/api/3/issue/DEV-12"
  ```

- **Three more REST writes are checked**, since Jira's call can do more than the group. All
  refuse an encoded body, one over 1 MiB, a key given twice and the `override…` flags:
  - `POST …/issue` (`issue.create`): a body of `fields` and `update` only, as `issue.edit`'s, so
    a create can't also transition, comment or link.
  - `POST …/issue/<key>/transitions` (`issue.transition`): the transition's id
    (`GET …/transitions` lists them) and, if the workflow wants one, `resolution`, which Jira's
    history records. Set any other field with `issue.edit` first:
    `{"transition": {"id": "31"}, "fields": {"resolution": {"name": "Done"}}}`.
  - `POST …/issueLink` (`link.add`): `type`, `inwardIssue` and `outwardIssue`; its `comment` is
    refused.
- **REST text is ADF**, Atlassian's JSON document format, not plain text: comment bodies,
  descriptions and multi-line custom fields. With `comment.add`:

  ```sh
  curl -H "Authorization: Bearer $(cat /run/devc-sbx/services/jira)" \
    -H 'Content-Type: application/json' \
    -d '{"body": {"type": "doc", "version": 1, "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Done"}]}]}}' \
    "https://api.atlassian.com/ex/jira/<cloud id>/rest/api/3/issue/DEV-12/comment"
  ```

- **A group allows many issues at once.** acli sends one request with every key (a `--jql`
  form included) to the same path as for one key, so a group cannot keep bulk changes out.
  The REST calls take one issue each, except archiving, and a delete with `?deleteSubtasks=true`.
- **Deletes are ordinary groups**, off until listed: `issue.delete`, `comment.delete`,
  `worklog.delete`, `attachment.delete`, `watcher.delete`, `link.delete`.
- **Comment edits and deletes are not limited to your own comments** by the proxy (the path
  names only the issue and the comment); Jira's permissions decide.
- **Jira still decides.** A group lets a request through the proxy; your project permissions
  may still refuse it. A group covers a kind of operation, not content (`issue.edit` can blank
  a field).
- **Refused:** anything in no group, such as REST's bulk calls (`…/bulk/issues/…`,
  `POST …/issue/bulk`, `POST …/issue/archive` by JQL), issue properties, notifications, votes,
  remote links, adding a watcher and every write under `…/rest/api/2`; and every request on
  another site's cloud id.

### Google Cloud

With `services.gcloud` set, the sandbox gets the Google Cloud CLI, `gcloud`, and the proxy holds
your Google login: gcloud gets a stand-in token, and on `logging.googleapis.com` (and the
Artifact Registry hosts you list) the proxy swaps it for a real access token, only on the requests
the groups in `allow` name, for the projects in `projects` and the Maven repos in `artifacts`.
With no group, nothing gets through.

1. Log in once on your computer (no service account, no key):

   ```sh
   gcloud auth application-default login
   ```

   This writes `~/.config/gcloud/application_default_credentials.json` (only you can read it),
   where devc-sbx looks by default.

2. Add the block, in `~/.config/devc-sbx/config.jsonc`:

   ```jsonc
   "services": {
     "github": { … },
     "gcloud": {
       // optional; this is the default:
       // "credential": { "source": { "file": "~/.config/gcloud/application_default_credentials.json" } },
       // for logging.read: project IDs, not numbers; the first is the CLI's default
       "projects": ["acme-web", "acme-web-prod"],
       // for artifacts.read: Maven repos, <location>-maven.pkg.dev/<project>/<repo>
       "artifacts": ["us-central1-maven.pkg.dev/acme-web/libs-release"],
       "allow": ["logging.read", "artifacts.read"] // see "Google Cloud groups"; none: no access
     }
   }
   ```

   The credential forms and their checks are those of
   [the GitHub credential](#the-github-credential), except that the value is the login's JSON
   (`"type": "authorized_user"`), not one word; a service-account key or any other kind is
   refused. `projects` and `artifacts` are each needed only by their group, and neither gives
   access to the other's. `egress.deny` may not cover `logging.googleapis.com` or a listed repo's
   host.

3. `devc-sbx build` (or `up`, if it is not running). `up` checks the login once at Google's token
   endpoint (an expired one says to run the login again), installs the Google Cloud CLI in the
   image (from Google's apt repository: the image needs `apt-get`), and sets
   `CLOUDSDK_AUTH_ACCESS_TOKEN_FILE` (the stand-in's file), `CLOUDSDK_CORE_PROJECT` (the first
   project, if any), `CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE` and `CLOUDSDK_CORE_DISABLE_USAGE_REPORTING`. The
   summary's `services:` line lists `gcloud (2 projects, 1 artifact repo, logging.read,
   artifacts.read)`, and `devc-sbx status`
   lists it under `services:` with the host, `Authorization: Bearer (minted from your Google
   login)`, the env names, the projects and its groups.

Then, in the sandbox: `gcloud logging read 'severity>=ERROR' --limit 20`,
`gcloud logging read 'resource.type="cloud_run_revision"' --project acme-web-prod --freshness 1h`,
`gcloud logging logs list`. A Gradle build that uses Google's Artifact Registry plugin resolves
from the listed repos with no change to the build.

- **What may pass** is the groups in `allow`: see [Google Cloud groups](#google-cloud-groups).
- **The proxy mints the tokens.** Access tokens last an hour; the proxy gets a new one from your
  login when the one it holds is 5 minutes from expiring, so a sandbox keeps working for as
  long as the login does. The login never enters the sandbox: only the stand-in does
  (`cat /run/devc-sbx/services/gcloud` shows it).
- **An expired or revoked login** (or your organization's forced re-login) makes every request
  fail with `services.gcloud: the Google login has expired or was revoked; run "gcloud auth
  application-default login" on your computer, then devc-sbx up`.
- **No login in the sandbox.** `gcloud auth login`, `gcloud auth application-default login` and
  `gcloud auth activate-service-account` are not supported there: they would put a real
  credential in the sandbox. `gcloud auth list` says `No credentialed accounts.` and
  `gcloud auth print-access-token` prints the stand-in; both are fine.
- **A slow `logging read` is usually Google's rate limit**, not the proxy: Google answers
  `entries:list` with 429 after a few reads a minute, and gcloud waits and retries on its own.
  The proxy passes the 429 through unchanged.
- **A refusal** is a 403 whose body is the proxy's message (`devc-sbx: services.gcloud: …`);
  how much of it gcloud prints varies. The proxy's log always has it
  (`docker logs devc-sbx-<name>-proxy`, a line with `"op":"gcloud"`, the method, path and reason).
- **Other Google hosts are ordinary hosts.** `gcloud config list` also asks
  `cloudresourcemanager.googleapis.com` about the project; it gets no token (a 401, or the proxy's
  refusal under an allowlist) and `config list` still works.
- **`gcloud config config-helper`**, which build tools run to get a token, gives the stand-in and an
  expiry in 2099. gcloud itself gives no expiry for a token read from a file, and the Artifact
  Registry Gradle plugin fails without one, so the image has a small wrapper,
  `/usr/local/bin/gcloud`, that fills it in; every other command goes straight to the real CLI. A
  sandbox built before the wrapper existed needs `devc-sbx build`.
- **`up` on a running sandbox** reads the login again and applies `allow`, `projects` and
  `artifacts` live. A
  new first project (`CLOUDSDK_CORE_PROJECT`) and adding or removing `services.gcloud` take
  `devc-sbx build` (the CLI is part of the image); `up` lists them under `needs build:`.

### Google Cloud groups

gcloud, a build tool or `curl` with the stand-in gets only what a listed group allows, for the
projects in `projects` and the repos in `artifacts`. The groups are defined in
[proxy/catalog/gcloud.json](proxy/catalog/gcloud.json), built into the proxy; the logging
requests are those gcloud 596 was seen to send.

| Group            | What it is for                                                                         |
| ---------------- | -------------------------------------------------------------------------------------- |
| `logging.read`   | `gcloud logging read` (any filter, order, freshness, view), `gcloud logging logs list` |
| `artifacts.read` | Gradle and Maven builds resolving packages from the repos in `artifacts`               |

`devc-sbx policy gcloud` lists the groups with their rules, the ones your config allows marked
(see [Seeing the policy](#seeing-the-policy)).

- **`logging.read`** passes two requests: `GET /v2/projects/<listed>/logs` (the log names, for a
  `logName=` filter) and `POST /v2/entries:list` (the entries), whose body is checked:
  `resourceNames` must name only listed projects (`projects/<id>`, or a log view of one,
  `projects/<id>/locations/<loc>/buckets/<bucket>/views/<view>`), and the body may hold only
  `resourceNames`, `filter`, `orderBy`, `pageSize` and `pageToken`. An organization, a folder, a
  billing account, a project number or another project is refused, as are `projectIds`, a
  snake_case key (`resource_names`), a query parameter other than `alt`, `prettyPrint`,
  `fields` and `$.xgafv`, a method override, an encoded body and a body over 1 MiB. The filter is
  not checked: `resourceNames` bounds what it can read.
- **`artifacts.read`** passes `GET` and `HEAD` below `/<project>/<repo>/` on the listed repo's own
  host, and nothing else: no publishing, no deleting, no repo you did not list. A request with a
  body or a method-override header is refused. On these hosts the stand-in is accepted only as
  Google's tools send it, HTTP Basic with the user `oauth2accesstoken`; on
  `logging.googleapis.com` only as a bearer token. A virtual repo serves whatever its upstream
  repos hold. Maven repos only: Artifact Registry's Docker, npm and Python hosts are ordinary
  hosts, with no credential.
- **Not included:** the logging setup (`logging sinks`, `buckets`, `views`, `metrics`,
  `settings`, `resource-descriptors`), saved and recent queries, every write and delete, and
  `gcloud beta logging tail` (it streams over gRPC, which the proxy cannot carry).
- **Google still decides.** A group lets a request through the proxy; your own permissions in
  the project may still refuse it.

### Cloudflare

With `services.cloudflare` set, wrangler in the sandbox works on the resources you list and no
others. The proxy holds your Cloudflare API token and wrangler gets a stand-in. Cloudflare's own
tokens cannot do this: one that may deploy a worker may deploy every worker in the account.

1. Create an API token at [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens)
   for your one account, with edit permission for what the project uses (Workers Scripts, Workers
   KV Storage, D1, Workers R2 Storage, Queues, Cloudflare Pages) and Workers Tail read for
   `wrangler tail`. **Give it no zone permissions**: the proxy refuses every zone request anyway,
   and a token that cannot do it is a second lock. devc-sbx cannot check what a token may do.

2. Save it in a file only you can read:

   ```sh
   (umask 077; cat > ~/.config/devc-sbx/cloudflare-token)
   ```

   Paste the token, press Enter, then Ctrl-D.

3. Add the block to the project's [sandbox home](#sandbox-homes) config (or the global one).
   `wrangler whoami` on your computer shows the account ID.

   ```jsonc
   "services": {
     "cloudflare": {
       "credential": { "source": { "file": "~/.config/devc-sbx/cloudflare-token" } },
       "account": "0123456789abcdef0123456789abcdef",
       "allow": ["account.read"], // groups for requests naming no resource; optional
       "workers": { "home-dash": ["worker.deploy", "worker.secret", "worker.tail"] },
       "kv":      { "home-dash-*": ["kv.read", "kv.write", "kv.create"] },
       "d1":      { "home-dash": ["d1.query"] },
       "r2":      { "home-dash-assets": ["r2.read", "r2.write"] },
       "queues":  { "home-dash-jobs": ["queue.read", "queue.consume"] },
       "pages":   { "home-dash-site": ["pages.deploy"] }
     }
   }
   ```

4. `devc-sbx build` (or `up`, if it is not running). The sandbox gets `CLOUDFLARE_API_TOKEN` (the
   stand-in), `CLOUDFLARE_ACCOUNT_ID` and `WRANGLER_SEND_METRICS=false`. wrangler is the project's
   own (`npx wrangler deploy`); devc-sbx does not install it. The summary says
   `cloudflare (1 worker, 1 kv, …)`.

> **Listing a resource lets a deployed worker use it.** A worker can read and write everything
> bound to it, and the agent writes its code. So an agent with `worker.deploy` or `pages.deploy`
> can use the data of every resource you list, whatever its groups, even `[]`. List only what
> belongs to the project.

- **Names.** A key is a resource's name (never its ID) or a prefix ending in one `*`. When several
  match, the longest wins and its groups are used alone. A key that matches nothing yet is fine:
  it is how you let the agent create something. `[]` means the resource may be bound to a worker
  and nothing else.
- **New resources.** A worker is created by its first deploy. The other kinds need their create
  group on a key matching the new name (`kv.create`, `d1.create`, …).
- **Nothing is deleted unless you say so.** `worker.delete`, `kv.delete`, `d1.delete`, `r2.delete`,
  `queue.delete` and `pages.delete` are groups of their own. Data inside a resource is another
  matter: `kv.write`, `r2.write` and `d1.query` can delete keys, objects and rows. A deploy that
  deletes a Durable Object class deletes its stored data, so it needs `worker.delete` as well as
  `worker.deploy`. A forced worker delete (`wrangler delete --force`), which ignores other workers
  that use it, is always refused.
- **No DNS, routes or custom domains**, whatever the config says. A new worker gets a
  `<name>.<your subdomain>.workers.dev` address (`"workers_dev": true` in the wrangler config).
  For your own domain, add it yourself in the Cloudflare dashboard (the worker's Settings, Domains &
  Routes) and keep `routes` out of the wrangler config: with it, the code is deployed and then the
  domain step is refused.
- **What a deploy may contain.** The proxy reads each deploy whole and refuses it when it binds a
  resource that is not listed (a KV namespace, database, bucket, queue, another worker, another
  worker's Durable Object), sends its logs to a worker that is not, or holds something the proxy
  cannot check. That includes the binding kinds with no list here: Workers AI, Browser Rendering,
  Images, Vectorize, Hyperdrive, Workflows, Analytics Engine, Secrets Store, Containers and the
  rest. An upload is at most 100 MiB.
- **`wrangler login` is not supported in the sandbox**: it would put a real credential there.
- **`wrangler dev`** runs locally as usual. `wrangler dev --remote` and remote bindings are refused.
- **Under an `egress` allowlist**, `api.cloudflare.com` needs no entry, and `worker.tail` adds
  `tail.developers.workers.dev`, where the logs are streamed from. To send objects through R2's
  S3 API you would add `*.r2.cloudflarestorage.com` yourself; it reaches anyone's buckets, and the
  proxy adds no credential there.
- **A refusal** is a 403 in Cloudflare's own shape, so wrangler prints it:
  `devc-sbx: services.cloudflare: … the KV namespace "prod" is not listed in services.cloudflare.kv`.
  The proxy's log has it too (`"op":"cloudflare"`).
- **In a home's config**, `credential`, `account` and `allow` replace the global ones; each resource
  map is merged by key, a key's groups replacing the global one's.
- **`up` on a running sandbox** applies the token, `allow` and the resources live. A new `account`,
  or adding or removing the block, takes `devc-sbx build`.

### Cloudflare groups

The groups are defined in [proxy/catalog/cloudflare.json](proxy/catalog/cloudflare.json), built into
the proxy, from the requests wrangler 4.177 was seen to send. `devc-sbx policy cloudflare` lists
them with their rules, the ones your config uses marked.

| Where     | Groups                                                                                                                                                                            |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `allow`   | `account.read` (`wrangler whoami`); `worker.list`, `kv.list`, `d1.list`, `r2.list`, `queue.list`, `pages.list` (each shows the name of every resource of its kind in the account) |
| `workers` | `worker.read`, `worker.deploy` (with versions, rollbacks and cron triggers), `worker.secret`, `worker.tail`, `worker.delete`                                                      |
| `kv`      | `kv.read`, `kv.write`, `kv.create`, `kv.delete`                                                                                                                                   |
| `d1`      | `d1.query` (any SQL, so writes too; migrations; time-travel restores), `d1.export`, `d1.create`, `d1.delete`                                                                      |
| `r2`      | `r2.read`, `r2.write`, `r2.create`, `r2.delete`                                                                                                                                   |
| `queues`  | `queue.read`, `queue.consume` (connect a listed worker), `queue.create`, `queue.delete`                                                                                           |
| `pages`   | `pages.read`, `pages.deploy`, `pages.secret`, `pages.create`, `pages.delete`                                                                                                      |

A command that lists a whole kind to find a name (`wrangler kv namespace list`) needs that kind's
list group; one given an ID (or, for D1, a name) does not.

### Your own services

Any name under `services` other than `github`, `claude`, `jira`, `gcloud` and `cloudflare` is a service of your own: an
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

### Variables in config

A repo key under `services.github.repos`, and any string value under `services`, may use
`${localEnv:NAME}` for a part you do not want to write in the file, such as your GitHub user in
a fork workflow, or your Jira site and account:

```jsonc
"services": {
  "github": {
    "repos": {
      "deephaven/deephaven-core": "upstream",
      "${localEnv:GITHUB_USER}/deephaven-core": "fork"
    }
  },
  "jira": {
    "credential": { "source": { "file": "~/.config/devc-sbx/jira-token" } },
    "site": "${localEnv:JIRA_SITE}",
    "email": "${localEnv:JIRA_USER}@example.com",
    "allow": ["issue.read"]
  }
}
```

with `GITHUB_USER=your-name` (and so on) in one of these files, read on your machine (the
sandbox never sees them), in this order, a later file's value replacing an earlier one's:

1. `~/.config/devc-sbx/.env`
2. `~/.config/devc-sbx/.env.local`
3. `<home>/.devc-sbx/.env` (the [sandbox home](#sandbox-homes)'s)
4. `<home>/.devc-sbx/.env.local`

All are optional; `init` creates none. Use `.env.local` for values you keep out of a shared or
committed `.env`. A command that reads only the global config uses 1 and 2.

- **Only the files, never your terminal's environment**, unlike `${localEnv:…}` in
  [`devc.jsonc`](#your-own-devcontainer-settings-devcjsonc): every command, from any terminal,
  reads the same config `up` applied.
- **Where:** any string value under `services`, for every service (built-in or your own), at any
  depth, list items included: Jira's `site` and `email`, a `credential.source` file, variable or
  command word, a custom service's `hosts` and `paths`, a profile's push rules, a repo's profile
  name. And `services.github.repos` keys. A value may hold several and mix them with text
  (`"${localEnv:USER}@example.com"`). `${localEnv:` in any other key (a service or profile
  name) or outside `services` (`workspace`, `egress`, …) is refused. There are no defaults
  (`${localEnv:NAME:default}` is refused), and `${env:…}` is not substituted; a value with no
  `${localEnv:` is left as written, `${…}` and all.
- **In a value, a variable may hold any text** (an email's `@`, a path's `/`). The result is
  checked as if you had written it in the file: a bad site or host gets that field's usual
  error. A value is never substituted twice (a `.env` value of `${localEnv:B}` stays that text).
- **In a repo key, a variable is a GitHub name**: letters, digits, `.`, `_` and `-`. So it can
  never make a wildcard, add an owner or repo segment, or reach another key. A key may hold
  several (`"${localEnv:ORG}/${localEnv:PREFIX}-api"`); a trailing `*` you write stays a wildcard
  (`"${localEnv:ORG}/*"`).
- **Undefined or empty stops every command** that reads the config, before anything else, with
  one message listing every undefined name and the files looked in. Only names the config uses
  are checked.
- **The resolved value is what is used and shown**: `policy.json`, `status` and `devc-sbx policy`
  show `your-name/deephaven-core`. Changing a value is an ordinary config change on the next
  `up` (a repo removed and another added, a new Jira login, `needs build:`, as for the field).

The `.env` format: `NAME=value` lines (an optional `export` prefix); blank lines and lines
starting `#` are ignored. The value is trimmed, and one pair of matching quotes around it (`"` or
`'`) is removed; nothing is unescaped or expanded, and there are no inline comments
(`A=b # c` is the value `b # c`). A later line for a name wins. Any other line stops devc-sbx
naming the file and line number (never the line's text).

## Your own devcontainer settings: `devc.jsonc`

For the usual devcontainer knobs — Features (e.g. Docker inside the sandbox), extra mounts,
`postCreateCommand`, `remoteUser`, VS Code customizations, a Claude home —
write a devcontainer.json-style file at `~/.config/devc-sbx/devc.jsonc` (`devc-sbx init --global` writes a
commented one). It is added to every sandbox, between devc-sbx's own defaults and the sandbox's
own settings, which always win.

- **One file.** devc-sbx looks for `devc.jsonc`, `devc.json`, `devcontainer.jsonc` and
  `devcontainer.json` in `~/.config/devc-sbx/`; with more than one, `up` stops and asks you to
  keep one. An empty or comment-only file adds nothing. `devc-sbx status` names the file in use.
- **devcontainer.json keys only.** devc's own settings (`baselineFeatures`, `gitProtect`,
  `bridgeClientMount`, `$replace`) are refused: devc-sbx does not read devc's settings or its
  `~/.config/devc/` files, and never a `.devcontainer/` in `mount/`.
- **`${localWorkspaceFolder}` is the [sandbox home](#sandbox-homes)**, in both modes (not its
  `mount/`, as it was before). A mount of it is refused (it holds `.devc-sbx/`); mount what you
  need under it, read-only for anything in `.devcontainer/`. Keep files the global file points at
  (a seccomp profile, a script) in `~/.config/devc-sbx/` and reference them as
  `${localEnv:HOME}/.config/devc-sbx/…`; a home's files go in its
  [`.devcontainer/`](#a-homes-devcontainer).
- **A home's own file** is `<home>/.devcontainer/devc.jsonc` (or `devc.json`), layered over this
  one; see [A home's `.devcontainer/`](#a-homes-devcontainer).
- **Bind mount sources must exist.** `up` stops before starting anything when one does not, and
  says what to create; devc-sbx never creates them for you.
- Changes to this file take `devc-sbx build`: `up` on a running sandbox lists
  `devc.jsonc changed since the sandbox was built` under `needs build:`.

### Opening ports: `appPort`

To open a server running in the sandbox in your computer's browser, list its port in `devc.jsonc`
(the global one or a home's) and run `devc-sbx up`:

```jsonc
{ "appPort": [5184, "8080:3000"] } // http://localhost:5184, and http://localhost:8080 → 3000
```

- **An entry** is `PORT`, `"HOST_PORT:PORT"` or `"IP:HOST_PORT:PORT"`. Without an address the port
  opens on `127.0.0.1` only. `"0.0.0.0:5184:5184"` opens it on every interface, so other devices on
  your network can reach it. Port ranges and UDP are refused.
- **The server must listen on `0.0.0.0`** in the sandbox, not on `localhost`
  (`vite --host 0.0.0.0`).
- **`up` applies a change to a running sandbox** without rebuilding it; programs in the sandbox
  keep running, and open connections through the ports drop. `status` shows what is open.
- **A port already in use** on your computer is a warning: the sandbox works, but none of its ports
  is open until the next `up` succeeds. Two sandboxes need different host ports.

Docker publishes nothing on the sandbox's own network, so a small forwarder container does it. It
passes connections in, never out, and holds no credential, policy or mount.

**What it costs.** A page the sandbox serves runs in your browser, **outside the proxy**: its
scripts can send data to any site and make requests to your private network, whatever `egress`
says. `localhost` cookies are shared by every port. Open only the ports you need, prefer
`127.0.0.1`, and consider a separate browser profile for these pages.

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
- `runArgs` `-p`, `--publish`, `-P` and `--publish-all`: they would do nothing; use
  [`appPort`](#opening-ports-appport);
- `runArgs` `--privileged`; `"privileged": true`;
- `--cap-add` / `capAdd` with `SYS_ADMIN` or `ALL`;
- a mount of the Docker or Podman socket, or of `/`, `/var`, `/var/run` or `/run`;
- a mount of `~/.config/devc-sbx` (or a folder holding it), of `config.jsonc`, `.env`,
  `.env.local`, the user file or `profiles` in it, or of anything in `~/.cache/devc-sbx`;
- a mount source devc-sbx cannot resolve (a variable left, a relative path);
- a mount of anything in `/proc` (its links reach any file on your computer) or in `/dev/shm`, or of
  the whole of `/dev`; others in `/dev`, such as `/dev/bus/usb`, may be mounted;
- `GH_TOKEN`, `DEVC_SBX_*`, the proxy variables (any case), `NODE_EXTRA_CA_CERTS`, and the
  Claude ones (any case: `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`,
  `ANTHROPIC_OAUTH_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CONFIG_DIR`, whether or not
  `services.claude` is set; the Claude home is always `/home/vscode/.claude`, so mount yours
  there) in `containerEnv`, `remoteEnv` or `-e`; `--env-file`;
- `image`, `build`, `dockerFile`, `context`, `workspaceMount`, `workspaceFolder`,
  `dockerComposeFile`, `service`, `runServices`; `--name`; `devc-sbx.*` labels, also in a
  `--label-file`;
- a mount on the home's `mount/` (or `/host`), a repo, inside any `.git`, on or inside the volume
  workspace's target, or on `/etc/devc-sbx`, `/etc/gitconfig`, `/etc/claude-code`, `/sbx-home`; also on or inside the git metadata
  frozen for one of your own mounts (see [Your mounts of git repos](#your-mounts-of-git-repos-frozen));
- a writable mount of your home folder;
- any mount reaching a sandbox home's `.devc-sbx/` (the whole home included, read-only too), and
  a writable one reaching a home's `.devcontainer/`;
- a writable bind mount a Feature (or the image) declares whose source is a git repo or holds one:
  `Feature <id>: mount …: <source> is (or holds) the git repo <repo>; devc-sbx cannot freeze a
  Feature's mounts`. Its mounts are known only after the merge, so they cannot be frozen.

### Your mounts of git repos: frozen

A writable bind mount in your file (`mounts`, `runArgs` `-v` or `--mount`) whose source is a git
repo, or a folder holding repos, gets the same freezes as the home's `mount/`: `up` walks the
source as it walks `mount/`, and mounts every repo's, worktree's and bare repo's `.git/config`,
`hooks` and worktree pointers read-only, at their paths under the mount's target. Your mount itself
stays as you wrote it. `up` and `status` show one line for each:

```
mount ~/work/web at /workspaces/web · 1 repo frozen
```

`mount/`'s refusals apply, naming your file and the mount: a `.git` that is a link, a worktree
whose pointers disagree, more than `workspace.maxRepos` repos in the source, and, when the target
is not the source's own path, a git dir outside the source or an absolute worktree pointer (mount
the source at its own path, `target` = `source`, to keep absolute pointers working). A mount inside
a repo (a home directory that is a dotfiles repo, say) is not frozen: only that repo's working tree
is reachable, and changes there show in `git diff`. A `readonly` mount needs no freezes.

A `--label-file` is read on your computer (its path substituted as mount sources are) and refused
when it sets a `devc-sbx.*` label, or when it cannot be read and so cannot be checked.

Everything else passes: `securityOpt` and `--security-opt` of any value, other capabilities
(`NET_ADMIN`), other mounts (a `node_modules` volume inside a repo is fine), Features, lifecycle
commands (`initializeCommand` runs on your computer, from a file only you write: keep it in a
home's `.devcontainer/`; one naming something in `mount/` is warned about), `remoteUser`,
`containerUser`, `customizations`, `forwardPorts`. Subfolders of `~/.config/devc-sbx` other than
the files above, such as `claude/`, may be mounted.

For nested containers, use
[podman-as-docker](#example-docker-inside-the-sandbox-podman-as-docker) rather than the host's
Docker socket; to reach a service on your computer, add `host.docker.internal:<port>` to
`egress.private`.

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
- `--device-cgroup-rule`: for USB devices, plugged in later too, use
  `"runArgs": ["-v", "/dev/bus/usb:/dev/bus/usb", "--device-cgroup-rule=c 189:* rmw"]`.

A mount of a git repo is not one of these: your own are frozen, a Feature's are refused (above).

## Herdr

Every sandbox is a machine that herdr-core (`hc`) on your computer can add, so the Herdr app shows the sandbox's terminals. Nothing Herdr is installed in
the image: your own `hc` copies itself in, through `devc-sbx exec`, so there is no SSH server, no
published port and no egress entry. Install `hc` on your computer from
<https://releases.herdr.dev/core/install.sh>, or with the Herdr app.

A sandbox's Herdr machine is `devc-sbx-<name>` (`devc-sbx-acme`, `devc-sbx-my-project`).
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
  login shell exports, not the container's environment. So `up` also writes that environment (the
  image's and Features' variables, `containerEnv` and `remoteEnv` from `devc.jsonc`, and devc-sbx's
  own: the proxy, the stand-in tokens, `NODE_EXTRA_CA_CERTS`, `CLAUDE_CONFIG_DIR`) as `export`
  lines to `/etc/profile.d/devc-sbx-env.sh` (read-only), which `sh`/`bash` login shells read, and
  hooks it into zsh's `zshenv` when the image has zsh. Not carried: `HOME`, `HOSTNAME` and others
  each shell sets itself, and fish. A core reads it once, when it starts: `hc server restart` keeps
  the old environment.
- **Nothing on stdout at login:** the connection is a byte stream over `devc-sbx exec`, so the
  remote user's login must print nothing to stdout.
- **Call-backs:** opening sandbox terminals from the app gives the sandbox no reach into your
  computer. But a terminal on your computer that started work in the sandbox (say, a host agent
  running `hc run --on devc-sbx-<name> …`) can be typed into, read and waited on from the sandbox.

## Commands

```
devc-sbx init --global              write starter config.jsonc and devc.jsonc (never overwrites)
devc-sbx init (--host | --volume) [--path P]
                                    make the current folder (or P) a sandbox home
devc-sbx up [--path P] [--name NAME]
                                    start the home's sandbox, or bring a running one in line
                                    with the config
devc-sbx build [--path P] [--name NAME]
                                    rebuild a sandbox (up, replacing a running one)
devc-sbx clone [NAME]               clone the repos in workspace.repos a sandbox lacks
devc-sbx down [NAME]                stop a sandbox (its volumes and state are kept)
devc-sbx rm [NAME] [--yes]          remove a sandbox with its volumes and state (asks first)
devc-sbx status [NAME]              a sandbox, its workspace, its policy and what it does not match yet
devc-sbx ls [--json]                every sandbox: name, mode, state, home
devc-sbx policy [SERVICE] [--name NAME] [--config] [--json]
                                    the rules the proxy enforces (SERVICE: every group, applied marked)
devc-sbx exec [NAME] [-- cmd…]      a shell (or a command) in a sandbox
devc-sbx connection [NAME]          how to reach a running sandbox, as JSON (for programs)
devc-sbx pull                       get the proxy image this devc-sbx uses (the installer runs it)
devc-sbx version                    the version (also --version)
```

`devc-sbx --help` (or `-h`, `help`) lists the commands; `devc-sbx <command> --help` (or
`help <command>`) shows one command's usage and what it does. An unknown command or option prints
the error, the usage line and where the help is, on stderr (exit 2).

**Names.** A sandbox is its name: its containers, network and volumes are `devc-sbx-<name>-…`,
its state `~/.cache/devc-sbx/<name>/`, its hostname `<name>` and its Herdr machine
`devc-sbx-<name>`. `up` starts the sandbox of the [sandbox home](#sandbox-homes) holding the
current folder (or `--path P`), named after the home (lowercased, characters other than
`a-z0-9.-` as `-`, leading ones that are not a letter or digit dropped, at most 23); `--name NAME`
picks another (`a-z`, `0-9`, `.` and `-`, starting with a letter or digit, at most 23), a second
sandbox from the same home sharing its `mount/`. Outside every home, `up` is exit 2 pointing at
`devc-sbx init`, unless `--name` names an existing sandbox, which starts as it was created. `up`
takes no PATH argument (`--path` says which home).

A sandbox's mode is fixed when it is created: a later edit of `workspace.mode` is reported by `up`
and `status`, not applied (`devc-sbx rm`, then `up`). `up` refuses a sandbox whose home or
`mount/` is gone.

The other commands take a NAME (`policy` as `--name NAME`: its argument is a service). Without
one, they use the sandbox of the home holding the current folder (the deepest; two sandboxes
from that home need a NAME). Outside every home, or in a home whose sandbox is not created yet,
that is exit 2. A NAME with no sandbox is exit 2 (`no sandbox named <name>; "devc-sbx ls" lists
them`). A sandbox made by an older devc-sbx (before homes) is exit 2 for every command but `ls`
(which marks it) and `rm` (which removes it).

Exit codes: 0 ok (also `rm` declined); 1 something failed; 2 bad arguments, config, or a folder
that cannot be protected, or a credential file others can read; 3 Docker or `gh` missing, not
running, or not logged in, or the GitHub credential not found (unset variable, missing file,
failing command).

### Output

Results go to stdout, under a heading naming the sandbox: `Up:`, `Already up:`, `Rebuilt:`,
`Repos:`, `Down:`, `Not running:`, `Removed:`, `Status:`. Progress (`Pulling the proxy image <ref>…` or, from a checkout,
`Building the proxy image (first run only)…`, `Starting the sandbox…`, the image and devcontainer build logs) goes to stderr, as do
warnings (`devc-sbx: warning: …`) and errors (`devc-sbx: …`), so `devc-sbx up | cat` shows only
the result. What to run next is a blank line and `command   note` rows:

```
~/sbx/acme$ devc-sbx up
Starting the sandbox…                                   # stderr
Up: acme
  home: ~/sbx/acme (host; config: config.jsonc + .devc-sbx/config.jsonc)
  mount ~/sbx/acme/mount at /workspaces · 2 repos, 1 worktree frozen
  services: github (2 repos), claude, jira (issue.read)
  herdr: added as devc-sbx-acme

  devc-sbx exec    open a shell
  devc-sbx status  rules, mounts and services in full
```

`up` prints a short summary: the home, the workspace (in volume mode the volume, then
`mount ~/sbx/x/mount at /host · …`), each of your `devc.jsonc` mounts whose repos it froze
(`mount ~/work/web at /workspaces/web · 1 repo frozen`), the services and Herdr. The full policy is
in `status`.

### For programs

Programs that drive devc-sbx (devc web, scripts) run it and read JSON; they never read its state
files. Two commands print exactly one JSON document and a newline on stdout, nothing else there
(errors on stderr, exit codes as above):

- `devc-sbx ls --json`: `{"version": 1, "sandboxes": [...]}`. Each sandbox has `name`, `mode`
  (`"host"` or `"volume"`), `home` and `folder` (absolute real paths), `state` (`"running"` when
  both the proxy and sandbox containers run, else `"stopped"`) and `containerId` (the sandbox
  container's full Docker id, or `null`). A sandbox made by an older devc-sbx is only
  `{"name": "…", "older": true}`. No sandboxes: `{"version":1,"sandboxes":[]}`.
- `devc-sbx connection [NAME]`: how to reach a running sandbox, NAME resolved as for `exec`:
  `version`, `name`, `mode`, `home`, `folder`, `containerId`, `remoteUser`,
  `remoteWorkspaceFolder`, `remoteEnv` (what `exec` uses: `docker exec -u <remoteUser> -w
  <remoteWorkspaceFolder> -e KEY=value … <containerId> …` runs as `devc-sbx exec` does), and
  `githubRepos`: the `services.github.repos` keys the running proxy has rules for, sorted, a
  pattern such as `acme/*` as written (`[]` without GitHub). A sandbox that is not running, an
  unknown NAME, or none outside every home fails as `exec` does, with nothing on stdout. So does
  one whose container started but whose `up` has not finished (or failed), which `exec` accepts:
  until then the saved `remoteEnv` holds the previous container's placeholders. Ask again.

`version` is `1`. A program refuses a document whose `version` it does not know; adding a field
keeps the version, removing or changing one bumps it.

### `up` on a running sandbox

`up` never restarts a running sandbox. It brings it in line with the config and prints only what
it changed:

- **Applied to the running proxy:** `egress`, `services.github` (repos and their rules, the
  credential, both `allow`s), every service's `credential.source`, Jira's `site`, `email` and `allow`, Google Cloud's `allow`
  and `projects` (but the first), Cloudflare's `allow` and resources, your own
  services' `hosts` and `allow`, and any credential whose value changed. `policy.json` and the
  credential files are rewritten in place and the proxy reloads them (`policy updated: acme/api
  now pushes feature/*`, `policy updated: services.sentry now allows 2 rules`,
  `credential updated: jira`); a new Jira `site` or `email`, or a first group, logs acli in
  again.
- **The note to the agent** (`/etc/claude-code/CLAUDE.md`), when a newer devc-sbx writes it
  differently, is rewritten in place from what the sandbox was built with
  (`agent note updated (new agent sessions read it)`). Claude Code reads it when a session
  starts, so sessions already open keep the old text.
- **A proxy from another image** than this devc-sbx uses (after an upgrade that changed the
  proxy, or a checkout's proxy source change) is replaced alone: the new proxy container is
  created first, then swapped in for the old one (`proxy replaced: <old ref> → <new ref>`). The
  sandbox container and the programs running in it are kept; connections through the proxy in
  that second or two drop, and whoever made them retries. A failure before the old proxy is
  removed leaves it running. Not replaced, and listed under `needs build:` instead: a proxy
  started for the GitHub API capture pass, and a new image whose CA certificate differs from the
  one the sandbox trusts.
- **[`appPort`](#opening-ports-appport)**: the port forwarder is started, replaced or removed. One
  that stopped, or runs another proxy image, is replaced.
- **A missing Herdr machine** is added again (see [Herdr](#herdr)).
- **Changes that need a new container** are listed under `needs build:`, with
  `devc-sbx build` as the hint: `agents`, `git`, `image`, `workspace.target`, a service added or
  removed, a service's `credential.target` changed, the Claude credential switched between a
  setup token and an API key, `devc.jsonc` (but `appPort`), and repos or worktrees added to or removed from a
  mounted folder. Until then the running proxy keeps that service as it was.

`build` is `up` that replaces a running sandbox: it reads your tokens first, then removes the
containers and starts new ones, so a token that cannot be read leaves the running sandbox as it
was. Volumes and the network are kept, as by `down`. Running programs in the sandbox are lost.

`status` shows the same two lists for a running sandbox, without reading any credential:
`config changed:` (what `up` would apply, as key paths such as
`services.github.repos."acme/api".push`, and `proxy image <ref> (the sandbox's proxy runs <ref>)`
for a proxy `up` would replace) and `needs build:`. They are measured against
`~/.cache/devc-sbx/<name>/applied.json`, what the sandbox was built and last brought in line
with.

`rm` removes what `down` does, then every Docker volume labelled with the sandbox's name (the
volume workspace, the herdr-core state) and its state in `~/.cache/devc-sbx/<name>/`. It never
touches a sandbox's home or its `mount/`, the proxy's shared `devc-sbx-proxy-cache` or a volume without the label. It
also removes the sandbox's Herdr machine. It first lists what goes; for a volume workspace, the
unpushed branches and uncommitted files in it when the sandbox is running (otherwise it says to
`up` first to see them). Then it asks `Remove these? [y/N]`; anything but yes removes nothing
(`Nothing removed.`, exit 0). `--yes` skips the listing and the question, and is needed when not
run from a terminal.

## The workspace: host or volume

```sh
devc-sbx init --host           # host: the home's mount/ is the workspace
devc-sbx init --volume         # volume: a Docker volume is the workspace; mount/ is at /host
```

Agents can do all their work in the sandbox either way: clone, branch, add worktrees, commit and
push through the proxy. The modes differ in where the workspace lives. The mode is written by
`init` into the home's `.devc-sbx/config.jsonc` (`workspace.mode`) and fixed when `up` creates
the sandbox; `workspace.target` says where the workspace is. The home's `mount/` is mounted,
writable, in both modes, and its repos are frozen the same way.

|                   | **host**                                                                                                                                                                                                                                                                                                                          | **volume**                                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The workspace     | The home's `mount/`, at `workspace.target` (`/workspaces`): what the agent writes there is on your computer                                                                                                                                                                                                                       | A Docker volume per sandbox (`devc-sbx-<name>-workspace`) at `workspace.target`; the home's `mount/` is at `/host`, for handing files back                                |
| Your editor       | Works on `mount/` as usual                                                                                                                                                                                                                                                                                                        | Only inside the sandbox (`devc-sbx exec`) for the workspace; `mount/` as usual                                                                                            |
| How work gets out | It is already in `mount/`; and `git push`                                                                                                                                                                                                                                                                                         | `git push` (or what the agent copies to `/host`); `down` keeps the volume, `devc-sbx rm` deletes it                                                                       |
| What protects you | Your credential stays in the proxy; push rules; nothing on your computer outside `mount/` is reachable; the repos, worktrees and git dirs there at `up` keep `.git/config`, `.git/hooks` and worktree links read-only                                                                                                             | The same, and the agent's work in the volume does not reach your disk                                                                                                     |
| What does not     | The agent can write anything else in `mount/`: new repos and worktrees (not frozen until the next `up`), files git ignores (`node_modules`, `build`), `.git/info/`, a `.gitmodules` and submodule link — some of which your own git, editor or shell prompt would act on. Look before using `mount/` on your computer (see below) | What the agent puts in `mount/` (the same as host mode's, though agents are told to work in the volume); code you pull from the sandbox's pushes runs wherever you run it |

### Host mode

The home's `mount/` is mounted at `/workspaces` (or another target, or at its own path; see
[below](#where-mount-is-in-the-sandbox-workspacetarget)). It holds the repos you clone into it
and their worktrees (`my-repo.worktrees/feature`). devc-sbx finds every repo in it by reading
files — it never runs git on your computer in a folder the sandbox could change.

- The whole of `mount/` is writable, its top level included: agents add worktrees
  (`git worktree add ../my-repo.worktrees/x`), clone and `git init` new repos beside yours.
- In each repo, worktree and git dir found at `up`, `.git/config`, `.git/hooks` and the worktree
  link files are read-only. Commits, branches, fetches and pushes all work. Repos and worktrees
  made in the sandbox are frozen from the next `up`.

What host mode protects: the git config, hooks and worktree links of the repos there at `up`
are read-only in the sandbox, and your credentials stay in the proxy. What it does not: anything
the agent creates or writes in `mount/` lands on your computer — new repos and worktrees,
`.git/info/`, a `.gitmodules` and submodule entries, files git ignores — and your own git,
editor or shell prompt may act on it. Do not run git or project code from `mount/` on your
computer without looking first (see below). Volume mode keeps the agent's working files off
your computer.

`up` refuses (exit 2, naming the path): a `mount/` holding devc-sbx's own files, a path with a
comma, a `.git` that is a link, a worktree whose link files do not point at each other
(`git worktree repair` fixes it), and more than 500 repos and worktrees (`workspace.maxRepos` in
`config.jsonc` raises the limit). The same checks run on a volume sandbox's `mount/`.

### Using `mount/` from your Mac

In both modes a home's `mount/` is shared with the agent, and some tools on your computer run
code from a folder's git setup or project files on their own. While a sandbox uses it:

- **Turn off your shell prompt's git status there.** Prompts that show git status (starship,
  oh-my-zsh, powerlevel10k) run `git status` in every repo you `cd` into, and a submodule the
  agent planted makes `git status` run that submodule's own git settings (its `core.fsmonitor`
  is a command). E.g. powerlevel10k: `POWERLEVEL9K_VCS_DISABLED_WORKDIR_PATTERN='~/sbx(|/*)'`;
  starship: `ignore_submodules = true` under `[git_status]` (that covers submodules only).
  Do not change the repos' `.git/config` from your computer while the sandbox runs: git
  replaces the file, which can drop its read-only mount in the sandbox.
- **Turn off your editor's git integration for it.** VS Code: open it in a profile with
  `"git.enabled": false`, or a `.code-workspace` file kept **outside** the folder with that
  setting (a `.vscode/settings.json` inside `mount/` is the agent's to write).
- **Look before any git command in it on your computer**: new repos and worktrees, `.gitmodules`
  and submodule links, `.git/info/` files. git acts on them, and nothing checks them for you.
- **Do not run its project code on your computer** (`npm test`, `make`, a `.envrc` direnv would
  load): the agent may have changed it. Run it in the sandbox.

### Volume mode

```sh
devc-sbx init --volume --path ~/sbx/task && devc-sbx up --path ~/sbx/task
devc-sbx up --name task-2      # in that home: a second sandbox from it, with its own volume
```

`up` creates the volume `devc-sbx-<name>-workspace` (empty at first, open to every user) and
mounts it at the target (`/workspaces` unless `workspace.target` says otherwise). Fill it by
cloning inside the sandbox through the proxy:

```sh
devc-sbx exec -- git clone https://github.com/<owner>/<repo> /workspaces/<repo>
```

or list the repos once and let [`devc-sbx clone`](#cloning-your-repos-devc-sbx-clone) do it.

Nothing in the volume is ever read on your computer, so nothing there is frozen. The home's
`mount/` is mounted at `/host`, writable, for the agent to hand you files (a report, a patch);
the agent's note says to work in the workspace, not in `/host`. Repos you put in `mount/` are
found and frozen at `/host/<repo>` as in [host mode](#host-mode), with the same cautions.

`down` keeps the volume, so the next `up` finds the work where it was. `status` lists, when the
sandbox is running, each repo in the volume with unpushed commits, branches never pushed and
uncommitted files under `not pushed:` (`not pushed: unknown (the sandbox is not running)`
otherwise). `devc-sbx rm` deletes the volume after showing the same list. With
`workspace.target` `"host"`, `up` refuses a volume sandbox (exit 2): `"host"` is for host mode.

### Cloning your repos: `devc-sbx clone`

List the repos a sandbox works on, each with its folder in the workspace, usually in the home's
`.devc-sbx/config.jsonc`:

```jsonc
"workspace": {
  "mode": "volume",
  "repos": {
    "acme/site": "site", // /workspaces/site
    "acme/api": "tools/api", // /workspaces/tools/api
    "acme/cli": "tools/cli"
  }
}
```

`devc-sbx clone` then clones, in the running sandbox, each one that is missing, so a sandbox made
again after `devc-sbx rm` is `devc-sbx up` and `devc-sbx clone`. Run it whenever the list grows:

- **It never changes what is there.** A checkout already at the path is left alone, whatever its
  branch or state; one of another repo is reported (`left as it is: …`). Something that is not a
  git repo is reported as `not cloned` (exit 1); an empty folder is cloned into.
- **`up` and `build` do not clone.** They say how many are missing
  (`workspace.repos: 3 of 14 not cloned`) and show the command.
- **The list gives no access.** Cloning goes through the proxy: a private repo must also be under
  `services.github.repos` (a pattern such as `"acme/*"` will do), and `devc-sbx up` run since you
  added it there. A repo that fails does not stop the others (exit 1 at the end).
- The path is the checkout's own (`"tools/api"`, not `"tools/"`), relative to the workspace. A
  repo is cloned from `https://github.com/<owner>/<repo>`, on its default branch.
- In host mode the clones land in `mount/`, and are frozen from the next `devc-sbx build`.

### Where `mount/` is in the sandbox: `workspace.target`

```jsonc
"workspace": { "target": "/workspaces" } // the default; "host": mount/ at its own path
```

For a volume sandbox the target is where the volume is mounted (a path; `"host"` is refused), and
`mount/` is always at `/host`. The rest of this section is about host mode.

- **A path** (`"/workspaces"`, the default): the home's `mount/` is mounted at the
  target, and everything in it at `<target>/<its path in mount/>`. A `mount/`
  holding `aaa`, `aaa.worktrees/x`, `tools/bbb` and `tools/bbb.worktrees/y` gives
  `/workspaces/aaa`, `/workspaces/aaa.worktrees/x`, `/workspaces/tools/bbb` and
  `/workspaces/tools/bbb.worktrees/y`; the shell starts in `/workspaces`. `/workspaces` is where
  devc mounts projects, so agents that key their sessions by folder (Claude Code does) see the
  same paths in a sandbox and in a devc container.
- **`"host"`**: `mount/`, its repos and worktrees are at the same paths as on your computer
  (`/Users/you/sbx/acme/mount/aaa`). Works with any repo layout, including git's default absolute
  worktree links.

Every repo and worktree is found and frozen the same way in both.

The target must be an absolute path without `//`, `.` or `..` (a trailing `/` is dropped), with
no comma, quote or control character, and not `/` or under `/bin`, `/boot`, `/dev`, `/etc`,
`/home`, `/lib*`, `/opt`, `/proc`, `/root`, `/run`, `/sbin`, `/sys`, `/tmp`, `/usr` or `/var`
(the container's own trees, the sandbox user's home and devc-sbx's own files), and not `/host`,
under it or holding it (a volume sandbox's `mount/` is there). Any other string than an absolute
path or `"host"` is refused.

A target (the default included) needs **relative worktree links**, since your computer's paths
do not exist in the sandbox. git writes absolute ones by default; switch a repo with
`git worktree repair --relative-paths` (git 2.48 or later; `git config worktree.useRelativePaths
true` for new worktrees), or set `"workspace": { "target": "host" }`. With a target, `up` refuses
(exit 2, naming the worktree and the file, and suggesting both fixes): a worktree or submodule in
`mount/` whose `.git` link, `gitdir` or `commondir` file holds an absolute path, and a git dir
outside `mount/` (a worktree's main repo or a submodule's git dir) — it has no place under the
target; keep both in `mount/`, or use `"host"`. A volume sandbox's `mount/` is at `/host`, a
target too, with the same rules. `up` and `status` print where
`mount/` is in the sandbox; `status` also says when the running sandbox was started with another
layout (`devc-sbx build` applies it).

In the sandbox, git makes relative worktrees by default (`worktree.useRelativePaths` is set in
its `/etc/gitconfig`). That needs `core.repositoryformatversion = 1` and
`extensions.relativeWorktrees = true` in the repo's `.git/config`, which is read-only in the
sandbox, so in a repo without them `git worktree add` fails there, at once and leaving nothing but
a `-b` branch. devc-sbx never changes them on its own. With a target, `up` lists the frozen repos
(`mount/`'s and your `devc.jsonc` mounts') that lack them and, on a terminal, asks:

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

Every sandbox comes from a sandbox home, a folder holding the sandbox's own settings beside the
files it works on:

```
~/sbx/acme             ← the home; its sandbox is named acme; read-only at /sbx-home
  .devc-sbx/           ← policy; never visible in a sandbox (hidden under /sbx-home)
    config.jsonc       ← merged over ~/.config/devc-sbx/config.jsonc; sets workspace.mode
    .env, .env.local   ← optional: ${localEnv:NAME} in services (see "Variables in config")
  .devcontainer/       ← the container's settings: read-only at /sbx-home/.devcontainer
    devc.jsonc         ← layered over ~/.config/devc-sbx/devc.jsonc
    init.sh            ← e.g. "initializeCommand": ".devcontainer/init.sh"
    my-feature/        ← e.g. "features": { "./my-feature": {} }
  mount/               ← always mounted, writable: the workspace (host) or /host (volume)
    aaa/
    aaa.worktrees/
    bbb/
```

`devc-sbx init --host` (or `--volume`) makes the current folder, or `--path P` (created if
missing), a home: it writes `.devc-sbx/config.jsonc` (a commented starter whose only setting is
`"workspace": { "mode": "host" }`), `.devcontainer/devc.jsonc` (commented examples) and `mount/`,
never overwriting
(`Kept … (exists)`; a kept `config.jsonc` with another or no mode is said, not changed). Nothing
new to make is exit 2. Clone the repos the sandbox should have into `mount/`, set its rules in
`.devc-sbx/config.jsonc`, then `devc-sbx up` anywhere under the home starts the sandbox named
after it.

- **A home must be complete.** `up` in a folder that is in no home, in a home without
  `.devc-sbx/config.jsonc`, or whose config does not set `workspace.mode`, or without `mount/`,
  is exit 2 saying what to run or add. `init` never makes a home in `/` or your home folder, inside
  another home, or around a recorded one.
- **How the home's `config.jsonc` combines with yours.** Settings merge key by key; a list or a
  single value in the home's file replaces yours. A repo under `services.github.repos`, a
  profile under `services.github.profiles` and a service's `credential` are replaced whole,
  never merged. A repo in the home's file may name one of your global profiles
  (`"acme/new": "work"`); a home that defines a profile your global file also defines replaces
  it for this home's sandboxes, and `up` and `status` say so
  (`profile "work" redefined by ~/sbx/acme/.devc-sbx/config.jsonc`). `devc-sbx policy` shows the result;
  an error names the file it is in. Either file in `.devc-sbx/` may set nothing more; the global
  config may be left out when the home has one. `workspace.mode` may only be set here.
- **The config is the sandbox's.** The home is recorded when the sandbox is created, so `status`,
  `policy`, `exec` and `up --name acme` read the same layered config from anywhere, and the
  commands without a name find it from anywhere in the home. `up` and `status` print
  `home: ~/sbx/acme (host; config: config.jsonc + .devc-sbx/config.jsonc)`.
- **Two sandboxes from one home.** `devc-sbx up --name NAME` there makes a second one, sharing
  `mount/` (with its own volume in volume mode). An existing `--name` is used as it was created.
- **What protects the settings.** A home inside a folder some sandbox mounts writable (any home's
  `mount/`, in either mode, or a `devc.jsonc` bind) is refused: a sandbox could have written its
  `.devc-sbx/` or `.devcontainer/`. No sandbox may mount a known home's `.devc-sbx/`, read-only
  included, nor its `.devcontainer/` writable (read-only is fine). Every sandbox gets its home
  read-only at `/sbx-home`, with `.devc-sbx/` and `mount/` hidden under empty read-only folders;
  `up` and `status` say `home: ~/sbx/acme at /sbx-home (read-only; .devc-sbx and mount hidden)`.
  A `.devc-sbx/` an agent makes inside `mount/` is not a home and is ignored.

### A home's `.devcontainer/`

A home behaves like a devcontainer project folder whose container settings live in
`.devcontainer/`. The home is the devcontainer CLI's workspace folder (`${localWorkspaceFolder}`,
in both modes), so a relative path in `initializeCommand` means what it says.

- **The file** is `.devcontainer/devc.jsonc` or `devc.json` (both: `up` stops). Not
  `devcontainer.json`: that would make VS Code and the devcontainer CLI offer to open the home
  without devc-sbx, so it is refused. A devcontainer file still in `.devc-sbx/` (where it lived
  before) stops every command that reads the home's config, saying how to move it.
- **`initializeCommand`** runs on your computer, in the home, before the sandbox is created:
  `".devcontainer/init.sh"`. Keep the scripts it runs in `.devcontainer/`, never in `mount/`
  (which the sandbox can write): `up` and `status` warn when it names something in `mount/`.
- **`postCreateCommand`** runs in the sandbox once it is created; name the script by its sandbox
  path, `"/sbx-home/.devcontainer/post-create.sh"`. It replaces a `postCreateCommand` in the
  global file. A changed script runs again only at the next `devc-sbx build`.
- **Local Features**: `"features": { "./my-feature": {} }` for `.devcontainer/my-feature/`. A
  local Feature outside `.devcontainer/` (`../x`, `/x`) is refused, as is one in the global file.
  Its mounts, env and settings are checked like any Feature's.
- **What is refused in it:** `.devcontainer` as a link or a file, a link anywhere under it, a
  file with another hard link, or more than 1000 entries: devc-sbx reads it and your computer
  may run files from it.
- Edits show in the sandbox at once (it is a bind mount); a changed setting in
  `devc.jsonc`, but `appPort`, is a `needs build:` item, as is a sandbox built before `/sbx-home` existed
  (`home mounted at /sbx-home`).

## What is where

- `~/.config/devc-sbx/config.jsonc` — your settings; `devc.jsonc` — your devcontainer settings.
- `<home>/.devc-sbx/` — a [sandbox home](#sandbox-homes)'s own `config.jsonc`;
  `<home>/.devcontainer/` — its `devc.jsonc` and the files that uses.
- `~/.cache/devc-sbx/<name>/` — one sandbox's state: its record (`sandbox.json`: its name, mode,
  home and the home's `mount/`; written once, when `up` creates it), the resolved rules
  (`policy.json`) and their summary for agents (`policy.txt`, mounted read-only in the sandbox
  at `/etc/devc-sbx/policy.txt`), how to call each service (`service-details/<name>.txt`,
  mounted read-only at `/etc/devc-sbx/services`), your
  token (`secrets/github-token`, readable only by you, seen only by the proxy), every other
  service's credential (`secrets/services/<name>`, the same), their stand-ins and GitHub's
  (`services/<name>`, mounted read-only in the sandbox at `/run/devc-sbx/services`), the proxy's
  certificate, the risky settings found at the last `up` (`warnings.json`), what the running
  sandbox was built and last brought in line with (`applied.json`, no secrets),
  the workspace it mounted and the folders its `devc.jsonc` binds write to (`workspace.json`), the repos whose relative-worktree question you
  answered no (`relative-worktrees-declined.json`), the sandbox's environment for login shells
  (`login-env.sh`), the generated container config (`devcontainer/`) and an empty folder
  (`empty/`, mounted read-only over the home's `.devc-sbx/` and `mount/` at `/sbx-home`).
- Docker: containers `devc-sbx-<name>-proxy` and `devc-sbx-<name>-sandbox`, network
  `devc-sbx-<name>-int` (no route to the internet; only the proxy has one, and it listens only on
  this network, not on the default one it uses to reach the internet), volumes
  `devc-sbx-proxy-cache` (the proxy's certificate and its own copies of your repos, used to
  check pushes), in volume mode `devc-sbx-<name>-workspace`, and
  `devc-sbx-<name>-herdr-core` (Herdr's state). With `appPort`, also the container
  `devc-sbx-<name>-forward` and the network `devc-sbx-<name>-host`, which only it is on. Each carries the label `devc-sbx.name=<name>`
  (containers also `devc-sbx.mode`, `devc-sbx.folder` (the home's `mount/`) and `devc-sbx.home`). `down` removes containers and
  networks, never volumes; `devc-sbx rm` also removes the sandbox's labelled volumes and state.

## Developing

To run devc-sbx from a checkout of this repo you need **Deno** (<https://deno.com>). Add an
alias:

```sh
alias devc-sbx="deno run --allow-run --allow-read --allow-write --allow-env --allow-sys --allow-net $PWD/devc-sbx/cli/main.ts"
```

If you already source `scripts/bash_aliases.sh` for this repo's other tools, it defines
`sbx2`, the same command run from source.

From a checkout, the first `up` builds the proxy image `devc-sbx-proxy:dev` from
`devc-sbx/proxy/` instead of pulling it, which takes a minute or two. The image is labelled with
a hash of its source (`devc-sbx/proxy/` and `devc-sbx/schema/policy.schema.json`); `up` rebuilds
it whenever the checkout's source no longer matches.

`deno task build` in `devc-sbx/cli` compiles a `devc-sbx` binary there (its `--version` says how
far it is from the release); `deno task build:release` is what the release runs. A compiled
devc-sbx never builds the proxy: it pulls the released image of the proxy source it was built
from (`:src-<first 16 hex of the hash>`; both tasks embed the hash as `proxy_source.json`). To try
one before that image is released, point it at an image you have with `DEVC_SBX_PROXY_IMAGE` (any image
ref, used as is and pulled when missing; it applies from a checkout too):

```sh
sbx2 up                           # once, from the checkout: builds devc-sbx-proxy:dev
cd devc-sbx/cli && deno task build
DEVC_SBX_PROXY_IMAGE=devc-sbx-proxy:dev ./devc-sbx up --path ~/sbx/acme
```

## Tests

```sh
cd devc-sbx/cli
deno fmt --check && deno lint && deno task check && deno task test
```

The unit tests need no Docker or `gh`: they run against a fake. The end-to-end tests (host mode,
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
