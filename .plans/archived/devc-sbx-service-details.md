---
status: done
completed: 2026-12-21
---

# devc-sbx-service-details — agents learn how to call each service, and the proxy accepts only placeholders on a service's hosts

**Repo:** `devc-tools`
**Run on:** any checkout for the code and offline tests; a host with Docker for the host checks.

## Decided with the user (2026-12-21)

An agent in a sandbox with `services.jira` (`issue.read`, `issue.edit`, …) tried Jira's REST API with
curl. It had `policy.txt` and the agent note. Every attempt went through the proxy with no
credential and no `devc-sbx:` message: no `Authorization`, `-u placeholder:placeholder`, and
`-u <email>:placeholder`. It could not find the placeholder file (`/run/devc-sbx/services/jira`, named
only in the README). It also could not tell which groups work over REST: `comment.add`,
`issue.create`, `issue.transition` and the link groups cover only acli's `/cli/…` paths.

1. **`policy.txt` stays short.** Each service block gains a `token:` row, and the file ends with a
   `details:` list. The detail goes in one file per service, `/etc/devc-sbx/services/<name>.txt`.
2. **Each details file is built from that sandbox's own config and policy:** the email, site,
   cloud id, projects, hosts, token file, env names, the base URL with the cloud id filled in, the
   allowed groups' exact methods and paths with param values filled in, the groups not allowed,
   and an example. `up` rewrites it whenever it rewrites `policy.txt`. It never holds a
   placeholder value or a credential.
3. **The rules part comes from the proxy's own `rules` output** (the same ruleset as
   `devc-sbx policy <service>`), so it cannot drift from what the proxy enforces.
4. **Only placeholders are accepted on a service's hosts.** A request to a host the proxy holds a
   credential for, whose credential header holds anything other than that service's placeholder
   in its accepted form, is refused with a `devc-sbx:` message. This covers every credentials
   entry (Claude, Jira, gcloud, custom) and GitHub's intercepted hosts. A request with **no**
   credential is still forwarded, because git's 401 challenge flow and anonymous reads need it.
5. **Every forwarded response from such a host carries `Devc-Sbx-Credential: injected` or
   `Devc-Sbx-Credential: none`.** An agent that gets a 401 or an anonymous answer can tell
   whether the proxy put the real token in.
6. **GitHub's placeholder is also written to `/run/devc-sbx/services/github`,** as every other
   service's is, so the details files can name a file for every service.
7. **Jira's acli-only groups say so** through catalog notes (the `⚠` lines), which show in
   `devc-sbx policy jira` and in the details file.

Not in scope: the content of the agent note beyond the one bullet below, Claude Code's own use of
`api.anthropic.com` (it already sends the placeholder correctly), capture modes
(`devc-sbx/capture/`, the GitHub API capture proxy): they keep today's behavior.

## Contract

### `/etc/devc-sbx/policy.txt`

Unchanged, except:

- Each service block under `services:` gains a `token:` row after its `auth:` row (or after
  `hosts:` when there is no `auth:` row): `token: /run/devc-sbx/services/<name>`. The value is the
  path only. `devc-sbx status` does not get this row: it is added only by the `policy.txt` builder.
- After the last block, a blank line, then:

  ```
  details (how to call each service, its exact rules, an example):
    github  /etc/devc-sbx/services/github.txt
    jira    /etc/devc-sbx/services/jira.txt
  ```

  One row per file actually written (GitHub always first, then the credentials entries in policy
  order), names padded to the widest + 2. The block is left out when no details file was written.

### `/etc/devc-sbx/services/<name>.txt`

- **In the sandbox:** the directory `/etc/devc-sbx/services/`, read-only, a bind of the state
  directory `~/.cache/devc-sbx/<name>/service-details/`. Files mode `0644`, the directory `0755`.
  A directory mount, so files added, changed or removed by `up` show without a rebuild.
- **Written:** by `up` everywhere it writes `policy.txt` (sandbox start, and the live apply when
  `policy.json` changed), plus at start when the directory is empty. Each file is written in place
  (`writeInPlace`). A file for a service no longer in the policy is removed.
- **Rules source:** `docker exec <proxy container> devc-sbx-proxy rules --policy-json <the policy
  being written>`, after the proxy is running. Pass the new document with `--policy-json` rather
  than reading `--policy PROXY_POLICY_PATH`: the proxy's reload may not have happened yet. If the
  exec fails (exit ≠ 0, or the proxy is not running), `up` prints
  `service details not updated: <first line of stderr, or "proxy not running">`, leaves the
  existing files alone, writes no `details` block entry for a missing file, and **does not fail**.
- **Content:** UTF-8, `\n` line ends:

  ```
  # services.<name> in this sandbox: how to call it and what it may do. Written by devc-sbx on
  # the user's computer from the user's rules, and rewritten when they change: read it again
  # rather than remembering it. A refusal's message starts with "devc-sbx:".
  updated: <RFC 3339 UTC, e.g. 2026-12-21T15:04:05Z>

  how to call it:
    <rows, below>

  Only the placeholder is accepted on these hosts; any other credential is refused. A request
  without one is forwarded with no credential. Every response from these hosts carries
  Devc-Sbx-Credential: injected (the proxy sent the real token) or none (it did not).

  example:
    <lines, below>

  rules:
  <the lines `devc-sbx policy <name>` prints for this service, below its heading line and the
  blank line after it, with each param's value filled into paths (not written back as {name})>
  ```

  The `how to call it` rows are label/value pairs, labels padded to the widest + 1. Values come
  from the config the sandbox was built with (`applied.json`) and the policy. `<token>` stands for
  the placeholder in auth forms. It is literal text, never the value.

  | Service | Rows                                                                                                                                                                                                                                                                                                         |
  | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | github  | `hosts: github.com, api.github.com, uploads.github.com` · `token: $GH_TOKEN (also /run/devc-sbx/services/github)` · `auth: Authorization: Bearer <token> (API); git is already set up` · `base: https://api.github.com` · `cli: gh, git`                                                                     |
  | jira    | `site: <site>` · `hosts: api.atlassian.com` · `token: /run/devc-sbx/services/jira` · `auth: Authorization: Basic base64(<email>:<token>)` · `base: https://api.atlassian.com/ex/jira/<cloud id>/rest/api/3` · `cli: acli jira … (already logged in)` · `not: https://<site>/rest/… (never gets the token)`   |
  | gcloud  | `projects: <projects, comma-separated; the first is the default>` · `hosts: logging.googleapis.com` · `token: /run/devc-sbx/services/gcloud (CLOUDSDK_AUTH_ACCESS_TOKEN_FILE)` · `auth: Authorization: Bearer <token>` · `base: https://logging.googleapis.com/v2` · `cli: gcloud (project <first project>)` |
  | claude  | `hosts: api.anthropic.com` · `token: /run/devc-sbx/services/claude (env: <the env names status lists>)` · `auth: <the entry's auth form>` · `cli: claude`                                                                                                                                                    |
  | custom  | `hosts: <hosts>` · `token: /run/devc-sbx/services/<name>` (with `(env: A, B)` appended when `credential.target.env` names any) · `auth: <the entry's auth form>` · `base: https://<first host>`                                                                                                              |

  The `auth:` value is the proxy's `Auth.String()` form without its quotes and with `<placeholder>`
  written as `<token>`: `Authorization: Bearer <token>`, `Authorization: Basic base64(<user>:<token>)`,
  `<Header>: <token>`.

  The `example:` lines:

  | Service | Lines                                                                                                                                                                                                                                                                |
  | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | github  | `curl -H "Authorization: Bearer $GH_TOKEN" https://api.github.com/repos/<first listed repo key without a *, else OWNER/REPO>`                                                                                                                                        |
  | jira    | `curl -u "<email>:$(cat /run/devc-sbx/services/jira)" \` then `https://api.atlassian.com/ex/jira/<cloud id>/rest/api/3/myself`                                                                                                                                       |
  | gcloud  | `curl -H "Authorization: Bearer $(cat /run/devc-sbx/services/gcloud)" \` then `https://logging.googleapis.com/v2/projects/<first project>/logs`                                                                                                                      |
  | claude  | `none: Claude Code uses it already`                                                                                                                                                                                                                                  |
  | custom  | by auth kind, against `https://<first host>/`: Bearer `curl -H "Authorization: Bearer $(cat /run/devc-sbx/services/<name>)" …`; Basic `curl -u "<user>:$(cat /run/devc-sbx/services/<name>)" …`; header `curl -H "<Header>: $(cat /run/devc-sbx/services/<name>)" …` |

  The `rules:` part shows every group of the service: allowed ones marked `✓`, the others listed
  with their descriptions, so an agent can tell the user which group to add. That is what
  `devc-sbx policy <name>` already prints (`serviceFull` / `githubFull`), with `pathOf` filling in
  values instead of `unfill`-ing them. Its closing line (`✓ = in services.<name>.allow · changes
  apply at "devc-sbx up"`) stays.

- **Never in any details file:** a placeholder value (`DEVCSBX_`), a credential value, a `secrets/`
  path. Tests assert it.

### `/run/devc-sbx/services/github`

`up` writes GitHub's placeholder there (mode `0444`, `\n`-terminated) alongside the credentials
entries' files. The loop that removes files for services no longer listed must keep `github`. The
directory is already mounted, so no rebuild is needed.

### Jira catalog notes

`devc-sbx/proxy/catalog/jira.json` `notes` gains, for each group whose rules are all under
`/cli/{cloudId}/` (`issue.create`, `issue.transition`, `issue.delete`, `issue.archive`,
`comment.add`, `comment.edit`, `comment.delete`, `attachment.delete`, `watcher.delete`, `link.add`,
`link.delete`): `"acli only: Jira's REST API for this is refused"` (the catalog caps notes at 50
characters). The existing
`issue.read` note stays.

### The agent note

After the bullet that starts "What this sandbox may do", insert, word for word:

```
- To call a service directly (curl, fetch, an SDK) rather than through its CLI, first read its
  file in `/etc/devc-sbx/services/` (`policy.txt` lists them). It gives the header form, where the
  placeholder is, the base URL and the exact rules. Only the placeholder is accepted on a
  service's hosts: any other credential is refused.
```

`up` on a running sandbox already rewrites the note when its text differs.

### An existing sandbox

The details directory is a new bind mount. `applied.json` gains `serviceDetails: true` when a build
or create mounts it. A sandbox without it lists, under `needs build:` in `up` and `status`:

```
service details at /etc/devc-sbx/services
```

Until then `up` still writes the state directory (nothing mounts it) and `policy.txt` still lists
the `details` block. The agent note covers the missing directory, as with `policy.txt`.

### The proxy: only placeholders accepted

A request's **credential header** is:

- for a credentials entry: the entry's own header (`Authorization`, or `credential.target`'s
  header for an `AuthHeader` entry)
- for GitHub's intercepted hosts (`github.com`, `api.github.com`, `uploads.github.com`):
  `Authorization`

The header is **present** when any of its values is non-empty after trimming. Other headers are
not looked at (an `AuthHeader` entry's request may also carry an unrelated `Authorization`).

| Credential header                                           | Today                                          | After                  |
| ----------------------------------------------------------- | ---------------------------------------------- | ---------------------- |
| absent                                                      | judged by groups, forwarded without credential | same, plus the header  |
| exactly the placeholder in the accepted form                | judged, injected when allowed                  | same, plus the header  |
| mentions the placeholder some other way (entry)             | 403 (existing message)                         | unchanged              |
| mentions the placeholder some other way (GitHub)            | placeholder stripped, forwarded                | 403, the message below |
| present, does not mention the placeholder (entry or GitHub) | forwarded with that value unchanged            | 403, the message below |

GitHub's accepted forms are unchanged (`carriesPlaceholder`: Basic with the placeholder as user or
password, `token …`, `Bearer …`).

The check runs first, after the Host header check and before path or group judgment, so a refused
foreign credential never depends on the path.

**Refusal messages** (after the `devc-sbx:` prefix), status 403:

- entry: `services.<name>: only the sandbox's placeholder is accepted here, as <Auth.String()>; it is in /run/devc-sbx/services/<name>`
  through `refuseService` (JSON `{"message": …}`)
- GitHub on `api.github.com` / `uploads.github.com`: `GitHub's hosts accept only the sandbox's placeholder in Authorization ($GH_TOKEN, also in /run/devc-sbx/services/github)`
  through `refuseAPI`
- GitHub on `github.com`: the same text through `refuse` (plain text)

Each refusal logs one line with `"verdict":"refuse"` and that reason. The reason never contains the
header's value.

**`Devc-Sbx-Credential` response header:** on every response forwarded from upstream on these
hosts, set (overwriting any upstream value) to `injected` when the proxy put the real credential
in, else `none`. Not on the proxy's own refusals or 502s. Not in capture modes.

Gotcha: `httputil.ReverseProxy` and its `ModifyResponse` are shared by every request to a host
(`s.credProxy`, `s.ghProxies[host]`). Carry the per-request outcome in the request's context (set
before `ServeHTTP`, read in `ModifyResponse` from `resp.Request.Context()`). Don't use a field on
the handler. The push path (`handlePush`) forwards through its own call and needs the same
treatment.

## Checklist

- [x] Proxy: classify a present non-placeholder credential header for credentials entries; refuse
      it with the message above (`credentials.go`)
- [x] Proxy: the same for GitHub's three intercepted hosts, refusing both foreign and mangled
      values (`github.go`, `api.go`, `auth.go`), except in capture mode
- [x] Proxy: `Devc-Sbx-Credential: injected|none` on every forwarded response from these hosts,
      push path included
- [x] Catalog: the acli-only notes in `jira.json`
- [x] CLI: write `/run/devc-sbx/services/github`; keep it in the stale-file cleanup
- [x] CLI: state dir `service-details/`, target constant `/etc/devc-sbx/services`, the read-only
      bind
- [x] CLI: the details text builder (header, `how to call it`, the note paragraph, `example`,
      `rules` from the proxy's ruleset with params filled in)
- [x] CLI: written where `policy.txt` is written, and at start when empty; stale files removed; a
      failed `rules` exec warns and does not fail `up`
- [x] CLI: `policy.txt` gains the `token:` rows and the `details` block
- [x] CLI: agent note bullet
- [x] CLI: `applied.json` `serviceDetails` flag and the `needs build:` item
- [x] README (`devc-sbx/README.md`): "Services" (the details files, only placeholders accepted, the
      response header, the GitHub placeholder file), "Seeing the policy" (`policy.txt`'s new rows
      and block), "Jira groups" (acli-only groups refuse REST), the GitHub section (a foreign
      credential is refused), "What is where" (the state dir and the mount)
- [x] Proxy README (`devc-sbx/proxy/README.md`): replace "A request carrying some other credential
      is forwarded with it unchanged" with the refusal; the credentials-entry section; the response
      header
- [x] Design docs: `.plans/design/devc-sbx-services.md` and `.plans/design/devc-sbx-config.md`
      (the placeholder files list now includes `github`; only placeholders accepted; the details
      files)
- [x] Host test cases added to `.plans/devc-sbx-host-tests.md` under a new section
      `## Service details and placeholder-only hosts ([devc-sbx-service-details](devc-sbx-service-details.md))`

## Validation

From `devc-sbx/proxy` unless stated.

- [x] `go vet ./...` and `go test ./...` pass; `gofmt -l .` prints nothing
- [x] Credentials entry, Basic (Jira-shaped entry with `issue.read`): `GET …/myself` with
      `Basic base64(<email>:<placeholder>)` is injected and the response has
      `Devc-Sbx-Credential: injected`; with no `Authorization`, forwarded unchanged with
      `Devc-Sbx-Credential: none`; with `Basic base64(<email>:wrong)` and with
      `Basic base64(other:wrong)`, 403 with exactly the entry message, nothing reaches upstream
- [x] Credentials entry, header kind (custom `X-Api-Key`): a foreign `X-Api-Key` value is refused;
      an `Authorization: Bearer x` alongside the placeholder in `X-Api-Key` is not refused by this
      check
- [x] Credentials entry, mint (gcloud-shaped): a foreign Bearer is refused before any mint (the
      test minter records no call)
- [x] A whitespace-only credential header counts as absent
- [x] GitHub: on `api.github.com` a request with `Authorization: token ghp_other` is 403 JSON with
      the GitHub message; on `github.com` an upload-pack `info/refs` with `Basic base64(x:ghp_other)`
      is 403 plain text; a placeholder sent as `Basic base64(<placeholder>:)` is still injected;
      two `Authorization` values, one the placeholder, are refused; a request with no
      `Authorization` on a no-repo path is forwarded with `Devc-Sbx-Credential: none`
- [x] GitHub push: an allowed receive-pack POST's response has `Devc-Sbx-Credential: injected`
- [x] Capture mode: a foreign credential is forwarded as today and the response has no
      `Devc-Sbx-Credential` header
- [x] An upstream response that sets `Devc-Sbx-Credential: injected` itself, on a request the proxy
      did not inject, reaches the client as `none`
- [x] No refusal reason or log line contains the foreign header's value (assert in the tests above)
- [x] `go test ./catalog/...`: every `jira.json` note names a group; the eleven acli-only groups
      have the note

From `devc-sbx/cli`:

- [x] `deno task check` and `deno task test` pass
- [x] Details text, unit test from a fixture ruleset plus a built config: Jira (site, email,
      `issue.read` + `issue.edit`) gives the exact file, cloud id filled in the `base:` row,
      the example and every rule path; GitHub with two listed repos (one a `*` pattern) uses the
      exact repo in the example; gcloud with two projects names the first as default; a custom
      Basic service and a custom header service give their auth and example forms; Claude gives
      `none: Claude Code uses it already`
- [x] No details text contains `DEVCSBX_`, a credential value or `secrets/`
- [x] `policyFileText`: a Jira service block has `token: /run/devc-sbx/services/jira`, and the
      file ends with the exact `details` block; `devc-sbx status` output does not contain `token:
      /run/devc-sbx/services`
- [x] An `up` test: after start, `service-details/github.txt` and `jira.txt` exist and equal the
      builder's text for the fake `rules` output; `services/github` holds GitHub's placeholder
- [x] A live-apply test: removing `services.jira`'s `issue.edit` rewrites `jira.txt` in place
      (same inode); removing `services.jira` deletes `jira.txt` and the `details` row
- [x] A failing `rules` exec: `up` exits 0, prints `service details not updated: <reason>`, and
      the previous files are unchanged
- [x] Sandbox config test: the devcontainer config binds `service-details/` read-only at
      `/etc/devc-sbx/services`
- [x] Agent note test: the new bullet is present verbatim, after the "What this sandbox may do"
      bullet
- [x] `status` test: a sandbox whose `applied.json` lacks `serviceDetails` lists
      `service details at /etc/devc-sbx/services` under `needs build:`
- [x] `devc-sbx policy jira` (existing view tests updated) shows the acli-only `⚠` notes

Repo root:

- [x] `deno fmt --check` on every touched markdown and TypeScript file; `deno task plans check`
- [~] Host check (in devc-sbx-host-tests.md; the user runs it): in a rebuilt sandbox with Jira
  `issue.read` + `issue.edit`, `cat /etc/devc-sbx/services/jira.txt` shows the email, cloud id
  and rules; the file's curl example works; `curl -u <email>:wrong …/myself` gets the
  `devc-sbx:` refusal; `curl -sI` with no credential shows `Devc-Sbx-Credential: none`; `gh`,
  `git fetch`/`push`, acli and Claude Code still work; removing `issue.edit` and running `up`
  changes `jira.txt` without a rebuild

## Relevant Files

- `devc-sbx/proxy/internal/proxy/credentials.go`: foreign credential refusal for entries; the
  response header for `credProxy`
- `devc-sbx/proxy/internal/proxy/auth.go`: the present/foreign classification shared by both
  paths
- `devc-sbx/proxy/internal/proxy/github.go`: GitHub refusal on `github.com`; `inject`; the
  response header
- `devc-sbx/proxy/internal/proxy/api.go`: GitHub refusal on `api.github.com` /
  `uploads.github.com`; the response header
- `devc-sbx/proxy/internal/proxy/push.go`: the response header on the push path
- `devc-sbx/proxy/internal/proxy/proxy.go`: the `ReverseProxy` setup (`ModifyResponse`) for
  `credProxy` and `ghProxies`
- `devc-sbx/proxy/internal/proxy/credentials_test.go`, `devc-sbx/proxy/internal/proxy/auth_test.go`,
  `devc-sbx/proxy/internal/proxy/integration_test.go`: the proxy tests above
- `devc-sbx/proxy/catalog/jira.json`, `devc-sbx/proxy/catalog/catalog_test.go`: the notes
- `devc-sbx/cli/resources.ts`: the `/etc/devc-sbx/services` constant
- `devc-sbx/cli/paths.ts`: the `service-details/` state dir
- `devc-sbx/cli/sandbox_config.ts`: the bind mount; the agent note bullet
- `devc-sbx/cli/commands.ts`: `policyFileText`'s rows and block; writing the details files at
  start and on live apply; the `rules` exec; `/run/devc-sbx/services/github`; the `applied.json`
  flag
- `devc-sbx/cli/policy_view.ts`: a fill-in `pathOf` option for `serviceFull` / `githubFull`; the
  details text builder may live here or in a new `devc-sbx/cli/service_details.ts`, at the
  implementer's discretion
- `devc-sbx/cli/config_diff.ts`: the `needs build:` item
- `devc-sbx/cli/tests/commands_test.ts`, `devc-sbx/cli/tests/sandbox_config_test.ts`,
  `devc-sbx/cli/tests/policy_test.ts`,
  `devc-sbx/cli/tests/service_details_test.ts`: the CLI tests above
- `devc-sbx/README.md`: the sections listed in the checklist
- `devc-sbx/proxy/README.md`: the GitHub paragraph and the credentials-entry section
- `.plans/design/devc-sbx-services.md`, `.plans/design/devc-sbx-config.md`
- `.plans/devc-sbx-host-tests.md`: the new section

## Outcome

Built as planned, except the catalog note's text: `acli only: Jira's REST API for this is
refused` (the catalog caps notes at 50 characters).

- Proxy: `auth.go` gained `authForeign`, `githubForeign` and the response marking
  (`markCredential` puts the outcome in the request context, `markResponse` is the shared
  reverse proxies' `ModifyResponse`). `credHandler` refuses a foreign value in the entry's own
  header right after the Host check and the other-placeholder strip; `ghHandler` refuses a
  foreign or mangled `Authorization` right after the Host check, except in capture mode. Tests in
  `placeholder_only_test.go`; two existing tests that expected a foreign credential to pass now
  expect the refusal. The CLI's ruleset fixtures were regenerated for the new notes.
- CLI: the builder is `service_details.ts`; the rules part is `serviceRuleLines` in
  `policy_view.ts` (`serviceFull` with param values kept, without the service's head line, which
  names the credential's source on the host). `writeServiceDetails` in `commands.ts` runs
  `docker exec <proxy> devc-sbx-proxy rules --policy-json`: at start with the proxy's container
  name right after it joins the bridge network; on a running sandbox after the SIGHUP or swap, when
  `policy.json` changed or the details directory is empty. `policy.txt` and the details files are
  rewritten only when they differ beyond their `updated:` line.
- Tests: the stale-file removal is tested with a leftover file at start (removing a service takes
  a build, which is a start), not with an actual `services.jira` removal. The `up` test checks the
  written files' key lines, not the whole text: the builder's exact text is pinned in
  `service_details_test.ts`.
- The host check was not run (it needs a real sandbox with a Jira login); it is in
  [devc-sbx-host-tests](../devc-sbx-host-tests.md).
