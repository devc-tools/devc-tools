---
status: done
depends_on: [devc-sbx-gcloud]
completed: 2026-12-22
---

# devc-sbx-gcloud-artifacts — read-only Maven packages from Google Artifact Registry through `services.gcloud`

**Repo:** `devc-tools`
**Run on:** any checkout for the code and offline tests; a host with Docker and a Google login
for the live checks.

A Gradle build in the sandbox resolves dependencies from the Artifact Registry Maven repos listed
in the user's config, read-only, with the stand-in token. Everything specific to a user (hosts,
projects, repos) is in their `config.jsonc`. The tool, its tests and its docs use made-up names
(`acme-web`, `libs-release`).

The user asked for it to be built before the jar download check (Open question) was run, so that
check is deferred to the host tests.

## Decided with the user (2026-12-22)

- Repos are listed explicitly in a new `services.gcloud.artifacts`, not taken from `projects`: a
  project listed there would also have its logs exposed when `logging.read` is on.
- Nothing specific to one organization goes in the tool.
- Maven only. Docker, npm and Python registries (other `*.pkg.dev` hosts) are out.

## What was found (2026-12-22)

From the source of `artifact-registry-maven-tools` v2.2.5 and Google Cloud CLI 596.0.1. The two
were not run together.

- The Gradle plugin tries Application Default Credentials, then runs
  `gcloud config config-helper --format=json(credential)`. It sends the token as Basic auth, user
  `oauth2accesstoken`.
- With `CLOUDSDK_AUTH_ACCESS_TOKEN_FILE`, gcloud has no expiry and prints `"token_expiry": null`.
  The plugin casts and parses that value with no null check, and catches only `IOException` and
  `ParseException`, so a null should fail the plugin's application before any request is sent.
- The proxy accepts and sends only Bearer for the gcloud entry, intercepts only
  `logging.googleapis.com`, and applies an entry's rules to every one of its hosts.
- Minting needs no change: the login's `cloud-platform` scope covers Artifact Registry.
- On a public Artifact Registry Maven repo, `maven-metadata.xml`, `.pom`, `.module` and `.sha1`
  are answered 200 directly. Jars were not tested. The host also serves an
  `/artifacts-downloads/…` route.

## Open question

**Does a jar download stay on the repo's path?** On the user's computer, with a repo and a jar
they can read:

```sh
curl -sS -o /dev/null -D - \
  -u "oauth2accesstoken:$(gcloud auth application-default print-access-token)" \
  https://<location>-maven.pkg.dev/<project>/<repo>/<group path>/<artifact>/<version>/<artifact>-<version>.jar \
  | grep -iE '^(HTTP|location)' | cut -d'?' -f1
```

- `200`: the rules below are complete.
- A redirect: record the target's host and path shape here (never its query or any token), and
  revise the catalog rule with the user before setting `status: ready`.

Answer (2026-12-22, run by the user on one repo): `200`, no redirect. The rules are complete.

## Checklist

- [x] User runs the jar check (Open question): a jar download stays on the repo's path
- [x] Catalog rules can name a host; the logging rules name theirs
- [x] Catalog params: `artifact`; a param is required only when a listed group uses it
- [x] Group `artifacts.read` and its check
- [x] Proxy: Basic `oauth2accesstoken` on Maven hosts, with the minted token
- [x] Policy schema, fixtures and invalid fixtures; the CLI's own policy validation to match
- [x] CLI: `services.gcloud.artifacts` parsing, `projects` optional, layering, live vs build
- [x] CLI: policy entry, summary line, `status`, `policy gcloud`, `policy.txt` service details
- [x] Sandbox image: the `gcloud` wrapper
- [x] Config template example
- [x] Tests (see Validation)
- [x] READMEs and design docs; host test cases in
      [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Google Cloud
- [x] `deno fmt` on touched markdown and TS; `gofmt` and `go vet` on touched Go

## Contracts

### Config

```jsonc
"gcloud": {
  "projects": ["acme-web"], // needed only by logging.read
  "artifacts": [
    "us-central1-maven.pkg.dev/acme-web/libs-release",
    "us-central1-maven.pkg.dev/acme-web/libs-snapshot"
  ],
  "allow": ["logging.read", "artifacts.read"]
}
```

- **`artifacts`**: a list of distinct `<location>-maven.pkg.dev/<project>/<repo>`, no scheme and no
  trailing slash. Pattern:
  `^[a-z0-9]+(?:-[a-z0-9]+)*-maven\.pkg\.dev/[a-z][a-z0-9-]{4,28}[a-z0-9]/[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$`.
  Anything else is exit 2 naming `services.gcloud.artifacts[<i>]`. No wildcards; domain-scoped
  projects are not supported.
- **Required keys**: `artifacts.read` in `allow` needs a non-empty `artifacts`; `logging.read` needs
  a non-empty `projects`. Missing is exit 2 naming the key and the group that needs it. Without
  its group, each key is optional; when given it is still checked, and `[]` is still refused.
- **`projects` absent**: `CLOUDSDK_CORE_PROJECT` is not set.
- **Hosts**: the entry's hosts are `logging.googleapis.com` and the distinct hosts in `artifacts`,
  sorted, whatever `allow` holds. `egress.deny` may not cover them, and a custom service may not
  claim them. An allowlist need not list them.
- **Layering**: a home's `artifacts` replaces the global list whole, like `projects`.
- **Live on `up`**: `artifacts`, `allow`, and `projects` beyond the first. **Needs build**: adding or
  removing the block, or a changed first project, including to or from none.

### Policy

Still version 1. `auth` stays `"bearer"` and `mint` is unchanged.

```json
{
  "service": "gcloud",
  "placeholder": "DEVCSBX_…",
  "hosts": ["logging.googleapis.com", "us-central1-maven.pkg.dev"],
  "auth": "bearer",
  "mint": "google-authorized-user",
  "catalog": "gcloud",
  "params": {
    "project": ["acme-web"],
    "artifact": ["us-central1-maven.pkg.dev/acme-web/libs-release"]
  },
  "groups": ["logging.read", "artifacts.read"]
}
```

- A catalog param is **required only when a rule of a listed group, or a public rule, names it**. The
  CLI leaves out a param the config does not give. Jira is unchanged in practice: a listed Jira
  group without `cloudId` still fails to load.
- **Gotcha:** param values may not hold `/` today, in `CheckParamListValues` and in the schema's
  `paramValue`. Allow it only for a param used as a path's leading segment (below); every other
  param still refuses it. The schema can only loosen the pattern, so the proxy and the CLI enforce
  the rest.
- The host in each `artifact` value must be one of the entry's `hosts`; else the policy fails to
  load.

### Catalog: rules with a host

A path in a built-in catalog may start with a host instead of `/`: either a literal host, or a
`{param}` whose value starts with one. The rule then matches only on that host. A path starting
with `/` matches on every host of the entry, as today. Custom services' `rules` do not get this:
their paths must still start with `/`.

`gcloud.json` becomes:

```json
{
  "params": {
    "project": "^[a-z][a-z0-9-]{4,28}[a-z0-9]$",
    "artifact": "<the artifacts pattern above>"
  },
  "public": [],
  "groups": {
    "logging.read": [
      {
        "methods": ["GET"],
        "paths": ["logging.googleapis.com/v2/projects/{project}/logs"]
      },
      {
        "methods": ["POST"],
        "paths": ["logging.googleapis.com/v2/entries:list"],
        "check": "gcloud-logging-entries-list"
      }
    ],
    "artifacts.read": [
      {
        "methods": ["GET", "HEAD"],
        "paths": ["{artifact}/{path}"],
        "check": "gcloud-artifacts-read"
      }
    ]
  }
}
```

- Description of `artifacts.read`: `read packages from the listed Maven repositories`.
- Each `artifact` value stays whole, so listing repo `a` on one host and `b` on another never
  allows `a` on the second.
- The host judged is the CONNECT host, which the proxy already requires the `Host` header to match.
- Matching stays segment by segment: `libs-release` does not match `libs-release-2`.

**The `gcloud-artifacts-read` check** refuses, with the usual `services.gcloud: <METHOD> <path>:`
prefix:

1. an `X-HTTP-Method-Override`, `X-HTTP-Method` or `X-Method-Override` header:
   `a method override is refused`
2. a non-empty body: `a body is refused`

Its line for people: `the listed repositories only; no publishing`.

### Auth on Maven hosts

On an entry host ending `-maven.pkg.dev`, the gcloud placeholder is accepted **only** as
`Authorization: Basic base64(oauth2accesstoken:<placeholder>)`, and sent on as
`Basic base64(oauth2accesstoken:<access token>)`. On `logging.googleapis.com` it stays Bearer only.
Any other form that holds the placeholder is refused as today, and the refusal names the form for
that host. A request with no credential on an allowed path is forwarded unchanged, so a client
that waits for a 401 challenge works.

### The `gcloud` wrapper

`GCLOUD_STEP` also writes `/usr/local/bin/gcloud` (mode 755, POSIX `sh`), ahead of `/usr/bin` on
`PATH`:

- When the first two arguments are `config config-helper`: run `/usr/bin/gcloud "$@"`, replace
  `"token_expiry": null` with `"token_expiry": "2099-12-31T23:59:59Z"` in its stdout, and keep its
  stderr and exit status.
- Anything else: `exec /usr/bin/gcloud "$@"`.

The date is fixed on purpose. The stand-in does not expire (the proxy mints the real tokens), and
Gradle treats the command's output as a build input, so a changing date could invalidate its
configuration cache.

An existing sandbox gets the wrapper only on `devc-sbx build`; the README says so.

### What people see

- Summary: `gcloud (1 project, 2 artifact repos, logging.read, artifacts.read)`. A key not given
  is left out; no groups is still `gcloud (no access)`.
- `status` adds an `artifacts` line beside `projects`, and shows both auth forms when a Maven host is
  configured.
- `policy.txt` in the sandbox, when `artifacts.read` is on: the repos, the Basic form, and a `curl`
  example on a listed repo. The `https://logging.googleapis.com/v2` base and logs example show only
  when `projects` is given.
- `policy gcloud` lists `artifacts.read` with its rules and the check's line. The not-configured
  hint names `artifacts`.

## Validation

- [x] `cd devc-sbx/proxy && go test -race ./...` passes, including:
  - GET and HEAD of a `.pom` and a `.jar` in a listed repo allowed; PUT, POST, PATCH and DELETE
    refused; an unlisted repo, an unlisted project, and `libs-release-2` when only `libs-release`
    is listed refused; `..` and `%2F` refused
  - repo `a` on host 1 and `b` on host 2: `a` on host 2 refused
  - a logging path on the Maven host and a repo path on the logging host refused
  - Basic `oauth2accesstoken:<placeholder>` swapped for Basic with the minted token, response
    header `Devc-Sbx-Credential: injected`; another Basic user, and Bearer, refused there; Basic
    refused on the logging host; no credential forwarded with `none`
  - a method override and a body refused; a refused request never mints; no token in the log
  - `artifacts.read` without `artifact` fails to load; `logging.read` without `project` fails;
    `artifacts.read` alone loads without `project`; an `artifact` whose host is not in `hosts`
    fails; a `/` in `project` or Jira's `cloudId` fails; a custom rule path starting with a host
    fails
  - every existing Jira and logging test still passes
- [x] `cd devc-sbx/cli && deno task test` passes, including: the `artifacts` pattern (scheme,
      trailing slash, `*`, a non-Maven `pkg.dev` host and duplicates are exit 2); each group's
      required key; `egress.deny` and a custom service on a configured Maven host refused; home
      layering; live vs build; `CLOUDSDK_CORE_PROJECT` unset without `projects`; the summary,
      `status`, `policy gcloud` and `policy.txt` texts
- [x] The wrapper, run in a test against a fake `/usr/bin/gcloud`: null replaced; a real expiry left
      alone; stderr and a non-zero exit kept; arguments with spaces passed whole
- [x] `deno fmt --check` on touched markdown and TS; `gofmt -l` empty on touched Go;
      `deno task plans check`
- [~] Host check (the user runs it; also added to devc-sbx-host-tests.md), in a rebuilt sandbox,
  with a project that applies the Artifact Registry Gradle plugin:
  - `gcloud config config-helper --format='json(credential)'` shows the stand-in and the 2099 date
  - `curl -sS -o /dev/null -D - -u "oauth2accesstoken:$(cat /run/devc-sbx/services/gcloud)"` on a
    listed repo's jar gives 200 and `Devc-Sbx-Credential: injected`; the same with `-X PUT` gives
    the proxy's 403
  - a compile with `--refresh-dependencies` and an empty Gradle cache succeeds. The `dependencies`
    task is not enough: it can exit 0 with entries marked `FAILED`, and it does not prove jars
    download
  - the proxy log has no refusal on a Maven host

## Concept boundaries

- **`projects`** scope Logging, and the first is the CLI's default project. **`artifacts`** scope
  package reads. Neither implies the other.
- **`artifacts.read` is a proxy rule, not a Google scope.** The login's own permissions still
  decide what Google answers.
- A listed virtual repo serves whatever its upstream repos hold.

## Relevant Files

- `devc-sbx/proxy/catalog/gcloud.json`, `catalog.go`, `catalog_test.go`
- `devc-sbx/proxy/internal/pathmatch/pathmatch.go`, `pathmatch_test.go` — host in catalog paths
- `devc-sbx/proxy/internal/policy/credentials.go`, `checks.go`, `gcloud_test.go`,
  `policy_test.go` — `Decide` and `RunChecks` with the host, params, the auth form per host
- `devc-sbx/proxy/internal/proxy/credentials.go`, `credentials_test.go`, `mint_test.go`
- `devc-sbx/proxy/internal/ruleset/ruleset.go`, `ruleset_test.go`, `testdata/`
- `devc-sbx/proxy/README.md`
- `devc-sbx/schema/policy.schema.json`, `schema/fixtures/credentials-gcloud/`, `schema/invalid/`
- `devc-sbx/cli/config.ts` — parsing, hosts, the template example
- `devc-sbx/cli/config_diff.ts`, `commands.ts`, `gcloud.ts`, `services.ts`, `policy.ts`,
  `policy_view.ts`, `service_details.ts`, `sandbox_config.ts`
- `devc-sbx/cli/tests/`: `gcloud_test.ts`, `config_test.ts`, `commands_test.ts`, `policy_test.ts`,
  `sandbox_config_test.ts`, `service_details_test.ts`, `testdata/ruleset.json`,
  `testdata/ruleset-min.json`
- `devc-sbx/README.md` — § Google Cloud, § Google Cloud groups
- `.plans/design/devc-sbx-services.md`, `.plans/design/devc-sbx-config.md`
- `.plans/devc-sbx-host-tests.md`

## Outcome (2026-12-22)

Built as designed. Go tests pass with `-race`; 368 CLI tests pass. Differences and notes:

- **The jar check** was run after the build: `200`, no redirect, on one repo.
- **Not run:** everything needing a real login, a built image or Gradle. The
  wrapper is tested as the Dockerfile step writes it, against a fake `gcloud`. If jars redirect off
  the repo's path, the proxy refuses the redirected request and `artifacts.read` needs that path
  too. The cases are in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md) § Google Cloud.
- `policy gcloud` and `policy.txt` now print the logging paths with their host in front.
- The ruleset leaves out a param the entry does not give and no listed group needs, so a
  config without `artifacts` does not show it as still to come.
- `pathmatch.ForHost` picks a host's rules; a path that still carries its host matches nothing, so
  a caller that skips it allows nothing.
- The CLI's `pathProblem` lost its unused `params` argument: only the proxy checks catalog paths.
