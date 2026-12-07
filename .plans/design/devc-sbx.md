# devc-sbx — design

A devcontainer sandbox for agents, started on a folder (cwd by default), whose GitHub access goes
through a credential-injecting MITM proxy. The sandbox never holds a real credential. It holds a
**placeholder token** that is worthless anywhere but the proxy; the proxy checks each request
against per-repo rules and, when they allow it, swaps the placeholder for the real credential.
Inspired by microsandbox's "sandboxes that lie about their secrets"
(<https://microsandbox.dev/blog/sandboxes-that-lie-about-their-secrets>), and the "placeholder
injection" row of `.plans/design/devcontainer-agent-sandbox-hardening.md`.

It is meant to be usable by people who do not use devc and do not want to learn containers: they
need Docker and a logged-in `gh`, write one config file once, and run `devc-sbx up` in a
folder. devc-core does the container work underneath; nothing of devc's own config is read.

The proxy is meant to replace devc-bridge's `gh-*` commands (push and PR review) for sandboxes.
devc-bridge keeps `ping`/caffeinate, `task-add` and `show`.

## Sub-plans

| Order | Plan                                           | What                                                                                   |
| ----- | ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1     | [devc-sbx-proxy-git](../devc-sbx-proxy-git.md) | Go proxy: MITM, placeholder auth, git push/fetch rules                                 |
| 2     | [devc-sbx-cli](../devc-sbx-cli.md)             | Deno CLI: sidecar, network, CA, folder mount with git freezes and audit, clones volume |
| 3     | [devc-sbx-gh-api](../devc-sbx-gh-api.md)       | `gh` / REST / GraphQL rules on api.github.com                                          |
| —     | [devc-sbx-user-devcontainer](../devc-sbx-user-devcontainer.md) | A user devcontainer layer in `~/.config/devc-sbx/`, guarded             |
| —     | [devc-sbx-workspace-paths](../devc-sbx-workspace-paths.md) | `paths.target`: host paths, or the folder at a target (`/workspaces`)    |
| —     | [devc-sbx-config-layout](../devc-sbx-config-layout.md) | Config layout: sandbox settings, then `services` (`services.github`); `workspace.target` (default `/workspaces`, or `"host"`) replaces `paths`; old keys refused |
| —     | [devc-sbx-workspace-modes](../devc-sbx-workspace-modes.md) | Workspace `bind` (default; top level writable) or `volume`; clones volume removed; `devc-sbx rm`; audit adds `info/`, `.gitmodules`, gitlinks |
| —     | [devc-sbx-claude-credential](../devc-sbx-claude-credential.md) | Claude credential only in the proxy, read on the host by `credentialCommand`; placeholder in the sandbox (capture pass first) |
| later | (not written)                                  | GitHub App tokens, Jira, release publishing of the image                               |

## Threat model

The agent in the sandbox is untrusted. It may run any code there, write any file it can reach, and
craft any HTTP request.

1. **No real credential enters the sandbox** — not in env, files, mounts, or `docker inspect` of the
   sandbox container. Only the proxy container holds one.
   *(Exception until devc-sbx-claude-credential: Claude Code's own login, in `~/.claude` in the
   sandbox.)*
2. **The proxy injects the credential only on requests its rules allow**, and only toward GitHub
   hosts. A placeholder sent anywhere else is just a string.
3. **The host never runs git on a `.git` the sandbox can write.** `.git/config`, hooks and worktree
   pointers are code that runs as the user, and unlike workspace files (`.vscode/`, `.envrc`,
   scripts), changes to them never show in history, `git diff` or `git status`. The mounted folder
   is where this costs effort (freezes plus an audit); clones live in a volume, off the host disk.
   Workspace files are out of scope: a change there is visible in `git diff`.
   *(Pending rewrite in devc-sbx-workspace-modes: in bind mode the folder's contents, git
   metadata included, are agent-writable; the host should not run git or project code there
   without checking; freezes protect what existed at `up`, the audit reports the rest; volume
   mode keeps agent-written files off the host. The clones volume goes: agents clone into the
   workspace in both modes.)*
4. **Nothing the sandbox can write is read as configuration on the host.** Rules and settings live
   only in `~/.config/devc-sbx/`. The mounted folder's `.devcontainer/` is never read: its
   `initializeCommand` runs on the host and its `mounts`/`runArgs` could undo the sandbox. No user
   mount may reach the files devc-sbx reads there (or `~/.cache/devc-sbx/`).
5. **The proxy's view of GitHub never comes from the sandbox.** Its check clones fetch from
   GitHub with the real credential; the only sandbox-supplied objects it handles are those of the
   push under check.

## Shape

Pending devc-sbx-workspace-modes: the `/clones` volume below is removed (agents clone into the
workspace target, a bind mount or a per-sandbox volume); the plan lists the edits to this
section, the Decisions and the config example, made when it is implemented.

```
host
 ├─ devc-sbx up [folder]          reads ~/.config/devc-sbx/config.jsonc and the user
 │    devcontainer file (devc.jsonc; guarded), and nothing else
 │    writes the resolved policy + credential file, starts the two containers
 │    sandbox config = devc-sbx defaults → user devcontainer → sandbox layer
 │
 ├─ docker network devc-sbx-<id>-int  (--internal: no route out)
 │    ├─ sandbox container   HTTPS_PROXY → proxy:3128, GH_TOKEN=<placeholder>, trusts proxy CA
 │    │    ├─ /workspaces           the folder (workspace.target; "host": its own path):
 │    │    │                        root ro, each repo/worktree rw, git metadata frozen
 │    │    └─ /clones (configurable) a Docker volume; clone any allowed repo here
 │    └─ proxy container     also on the default bridge network → internet
 │         ├─ github.com / api.github.com / uploads.github.com → MITM, rules, inject
 │         ├─ other hosts → CONNECT tunnel (no MITM, no credential), or refused under allowlist
 │         └─ check clones in volume devc-sbx-proxy-cache
```

## Decisions (settled with the user)

- **Proxy in Go**, its own module in `devc-sbx/proxy/`, shipped as a container image. The CLI
  is a separate `devc-sbx` command in Deno/TypeScript on devc-core (container start, merged
  config, exec path — devc web's single connection path rule applies). The two meet only at the
  policy file (JSON Schema + shared fixtures).
- **Proxy runs as a sidecar container**, one per sandbox, not on the host.
- **Phase-1 credential**: the host's `gh auth token`, read at `up`. GitHub App installation tokens
  scoped to the configured repos are a later hardening step.
- **One global config, no per-sandbox config.** A repo allowed is allowed in every sandbox. Agents,
  herdr and the clones volume are global settings too. (A narrowing `--only <repo>` flag may come
  later; nothing per-sandbox can widen access.)
- **A sandbox is a folder**, cwd by default, always mounted. It may be a repo, or hold many repos
  and their `<repo>.worktrees/` counterparts. Every repo in it gets frozen git metadata, and a
  git metadata audit runs at `down`.
- **Clones go in a Docker volume** (location and sharing configurable; never a host folder), into
  which anyone in the sandbox may clone any allowed repo through the proxy. No clone list.
  *(Replaced by devc-sbx-workspace-modes: the clones volume and the `clones` key are removed;
  agents clone into the workspace target in both modes.)*
- **Unlisted repos are refused** by default; `"unlisted": "anonymous"` lets public repos through
  without a credential.
- **Push rules per repo.** No rules → no pushes. `*` matches every branch but the default; the
  default branch needs a rule naming it with `"default": true`. Force and delete are per rule.
  Tags have rules of their own, with the same `force` (move) and `delete` switches.
- **Workflow files per repo** (devc-sbx-push-workflows): `"workflows": false` (the default)
  refuses a push that brings a new version of anything under `.github/workflows/` or
  `.github/actions/` (neither the default branch's nor the ref's current one on GitHub), checked
  in the check clone; `true` allows it. Same rule as devc-bridge's `gh-push`.
- **The proxy keeps its own check clones**, fetched from GitHub, never from the mounted folder or
  the sandbox's clones.
- **Host and local network refused by default** (devc-sbx-egress-private). Open-internet egress is
  a risk the user accepts; reaching the user's machine (`host.docker.internal`), the Docker
  networks, the LAN or cloud metadata through the proxy is not. `egress.private: "deny"` (the
  default) classes the address actually dialed, so DNS rebinding cannot bypass it; an
  `egress.allow` entry with an exact host **and** a port (`host.docker.internal:5432`) is the
  only exception; loopback is never reachable. `egress.deny` refuses hosts in any mode.
- **Two mount layouts** (devc-sbx-workspace-paths; key and default changed by
  devc-sbx-config-layout): `workspace.target` is a path (default `"/workspaces"`): the folder is
  mounted at the target and everything in it at `<target>/<path relative to the folder>`, so
  agent sessions keyed by path match devc's; or `"host"`: the folder, its repos, worktrees and
  frozen git pieces are mounted at their own host paths. The
  folder is the only root: a git dir outside it is refused rather than mounted elsewhere, and
  absolute worktree/gitdir links in the folder are refused (relative links keep working). The
  target is a plain absolute path, not `/` and not on the container's or the sandbox layer's own
  trees (/bin /boot /dev /etc /home /lib* /opt /proc /root /run /sbin /sys /tmp /usr /var), and
  not overlapping `clones.path`. Only where things appear in the sandbox changes: the freezes,
  the guards (on the mapped targets, and `${containerWorkspaceFolder}` as the CLI substitutes
  it), the audit and the clones volume are the same.
- **Config layout** (devc-sbx-config-layout, decided 2026-12-06): the sandbox settings first,
  alphabetical (`agents`, `clones`, `egress`, `git`, `herdr`, `image`, `workspace`) with
  `unsafe` last on purpose (each entry weakens the sandbox), then `services`, one block per
  credential-holding service (`github` first, then the rest alphabetically: `claude` from
  devc-sbx-claude-credential, `jira` later). Keys inside a block go in the order a user sets
  them, not alphabetically. Services are never flattened into the top level. `paths` folded into
  `workspace`, whose `target` **defaults to `/workspaces`**, reversing devc-sbx-workspace-paths'
  "host layout is the default" (`"host"` keeps it). Old keys (top-level `github`, `paths`) are
  refused with where they went; nothing is migrated silently. With `/workspaces` the default,
  absolute worktree links are refused unless the target is `"host"`.
- **Two workspace modes, planned** (devc-sbx-workspace-modes, decided 2026-12-06): **bind**
  (the default; today's folder mount) and **volume** (opt-in; a per-sandbox Docker volume
  `devc-sbx-<id>-workspace` at the target, filled by cloning through the proxy; work leaves only
  by push), chosen with `workspace: { "mode": …, "target": … }` (`"host"` targets bind mode only). In bind mode the user accepts that
  agent-written files land in the host folder, and its top level becomes writable so agents can
  add worktrees, repos and clones: the read-only top level protected little (a repo can already
  gain a nested repo or worktree; ignored files, `.git/info/` and files outside repos never show
  in `git status`). Bind still keeps credentials in the proxy, push rules, nothing outside the
  folder reachable and the host's root filesystem untouched; the freezes protect what existed at
  `up` and the audit is a record and early warning, not a guarantee. Volume mode is the secure
  choice; the sandbox is still identified by the folder `up` runs in, which it never mounts or
  reads. The clones volume is removed (an extra volume is an ordinary `devc.jsonc` mount);
  `devc-sbx rm` removes a sandbox's volumes and state after a confirmation naming unpushed
  branches. Claude homes get no special handling: any, none or a shared one, as the user's own
  mounts.

## User config — `~/.config/devc-sbx/config.jsonc`

```jsonc
{
  // ---- Sandbox ----
  "agents": ["claude"],
  "clones": { "path": "/clones", "volume": "per-sandbox" }, // removed by workspace-modes
  "egress": {
    "mode": "open", // "open" | "allowlist"; allowlist reaches only "allow" hosts
    "private": "deny", // default; "allow" opens this machine and the local network
    "allow": ["host.docker.internal:5432"], // host[:port]; exact host + port = private exception
    "deny": ["*.example.net"] // always refused, any mode
  },
  "herdr": true,
  "workspace": { "target": "/workspaces" }, // default; "host": the folder at its own path
  "unsafe": [], // last on purpose: each entry weakens the sandbox

  // ---- Services ----
  "services": {
    "github": {
      "repos": {
        "emeraldwalk/devc-tools": {
          "push": [
            { "branch": "*", "force": true },
            { "branch": "main", "default": true }
          ],
          "tags": [{ "tag": "v*" }], // create only; "force"/"delete" allow moving/removing
          "workflows": false // default; true allows new .github/workflows|actions files
        },
        "emeraldwalk/other": {} // listed: fetch with credential, no pushes
      },
      "unlisted": "refuse" // "refuse" (default) | "anonymous" (public, no credential)
    }
  }
}
```

Plan 3 adds `"api"` per repo (under `services.github.repos`). The resolved form the proxy reads is in devc-sbx-proxy-git; the
rest is in devc-sbx-cli. `"unsafe": ["network" | "privileged" | "sys-admin" | "docker-socket"]`
lifts one refusal of the user devcontainer each (never in the policy file); `up` and `status` warn
every run while it is set.

## User devcontainer — `~/.config/devc-sbx/devc.jsonc`

One user-written devcontainer.json-style file (also `devc.json`, `devcontainer.jsonc`,
`devcontainer.json`; more than one is an error), merged between devc-sbx's defaults and the
sandbox layer (devc-sbx-user-devcontainer). devcontainer.json keys only; devc's own settings are
refused. Guards refuse what would undo the sandbox — network, privileged, SYS_ADMIN, the Docker
socket (each liftable by `unsafe`), and never liftable: mounts of devc-sbx's own config and state,
its env keys, the image/build/workspace keys, the container name and `devc-sbx.*` labels, mounts
on targets the sandbox layer owns. They run on the file and again on the devcontainer CLI's merged
configuration (Features and the image). Risky settings (`--pid=host` and other host namespaces,
`--volumes-from`, host devices, mounts of a git repo) pass with a warning every run. A Claude home
shared across sandboxes (or one per sandbox) is the user's own mount on `~/.claude`, with no
special handling (devc-sbx-workspace-modes; the README gives the trade-offs); devc-sbx's agent
note is at `/etc/claude-code/CLAUDE.md`.

## Later (not planned yet)

- GitHub App installation tokens minted by the proxy, scoped to configured repos.
- The Anthropic (Claude) credential: planned in
  [devc-sbx-claude-credential](../devc-sbx-claude-credential.md) under the rule below (read on
  the host by a configured `credentialCommand`, as `gh auth token` is for GitHub).
- Jira: a second host family behind the same per-host rule interface. The rule for it and any
  later credential: **each credential gets its own placeholder**, and a placeholder is swapped
  only on its own credential's hosts. The proxy decides by **destination host first**: the host
  picks the one credential that may be injected there (none for a tunnelled host), and only then
  is the request checked for that credential's placeholder. So a credential can only ever be
  sent to its own hosts, whatever placeholder a request carries — the GitHub token never goes to
  Jira, and a GitHub placeholder sent to Jira is just a string (stripped, never swapped). The
  current single-credential code already decides host-first: only the intercepted GitHub hosts
  can inject, and every other host is tunnelled or forwarded without a credential.
- Publishing `ghcr.io/devc-tools/devc-sbx-proxy` from `release.yml`, version pinned by the CLI.
- Content checks on push (LFS pointers), run in the check clone.
- Reading a safe subset of a folder's `.devcontainer/devcontainer.json`, opt-in.
- `--only <repo>` to narrow one sandbox's access.
- **Named profiles** (deferred by the user; build the default with them in mind):
  `~/.config/devc-sbx/config.jsonc` is profile `default`; others in
  `~/.config/devc-sbx/profiles/<name>.jsonc`, picked with `--profile`/`-p <name>`. A profile
  may `"extends"` one other (a repo entry replaces the inherited entry whole; `null` removes it;
  other keys replace key by key; no cycles). One sandbox per folder; it records its profile, and
  `up -p` with a different one on a running folder is an error. `"volume": "shared"` is per
  profile (after devc-sbx-workspace-modes: shared or named workspace volumes come with
  profiles). Profiles stay host-side; the sandbox cannot see or pick them.
- A proxy-served fetch source to make clones faster.
