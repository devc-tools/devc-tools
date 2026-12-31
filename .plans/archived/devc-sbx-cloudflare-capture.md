---
status: done
completed: 2026-12-31
depends_on: []
---

# devc-sbx-cloudflare-capture — what wrangler sends, before designing the Cloudflare built-in

Step 0 for [devc-sbx-cloudflare](devc-sbx-cloudflare.md), as `capture/jira` was for Jira: a
script that runs wrangler behind a logging proxy holding the user's real Cloudflare API token,
drives every operation the built-in's groups will cover on throwaway resources, and writes a
shareable summary. Its findings go into this plan and settle devc-sbx-cloudflare's open
questions. No proxy or CLI code changes.

The goal behind both plans (decided with the user 2026-12-12): **an agent in a sandbox can touch
only the Cloudflare resources its project owns** (its workers, KV namespaces, D1 databases, R2
buckets, queues, Pages projects, zones), all in one Cloudflare account. Separate Cloudflare
accounts per project were ruled out.

## Checklist

- [x] `devc-sbx/capture/cloudflare/`: `capture.sh`, `Dockerfile`, `run.py` (the driver inside the
      container), `addon.py`, `summarize.py` (contract below). Tested with wrangler 4.177.0 and
      mitmproxy 12 against a mock of the API; the image itself is first built on the host run
- [x] `capture.sh --help` and a dry run without a token (`--token-file` missing → exit 2 naming it)
- [x] Run on the host with a real account (2026-12-31, wrangler 4.177.0, without `--zone`)
- [x] Findings written below under "Step 0 findings", answering every question in "What the
      capture must answer"
- [x] devc-sbx-cloudflare's open questions answered from the findings; it moves to `ready` once
      the user confirms the group list

## Contract: the script

```
capture.sh --account ACCOUNT_ID --token-file PATH [--zone NAME] [--wrangler VERSION] [--out DIR]
```

- **Image**: Node LTS, the wrangler version given (default: latest, recorded in the summary),
  mitmproxy. wrangler runs as a non-root user with `CLOUDFLARE_API_TOKEN` set to a placeholder
  (`DEVCSBX_…`), `CLOUDFLARE_ACCOUNT_ID` set, `HTTPS_PROXY` and `NODE_EXTRA_CA_CERTS` pointing at
  mitmproxy. This also confirms wrangler accepts the proxy and CA the sandbox gives it.
- **The addon** swaps the placeholder for the real token (`Authorization: Bearer`) on
  `api.cloudflare.com` only, as devc-sbx's proxy will. It logs every request on every host:
  method, host, path, query keys (no values), the auth kind (`placeholder`, `other` (a credential
  that is not the placeholder, such as an upload token), `none`), the content type, and, for a
  multipart body, its part names and content types in order with each part's size. For a
  `metadata` part, or a JSON body on a write, it logs the JSON's **structure**: every key, with
  each string value replaced by what it is (`<account>`, `<kv-id:capture-kv>`,
  `<script:capture-worker>`, `<string>`), using the IDs and names of the resources the script made.
  CONNECT hosts that are tunnelled rather than intercepted are logged too.
- **Token file**: mode 0600 (refused otherwise), mounted read-only where only the proxy can read
  it, never printed. A last scan checks the output for the token, as `capture/jira` does.
- **Resources**: everything it makes is named `devcsbx-capture-<time>-…` and deleted at the end,
  and anything left over is named. `--zone` (a zone in the account, ideally a throwaway one) adds
  the zone steps; without it they are skipped and the summary says so.
- **Output** (default `./cloudflare-capture-<time>/`): `summary.md` (shareable: no token, no
  account ID, no zone name), `requests.jsonl`, `transcript.txt` (wrangler's output; review before
  sharing), `mitmdump.log`.

- **Connections that ignore the proxy settings** (a sandbox has no other way out, so they fail
  there) are redirected to the proxy by iptables inside the container and listed as `DIRECT`. The
  container gets `NET_ADMIN` for this.
- **Exit code**: 0 when the run finished, even if some commands failed (they are in the summary);
  1 when it could not start, broke off, or left something behind; 130 when interrupted (it still
  cleans up).

## What the script drives

Each step is a named command (`GROUP:WHAT`, as Jira's capture names them), so the summary can list
requests per candidate group:

1. `account.read`: `wrangler whoami`, and whatever wrangler calls before any command
   (token verify, memberships, accounts).
2. `worker.deploy`: a worker with one binding of each kind: `vars`, a secret, KV, D1, R2, a queue
   producer and consumer, a service binding to a second worker, a Durable Object class, static
   assets. `wrangler deploy`, then again with a changed binding, then `versions upload` and
   `versions deploy`, `deployments list`, `rollback`.
3. `worker.secret`: `secret put`, `secret list`, `secret delete`, `secret bulk`.
4. `worker.tail`: `wrangler tail` for a few seconds while a request hits the worker.
5. `worker.dev-remote`: `wrangler dev --remote` started and stopped (preview hosts).
6. `worker.delete`: `wrangler delete`.
7. `kv.*`: `kv namespace create|list|delete`, `kv key put|get|list|delete`, `kv bulk put|delete`.
8. `d1.*`: `d1 create|list|info|delete`, `d1 execute --remote` (a read and a write),
   `d1 export --remote`, `d1 migrations apply --remote`, `d1 time-travel info`.
9. `r2.*`: `r2 bucket create|list|delete`, `r2 object put|get|delete` (`--remote`).
10. `queue.*`: `queues create|list|delete`, consumer add/remove.
11. `pages.*`: `pages project create|list|delete`, `pages deploy` of a folder with a Functions
    directory, and the project's bindings changed through `wrangler.toml` (`pages_build_output_dir`).
12. With `--zone`: `route.edit` (a `routes` pattern on the zone in `wrangler.toml`, deployed and
    removed), `domain.edit` (a `custom_domain = true` route on a throwaway subdomain, deployed and
    removed), and REST through `curl` with the placeholder for `dns.read` and `dns.edit` (create,
    edit and delete a TXT record named `devcsbx-capture-<time>`), since wrangler has no DNS commands.

## What the capture must answer

- **Hosts**: every host wrangler reaches, per command: `api.cloudflare.com`, the tail WebSocket
  host, the `dev --remote` preview hosts, signed upload or download URLs (D1 import and export, R2),
  telemetry, update checks. For each one: is it intercepted, tunnelled, needed for the command to
  work?
- **Resource keys in paths**: for each kind, is the resource named by name or by ID in the path,
  and which collection endpoints (list, create) name none? Which create calls carry the new name in
  a JSON body, and in which key?
- **Deploy metadata**: the multipart form of `PUT …/workers/scripts/{name}` and
  `…/scripts/{name}/versions`: the part order (is `metadata` always first?), its JSON shape, and
  the binding objects (`type` and the key naming the resource for every binding kind in step 2).
  Every other request whose body names a resource of another kind: Pages project settings, queue
  consumers, custom domains, routes, `scripts/{name}/settings`, secrets.
- **Upload tokens**: the static-asset and Pages upload flows (which call returns the JWT, which
  paths are sent it as Bearer).
- **Reads wrangler makes before writes** (e.g. a deploy listing KV namespaces, a subdomain check),
  so groups can include them or warn.
- **Account-wide reads**: which commands need a list endpoint (all namespaces, all scripts), so
  the built-in can decide whether lists are a group of their own.
- **Request sizes**: the largest deploy body seen, and how big the metadata part is next to it.

## Validation

- `capture.sh --help` prints the usage; a missing or group-readable token file is exit 2.
- The host run completes, `summary.md` has a section per step, and the token scan finds nothing.
- Nothing named `devcsbx-capture-*` remains in the account afterwards (the script's last check,
  and a look at the dashboard).

## Existing touchpoints

- `devc-sbx/capture/jira/` (`capture.sh`, `addon.py`, `summarize.py`, `Dockerfile`, `run.sh`):
  the model. Copy its shape: option parsing, token handling, the last scan, the summary. No code
  shared between the two folders.
- `devc-sbx/capture/github/`: the other capture, driven through devc-sbx's own proxy
  (`--capture-github-api`). Not the model here: the Cloudflare built-in does not exist yet.

## Concept boundaries

- **Capture groups are candidates**: the `GROUP:WHAT` names here are working names. The built-in's
  catalog names are settled in devc-sbx-cloudflare after the user confirms them.
- **Placeholder**: the capture's placeholder is its own string, not devc-sbx's
  (`SERVICE_PLACEHOLDER_RE` in `devc-sbx/cli/services.ts` need not match it).

## .gitignore

- `cloudflare-capture-*/` in the root `.gitignore`, beside `gh-capture-*/` and `jira-capture-*/`
  (the output: the transcript holds account data).

## Step 0 findings

Run by the user on 2026-12-31: wrangler 4.177.0, one account, no `--zone`, with the token of a
`wrangler login` instead of an API token. Every command worked and nothing was left behind. Points marked
_(source)_ come from reading wrangler 4.177.0, not from the capture.

**Not captured**: everything about zones (routes, custom domains, DNS); cron triggers
(`PUT …/workers/scripts/{name}/schedules` _(source)_); `d1 time-travel restore`; sending to a
queue; large deploys. `wrangler tail` connected (101) but never showed the worker's log line; the
cause is not known. `whoami` got 401 on `/user/tokens/verify`, probably because the token came
from a login.

- **Proxy and CA**: wrangler works through `HTTPS_PROXY` and `NODE_EXTRA_CA_CERTS`. The
  placeholder went only to `api.cloudflare.com`, only as `Authorization: Bearer`.
- **Hosts**:

  | host                                      | used by                                       | needed                                                   |
  | ----------------------------------------- | --------------------------------------------- | -------------------------------------------------------- |
  | `api.cloudflare.com`                      | everything                                    | yes                                                      |
  | `sparrow.cloudflare.com`                  | telemetry, every command                      | no; `WRANGLER_SEND_METRICS=false` controls it _(source)_ |
  | `registry.npmjs.org`                      | update check (seen once)                      | not tested                                               |
  | `tail.developers.workers.dev`             | `tail` (WebSocket, through the proxy)         | yes, for `tail`                                          |
  | `<hex32>.r2.cloudflarestorage.com`        | signed URLs: `d1 execute --file`, `d1 export` | yes, for those                                           |
  | `workers.cloudflare.com`, `*.workers.dev` | `dev --remote`                                | yes, for it                                              |

  `dev --remote` also opens connections that **ignore the proxy settings** (the tail host and
  `<worker>.<subdomain>.workers.dev`). The capture redirected them; a sandbox does not.
- **Paths**: workers, R2 buckets and Pages projects are keyed by name. KV namespaces and queues are
  keyed by ID. D1 takes **either**: wrangler first GETs `d1/database/{name}?fields=…`, then uses
  the ID. Lookups by ID: `storage/kv/namespaces/{id}` (`title`), `d1/database/{id}` (`uuid`,
  `name`), `queues/{id}` (`queue_id`, `queue_name`).
- **Creates**: the new name is in `title` (KV), `name` (D1, R2, Pages) or `queue_name` (queues).
  The responses give the ID.
- **Deploys**: `PUT scripts/{name}` the first time, `POST scripts/{name}/versions` then
  `POST scripts/{name}/deployments` after that. `metadata` was the first part in 7 of 7 Worker
  bodies (largest metadata 1556 bytes; largest body 7432, too small to set a cap by).
- **Pages deploys**: `POST pages/projects/{name}/deployments`. The bindings are in a `metadata`
  part of a **multipart body nested inside the `_worker.bundle` part**, after several other parts.
  Pages then stores them as project settings.
- **Resources named in bodies**: `kv_namespace.namespace_id`, `d1.database_id` (Workers) or `d1.id`
  (Pages), `r2_bucket.bucket_name`, `queue.queue_name`, `service.service`,
  `durable_object_namespace.script_name`; a queue consumer's `script_name`. More _(source)_:
  a consumer's `dead_letter_queue`; `tail_consumers[]` and `streaming_tail_consumers[]`
  (`service`); `migrations` → `transferred_classes[].from_script`, which moves a Durable Object
  class **out of another worker**; `cross_account_grant` on a service binding.
- **`inherit`** bindings name no resource: they keep what the worker already has. They are normal
  in every deploy after the first.
- **Secrets can carry more than secrets**: `versions secret put` is
  `PATCH workers/workers/{name}/versions/latest` with a general `env` map of typed bindings, and
  `pages secret put` is a `PATCH` of the whole project with `deployment_configs`.
- **Upload tokens**: `POST scripts/{name}/assets-upload-session` returns one for
  `POST accounts/{id}/workers/assets/upload`; `GET pages/projects/{name}/upload-token` returns one
  for `POST /pages/assets/{check-missing,upload,upsert-hashes}`. These paths name no worker or
  project. `dev --remote` also sends `cf-preview-upload-config-token`.
- **D1 reads and writes are the same request**: `POST d1/database/{id}/query` with `{"sql": …}`.
- **Lists and other account-wide requests**:
  - every queue command (`info`, `delete`, consumers) and any deploy with a queue consumer:
    `GET queues?name=…&page=…`, to find the ID;
  - first deploy: `GET workers/subdomain`, and `GET r2/buckets/{name}` for a bound bucket;
  - `wrangler delete`: `GET workers/durable_objects/namespaces`, `GET containers/applications`
    (401 on this plan, tolerated) and `GET storage/kv/namespaces` (403 tolerated _(source)_);
  - `d1 info` and `r2 bucket info`: `POST /graphql`, analytics for the whole account;
  - otherwise only the `list` commands and `whoami`.

## Outcome

The capture script was built and run once on a real account (2026-12-31, without `--zone`); the
findings above settled devc-sbx-cloudflare's design. The zone steps were not run: the user decided
agents never manage DNS, so the built-in has no zones.
