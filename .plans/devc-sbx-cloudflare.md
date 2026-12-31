---
status: pending
depends_on: [devc-sbx-cloudflare-capture]
---

# devc-sbx-cloudflare — a Cloudflare built-in that keeps an agent to its project's resources

A built-in `services.cloudflare`: the proxy holds the user's Cloudflare API token, wrangler in
the sandbox gets a stand-in, and every request on `api.cloudflare.com` must touch only the
resources the sandbox's config lists. Those are workers, KV namespaces, D1 databases, R2 buckets,
queues, Pages projects and zones, each named or matched by a name pattern, each with its own
groups.

**Pending** until [devc-sbx-cloudflare-capture](devc-sbx-cloudflare-capture.md)'s findings
are in (they are: see Answers from the capture) and the user settles Questions for the user.

## Why (decided with the user, 2026-12-12)

- **The boundary is the project's resources, of every kind, in one account.** An agent working on
  a toy dashboard must not be able to change a production site's DNS, workers, data or bindings.
  Zones are one kind of resource among several, not the boundary itself.
- **One Cloudflare account; separate accounts per project are ruled out.**
- **Cloudflare's token scoping is not enough.** A token can be limited to an account and to
  specific zones, but every account-level resource (workers, KV, D1, R2, queues, Pages) is
  account-wide: "Workers Scripts: Edit" covers every script. Only the proxy can limit those to
  named resources. The user should still give each sandbox a token limited to the zones it needs;
  the README says so. The proxy cannot check a token's scope.
- **Request bodies must be checked.** A deploy's metadata lists the worker's bindings. Deploying
  the project's own worker bound to a production D1 database would hand the agent that database
  through the worker. Path rules alone would make the isolation look real while it isn't, so this
  plan does not ship without the body checks below.
- **A home per project.** Each project's sandbox home sets its own `services.cloudflare` (token
  and resources), using the existing home-over-global layering.

## Checklist

- [x] Open questions answered from the capture (see Answers from the capture)
- [ ] Answers and the user's decisions folded into the contracts below
- [ ] User confirms the group list and the config shape
- [ ] `catalog/cloudflare.json`: groups per resource kind, account groups, public rules;
      descriptions and notes
- [ ] Proxy: the `cloudflare` policy block, its loader and schema
- [ ] Proxy: `internal/cfapi`: request judging, ID-to-name resolution, create-body and
      binding checks
- [ ] Proxy: `api.cloudflare.com` routed to the cfapi handler; stand-in swap; log lines
      (`"op":"cloudflare"`)
- [ ] Proxy: `devc-sbx-proxy rules` lists the Cloudflare ruleset (`internal/ruleset`)
- [ ] CLI: `services.cloudflare` parsing and validation, policy output, sandbox env, summary line,
      `status`, `policy cloudflare`, live vs build
- [ ] CLI: egress allowances for wrangler's other hosts (from the capture) under an allowlist
- [ ] Tests (see Validation)
- [ ] README: a Cloudflare section and a Cloudflare groups section
- [ ] Design docs: `design/devc-sbx-services.md` (built-in, policy, catalog), `design/devc-sbx-config.md`
      (the config contract)
- [ ] Host test cases in [devc-sbx-host-tests.md](devc-sbx-host-tests.md) § Cloudflare

## Contracts

### Config (`config.jsonc`, global or a home's)

```jsonc
"cloudflare": {
  "credential": { "source": { "file": "~/.config/devc-sbx/cf-dashboard-token" } },
  "account": "0123456789abcdef0123456789abcdef", // 32 lower-case hex
  "allow": ["account.read"],                     // account groups
  "workers": { "home-dash": ["worker.deploy", "worker.secret", "worker.tail"] },
  "kv":      { "home-dash-*": ["kv.read", "kv.write", "kv.create"] },
  "d1":      { "home-dash": ["d1.read", "d1.write"] },
  "r2":      { "home-dash-assets": ["r2.read", "r2.write"] },
  "queues":  { "home-dash-jobs": ["queue.send", "queue.consume"] },
  "pages":   { "home-dash-site": ["pages.deploy"] },
  "zones":   { "dash.example.net": ["dns.read", "route.edit"] }
}
```

- **Built-in rules**: `credential` has only `source` (a `target` is refused, as for every
  built-in). The token must be one word. `up` reads it like every other credential, live on a
  running sandbox.
- **Resource keys**: an exact name, or a prefix ending in one `*` (`home-dash-*`), matched
  case-sensitively against the resource's name (a zone's name is its domain, lower-case). When
  more than one key matches, the longest prefix wins and its entry is used whole, never merged,
  as GitHub's `owner/<prefix>*` does. A key matching no resource is fine.
- **Values** are lists of group names from the catalog for that kind. An unknown group, or a group
  of another kind, is exit 2 naming the key. `[]` is listed with no access, which still counts as
  listed for bindings (see Binding checks).
- **Opt-in**: nothing passes that no listed group allows. With no `allow` and no resources, the
  summary says `cloudflare (no access)`.
- **Layering**: a home's `services.cloudflare` replaces `credential` and `account` whole. Each
  resource map merges by key, and a key in the home's file replaces that key's entry whole, as
  `services.github.repos` does. `allow` is a list, so the home's replaces the global one.
- **Refused**: `egress.deny` covering `api.cloudflare.com`; a custom service claiming
  `api.cloudflare.com`. (`BUILTIN_HOSTS` gains it.)

### Sandbox

- `CLOUDFLARE_API_TOKEN` = the stand-in, `CLOUDFLARE_ACCOUNT_ID` = `account`. Both join
  `SET_BY_DEVC_SBX`. The stand-in file is `/run/devc-sbx/services/cloudflare`.
- wrangler is not installed by devc-sbx (it is the project's dev dependency) and needs no login
  step.
- `wrangler login` (OAuth) is not supported: its tokens refresh and rotate. The README says so,
  as for acli's `--web`.

### Policy (`devc-sbx/schema/policy.schema.json`)

A top-level `cloudflare` block of its own, not a `credentials` entry. It needs ID resolution and
body checks, which don't reduce to method and path, the same reason GitHub has its own block
(design/devc-sbx-services.md § Decisions). Still policy version 1.

```json
"cloudflare": {
  "placeholder": "DEVCSBX_…",
  "account": "0123…",
  "allow": ["account.read"],
  "resources": {
    "workers": { "home-dash": ["worker.deploy"] },
    "kv": { "home-dash-*": ["kv.read"] },
    "d1": {}, "r2": {}, "queues": {}, "pages": {}, "zones": {}
  }
}
```

- The real token is a file in the services credentials dir named `cloudflare`, re-read like the
  others.
- `api.cloudflare.com` belongs to this block, and the loader refuses it in `credentials`,
  `egress.public` or `egress.private`.

### Proxy behaviour on `api.cloudflare.com`

Every request, with or without the stand-in, is judged in this order:

1. **The common checks of `credHandler`**: `Host` header, unsafe path, other placeholders
   stripped, a stand-in carried any way but `Authorization: Bearer` refused.
2. **The account**: a path under `/client/v4/accounts/{id}/…` must name `account`. Any other
   account is refused.
3. **The resource**: the path names a resource of a kind (catalog paths with `{script}`,
   `{namespace}`, `{database}`, `{bucket}`, `{queue}`, `{project}`, `{zone}`). It's resolved to a
   name, matched against that kind's keys, and the request passes only when a group of the
   matched entry has a rule for it.
   - **Name-keyed kinds** (from the capture; expected: workers, R2, Pages) match directly.
   - **ID-keyed kinds** (expected: KV, D1, queues, zones): the proxy resolves the ID to its name
     with the real token, by the kind's GET endpoint, cached for 10 minutes the way `ghapi`
     caches node IDs. An ID that doesn't resolve, or resolves to an unlisted name, is refused,
     and the refusal names the kind and the name when known.
4. **Collection writes (create)**: a create request names no resource in its path. It passes only
   when the new name in its JSON body matches a key whose entry has the kind's `*.create` group.
   The body key per kind comes from the capture. A create for an ID-keyed kind also primes the
   cache from the response, so the next request on the new ID resolves without a lookup.
5. **Binding checks**: see below.
6. **Account groups** (`allow`) cover requests naming no resource of a kind: identity and token
   verify (`account.read`), and list endpoints if the capture shows wrangler needs them (see
   Answers from the capture).
7. **Nothing else passes.** No group means refused: tokens, members, roles, account settings,
   Logpush, the workers.dev subdomain, and any kind this plan does not list (Vectorize,
   Hyperdrive, Workflows, AI Gateway, Secrets Store, …). The refusal says
   `services.cloudflare: METHOD PATH is not allowed`.

An allowed request carrying the stand-in gets `Authorization: Bearer <real>`. An allowed request
carrying another credential (an upload token from an upload session) is forwarded with it
unchanged, as `credHandler` does today. Responses pass through unfiltered.

### Binding checks

A request whose body names resources passes only when **every resource it names is listed**
under its kind (in any entry, groups `[]` included; listing a resource is what says "this
project's"). Which requests these are and their exact shapes come from the capture. Expected:

- **Worker deploys and version uploads** (multipart `PUT …/scripts/{script}`,
  `POST …/scripts/{script}/versions`): the `metadata` part's `bindings`. KV `namespace_id`,
  D1 `id`, R2 `bucket_name`, queue `queue_name`, a service binding's `service` (a worker),
  a Durable Object's `script_name` when it names another worker.
- **Script settings** (`PATCH …/scripts/{script}/settings`), **Pages project changes**
  (`deployment_configs` bindings), **queue consumers** (the consumer script), **custom domains**
  and **routes** (the zone and the worker).
- **Binding types that name no resource** (`plain_text`, `secret_text`, `json`, and others the
  capture finds) pass. **A binding type the proxy doesn't know is refused**, so a new Cloudflare
  binding kind can't slip past the check.
- **A body the proxy can't parse within its limit is refused.** It is never forwarded unchecked.
  Deploy bodies are read whole (see Answers from the capture).

### Summary line, `status`, `policy`

- Summary: `cloudflare (1 worker, 2 kv, 1 zone)`, or `cloudflare (no access)`.
- `status` lists the host, `Authorization: Bearer`, the two variable names, the account, and each
  resource key with its groups.
- `devc-sbx policy cloudflare` lists the groups per kind with their rules (catalog descriptions and
  notes), marking the ones the config allows, as `policy jira` does.

### Live and build

- **Live on `up`**: `source`, `allow`, resource maps.
- **Needs build**: adding or removing `services.cloudflare`, or a changed `account` (it's in the
  sandbox's env).

## Answers from the capture

From [devc-sbx-cloudflare-capture](devc-sbx-cloudflare-capture.md) § Step 0 findings. **Where this
section and the contracts above differ, this section wins**; fold it into them once the user has
decided the questions below.

1. **Keys**: workers, R2 and Pages by name; KV and queues by ID; D1 by ID **or name**. For D1 the
   proxy looks the segment up and judges the `name` in the answer.
2. **Bodies are read whole, never just the first part.** `metadata` came first every time, but
   an agent can write its own request and add a second `metadata` later. The proxy buffers the
   body up to a cap, checks every part, and refuses duplicate part names, duplicate JSON keys and
   anything it can't parse. Pages needs the same check inside the nested `_worker.bundle`. The cap
   must fit Cloudflare's Worker size limit; the capture's deploys were too small to tell.
3. **Checks are allowlists of keys, not only of binding types.** An unknown top-level metadata key
   or an unknown key in a binding is refused. Besides the bindings, every one of these must be
   listed: `tail_consumers`, `streaming_tail_consumers`, `transferred_classes[].from_script`, a
   consumer's `script_name` and `dead_letter_queue`. `cross_account_grant` is refused. A D1 binding
   may use `id` or `database_id`; if both are there, both are checked. `inherit` passes.
4. **Secret groups pass only secrets**: every entry in the body must be `secret_text` (or a
   removal), with no other binding or project setting beside it except Pages'
   `wrangler_config_hash`.
5. **Lists**: a group per kind (`kv.list`, …) under `allow`, off by default, since a list shows
   every resource's name. Two exceptions: `GET queues` passes when it has exactly one `name` that
   matches a listed queue, and reading a listed bucket's or database's own details needs no
   group. `GET workers/subdomain` is part of `worker.deploy`.
   `worker.delete` needs `GET workers/durable_objects/namespaces`; whether wrangler tolerates a
   refusal there is still to be tested.
6. **Refusals are 403 with Cloudflare's JSON error shape**: wrangler tolerates some refusals only
   as a 403 API error.
7. **`/graphql` is refused**: a free-form query over the whole account. `d1 info` and
   `r2 bucket info` probably fail without it.
8. **Upload paths** (`workers/assets/upload`, `/pages/assets/*`) pass with a deploy group, and only
   with an upload token. With the stand-in they are refused, so the real token never goes there.
9. **Hosts under an allowlist**: `tail.developers.workers.dev` is added when `worker.tail` is
   granted. `*.r2.cloudflarestorage.com` is left to the user, because it reaches anyone's R2
   buckets. `WRANGLER_SEND_METRICS=false` is set in the sandbox.
10. **`worker.dev-remote` is left out**: it makes connections that bypass the proxy. `wrangler dev`
    without `--remote` doesn't use them.

**What listing means**: a worker the agent can deploy can read and write everything bound to it, and
the agent controls its code. So listing a resource, even with `[]`, gives an agent holding
`worker.deploy` or `pages.deploy` full use of its data. The README must say this next to the
config example.

### Proposed groups

- `account.read`; `worker.list`, `kv.list`, `d1.list`, `r2.list`, `queue.list`, `pages.list`
- workers: `worker.read`, `worker.deploy` (with versions, rollback, cron triggers),
  `worker.secret`, `worker.tail`, `worker.delete`
- kv: `kv.read`, `kv.write`, `kv.create`, `kv.delete`
- d1: `d1.query` (reads **and** writes, `--file`, migrations), `d1.export`, `d1.create`,
  `d1.delete`
- r2: `r2.read`, `r2.write`, `r2.create`, `r2.delete`
- queues: `queue.read`, `queue.consume`, `queue.create`, `queue.delete`
- pages: `pages.read`, `pages.deploy`, `pages.secret`, `pages.create`, `pages.delete`

`queue.send` is dropped (not captured; wrangler was not seen to use it).

## Questions for the user

1. **Zones**: leave them out of the first version (recommended: DNS, routes and custom domains are
   then always refused), or run the capture again with `--zone` first?
2. **D1**: one `d1.query` group covering reads and writes (recommended), since the proxy can't
   reliably tell them apart from the SQL?
3. **Groups**: is the proposed list right?

## Validation

- **Catalog**: loads, and every group has a description; per group, the captured requests pass
  with it and fail without it.
- **cfapi unit tests**:
  - another account's path is refused;
  - an exact and a pattern key resolve as specified, the longest prefix winning;
  - an ID resolving to an unlisted name is refused, and to a listed one passes;
  - the cache expires;
  - a create with a non-matching name is refused;
  - a deploy binding an unlisted KV, D1, R2, queue, service or Durable Object is refused, and the
    same deploy with them listed passes;
  - an unknown binding type is refused;
  - an unparseable or over-cap body is refused;
  - an upload-token request on an allowed path is forwarded unchanged;
  - an allowed request with the stand-in gets the real token, and one with no group is refused
    with or without it.
- **CLI tests**:
  - config validation errors (bad account, unknown group, group of the wrong kind, `target` given,
    host claimed by a custom service);
  - home layering of resource maps;
  - the policy written;
  - env names;
  - the summary line;
  - `needs build:` for `account`.
- **Policy schema** accepts the block, and the proxy refuses unknown keys in it.
- **Host check** (needs the user and a real account; added to devc-sbx-host-tests.md): from a
  sandbox listing one worker and one KV namespace, `wrangler deploy` of that worker works.
  Binding a second, unlisted namespace is refused, and the proxy's log names it. `wrangler kv key
  put` on an unlisted namespace is refused. A DNS edit through `curl` on an unlisted zone is
  refused.

## Existing touchpoints

- `devc-sbx/proxy/catalog/catalog.go`, `jira.json`, `github.json`: catalog loading. Cloudflare's
  groups need per-kind sections (which kind a group belongs to). Extend the loader for that shape,
  as GitHub's object form was added. `{param}` segments map to the matcher's patterns as today.
- `devc-sbx/proxy/internal/policy/` (`policy.go`, `credentials.go`, `egress.go`): the policy types
  and loader. The new block goes beside `github`. Host disjointness gains `api.cloudflare.com`.
- `devc-sbx/proxy/internal/proxy/proxy.go` (routing intercepted hosts to handlers, around the
  `credHandler` dispatch) and `credentials.go` (`credHandler`, `credAuthState`, the shared checks
  to reuse, not copy).
- `devc-sbx/proxy/internal/ghapi/`: the precedent for ID resolution with the real token and a
  10-minute cache, and for reading request bodies under a cap (GraphQL, 1 MiB).
- `devc-sbx/proxy/internal/ruleset/`: what `devc-sbx-proxy rules` prints.
- `devc-sbx/proxy/internal/pathmatch/`: the matcher and `UnsafePath`.
- `devc-sbx/schema/policy.schema.json`: the policy shape.
- `devc-sbx/cli/services.ts`: `BUILTIN_SERVICES`, `BUILTIN_HOSTS`, `SET_BY_DEVC_SBX`, catalogs.
  New `devc-sbx/cli/cloudflare.ts` for the block's parsing and policy entry, as `jira.ts` is for
  Jira.
- `devc-sbx/cli/config.ts` (parsing, home layering), `config_diff.ts` (live vs build),
  `sandbox_config.ts` (env), `output.ts` (summary), `policy_view.ts` (`devc-sbx policy`),
  `commands.ts` (`status`).
- `devc-sbx/README.md` (§ Services and the built-ins' sections), `.plans/design/devc-sbx-services.md`,
  `.plans/design/devc-sbx-config.md`, `.plans/devc-sbx-host-tests.md`.

## Concept boundaries

- **`account`** here is a Cloudflare account ID. It isn't GitHub's account-level groups
  (`services.github.allow`), though `services.cloudflare.allow` plays the same role: groups for
  requests naming no listed resource.
- **`zones`** are Cloudflare resources the agent may act on through the API. They're unrelated to
  `egress.public` / `egress.private` hosts (where the sandbox may connect) and to a custom service's `hosts`.
- **Resource keys** (`home-dash-*`) are Cloudflare resource names, not repo names. They share
  GitHub's longest-prefix rule but not its `owner/` form or `profiles` (no profiles here until
  needed).
- **Listed vs allowed**: a resource listed with `[]` may be bound to but not acted on. Binding
  checks ask "listed?", request checks ask "does a group allow this?".
- **The capture's group names** (`GROUP:WHAT`) are working names until the user confirms the
  catalog.

## .gitignore

Nothing new (the capture's output is covered by devc-sbx-cloudflare-capture).
