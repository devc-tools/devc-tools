---
status: done
completed: 2026-12-21
depends_on: []
---

# devc-sbx-gcloud-capture — what gcloud sends for read-only logs, before building the Google Cloud built-in

Step 0 for [devc-sbx-gcloud](../devc-sbx-gcloud.md), as `capture/jira` was for Jira: a script that
runs the Google Cloud CLI behind a logging proxy that holds the user's Google login (the
Application Default Credentials file), mints access tokens from it the way devc-sbx's proxy
will, and swaps them in for a stand-in. It drives the log-reading commands an agent will use,
on one project the user names, and writes a shareable summary. Its findings go into this plan
and settle devc-sbx-gcloud's open questions. No proxy or CLI code changes.

The goal behind both plans (decided with the user, 2026-12-18): **logging in is one command on
the user's computer, and an agent in a sandbox gets read-only access to the logs of the
projects the config lists, nothing else.** More groups (other Google Cloud APIs) come later, on
the same mechanism.

## Checklist

- [x] `devc-sbx/capture/gcloud/`: `capture.sh`, `run.sh`, `Dockerfile`, `addon.py`,
      `summarize.py` (contract below; see "As built")
- [x] `capture.sh --help`, and a dry run without an ADC file (missing → exit 2 naming it;
      group-readable → exit 2 with the `chmod 600` line)
- [x] Root `.gitignore` gains `gcloud-capture-*/` (see .gitignore below)
- [x] Run on the host with a real project (needs the user: `gcloud auth application-default
      login` done, a project with some log entries, Docker)
- [x] Findings written below under "Step 0 findings", answering every question in "What the
      capture must answer"
- [x] devc-sbx-gcloud's open questions answered from the findings; it moves to `ready` once the
      user confirms the `logging.read` rule list

## Contract: the script

```
capture.sh --project PROJECT_ID [--adc-file PATH] [--gcloud VERSION] [--out DIR]
```

- **`--adc-file`** defaults to `~/.config/gcloud/application_default_credentials.json`. It must
  be mode 0600 (refused otherwise, exit 2, message `run: chmod 600 <path>`) and a JSON object
  with `"type": "authorized_user"` and string `client_id`, `client_secret`, `refresh_token`
  (anything else: exit 2, `run: gcloud auth application-default login`). Its contents are never
  printed. Before the chmod check, the script prints the file's mode as found (e.g.
  `ADC file mode: 600`), and the summary records it: that answers what gcloud writes.
- **`--project`** must match `^[a-z][a-z0-9-]{4,28}[a-z0-9]$` (exit 2 otherwise).
- **Image**: Debian stable, `google-cloud-cli` from Google's apt repository
  (`https://packages.cloud.google.com/apt cloud-sdk main`, key
  `https://packages.cloud.google.com/apt/doc/apt-key.gpg`), the version given or latest
  (recorded in the summary), mitmproxy. gcloud runs as a non-root user with only these set, so
  the capture also proves the sandbox's setup works:
  - `CLOUDSDK_AUTH_ACCESS_TOKEN_FILE` → a file holding the stand-in `DEVCSBX_GCLOUD_CAPTURE`
  - `CLOUDSDK_CORE_PROJECT` = `--project`
  - `CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE=/etc/ssl/certs/ca-certificates.crt` (the system bundle,
    with mitmproxy's CA added by `update-ca-certificates`)
  - `CLOUDSDK_CORE_DISABLE_USAGE_REPORTING=true`
  - `HTTPS_PROXY` / `HTTP_PROXY` pointing at mitmproxy

  **Gotcha:** gcloud ships its own CA bundle and ignores the system store unless
  `core/custom_ca_certs_file` is set. If the run shows gcloud still refusing the proxy's
  certificate, record what made it work.
- **The addon** reads the ADC file (mounted read-only, readable by the proxy's user only). On the
  first request carrying the stand-in it POSTs
  `https://oauth2.googleapis.com/token` with form fields `grant_type=refresh_token`, `client_id`,
  `client_secret`, `refresh_token`, keeps `access_token` until 5 minutes before `expires_in`
  runs out, and swaps `Authorization: Bearer DEVCSBX_GCLOUD_CAPTURE` for
  `Authorization: Bearer <access_token>` on any `*.googleapis.com` host. It logs every request on
  every host: method, host, path, query keys (no values), HTTP version, the auth kind
  (`placeholder`, `other`, `none`), the content type, the request headers' names (values only
  for `x-goog-user-project`, `x-goog-api-client`, `x-http-method-override`,
  `content-encoding`), and for a JSON body its **structure**: every key, with the project ID
  replaced by `<project>`, a project number by `<project-number>`, and other strings by
  `<string>`. CONNECT hosts that are tunnelled rather than intercepted are logged too, with
  the ALPN the client offered.
- **A last scan** checks every output file for the refresh token, the client secret and every
  access token minted. A hit fails the run (exit 1) and names the file, never the value.
- **Output** (default `./gcloud-capture-<time>/`): `summary.md` (shareable: no project ID, no
  log contents, no account), `requests.jsonl`, `transcript.txt` (gcloud's output: holds log
  entries, review before sharing), `mitmdump.log`.

## What the script drives

Each step is a named command (`GROUP:WHAT`), so the summary lists requests per group. Every
command gets `--quiet` and a 60 s timeout; a failure is recorded and the run goes on.

1. `setup:config`: `gcloud config list`, `gcloud auth list`, `gcloud auth print-access-token`
   (expect the stand-in printed back).
2. `logging.read:read`: `gcloud logging read 'severity>=DEFAULT' --limit 5`, then with
   `--freshness 1h --order asc`, then `--format json`, then a second page (`--limit 1500` so
   gcloud pages), then `--project <project>` given explicitly with `CLOUDSDK_CORE_PROJECT`
   unset.
3. `logging.read:views`: `gcloud logging read … --bucket _Default --location global --view
   _AllLogs`.
4. `logging.read:list`: `gcloud logging logs list`, `gcloud logging sinks list`,
   `gcloud logging buckets list`, `gcloud logging views list --bucket _Default --location
   global`, `gcloud logging metrics list`, `gcloud logging resource-descriptors list`.
5. `logging.read:describe`: `gcloud logging sinks describe _Default`,
   `gcloud logging buckets describe _Default --location global`, `gcloud logging settings
   describe --project <project>`.
6. `logging.tail:tail`: `gcloud logging tail` for 10 s (expected to need gRPC: record what it
   sends and how it fails).
7. `refusal-probes`: the same `logging read` with `--organization`, `--folder` and
   `--billing-account` set to bogus IDs (expected to fail at Google; the point is the request
   shape the proxy must refuse).

## What the capture must answer

- **Hosts**: every host gcloud reaches per step: `logging.googleapis.com`, and anything before
  it (`oauth2.googleapis.com` tokeninfo, `cloudresourcemanager.googleapis.com` project lookup,
  `serviceusage.googleapis.com`, update checks, telemetry). For each: intercepted or tunnelled,
  needed for the command to work?
- **The stand-in**: does gcloud accept `DEVCSBX_GCLOUD_CAPTURE` from the token file without
  checking it (format, tokeninfo)? If it checks the format, what prefix makes it pass
  (e.g. `ya29.`)?
- **Paths and methods**: every path and method per step, with the project as ID or number.
  Which use the `v2` API, which another version?
- **`entries:list` body**: the exact keys gcloud sends (camelCase or snake_case), the shape of
  `resourceNames` for steps 2, 3 and 7, how paging is sent (`pageToken` in the body?), and
  whether any field arrives as a query parameter instead.
- **Headers**: does gcloud send `x-goog-user-project`, and with what value? Any method override?
- **HTTP version**: HTTP/1.1 for everything but `logging tail`? What `tail` needs (gRPC over
  HTTP/2 to which host).
- **The ADC file**: its mode as gcloud wrote it, and the token endpoint's answer fields
  (`expires_in`, `scope`), so the proxy's refresh rule is set from real values.
- **The CA**: did `CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE` with the system bundle suffice?

## As built (2026-12-18)

- **`run.sh`** (in the container, as Jira's) drives the steps; `capture.sh` only checks its
  arguments, builds the image and starts it, passing on the container's exit code.
- **The ADC check is in two places**: `capture.sh` checks the type and keys with `grep` (no
  Python needed on the Mac); `run.sh` checks the file again as JSON before anything runs (exit 2,
  same message).
- **Fallbacks, recorded in the summary**: if gcloud sends nothing through `HTTPS_PROXY`,
  `setup:proxy-env` is retried with `CLOUDSDK_PROXY_TYPE/ADDRESS/PORT`; if the plain stand-in
  fails, `setup:standin-prefixed` retries with `ya29.DEVCSBX_GCLOUD_CAPTURE`. Each command in
  `commands.jsonl` records which stand-in and proxy route it ran with.
- **`GRPC_DEFAULT_SSL_ROOTS_FILE_PATH`** is set to the system bundle too, so `logging tail`'s
  gRPC (which ignores gcloud's CA property) gets as far as it can.
- **The last scan** redacts any hit in place and fails the run (exit 1).
- **Checked here without Docker**: the dry runs (Validation's first item); the addon's body
  structure, templating and credential classing with a stubbed mitmproxy; minting against a fake
  token endpoint (cached on the second call, `invalid_grant` logged, nothing secret in the log);
  `summarize.py` on made-up logs (the project ID appears nowhere in the summary). The image has
  not been built.

## Step 0 findings

Run by the user on 2026-12-21 against one of their projects: gcloud 596.0.1 (latest), the
user's own ADC login. 24 commands. Every `logging.read` command succeeded (15 of 15), the last scan
found no secret, and the summary held no project ID. The output folder
(`gcloud-capture-20261221-110019/`, ignored by git) stays on the user's machine.

- **Proxy and CA**: gcloud took `HTTPS_PROXY` from the environment (no proxy properties needed)
  and trusted the proxy's CA through `CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE` set to the system bundle.
  No TLS refusals. It offers only `http/1.1` in ALPN, so every request was HTTP/1.1.
- **The stand-in**: the plain `DEVCSBX_GCLOUD_CAPTURE` worked; gcloud neither checks the format
  nor calls tokeninfo. `auth print-access-token` prints it back. `auth list` says
  `No credentialed accounts.`
- **Hosts**: every logging command reached only `logging.googleapis.com`. `config list` also
  called `cloudresourcemanager.googleapis.com`: `GET /v1/projects/<id>` (200) and
  `GET /v3/effectiveTags?parent=…` (403, shrugged off) for its `[environment: …]` line.
- **Paths** (all `v2`, the project always by ID, query `alt` only, plus `pageToken` on
  `monitoredResourceDescriptors`): `POST /v2/entries:list`; `GET /v2/projects/<id>/` `logs`,
  `sinks`, `sinks/_Default`, `metrics`, `settings`, `locations/-/buckets`,
  `locations/global/buckets/_Default`, `locations/global/buckets/_Default/views`;
  `GET /v2/monitoredResourceDescriptors`.
- **`entries:list` body**: `{"resourceNames": [...], "filter", "orderBy", "pageSize"}`, plus
  `pageToken` on a later page (gcloud pages at 1000, then 500); camelCase only. `resourceNames` is
  `projects/<id>`, or `projects/<id>/locations/global/buckets/_Default/views/_AllLogs` with
  `--bucket/--location/--view`. `--project` with `CLOUDSDK_CORE_PROJECT` unset sends the same.
- **Refusal probes**: `--organization`, `--folder` and `--billing-account` send the same request
  with `resourceNames` `organizations/<n>`, `folders/<n>`, `billingAccounts/<id>` (Google
  answered 404 for the bogus ids).
- **Headers**: `accept`, `accept-encoding`, `authorization`, `connection`, `content-length`,
  `content-type`, `host`, `user-agent`. No `x-goog-user-project`, no method override, no
  `x-goog-api-client`.
- **Minting**: one mint for the whole run. The answer had `access_token`, `expires_in` (3599),
  `id_token`, `scope` (`cloud-platform openid userinfo.email sqlservice.login`), `token_type`.
- **Rate limit**: `entries:list` got 429 five times (four in a row on the view read), and gcloud
  retried each time until it succeeded.
- **ADC file mode**: `600`, as gcloud wrote it.
- **`logging tail`**: not in the GA track (`Invalid choice: 'tail'`; it is `gcloud beta logging
  tail`), so gRPC was not reached. `run.sh` now calls `beta logging tail` for a rerun. Not needed
  for this plan: tail is under devc-sbx-gcloud's Later.

## Validation

- [x] `capture.sh --help` prints the usage; a missing ADC file, a group-readable one and one
      with `"type": "service_account"` are exit 2 with the messages above
- [x] The host run completes, `summary.md` has a section per step and answers every question
      above, and the last scan finds nothing
- [x] `git status` shows no `gcloud-capture-*` output (ignored; `git check-ignore` confirms)

## Relevant Files

- `devc-sbx/capture/gcloud/capture.sh` — new
- `devc-sbx/capture/gcloud/run.sh` — new
- `devc-sbx/capture/gcloud/Dockerfile` — new
- `devc-sbx/capture/gcloud/addon.py` — new
- `devc-sbx/capture/gcloud/summarize.py` — new
- `.gitignore` — `gcloud-capture-*/`
- `.plans/devc-sbx-gcloud-capture.md` — this plan: Step 0 findings
- `.plans/devc-sbx-gcloud.md` — open questions answered in place

## Existing touchpoints

- `devc-sbx/capture/jira/` (`capture.sh`, `addon.py`, `summarize.py`, `Dockerfile`, `run.sh`):
  the model. Copy its shape: option parsing, the credential file's mode check, the last scan,
  the summary. No code shared between the two folders.

## Concept boundaries

- **Capture groups are candidates**: `logging.read` and `logging.tail` here are working names;
  the catalog's names are settled in devc-sbx-gcloud after the user confirms them.
- **Stand-in**: the capture's `DEVCSBX_GCLOUD_CAPTURE` is its own string, not devc-sbx's
  placeholder format (`SERVICE_PLACEHOLDER_RE` in `devc-sbx/cli/services.ts` need not match it).
- **ADC vs gcloud's own login**: the capture reads only the Application Default Credentials file
  (`gcloud auth application-default login`), never gcloud's own credential store
  (`credentials.db`, from `gcloud auth login`).

## .gitignore

- `gcloud-capture-*/` in the root `.gitignore`, beside `jira-capture-*/`, with a comment like
  Jira's (the output holds log entries).

## Outcome

**Done 2026-12-21.** `devc-sbx/capture/gcloud/` (`capture.sh`, `run.sh`, `Dockerfile`, `addon.py`,
`summarize.py`) captured gcloud 596.0.1 reading one project's logs through a proxy that mints
access tokens from the user's ADC login. Findings above; they answered all of devc-sbx-gcloud's
open questions in place: a plain stand-in, one host for every logging command, the exact
`logging.read` paths, a camelCase-only `entries:list` body. After the run, `run.sh`'s tail step
was fixed to `gcloud beta logging tail` (the GA track has no `tail`). It has not been rerun.
