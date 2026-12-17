# devc-sbx — design

A devcontainer sandbox for agents, identified by a name and made from a sandbox home (a folder
holding its `.devc-sbx/` settings and a `mount/` folder), whose workspace is that `mount/` (host
mode) or a Docker volume of its own beside `mount/` at `/host` (volume mode), and whose GitHub access goes
through a credential-injecting MITM proxy. The sandbox never holds a real credential. It holds a
**placeholder token** that is worthless anywhere but the proxy; the proxy checks each request
against per-repo rules and, when they allow it, swaps the placeholder for the real credential.
Inspired by microsandbox's "sandboxes that lie about their secrets"
(<https://microsandbox.dev/blog/sandboxes-that-lie-about-their-secrets>), and the "placeholder
injection" row of `.plans/design/devcontainer-agent-sandbox-hardening.md`.

It is meant to be usable by people who do not use devc and do not want to learn containers: they
need Docker and a logged-in `gh`, write one config file once (`devc-sbx init --global`), make a
home (`devc-sbx init --host` or `--volume`), clone repos into its `mount/` and run `devc-sbx up` there. devc-core does the container work underneath; nothing of devc's own config is read.

The proxy is meant to replace devc-bridge's `gh-*` commands (push and PR review) for sandboxes.
devc-bridge keeps `ping`/caffeinate, `task-add` and `show`.

## Sub-plans

| Order | Plan                                                                    | What                                                                                                                                                                                                                                                                      |
| ----- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | [devc-sbx-proxy-git](../archived/devc-sbx-proxy-git.md)                 | Go proxy: MITM, placeholder auth, git push/fetch rules                                                                                                                                                                                                                    |
| 2     | [devc-sbx-cli](../archived/devc-sbx-cli.md)                             | Deno CLI: sidecar, network, CA, folder mount with git freezes and audit (audit removed 2026-12-07), clones volume (removed by workspace-modes)                                                                                                                            |
| 3     | [devc-sbx-gh-api](../archived/devc-sbx-gh-api.md)                       | `gh` / REST / GraphQL on api.github.com and uploads.github.com under account-level and per-repo `allow` groups; node ids resolved proxy-side; API ref changes checked as pushes (done 2026-12-08)                                                                         |
| —     | [devc-sbx-user-devcontainer](../archived/devc-sbx-user-devcontainer.md) | A user devcontainer layer in `~/.config/devc-sbx/`, guarded                                                                                                                                                                                                               |
| —     | [devc-sbx-workspace-paths](../archived/devc-sbx-workspace-paths.md)     | `paths.target`: host paths, or the folder at a target (`/workspaces`)                                                                                                                                                                                                     |
| —     | [devc-sbx-config-layout](../archived/devc-sbx-config-layout.md)         | Config layout: sandbox settings, then `services` (`services.github`); `workspace.target` (default `/workspaces`, or `"host"`) replaces `paths`; old keys refused                                                                                                          |
| —     | [devc-sbx-workspace-modes](../archived/devc-sbx-workspace-modes.md)     | Workspace `bind` (default; top level writable) or `volume`; clones volume removed; `devc-sbx rm`; audit adds `info/`, `.gitmodules`, gitlinks (audit removed 2026-12-07)                                                                                                  |
| —     | [devc-sbx-config-contract](../archived/devc-sbx-config-contract.md)     | Config in line with [the contract](devc-sbx-config.md): `egress` is `{ allow, deny }` (`"*"` = any public host); repo `read` removed; `services.github.credential` (env, file or command)                                                                                 |
| —     | [devc-sbx-claude-credential](../archived/devc-sbx-claude-credential.md) | Claude credential only in the proxy, read on the host from `services.claude.credential` (kind from the prefix); own placeholder in the sandbox, swapped only on api.anthropic.com                                                                                         |
| —     | [devc-sbx-names](../archived/devc-sbx-names.md)                         | A sandbox is a name: `up [PATH] [--name NAME]` (no PATH: volume `default`), record `sandbox.json`, `[NAME]` elsewhere, `ls`; `workspace.mode` gone, `workspace.maxRepos` added                                                                                            |
| —     | [devc-sbx-cli-output](../archived/devc-sbx-cli-output.md)               | Help per command, one output convention (stdout results, stderr progress), `up` converging a running sandbox (`reload` removed), `herdr` key, `rm`/`status` layout, old-layout refusals removed                                                                           |
| —     | [devc-sbx-jira](../archived/devc-sbx-jira.md)                           | `services.jira`: Atlassian's `acli` in the sandbox with a placeholder API token; the proxy swaps it inside Basic auth on `api.atlassian.com`, the site's Jira paths only; `write: false` (default) lets only reads through                                                |
| —     | [devc-sbx-services](../archived/devc-sbx-services.md)                   | The service model ([devc-sbx-services.md](devc-sbx-services.md)): `credential.source`/`target`, custom services, group catalogs, one credentials handler (policy `credentials`, version 1); Jira `write` → `allow: ["issue.read"]` (done 2026-12-08)                      |
| —     | [devc-sbx-jira-groups](../archived/devc-sbx-jira-groups.md)             | Jira groups beyond `issue.read` from an acli capture pass (built on a machine with Jira access)                                                                                                                                                                           |
| —     | [devc-sbx-homes](../archived/devc-sbx-homes.md)                         | Sandbox homes: a folder with `.devc-sbx/` (config layered over the global files) and `mount/` (`workspace.source`; absent: volume); bare `up` anywhere under it; `up PATH` at or in a home refused; trust checks (done 2026-12-09)                                        |
| —     | [devc-sbx-home-only](../archived/devc-sbx-home-only.md)                 | Every sandbox is a home made by `init (--host\|--volume) [--path P]` (`init --global`: the global starters); `workspace.mode` in the home's config; `mount/` always mounted (volume mode: at `/host`); `default`, `up PATH`, `workspace.source` removed (done 2026-12-10) |
| later | (not written)                                                           | GitHub App tokens, release publishing of the image                                                                                                                                                                                                                        |

## Threat model

The agent in the sandbox is untrusted. It may run any code there, write any file it can reach, and
craft any HTTP request.

1. **No real credential enters the sandbox** — not in env, files, mounts, or `docker inspect` of the
   sandbox container. Only the proxy container holds one. The Claude credential too, when
   `services.claude` is set (devc-sbx-claude-credential); without it, a Claude login made inside
   a sandbox is the user's own choice, and stays in that sandbox's Claude home. The Jira API
   token too, when `services.jira` is set (devc-sbx-jira): acli in the sandbox holds a
   placeholder only.
2. **The proxy injects a credential only on requests its rules allow**, and only toward that
   credential's own hosts, in its own auth form: the GitHub token toward GitHub's hosts (on
   api.github.com and uploads.github.com only for a request a listed group allows, for a listed
   repo; an API write that changes a ref only where the push and tag rules would allow it),
   every
   other service's (the policy's `credentials`: Claude toward `api.anthropic.com`, the Jira API
   token toward `api.atlassian.com` on the requests the groups in `services.jira.allow` name, a
   custom service toward its own `hosts` on the requests its `allow` rules name; see
   [devc-sbx-services.md](devc-sbx-services.md)). The host decides first; each credential has
   its own placeholder, and every other placeholder is stripped. On a credential's hosts every
   request is checked, with or without the placeholder; a placeholder in another form is
   refused. A placeholder sent anywhere else is just a string.
3. **The host should not run anything from a home's `mount/` without checking it.** In
   both modes `mount/`'s contents, git metadata included, are writable by the agent: new
   repos, worktrees, `.gitmodules`, ignored files, `.git/info/`. The host should not run
   git there (including prompt and editor git integrations) or project code from there
   without checking first. The freezes keep the git config, hooks and link files of the repos
   that existed at `up` read-only in the sandbox; everything else the agent creates or writes
   in `mount/` lands on the host, a trade-off devc-sbx accepts. Nothing checks it for the
   user (the git audit was removed; see Decisions). Volume mode keeps the agent's working files
   off the host; only what it puts in `/host` lands there.
4. **Nothing the sandbox can write is read as configuration on the host.** Rules and settings live
   only in `~/.config/devc-sbx/`, recorded homes' `.devc-sbx/` (which no sandbox can reach) and
   their `.devcontainer/` (which a sandbox may see only read-only: devc-sbx reads it, the
   devcontainer CLI builds local Features from it and `initializeCommand` may run files from it).
   A `.devcontainer/` in `mount/` is never read: its
   `initializeCommand` runs on the host and its `mounts`/`runArgs` could undo the sandbox. No user
   mount may reach the files devc-sbx reads there (or `~/.cache/devc-sbx/`).
5. **The proxy's view of GitHub never comes from the sandbox.** Its check clones fetch from
   GitHub with the real credential; the only sandbox-supplied objects it handles are those of the
   push under check.

## Shape

```
host
 ├─ devc-sbx up [--path P] [--name N] in a home: reads ~/.config/devc-sbx/config.jsonc and
 │    the user devcontainer file (devc.jsonc; guarded), with the home's .devc-sbx/config.jsonc
 │    and .devcontainer/devc.jsonc layered over them; nothing a sandbox can write;
 │    the home is the devcontainer CLI's --workspace-folder (${localWorkspaceFolder})
 │    writes the resolved policy + credential file, starts the two containers
 │    sandbox config = devc-sbx defaults → user devcontainer → sandbox layer
 │
 ├─ docker network devc-sbx-<name>-int  (--internal: no route out)
 │    ├─ sandbox container   HTTPS_PROXY → proxy:3128, GH_TOKEN=<placeholder>, trusts proxy CA
 │    │    ├─ /workspaces           workspace.target; per the sandbox's mode:
 │    │    │                        host: the home's mount/ ("host": at its own path),
 │    │    │                          top level rw, git metadata that existed at up frozen
 │    │    │                        volume: devc-sbx-<name>-workspace
 │    │    ├─ /host                 volume mode only: the home's mount/, rw, frozen as above
 │    │    └─ /sbx-home             the home, ro; .devc-sbx/ and mount/ masked by an empty ro dir
 │    └─ proxy container     also on the default bridge network → internet
 │         ├─ github.com / api.github.com / uploads.github.com → MITM, rules, inject
 │         ├─ api.anthropic.com (services.claude set) → MITM, Claude placeholder swapped
 │         ├─ other hosts → CONNECT tunnel (no MITM, no credential), or refused under allowlist
 │         └─ check clones in volume devc-sbx-proxy-cache
```

## Decisions (settled with the user)

- **Proxy in Go**, its own module in `devc-sbx/proxy/`, shipped as a container image. The CLI
  is a separate `devc-sbx` command in Deno/TypeScript on devc-core (container start, merged
  config, exec path — devc web's single connection path rule applies). The two meet only at the
  policy file (JSON Schema + shared fixtures).
- **Proxy runs as a sidecar container**, one per sandbox, not on the host.
- **Phase-1 credential**: the host's `gh auth token`, read at `up`; since
  devc-sbx-config-contract, `services.github.credential` may name an environment variable, a
  file or another command instead. GitHub App installation tokens
  scoped to the configured repos are a later hardening step.
- **One global config, no per-sandbox config** (since devc-sbx-homes, a home's `.devc-sbx/` is
  layered over it; see Sandbox homes). A repo allowed is allowed in every sandbox. Agents
  and the workspace target are global settings too. (A narrowing `--only <repo>` flag may come
  later; nothing per-sandbox can widen access.)
- **A sandbox is a name** (devc-sbx-names, decided with the user 2026-12-07; it replaced "a
  sandbox is a folder", whose path hash named everything). Its containers, network and volumes
  are `devc-sbx-<name>-…` (labelled `devc-sbx.name`), its state `~/.cache/devc-sbx/<name>/`, its
  hostname `<name>`, its Herdr machine `devc-sbx-<name>`. `up` without PATH is the volume
  sandbox `default`; `up PATH` a bind sandbox named after the folder; `--name` overrides (`a-z0-9.-`,
  at most 23, so the Herdr machine fits herdr-core's 32). The record `sandbox.json` (name, mode,
  bind folder) is written once at creation: `up` without PATH restarts a sandbox as created, and
  a PATH that does not match is refused. The other commands take `[NAME]`: without one, the
  bind sandbox whose folder holds the current folder, else `default`. `devc-sbx ls` lists them.
  A bind folder may be a repo, or hold many repos and their `<repo>.worktrees/` counterparts,
  and every repo in it gets frozen git metadata; two sandboxes may mount the same folder.
  Greenfield: old folder-hash sandboxes are removed by hand, never migrated.
  **Replaced by devc-sbx-home-only (2026-12-10):** `default` and `up PATH` are gone; every
  sandbox comes from a home and is named after it (or `--name`); the record is
  `{name, mode: host|volume, home, folder}`; commands without a NAME use the home holding the
  current folder, and outside every home are exit 2.
- **Repos not listed follow egress** (no setting; `unlisted` cut 2026-12-07). Open egress lets
  public ones through without a credential; an allowlist refuses them; pushes to them are always
  refused. The proxy intercepts only github.com, so `codeload.github.com` and
  `raw.githubusercontent.com` are tunnelled like any site: under open egress a public repo's
  archive was already downloadable and refusing only blocked `git clone`. The CLI derives the
  policy's `github.unlisted` (`"anonymous"` / `"refuse"`) from `egress.public`.
- **Push rules per repo.** No rules → no pushes. `*` matches every branch but the default; the
  default branch has its own key, `pushDefaultBranch` (`false`, or `{ "branch", "force"? }`
  naming it exactly, so a rename takes access away). Force and delete are per rule.
  Tags have rules of their own, with the same `force` (move) and `delete` switches.
- **Workflow files per repo** (devc-sbx-push-workflows): `"workflows": false` (the default)
  refuses a push that brings a new version of anything under `.github/workflows/` or
  `.github/actions/` (neither the default branch's nor the ref's current one on GitHub), checked
  in the check clone; `true` allows it. Same rule as devc-bridge's `gh-push`.
- **The proxy keeps its own check clones**, fetched from GitHub, never from the mounted folder or
  the sandbox's workspace.
- **Host and local network refused** (devc-sbx-egress-private; always since
  devc-sbx-config-contract, which removed `egress.private` and its `"allow"`). Open-internet
  egress is a risk the user accepts (`egress.public: ["*"]`, the default; a list without `"*"` is
  an allowlist); reaching the user's machine (`host.docker.internal`), the Docker networks, the
  LAN or cloud metadata through the proxy is not. The proxy classes the address actually dialed,
  so DNS rebinding cannot bypass it; only an `egress.private` entry (exact or `*.suffix`, with or
  without a port; never `"*"`) opens a private address, and an `egress.public` entry never does
  (devc-sbx-egress-public-private, which replaced `egress.allow` and its exact-`host:port`
  exception); loopback is never reachable. `egress.deny` refuses hosts whatever the lists say. The CLI maps this onto the unchanged policy file (`"*"` → mode `open`, else `allowlist`;
  `private` always `deny`).
- **Two mount layouts** (devc-sbx-workspace-paths; key and default changed by
  devc-sbx-config-layout): `workspace.target` is a path (default `"/workspaces"`): the folder is
  mounted at the target and everything in it at `<target>/<path relative to the folder>`, so
  agent sessions keyed by path match devc's; or `"host"`: the folder, its repos, worktrees and
  frozen git pieces are mounted at their own host paths. The
  folder is the only root: a git dir outside it is refused rather than mounted elsewhere, and
  absolute worktree/gitdir links in the folder are refused (relative links keep working). The
  target is a plain absolute path, not `/` and not on the container's or the sandbox layer's own
  trees (/bin /boot /dev /etc /home /lib* /opt /proc /root /run /sbin /sys /tmp /usr /var). Only
  where things appear in the sandbox changes: the freezes, the guards (on the mapped targets, and
  `${containerWorkspaceFolder}` as the CLI substitutes it) are the same.
- **Config layout** (devc-sbx-config-layout, decided 2026-12-06): the sandbox settings first,
  alphabetical (`agents`, `egress`, `git`, `image`, `workspace`), then `services`, one
  block per
  credential-holding service (`github` first, then the rest alphabetically: `claude` from
  devc-sbx-claude-credential, `jira` later). Keys inside a block go in the order a user sets
  them, not alphabetically. Services are never flattened into the top level. `paths` folded into
  `workspace`, whose `target` **defaults to `/workspaces`**, reversing devc-sbx-workspace-paths'
  "host layout is the default" (`"host"` keeps it). Old keys (top-level `github`, `paths`) are
  refused with where they went; nothing is migrated silently. With `/workspaces` the default,
  absolute worktree links are refused unless the target is `"host"`.
- **Two workspace modes** (devc-sbx-workspace-modes, decided and built 2026-12-06; chosen by
  PATH since devc-sbx-names, when `workspace.mode` left the config and volume became the
  default; since devc-sbx-home-only the mode is `init`'s choice, written to the home's
  `workspace.mode`, and "bind" is called **host**): **bind** (`up PATH`) mounts the folder
  read-write, its top level included, so agents add worktrees, repos and clones beside the
  others; the user accepts that agent-written files land in the host folder. The read-only top
  level protected little (a repo could already gain a nested repo or worktree; ignored files,
  `.git/info/` and files outside repos never show in `git status`; a planted submodule makes
  host `git status` run its config, checked in the plan's step 0). Bind still keeps credentials
  in the proxy, push rules, nothing outside the folder reachable and the host's root filesystem
  untouched; every repo, worktree and git dir found at `up` (bare repos included) is frozen.
  **volume** (`up`) mounts a per-sandbox Docker volume `devc-sbx-<name>-workspace` (labelled
  `devc-sbx.name`) as the `workspaceMount` at the target (`"host"` refused at `up`), filled by
  cloning through the proxy; no folder of the host is mounted or read (the devcontainer CLI's
  `--workspace-folder` is the sandbox's state `devcontainer/` dir); no walk or freezes; work
  leaves only by push. `down` keeps volumes; `devc-sbx rm` removes the
  sandbox's labelled volumes and state after listing unpushed work (read in the sandbox, never
  on the host) and confirming. The clones volume and `clones` key are removed (an extra volume
  is an ordinary `devc.jsonc` mount). Claude homes get no special handling: any, none or a
  shared one, as the user's own mounts.
- **The Claude credential in the proxy** (devc-sbx-claude-credential, decided and built
  2026-12-07): `services.claude.credential` (env, file or command, like GitHub's; no default) is
  read on the host at `up`; a `claude setup-token` token (`sk-ant-oat01-`) or a
  Console key (`sk-ant-api03-`), told apart by prefix. The proxy alone holds it
  (`secrets/anthropic-credential`); the sandbox gets an own placeholder carrying the real prefix
  in `CLAUDE_CODE_OAUTH_TOKEN` / `ANTHROPIC_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, and the proxy
  MITMs `api.anthropic.com` (the only host the capture pass saw the credential go to) and swaps it
  there, in its own header only. No helper creates the token; the user runs `claude setup-token`
  and stores it. Unset: each sandbox keeps its own login (`up` adds no note).
- **Jira through acli, the token in the proxy** (devc-sbx-jira, decided and built 2026-12-07):
  `services.jira` (`credential`, `site`, `email`, `write`) installs Atlassian's `acli` in the
  image (apt) and logs it in at `up` with its own placeholder; the proxy holds the classic API
  token (`secrets/jira-token`) and swaps the placeholder inside `Authorization: Basic
  base64(<email>:<token>)` on `api.atlassian.com` only, under `/ex/jira/<cloudId>/` and
  `/cli/<cloudId>/api/v1/jira/` (the capture pass saw the token nowhere else). The CLI reads the
  cloud id from the site's `/_edge/tenant_info` at `up`. `write: false` (default)
  lets only `GET`/`HEAD`/`OPTIONS` and acli's three search `POST`s through there. acli over the
  Teamwork Graph CLI (`twg`) for now; Atlassian plans to deprecate acli. Policy version 3.
- **No git audit, no `unsafe`** (decided 2026-12-07, to simplify: features without a concrete
  use case go). The git audit (a snapshot at `up` of every repo's git config, hooks, links,
  `.git/info/`, `.gitmodules` and gitlinks; `devc-sbx audit`, reports at `up`/`down`/`rm`/
  `status`, exit 4) is removed: a report at `down` comes after the user would already have used
  git on the host, and an explicit check nobody runs at the right time gives false confidence.
  What protects bind mode is the freezes (the read-only config, hooks and link files of the
  repos present at `up`, bare repos included) and the credential staying in the proxy; anything
  the agent creates or writes in the folder lands on the host, which bind mode accepts and the
  README says plainly. Volume mode is the answer for users who want nothing landing on the host.
  `unsafe` (which lifted the network, privileged, SYS_ADMIN and Docker-socket refusals) is
  removed: no concrete use case, each value defeated the sandbox's purpose; podman-as-docker
  covers nested containers and `egress.private` with `host.docker.internal:<port>` covers host
  services. Those refusals are permanent; an `unsafe` key is an unknown key (exit 2).
- **The service model** (decided with the user 2026-12-08;
  [devc-sbx-services.md](devc-sbx-services.md); built by
  [devc-sbx-services](../archived/devc-sbx-services.md), 2026-12-08). Built-ins by name (`github`,
  `claude`, `jira`), any other name a custom service with its own `hosts`. `credential` is
  `{ source, target }`: `source` where `up` reads it, `target` (custom only) the sandbox env
  name and `auth` form. `allow` is opt-in everywhere and empty by default: group names
  (`noun.verb`) for built-ins, method and path rules for custom services; no wildcard groups,
  no "never" lists (destructive groups exist, off until named). Jira's `write` becomes groups;
  GitHub gets account-level and per-repo `allow`. The policy gets a generic `credentials` list
  (Claude, Jira, custom) at version 1 until MVP; built-in groups are catalog data the proxy
  embeds; GitHub stays its own block.
- **`up` converges; no `reload`** (devc-sbx-cli-output, decided with the user 2026-12-07). `up` on
  a running sandbox never restarts it: it applies the live keys (`egress`, `services.github`, the
  Claude and Jira credentials, Jira's `site`, `email` and `write`, and changed credential values)
  to the running proxy (`policy.json` and `secrets/` in place, one SIGHUP; acli logs in again on a
  new site or email), adds a missing Herdr machine, and lists what needs a new container under
  `needs build:` (agents, git, image, `workspace.target`, a service added or removed, the Claude
  credential's kind, `devc.jsonc`, a mounted folder's checkouts). `applied.json` in the state
  dir is what the sandbox was built and last brought in line with; `up` and `status` diff
  against it (one live/build classification, `config_diff.ts`). `reload` is removed; `build`
  replaces the containers.
- **Herdr: `up` adds the machine** (devc-sbx-cli-output, 2026-12-07). `herdr` in config.jsonc:
  `"prompt"` (default: ask on a terminal), `"auto"`, `"off"` (print the `hc machine add` line).
  After every start a listed machine gets `hc machine update`; `rm` runs `hc machine rm`. `hc`
  missing never fails a command.
- **One output convention** (devc-sbx-cli-output): results on stdout under a heading (`Up:`,
  `Already up:`, `Rebuilt:`, `Down:`, `Not running:`, `Removed:`, `Status:`); progress (and the
  image and devcontainer build logs), warnings (`devc-sbx: warning: …`) and errors on stderr;
  hints as `command   note` rows. The target surface is
  [devc-sbx-cli-surface.md](devc-sbx-cli-surface.md).

## User config — `~/.config/devc-sbx/config.jsonc`

The shape is the contract in [devc-sbx-config.md](devc-sbx-config.md) (2026-12-07); it wins
where this section differs. Built in full (`services.claude` by devc-sbx-claude-credential;
`credential.source`/`target`, custom services and Jira's `allow` by devc-sbx-services).

```jsonc
{
  // ---- Sandbox ----
  "agents": ["claude"],
  "egress": {
    // "*": any public host (default ["*"]); without "*" an allowlist; host[:port]
    "public": ["*"],
    // the only way to a private address (VPN, LAN, this machine); never "*"
    "private": ["*.corp.example", "host.docker.internal:5432"],
    "deny": ["*.example.net"] // always refused, whatever the lists say
  },
  "herdr": "prompt", // default; "auto": add the Herdr machine without asking; "off": never
  "workspace": { "target": "/workspaces", "maxRepos": 500 }, // defaults; "host": bind only

  // ---- Services ----
  "services": {
    "github": {
      "credential": { "source": { "command": ["gh", "auth", "token"] } }, // default
      "repos": {
        "emeraldwalk/devc-tools": {
          "push": [{ "branch": "*", "force": true }],
          "pushDefaultBranch": { "branch": "main" },
          "tags": [{ "tag": "v*" }], // create only; "force"/"delete" allow moving/removing
          "workflows": false // default; true allows new .github/workflows|actions files
        },
        "emeraldwalk/other": {} // listed: fetch with credential, no pushes
      } // repos not listed follow egress: public ones open with "*", refused with an allowlist
    },
    "claude": {
      // no default; a "claude setup-token" token or a Console API key (kind from the prefix)
      "credential": { "source": { "file": "~/.config/devc-sbx/claude-token" } }
    }
  }
}
```

Plan 3 adds `"api"` per repo (under `services.github.repos`). The resolved form the proxy reads is in devc-sbx-proxy-git; the
rest is in devc-sbx-cli.

## Sandbox homes — `<folder>/.devc-sbx/`

Built by [devc-sbx-homes](../archived/devc-sbx-homes.md) (2026-12-09) and made the only kind of
sandbox by [devc-sbx-home-only](../archived/devc-sbx-home-only.md) (2026-12-10); the contract is
[devc-sbx-config.md § Sandbox homes](devc-sbx-config.md#sandbox-homes). `devc-sbx init --host`
or `--volume` (`--path P`, else the current folder) makes a home: `.devc-sbx/config.jsonc` setting
`workspace.mode`, `.devcontainer/devc.jsonc` and `mount/`, never overwriting. Bare `up` anywhere
under it makes (or restarts) the sandbox named after it. `mount/` is always mounted, writable and
frozen: at `workspace.target` in host mode, at `/host` beside a volume workspace in volume mode.
A home without `config.jsonc`, without `workspace.mode` or without `mount/` is exit 2 pointing
at `init`; outside every home `up` is exit 2. The mode is fixed at creation (drift is reported).
The home's `config.jsonc` is merged over the global one, its user devcontainer file layered over
the global one with devc's merge. The home is in the record; every command on that sandbox reads
the same layered config wherever it runs. Trust: a home inside a folder any sandbox mounts
writable (any recorded home's `mount/`, either mode, or a user bind recorded in
`workspace.json`) is refused, homes do not nest, and no mount of any sandbox may reach a
recorded home's `.devc-sbx/`. An unrecorded `.devc-sbx/` inside a mounted folder is ignored, so
an agent cannot block `up` by making one.

A home's container settings live in `.devcontainer/` ([devc-sbx-home-devcontainer](../archived/devc-sbx-home-devcontainer.md),
2026-12-15): `devc.jsonc` or `devc.json` (a `devcontainer.json` there is refused; one left in
`.devc-sbx/` stops every command with the move), and the scripts and local Features it uses. The
home is the devcontainer CLI's `--workspace-folder` in both modes (`${localWorkspaceFolder}` is
the home), so `initializeCommand` runs in it; the generated config stays in the state dir
(`--config`), and a home file's `./x` Feature is rewritten to its path from there. Every sandbox
mounts the home read-only at `/sbx-home`, with `.devc-sbx/` and `mount/` masked by the state's
empty `empty/` folder. `.devcontainer/` must be a real directory without links or multiply
linked files; no sandbox may mount it writable (read-only is fine); `assertFolderClearOfHomes`
keeps the workspace off it. `applied.json`'s `homeMount` marks sandboxes built with `/sbx-home`.

## User devcontainer — `~/.config/devc-sbx/devc.jsonc`

One user-written devcontainer.json-style file (also `devc.json`, `devcontainer.jsonc`,
`devcontainer.json`; more than one is an error), merged between devc-sbx's defaults and the
sandbox layer (devc-sbx-user-devcontainer). devcontainer.json keys only; devc's own settings are
refused. Guards refuse what would undo the sandbox — network, privileged, SYS_ADMIN, the Docker
socket, mounts of devc-sbx's own config and state,
its env keys, the image/build/workspace keys, the container name and `devc-sbx.*` labels, mounts
on targets the sandbox layer owns; none can be lifted. They run on the file and again on the devcontainer CLI's merged
configuration (Features and the image). Risky settings (`--pid=host` and other host namespaces,
`--volumes-from`, host devices) pass with a warning every run. A writable bind in the file whose
source is (or holds) a git repo is frozen like the folder (devc-sbx-user-mount-freezes): its source
is planned with `planFolder` at its target (the host layout when the target is the source), its
freezes join the sandbox layer after the workspace's, become owned targets and trees, and get the
folder's refusals; `up` and `status` print a `mount … · N repos frozen` line for each. A Feature's
(or the image's) writable bind that reaches a repo is refused: it is known only after the merge. A Claude home
shared across sandboxes (or one per sandbox) is the user's own mount on `~/.claude`, with no
special handling (devc-sbx-workspace-modes; the README gives the trade-offs); devc-sbx's agent
note is at `/etc/claude-code/CLAUDE.md`.

## Later (not planned yet)

- GitHub App installation tokens minted by the proxy, scoped to configured repos.
- Jira ([devc-sbx-jira](../archived/devc-sbx-jira.md), built): a third host family behind the same
  per-host rule interface. The rule for it and any later credential: **each credential gets its
  own placeholder**, and a placeholder is swapped
  only on its own credential's hosts. The proxy decides by **destination host first**: the host
  picks the one credential that may be injected there (none for a tunnelled host), and only then
  is the request checked for that credential's placeholder. So a credential can only ever be
  sent to its own hosts, whatever placeholder a request carries — the GitHub token never goes to
  Jira, and a GitHub placeholder sent to Jira is just a string (stripped, never swapped). Built
  for the Claude credential (devc-sbx-claude-credential) and Jira (devc-sbx-jira): the proxy's
  `CredentialFor(host)` picks GitHub, Anthropic, Jira or none, and each handler strips the other
  credentials' placeholders.
- Jira through the Teamwork Graph CLI (`twg`), Atlassian's recommended CLI, once it ships for
  Linux arm64 and documents API-token auth (its documented sign-in is OAuth with tokens it
  refreshes itself, which the proxy cannot hold). Its rule would be on GraphQL (queries pass,
  mutations refused on `api.atlassian.com/graphql`); it needs its own capture pass. The proxy
  side (token held, swapped on `api.atlassian.com`) carries over.
- ~~Publishing `ghcr.io/devc-tools/devc-sbx-proxy` from `release.yml`, version pinned by the
  CLI~~ — done by [devc-sbx-install](../archived/devc-sbx-install.md) (2026-12-10): jobs
  `sandbox-proxy-image` and `sandbox-proxy-image-tag`; a compiled devc-sbx pulls the image of
  its own version.
- Content checks on push (LFS pointers), run in the check clone.
- Reading a safe subset of a folder's `.devcontainer/devcontainer.json`, opt-in.
- `--only <repo>` to narrow one sandbox's access.
- **Named profiles** (deferred by the user; build the default with them in mind):
  `~/.config/devc-sbx/config.jsonc` is profile `default`; others in
  `~/.config/devc-sbx/profiles/<name>.jsonc`, picked with `--profile`/`-p <name>`. A profile
  may `"extends"` one other (a repo entry replaces the inherited entry whole; `null` removes it;
  other keys replace key by key; no cycles). A sandbox records its profile, and `up -p` with a
  different one on a running sandbox is an error. Shared or named workspace
  volumes (volume mode) come with profiles. Profiles stay host-side; the sandbox cannot see or pick them.
- A proxy-served fetch source to make clones faster.
