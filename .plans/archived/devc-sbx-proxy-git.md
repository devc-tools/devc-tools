---
status: done
completed: 2026-12-05
---

# devc-sbx-proxy-git — the Go proxy, with git push and fetch rules

The first piece of devc-sbx (design: `.plans/design/devc-sbx.md`): a Go HTTP proxy that
MITMs GitHub's hosts, recognizes the sandbox's placeholder token, enforces per-repo push rules on
git's smart-HTTP protocol, and injects the real credential on what it allows. It is built and
tested on its own — the CLI that starts it is devc-sbx-cli — against the policy file defined
here and a fake upstream in tests.

api.github.com is refused in this plan (403, see Contracts); devc-sbx-gh-api opens it.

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

- [x] `devc-sbx/proxy/` Go module (`go.mod`, module
      `github.com/devc-tools/devc-tools/devc-sbx/proxy`, Go 1.27), `cmd/devc-sbx-proxy`
- [x] Policy file: JSON Schema at `devc-sbx/schema/policy.schema.json`, Go loader, reload on
      SIGHUP and on file change
- [x] CA: load or create in `--state-dir`, export the public cert
- [x] Listener: HTTP proxy with CONNECT; MITM for the GitHub hosts, tunnel for others, egress
      allowlist
- [x] Placeholder recognition and credential injection (git Basic auth, `Authorization` token
      forms); strip placeholders on anything not injected
- [x] git smart HTTP: fetch (`git-upload-pack`) and push (`git-receive-pack`) routing per repo
- [x] Push ref rules: branch and tag rule matching, default branch lookup, create/update/force/delete
- [x] Check clones: fetch, add the pushed pack in quarantine, ancestry check, warm on first fetch
- [x] Refusals as git report-status so `git push` prints the reason
- [x] Logging: one line per decision
- [x] `Dockerfile` (multi-stage; final image has `git`)
- [x] Shared fixtures `devc-sbx/schema/fixtures/` and Go tests over them
- [x] `devc-sbx/proxy/README.md`
- [x] Repo wiring: CI runs `go vet`, `go test ./...`, `gofmt -l` for the module

## Existing touchpoints

None in code: this is a new module. Read for behavior to match, not to import:

- `devc-bridge/builtin/gh-push` and `docs/bridge-github.md` — today's push policy (default branch
  refused, fast-forward only, no tags/deletes). The proxy's rules replace that policy with a
  configurable one; its refusal wording should be as plain.
- `.github/workflows/release.yml` — where a Go job sits beside the Deno jobs (CI wiring only; image
  publishing is a later plan).

## Contracts

### Command line

```
devc-sbx-proxy --policy <file> --state-dir <dir> [--listen :3128] [--credential-file <file>]
devc-sbx-proxy ca-cert --state-dir <dir>      # print the CA's public PEM to stdout, create if missing
devc-sbx-proxy version
```

- `--credential-file` (default `/run/devc-sbx/github-token`): the real GitHub token, one line.
  Read at start and on reload. Never logged, never in an error message.
- `--state-dir` (container default `/var/lib/devc-sbx`, the `devc-sbx-proxy-cache` volume):
  holds `ca/ca.key` (0600), `ca/ca.crt`, and `clones/<owner>/<repo>.git`.
- Exit 0 on SIGTERM after in-flight requests finish (bounded, 30 s); exit 2 on a bad policy at
  start; at reload a bad policy is logged and the old one kept.

### Resolved policy file (`policy.json`)

The CLI writes it; the proxy only reads it. JSON (no comments). Schema in
`devc-sbx/schema/policy.schema.json`; unknown keys are an error.

```json
{
  "version": 1,
  "placeholder": "devcsbx_3n8Qk…",
  "github": {
    "repos": {
      "emeraldwalk/devc-tools": {
        "read": true,
        "push": [
          { "branch": "*", "force": true, "delete": false },
          { "branch": "main", "default": true, "force": false, "delete": false }
        ],
        "tags": [
          { "tag": "v*", "force": false, "delete": false }
        ]
      }
    },
    "unlisted": "refuse"
  },
  "egress": { "mode": "open", "allow": [] }
}
```

- `placeholder`: `devcsbx_` + 40 base62 chars; one per sandbox.
- Repo keys are `owner/repo`, compared case-insensitively (GitHub's own rule).
- `read` defaults to `true` for a listed repo; `push` and `tags` to `[]`; `force`, `delete`,
  `default` to `false`.
- `github.unlisted`: `"refuse"` (default) or `"anonymous"`. What happens to a github.com /
  api.github.com request for a repo with no entry (below).
- `egress.allow`: host names, exact or `*.suffix`. The GitHub hosts are always allowed.

### Hosts

- **MITM**: `github.com`, `api.github.com`, `uploads.github.com`. Leaf certs minted on the fly from
  the CA, cached in memory.
- **Tunnel** (CONNECT passthrough, no MITM, no credential): every other host under `open`; under
  `allowlist`, only `egress.allow` plus `objects.githubusercontent.com`, `codeload.github.com`,
  `raw.githubusercontent.com` (signed or public URLs GitHub redirects to). Anything else: 403 on
  CONNECT.
- Plain-HTTP (non-CONNECT) requests are forwarded under the same allow rules, never with a
  credential.

### Placeholder and injection

A request **carries the placeholder** when its `Authorization` is any of `Basic` (the password, or
the username, equal to the placeholder), `token <placeholder>`, `Bearer <placeholder>`.

- Allowed and carries the placeholder → the header is replaced with
  `Authorization: Basic base64("x-access-token:" + realToken)` on github.com git paths, and
  `Authorization: token <realToken>` on api.github.com / uploads.github.com.
- Not allowed → refused (below). Never forwarded with the placeholder.
- Carries some other credential (not the placeholder) → forwarded unchanged. The sandbox has no
  real credential to send; a token the agent found elsewhere is not the proxy's to judge.
- Unlisted repo: refused (403) under `unlisted: "refuse"`. Under `"anonymous"`, forwarded with the
  `Authorization` header removed: public repos clone, private ones get GitHub's own 401/404, and
  nothing is ever pushed.
- The real token never appears in a response, log line or error.

### git smart HTTP on github.com

Paths: `/<owner>/<repo>[.git]/info/refs?service=git-upload-pack|git-receive-pack`,
`/<owner>/<repo>[.git]/git-upload-pack`, `/<owner>/<repo>[.git]/git-receive-pack`. Other
github.com paths that name a repo (`/<owner>/<repo>/…`: release downloads, archives, raw files)
follow the same listed/unlisted rule but never get a credential; github.com paths that name no
repo are forwarded without a credential.

| Request                          | Listed, `read: true`      | Listed, `read: false` | Unlisted                                      |
| -------------------------------- | ------------------------- | --------------------- | --------------------------------------------- |
| upload-pack (`info/refs` + POST) | inject                    | 403                   | 403, or strip and forward under `"anonymous"` |
| receive-pack `info/refs`         | inject if any `push` rule | 403                   | 403                                           |
| receive-pack POST                | ref rules (below)         | 403                   | 403                                           |

- Request bodies may be `Content-Encoding: gzip`; decode for inspection, forward the original.
- The receive-pack POST body is: pkt-line commands `<old> <new> <ref>` (the first carrying
  `\0<capabilities>`), a flush-pkt, optional push-options, then the pack. Only the commands are
  needed to decide; the pack is needed only for an ancestry check. A push of only deletes has no
  pack.

### Ref rules (receive-pack)

For each command, classify: **create** (old is 40 zeros), **delete** (new is 40 zeros), otherwise
**update**, which is **fast-forward** iff old is an ancestor of new.

- `refs/tags/<t>`: pick the tag rule from `tags`, matched like branch rules (`*` across `/`, exact
  beats glob, most literal characters, then earliest); no default-branch step. No rule → refuse.
  Then: create → allow; any update (a tag has no fast-forward) → allow iff `force`; delete →
  allow iff `delete`.
- `refs/heads/<b>`: pick the rule (below). No rule → refuse. Then: create → allow; fast-forward
  update → allow; non-fast-forward → allow iff `force`; delete → allow iff `delete`.
- Any other ref (`refs/notes/*`, `refs/pull/*`, …) → refuse.
- **All or nothing:** one refused command refuses the whole push, and nothing is sent upstream.

**Rule selection for branch `b`:**

1. The **default branch** `D` (from `GET https://api.github.com/repos/<owner>/<repo>`,
   `default_branch`, with the real credential; cached 5 minutes, refetched on a cache miss at push
   time if older than 60 s). If `b == D`, only a rule with `default: true` and `branch` exactly `D`
   matches. A rule naming `D` without `default: true` does not, and the refusal says to add it.
   A failed lookup refuses the push (it never assumes a branch is not the default).
2. Otherwise, among rules whose `branch` matches `b`: `*` matches any run of characters including
   `/`; everything else is literal. An exact (no `*`) match wins; then the pattern with the most
   literal characters; then the earliest in the list. A `default: true` rule matches only `D`.

**Ancestry (non-force rules only):** when every rule that could match is `force: true`, skip it.
Otherwise:

1. Bring the check clone up to date (fetch from GitHub with the real credential).
2. Index the request's pack into a quarantine object directory that borrows the clone's objects
   (thin packs fixed against the clone; blobs missing from a partial clone fetched on demand).
3. `merge-base --is-ancestor old new` against clone + quarantine.
4. Drop the quarantine. Never move its objects into the clone (the next fetch brings what GitHub
   accepted).

Old not present after the fetch → refuse ("<b> moved on GitHub; fetch and retry").

### Check clones

- Bare, partial (`--filter=blob:none`), at `<state-dir>/clones/<owner>/<repo>.git`, remote
  `https://github.com/<owner>/<repo>.git`. The credential is passed per command (env/`-c`
  `http.extraHeader`), never written to the clone's config.
- Every git command the proxy runs in a check clone runs with hooks disabled
  (`core.hooksPath=/dev/null`), no system/global config (`GIT_CONFIG_NOSYSTEM=1`,
  `GIT_CONFIG_GLOBAL=/dev/null`), and `protocol.allow=never` except `https`.
- Warmed: the first upload-pack request for a listed repo with a non-force rule starts a
  background fetch. A push arriving first fetches inline.
- One writer per clone: a per-repo lock (file lock in the volume, since several proxy containers
  share it).

### Refusals

- **Push refused:** HTTP 200 with a valid receive-pack response: `unpack ok`, then `ng <ref> <reason>`
  for every command (the refused ones with their reason, the rest with
  `devc-sbx: push refused (another ref was refused)`), in side-band channel 1 when the client
  asked for `side-band-64k`, and the reasons also on channel 2. Every reason starts
  `devc-sbx:`. git then prints `! [remote rejected] <ref> (devc-sbx: …)`.
  Reasons (exact prefixes after `devc-sbx:`):
  - `no push rule for <b> in <owner/repo>`
  - `<b> is the default branch of <owner/repo>; a rule needs "default": true`
  - `not a fast-forward and the rule for <b> does not allow force`
  - `the rule for <b> does not allow delete`
  - `no tag rule for <t> in <owner/repo>`
  - `the rule for tag <t> does not allow moving it` / `the rule for tag <t> does not allow delete`
  - `ref <ref> is not a branch or tag`
  - `could not look up the default branch of <owner/repo>: <short error>`
  - `<b> moved on GitHub; fetch and retry`
- **Other refusals** (read refused, receive-pack on a non-pushable repo, api.github.com in this
  plan): HTTP 403, `Content-Type: text/plain`, body `devc-sbx: <reason>\n`.

### Log line

One JSON object per decision on stderr:
`{"t":"<RFC3339>","host":"github.com","repo":"o/r","op":"push|fetch|api|tunnel","refs":[{"ref":"…","kind":"create|update|force|delete","verdict":"allow|refuse","reason":"…"}],"verdict":"allow|refuse"}`.
No headers, no bodies, no tokens.

### Image

`devc-sbx/proxy/Dockerfile`: build stage on the Go toolchain; final stage a small base with the
`git` CLI and CA certificates, running as a non-root user, `ENTRYPOINT ["devc-sbx-proxy"]`,
`EXPOSE 3128`. Local tag `devc-sbx-proxy:dev`.

## Concept boundaries

- **Check clone** (here) vs **mirror** (`devc-bridge/builtin/gh-push`'s host-owned mirror) vs
  **workspace mirror** (`devc-core/workspace_mirror.ts`, container path mirroring). Do not call the
  check clone a mirror anywhere.
- **Placeholder** (here) vs the bridge's **token** (`/run/devc-bridge/token`, authorizes bridge
  calls). Different things; never reuse the bridge token as a placeholder.
- **Push rule** (here) vs the bridge's **pin** and **capability/grant**. A rule is a pattern in
  config; a pin is a branch recorded at `devc up`.
- `devc-sbx/schema/` is shared by Go and Deno; it is not devc-core's config schema.

## .gitignore

- `devc-sbx/proxy/devc-sbx-proxy` (a local `go build` output) and `devc-sbx/proxy/dist/`.

## Tests

- Fixtures `devc-sbx/schema/fixtures/<name>/`: `policy.json` plus `cases.json`, a list of
  `{ "repo", "default_branch", "commands": [[old,new,ref]], "ancestry": {"<old>..<new>": bool},
  "expect": [{"ref","verdict","reason_prefix"}] }`. The Deno side (plan 2) validates the same
  policies against the schema.
- Go unit tests: tag rules (create, move needs `force`, delete needs `delete`); unlisted repos
  under both `unlisted` values; rule selection (exact vs glob, `*` across `/`, default branch only by
  `default: true`, ties), placeholder recognition in every header form, pkt-line parsing (gzip,
  capabilities, push-options, delete-only), report-status encoding with and without side-band.
- Go integration test: a local `git http-backend` behind a test TLS server standing in for
  github.com (the proxy takes an upstream override for tests only, not a user flag), real `git`
  client through the proxy: clone, ff push allowed, non-ff refused then allowed under a force rule,
  delete refused, default branch refused without `default: true`, refusal text in git's stderr.

## Validation

- `cd devc-sbx/proxy && gofmt -l . && go vet ./... && go test ./...` clean.
- `docker build` cannot run here; `go build ./cmd/devc-sbx-proxy` succeeds instead.

## Host checks (the user, on the host, after the plan)

- `docker build -t devc-sbx-proxy:dev devc-sbx/proxy` succeeds;
  `docker run --rm devc-sbx-proxy:dev version` prints a version.

## Implementation notes

Implemented unattended (no Docker, no `gh`). Choices made where the plan left one open:

- **No dependencies.** The module is stdlib only. The policy loader enforces the schema's rules
  by hand (strict decode with unknown keys refused, required keys, enums, patterns);
  `TestSchemaMatchesStructs` keeps the schema's property names in step with the Go types. File
  change is detected by polling size/mtime/mode of the policy and credential files every 2 s
  (no fsnotify).
- **Schema extras.** `egress` is optional (default `open`, `allow: []`); `egress.allow` entries
  must be lower case. A `"default": true` rule must name its branch exactly (no `*`). Rule
  patterns refuse characters git refuses in refs (space, control, `~^:?[\`). A repo listed twice
  under names differing only in case is an error (the schema cannot say so; the README notes it
  for the Deno side). Invalid policies for both sides' tests are in `devc-sbx/schema/invalid/`.
- **Fixture format.** `cases.json` entries take an optional `name`; `default_branch: null` means
  the lookup fails; an `ancestry` value may be `"moved"` besides `true`/`false`.
- **"Moved on GitHub"** is: after the fetch, the check clone's `refs/heads/<b>` is not the push's
  old value (stricter than "old not present", and avoids a lazy fetch of a missing object).
- **Default branch cache:** entries live 5 min; a push accepts an entry up to 60 s old, else
  looks it up again. A failed lookup refuses; it never falls back to an older cached value.
- **Ancestry runs only after every cheaper check passed.** A push with one cheaply refused ref
  is refused without fetching. A branch update under a `force: true` rule is allowed without an
  ancestry check and logged as `update`.
- **Push spooling.** The receive-pack body is spooled to `<state-dir>/tmp/` (not held in memory),
  inspected, and replayed byte for byte when allowed. Bodies that are neither identity nor gzip
  get 415. Signed pushes (`push-cert`) and unparseable bodies get 400. `shallow` lines before the
  commands are skipped. `side-band` (small) packets are honoured as well as `side-band-64k`.
- **uploads.github.com** is refused (403) like api.github.com until devc-sbx-gh-api.
- **Path hardening on github.com:** paths with `.`/`..`/empty segments or encoded `/` or `\` are
  refused (400), so a request cannot be judged as one repo and served as another. A
  `/<owner>/<repo>/…` path of a listed repo with `read: false` is refused (403), not forwarded.
- **Credential:** missing or empty credential file is logged and the proxy runs; any request
  that would need the token is refused (503 for injection; pushes needing a check refuse with
  the reason). Requests without any `Authorization` on an allowed git path are forwarded as-is
  (GitHub's 401 makes git send the placeholder).
- **Egress details:** CONNECT to a GitHub host on a port other than 443 is refused. Tunnels and
  plain-HTTP forwarding refuse loopback and unspecified addresses (so the sandbox cannot reach the
  proxy container's own loopback). Plain HTTP strips the placeholder and is logged as op `http`;
  github.com paths not under git rules are logged as op `web`. Refusal log lines carry an extra
  `reason` field; start/reload/stop are logged as `{"t","event","msg"}` lines.
- **Check clones** are made with `git clone --bare --filter=blob:none --no-tags` into a temp dir
  and renamed into place; the path is lower-cased `clones/<owner>/<repo>.git`. All git config for
  them (hooks off, https only, no credential helper, the auth header) goes through
  `GIT_CONFIG_COUNT` env, so lazy blob fetches inherit it and nothing is on a command line.
  Warming happens once per proxy run per repo, on the first upload-pack request.
- **CA:** ECDSA P-256, 10 years; leaves 30 days, cached in memory and re-minted within a day of
  expiry. Creation is under a file lock in `ca/` for proxies sharing the volume.
- **Image:** `golang:1.27-alpine` build, `alpine:3.22` final with `git` and `ca-certificates`,
  user `proxy` (uid 10001), version via `--build-arg VERSION`. No `CMD`; the CLI passes flags.
- **CI:** a `sandbox-proxy` job in `release.yml` (gofmt, vet, test; `actions/setup-go` v6.5.0
  pinned by SHA), required by `publish`.
- `golangci-lint`'s default `errcheck` reports unchecked `Close` calls; not part of Validation and
  left as is.

Validation run here: `gofmt -l .` empty, `go vet ./...` and `staticcheck ./...` clean,
`go test ./...` (also with `-race`) passes, `go build ./cmd/devc-sbx-proxy` succeeds and the
binary was smoke-run (start, `ca-cert`, a refused api.github.com request through it, reload on
file change and SIGHUP with a bad policy kept, SIGTERM). Host checks (docker build/run) not run.

## Outcome

the Go proxy of devc-sbx
(`devc-sbx/proxy/`, stdlib only): MITM of github.com with a CA in its state dir, the
sandbox's placeholder swapped for the real token only where per-repo rules allow, git push rules
(branch/tag patterns, default branch only by `"default": true`, force/delete per rule,
all-or-nothing) with fast-forward checks in blobless check clones and a quarantine, refusals as
git report-status, JSON decision log, egress open/allowlist tunnels; api.github.com and
uploads.github.com refused. Policy schema and shared fixtures in `devc-sbx/schema/`;
Dockerfile; CI job in `release.yml`. Go tests pass (integration test: real git through the proxy
against git-http-backend). Host check done 2026-12-05: the image was built and run by devc-sbx-cli's host e2e.
