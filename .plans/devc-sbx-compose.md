---
status: ready
---

# devc-sbx-compose — a devc-sbx sandbox from a repo's own `.devcontainer/`, with no devc-sbx CLI

A repo that already uses devcontainers gets devc-sbx's proxy sandbox from files in its
`.devcontainer/` alone: VS Code's "Reopen in Container" and `devcontainer up` build it, and nobody
installs devc-sbx. An expert writes the folder once; making it easy to set up (a Dev Container
Template, a generator) is a later plan.

The sandbox is a Docker Compose devcontainer of three services:

```
init   one-shot: sbx.jsonc → policy.json, the proxy's CA; publishes only ca.crt      (no network)
proxy  devc-sbx-proxy, on the internal network and an egress network                (real tokens)
dev    the devcontainer, on the internal network only: no route out but the proxy    (placeholders)
```

The policy is written in the friendly devc-sbx config shape (`.devcontainer/sbx.jsonc`), not as
`policy.json`: a new binary, `devc-sbx-compose-init`, translates it with devc-sbx's own config code
and runs in the `init` service.

## Decided with the user (2026-12-15)

1. **Enforcement is Docker networking.** `dev` joins only an `internal: true` network; the proxy
   joins it and an ordinary egress network. Nothing `dev` does (unsetting `HTTPS_PROXY`, `sudo`,
   `NET_ADMIN`) finds a route out. The CA, the proxy variables and the placeholders only make
   allowed traffic work.
2. **The work repos live in a Docker volume, not on the host.** The host folder holding
   `.devcontainer/` is not mounted into `dev` at all. So nothing the agent writes reaches the
   host's working tree, `.git`, `.vscode/` or a second devcontainer config; work leaves only by
   pushes through the proxy.
3. **The translator runs once, at start, in its own one-shot service** (not inside the proxy, not
   in a Feature). It reuses devc-sbx's TypeScript config code, so the file means the same as under
   `devc-sbx up` and errors read the same. A Feature is ruled out: it installs into `dev`, the
   agent's side, and cannot configure another service. Porting the config to Go (the proxy reading
   `sbx.jsonc` itself, with live reload) is ruled out: a second implementation to keep in sync.
   Cost accepted: a `sbx.jsonc` edit takes effect at the next container start, not live.
4. **Compose mode refuses what it cannot honor** instead of ignoring it: credential sources,
   the CLI's own sandbox settings, layering, Jira (see Contracts).
5. **Out of scope:** VS Code's credential forwarding and its other channels into the host (the
   GitHub sign-in, ssh-agent, gpg-agent, opening URLs on the host, extensions acting in the host
   window). They are host setup, kept in
   [vscode-git-credential-forwarding](vscode-git-credential-forwarding.md); the example's README
   names them as the remaining gap.

Choices made in writing this plan (change them here before implementing if they are wrong): the
names `devc-sbx-compose-init`, `sbx.jsonc` and `devc-sbx/compose/`; the secrets folder
`~/.config/devc-sbx/compose/`; placeholders stated in the file; Jira refused in v1; a separate
image rather than growing the proxy image.

## Running unattended

No Docker or `gh` here: Go, git, `deno` and `node` only. Everything under Validation's automated
part must pass. The host part goes to [devc-sbx-host-tests](devc-sbx-host-tests.md) and stays
open there. Choices the plan leaves open are made and recorded under "Implementation notes" at the
end of this file; stop only for something that would weaken decision 1 or 2.

## Checklist

- [ ] `devc-sbx/cli/compose_init.ts`: the `devc-sbx-compose-init` program, `init` and
      `placeholders` commands (Contracts, "The program")
- [ ] Compose-mode config: the keys allowed and refused, placeholder checks (Contracts, "sbx.jsonc")
- [ ] Policy from the config with the stated placeholders, through the code `configPolicy` and `up`
      use (no second copy of the entry builders)
- [ ] `deno.json` task `build:compose-init`
- [ ] `devc-sbx/compose/Dockerfile` and `Dockerfile.dockerignore` (Contracts, "The image")
- [ ] Release: `sandbox-compose-init-image` and its multi-arch tag job in
      `.github/workflows/release.yml`; the package visibility check in `scripts/release.sh`;
      `docs/maintainers/releasing.md`
- [ ] The example: `devc-sbx/compose/example/.devcontainer/` `devcontainer.json`, `compose.yml`,
      `sbx.jsonc` (Contracts, "The example")
- [ ] `devc-sbx/compose/README.md`: setup, what it enforces, what it doesn't (Contracts, "README")
- [ ] `devc-sbx/README.md`: a short "Without the CLI" section linking `compose/README.md`
- [ ] `.plans/design/devc-sbx.md`: a "Compose mode" section (decisions 1–4, the refusals)
- [ ] Host checks added to `.plans/devc-sbx-host-tests.md` (Validation, "On a host")
- [ ] Tests (Validation, "Automated")

## Existing touchpoints

- `devc-sbx/cli/config.ts` — `parseConfigText`, `validateConfig`, `SandboxConfig`,
  `ClaudeService`, `JiraService`, `CustomService`, `GitHubService`; `loadSandboxConfig` (the
  global + home layering, not used here).
- `devc-sbx/cli/commands.ts` — `configPolicy` (the policy from a config alone: today it generates
  placeholders) and `sortEntries` (private); export or share what the translator needs rather
  than copying it. The entry builders are already exported: `claudeEntry` (`claude.ts`),
  `jiraEntry` (`jira.ts`), `customEntry` (`services.ts`).
- `devc-sbx/cli/policy.ts` — `resolvePolicy`, `PLACEHOLDER_RE`, `generatePlaceholder`,
  `assertValidPolicy`, `policyText`.
- `devc-sbx/cli/claude.ts` — `CLAUDE_PLACEHOLDER_RE`, `placeholderKind`,
  `generateClaudePlaceholder`.
- `devc-sbx/cli/services.ts` — `SERVICE_PLACEHOLDER_RE`, `BUILTIN_SERVICES`.
- `devc-sbx/cli/errors.ts` — `EXIT` (`ok` 0, `runtime` 1, `usage` 2), `SandboxError`.
- `devc-sbx/cli/sandbox_config.ts` — the proxy variables `dev` gets (~144), the git config
  `up` writes (~352: HTTPS rewrite, the placeholder credential); the example mirrors both.
- `devc-sbx/proxy/README.md` — the proxy's flags: `--policy`, `--state-dir` (default
  `/var/lib/devc-sbx`, holds `ca/ca.key` 0600 and `ca/ca.crt`), `--credential-file`,
  `--service-credentials-dir`, `ca-cert --state-dir`, reload on change. The proxy is unchanged.
- `devc-sbx/proxy/Dockerfile` — user `proxy` uid/gid 10001, static `CGO_ENABLED=0` binary.
- `.github/workflows/release.yml` — `sandbox-proxy-image` / `sandbox-proxy-image-tag` (the
  pattern for the new jobs); `scripts/release.sh` `check_proxy_visibility`.

## Contracts

### sbx.jsonc (compose mode)

The devc-sbx config shape (comments allowed), restricted:

| Key                                            | In compose mode                                                                   |
| ---------------------------------------------- | --------------------------------------------------------------------------------- |
| `egress`                                       | as in devc-sbx                                                                    |
| `placeholders`                                 | **new, required**: an object, one entry per service the file configures           |
| `services.github`                              | `allow`, `profiles`, `repos` as in devc-sbx; `credential` refused                 |
| `services.claude`                              | `{}`; `credential` refused                                                        |
| `services.<custom>`                            | `hosts`, `allow`, `credential.target` as in devc-sbx; `credential.source` refused |
| `services.jira`                                | refused (its policy needs the site's cloud id, fetched over the network)          |
| `agents`, `git`, `herdr`, `image`, `workspace` | refused (Compose and `devcontainer.json` set these)                               |
| any other key                                  | refused, as devc-sbx refuses it                                                   |

`placeholders`:

- `github` always required, matching `PLACEHOLDER_RE` and written upper case (`DEVCSBX_` + 40
  base62).
- `claude` required when `services.claude` is present, matching `CLAUDE_PLACEHOLDER_RE`; its
  prefix (`sk-ant-oat01-` or `sk-ant-api03-`) picks the auth form, as `placeholderKind` does.
- `<custom>` required for each custom service, matching `SERVICE_PLACEHOLDER_RE`.
- All distinct, none containing another; an entry for an unconfigured service is refused.
- They are committed in the repo on purpose: worthless without the proxy and its secrets.

Refusal messages name the key path and say what to do instead, e.g.
`services.github.credential: not used in compose mode; the proxy reads the token from the "github" Compose secret`.

### The program

`devc-sbx-compose-init`, compiled from `devc-sbx/cli/compose_init.ts`:

```
devc-sbx-compose-init init --config <file> --state-dir <dir> --ca-pub <dir>
devc-sbx-compose-init placeholders --config <file>
devc-sbx-compose-init version
```

`init`, run as root:

1. Reads and checks `<file>` (above), builds the policy and checks it (`assertValidPolicy`).
2. Writes `<state-dir>/policy.json` (`policyText`), mode 0644, replaced atomically (temp + rename).
3. Runs `devc-sbx-proxy ca-cert --state-dir <state-dir>`, which creates the CA if missing, and
   writes its stdout to `<ca-pub>/ca.crt`, mode 0644.
4. `chown -R 10001:10001 <state-dir>` (the proxy's user) — `ca.key` must stay 0600 and become the
   proxy's; `<ca-pub>` is left root-owned.
5. Prints one line per step to stdout; exits 0.

Exit 2 (`EXIT.usage`) for anything wrong with the config, message on stderr as
`devc-sbx-compose-init: <message>`; exit 1 for anything else. Nothing is written when the config
is refused (step 1 runs before any write). Never reads a credential; never uses the network.

`placeholders` prints a JSON object to paste as `placeholders`: a fresh value for `github` and for
every service the file configures (Claude as `oauth` unless the file already holds an `api03`
placeholder), generated with `generatePlaceholder` / `generateClaudePlaceholder`. The config need
not have `placeholders` yet; every other check applies.

`version` prints `devc-sbx-compose-init <version>`, the same version string devc-sbx's `--version`
uses.

### The image

`ghcr.io/devc-tools/devc-sbx-compose-init:<version>`, built from the repo root:
`docker build -f devc-sbx/compose/Dockerfile .`

- Stage 1: a pinned `denoland/deno` image compiles `compose_init.ts` for the build platform's
  Linux target with `--allow-read --allow-write --allow-run --allow-env` and no `--allow-net`.
- Stage 2: a pinned `golang` image builds `devc-sbx-proxy` exactly as `devc-sbx/proxy/Dockerfile`
  does (`CGO_ENABLED=0`, the same `-ldflags` and `VERSION` build arg).
- Final: `debian:bookworm-slim` (pinned), both binaries in `/usr/local/bin`, `ENTRYPOINT
  ["devc-sbx-compose-init"]`. **Gotcha:** not Alpine. A `deno compile` binary needs glibc; the
  proxy image is Alpine, which is why this is a separate image and not the proxy image plus a
  binary.
- **Gotcha:** the context is the repo root, which holds `node_modules/` and other large folders.
  `devc-sbx/compose/Dockerfile.dockerignore` (BuildKit reads `<Dockerfile>.dockerignore` beside
  the Dockerfile) ignores everything and re-includes only what stage 1 and 2 copy: what
  `deno info devc-sbx/cli/compose_init.ts` lists (expect `devc-sbx/cli/`, `devc-sbx/schema/`,
  `devc-sbx/proxy/catalog/`, `devc-core/`), and `devc-sbx/proxy/`.
- Release: built and smoke-tested per platform like the proxy (`docker run --rm <image> version`
  prints `devc-sbx-compose-init <version>`; architecture checked), pushed as `:<version>-<arch>`,
  then tagged multi-arch `:<version>`. No `latest`. The package must be public, like the proxy's.

### The example

`devc-sbx/compose/example/.devcontainer/`. Images are referenced `@sha256:` in the committed
example with `<version>` noted in a comment; the README says to pin both images to one release.

`devcontainer.json`:

```jsonc
{
  "name": "sbx-example",
  "dockerComposeFile": "compose.yml",
  "service": "dev",
  "workspaceFolder": "/workspaces",
  "shutdownAction": "stopCompose",
  "features": { "ghcr.io/devcontainers/features/github-cli:1": {} },
  // On the host, before compose: the real token goes to the proxy's secret file, never to dev.
  // Runs no git, npm or repo script: a file in this repo must never run on the host.
  "initializeCommand": "umask 077 && mkdir -p ~/.config/devc-sbx/compose && gh auth token > ~/.config/devc-sbx/compose/github.tmp && chmod 644 ~/.config/devc-sbx/compose/github.tmp && mv ~/.config/devc-sbx/compose/github.tmp ~/.config/devc-sbx/compose/github",
  "postCreateCommand": "git config --global url.https://github.com/.insteadOf git@github.com: && git config --global credential.https://github.com.helper '!f() { echo username=x-access-token; echo password=$GH_TOKEN; }; f'",
  "postStartCommand": "sudo cp /ca-pub/ca.crt /usr/local/share/ca-certificates/devc-sbx-proxy.crt && sudo update-ca-certificates"
}
```

`compose.yml`:

```yaml
name: sbx-example # unique per sandbox: names the volumes and networks
services:
  init:
    image: ghcr.io/devc-tools/devc-sbx-compose-init@sha256:… # <version>
    user: "0"
    command: ["init", "--config", "/cfg/sbx.jsonc", "--state-dir", "/var/lib/devc-sbx", "--ca-pub", "/ca-pub"]
    volumes: [./sbx.jsonc:/cfg/sbx.jsonc:ro, proxy-state:/var/lib/devc-sbx, ca-pub:/ca-pub]
    network_mode: none
  proxy:
    image: ghcr.io/devc-tools/devc-sbx-proxy@sha256:… # <version>
    command: ["--policy", "/var/lib/devc-sbx/policy.json", "--credential-file", "/run/secrets/github", "--service-credentials-dir", "/run/secrets"]
    depends_on: { init: { condition: service_completed_successfully } }
    volumes: [proxy-state:/var/lib/devc-sbx]
    secrets: [github]
    networks: [sbx, egress]
  dev:
    image: mcr.microsoft.com/devcontainers/base:ubuntu
    command: sleep infinity
    depends_on: [proxy]
    networks: [sbx]
    environment:
      HTTPS_PROXY: http://proxy:3128
      HTTP_PROXY: http://proxy:3128
      https_proxy: http://proxy:3128
      http_proxy: http://proxy:3128
      NO_PROXY: localhost,127.0.0.1
      no_proxy: localhost,127.0.0.1
      GH_TOKEN: DEVCSBX_… # = placeholders.github in sbx.jsonc
      NODE_EXTRA_CA_CERTS: /ca-pub/ca.crt
    volumes: [work:/workspaces, ca-pub:/ca-pub:ro]
networks:
  sbx: { internal: true }
  egress: {}
secrets:
  github: { file: ${HOME}/.config/devc-sbx/compose/github }
volumes: { proxy-state: {}, ca-pub: {}, work: {} }
```

`sbx.jsonc`: `egress` with `"public": ["*"]`, `services.github` with one profile and one example
repo entry, and `placeholders.github` (the same value as `GH_TOKEN` above), commented.

Gotchas the example encodes (each commented where it appears):

- `overrideCommand` defaults to false for Compose configs, so `dev` needs `command: sleep infinity`.
- `depends_on` with `service_completed_successfully`: the devcontainer CLI runs `docker compose up`,
  so `dev` never starts before the CA exists; a refused `sbx.jsonc` fails `up` with the init's
  message in the build log.
- Compose refuses to start when a secret's file is missing; `initializeCommand` writes it on every
  open (refreshing it; the proxy re-reads on change). The 644 file inside a 700 folder: the proxy
  (uid 10001) must read the bind-mounted file on Linux hosts; the folder keeps other host users
  out.
- No host folder is mounted into `dev` (decision 2); no Docker socket; no `privileged`.
- Images build and pull outside the proxy, hence the digests.
- The placeholder appears twice (`GH_TOKEN`, `sbx.jsonc`); a mismatch makes every GitHub request
  fail with the proxy's `devc-sbx:` refusal, not leak anything.

### README

`devc-sbx/compose/README.md`: copying the example into a repo; `placeholders` via
`docker run --rm -v "$PWD/.devcontainer/sbx.jsonc:/c.jsonc:ro" ghcr.io/devc-tools/devc-sbx-compose-init:<version> placeholders --config /c.jsonc`;
the compose-mode table above; adding Claude or a custom service (the secret file at
`~/.config/devc-sbx/compose/<service>`, written by the user, listed under `secrets:` and the
proxy's `secrets:`); applying a `sbx.jsonc` change (`docker compose -p <name> restart init proxy`,
or a rebuild); **what it enforces** (decision 1, 2); **what it does not**: VS Code's channels
(decision 5, linking the vscode-git-credential-forwarding steps), a pushed change to
`.devcontainer/` taking effect at the next rebuild (review it), container escapes.

## Validation

### Automated (here)

- [ ] `cd devc-sbx/cli && deno task check` passes
- [ ] `cd devc-sbx/cli && deno task test` passes, with `tests/compose_init_test.ts` covering:
  - [ ] `init` on the example's `sbx.jsonc` writes a `policy.json` that passes
        `policyProblems` and equals `configPolicy`'s for the same config except the stated
        placeholders; `ca-cert` is run via the injected runner and its output lands in
        `<ca-pub>/ca.crt`; the chown is requested for `<state-dir>`
  - [ ] each refused key (`agents`, `git`, `herdr`, `image`, `workspace`,
        `services.github.credential`, `services.claude.credential`,
        `services.<custom>.credential.source`, `services.jira`) exits 2 with its key path in
        the message and writes nothing
  - [ ] `placeholders` missing, missing `github`, a missing entry for a configured service, an
        entry for an unconfigured one, a malformed value, two equal values: each exits 2
  - [ ] a Claude `sk-ant-api03-` placeholder yields the API-key auth entry; `sk-ant-oat01-` the
        OAuth one
  - [ ] `placeholders` prints valid, distinct values for every configured service
  - [ ] a profile, `use` and a wildcard repo resolve as under `devc-sbx up`
- [ ] `deno fmt --check` on every touched `.ts` and `.md` file passes
- [ ] `deno task plans check` (repo root) passes
- [ ] `cd devc-sbx/proxy && go test ./...` still passes (the proxy is unchanged)

### On a host (Docker, `gh` logged in; copied to devc-sbx-host-tests)

- [ ] `docker build -f devc-sbx/compose/Dockerfile -t devc-sbx-compose-init:dev .` builds, the
      context sent is under 50 MB, and `docker run --rm devc-sbx-compose-init:dev version` prints
      the version
- [ ] The example copied into an empty repo (local images substituted) opens with VS Code's
      "Reopen in Container", and with `devcontainer up --workspace-folder <repo>`
- [ ] In `dev`: `env -u HTTPS_PROXY -u https_proxy curl -sS --max-time 5 https://example.com`
      fails (no route); with the proxy `curl -sS https://example.com` succeeds
- [ ] In `dev`: `ip route` shows no default route (the internal network has no gateway)
- [ ] In `dev`: `ls /var/lib/devc-sbx` fails and `find / -name ca.key 2>/dev/null` finds nothing
- [ ] In `dev`: `gh api user` works through the proxy; `git clone` of the allowed repo works; a
      push the profile forbids is refused with a `devc-sbx:` message
- [ ] In `dev`: `curl -sS http://host.docker.internal:<a host port>` is refused by the proxy
- [ ] In `dev`: no host path is mounted (`grep -v -e overlay -e proc -e sys -e dev /proc/self/mountinfo`
      shows only the volumes and Docker's own files)
- [ ] A refused key in `sbx.jsonc` (e.g. `"image": "x"`): `devcontainer up` fails and the log shows
      `devc-sbx-compose-init: image: …`
- [ ] Editing `sbx.jsonc` (removing the repo) and `docker compose -p sbx-example restart init proxy`:
      the clone is now refused
- [ ] Two copies of the example with different `name:` run side by side with separate volumes

## Relevant Files

- `devc-sbx/cli/compose_init.ts` (new)
- `devc-sbx/cli/tests/compose_init_test.ts` (new)
- `devc-sbx/cli/commands.ts` (share `sortEntries` and the policy-from-config step `configPolicy` uses)
- `devc-sbx/cli/policy.ts` (only if the policy-from-config step moves here to be shared)
- `devc-sbx/cli/deno.json` (task `build:compose-init`)
- `devc-sbx/compose/Dockerfile` (new)
- `devc-sbx/compose/Dockerfile.dockerignore` (new)
- `devc-sbx/compose/README.md` (new)
- `devc-sbx/compose/example/.devcontainer/devcontainer.json` (new)
- `devc-sbx/compose/example/.devcontainer/compose.yml` (new)
- `devc-sbx/compose/example/.devcontainer/sbx.jsonc` (new)
- `devc-sbx/README.md`
- `.plans/design/devc-sbx.md`
- `.github/workflows/release.yml`
- `scripts/release.sh`
- `docs/maintainers/releasing.md`
- `.plans/devc-sbx-host-tests.md`
- `.plans/PLAN.md` (generated: `deno task plans index`)
