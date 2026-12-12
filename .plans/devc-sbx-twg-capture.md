---
status: ready
depends_on: []
---

# devc-sbx-twg-capture — what Atlassian's twg CLI sends with an API token, before deciding to support it

A capture pass, like `capture/jira` was for acli. It runs Atlassian's Teamwork Graph CLI (`twg`)
with API-token credentials behind a logging proxy that holds the real token, drives its Jira and
Confluence commands (and Bitbucket and Rovo commands when opted in), and writes a shareable
summary. The findings decide **whether** devc-sbx supports twg, and if so how. No proxy or CLI
code changes.

## Why (assessed with the user, 2026-12-12)

twg reaches much more than acli: Confluence, JSM, Bitbucket, sprints and boards, worklogs,
watcher add, votes, and cross-product "Enriched" commands (billed in Rovo credits). What we know
from Atlassian's docs (Dec 2026) decides what the capture must answer:

- **OAuth 2.1 is its personal sign-in, and the proxy can't support it.** Its tokens refresh and
  rotate, the same reason acli's `--web` login isn't supported. The way in is API-token
  credentials in the environment. Atlassian's `AGENTS.md` says users may "set `TWG_TOKEN` and
  `TWG_USER` in their environment themselves (every command reads them directly — no login
  needed)". The auth docs list only OAuth for personal sign-in, though, and the changelog says
  API-token access works "where enabled". Whether every command works with a token is unknown.
- **One GraphQL endpoint**, `https://api.atlassian.com/graphql`, seen only in a third-party
  tester's `twg doctor` output. A read and a delete are the same `POST /graphql`, so support
  would mean GraphQL parsing, like `ghapi` does for GitHub, not Jira's method-and-path groups.
- **That host is Jira's.** `api.atlassian.com` belongs to `services.jira`, and service hosts are
  disjoint. So twg support would extend the Jira service, not add a new one.
- **Atlassian's admin switches for twg (read, write and manage, delete) cover OAuth sign-in
  only**, by Atlassian's own wording. With a token, the proxy would be the only gate.
- **Bitbucket and admin use their own credentials** (`TWG_BBC_TOKEN`, `TWG_ADMIN_TOKEN`). The
  admin key is out of scope for sandboxes.
- **It's a Bun standalone binary.** The changelog mentions honoring HTTPS proxy settings (during
  site lookup) and refreshing trusted CAs. Whether it trusts `NODE_EXTRA_CA_CERTS` or
  `SSL_CERT_FILE`, and proxies every request, isn't documented.
- **It changes fast.** About 50 releases in six months; `twg api` was removed in 1.3.5. Whether
  its GraphQL operations are stable enough to keep a catalog of is the deciding question.

## Checklist

- [ ] `devc-sbx/capture/twg/`: `capture.sh`, `Dockerfile`, `run.sh`, `addon.py`, `summarize.py`
      (contract below)
- [ ] `capture.sh --help`; a missing or group-readable token file is exit 2 naming it
- [ ] Run on the host against a real site (needs the user: a Jira Cloud site with Confluence, a
      classic API token, Docker)
- [ ] Optionally, the same run with a scoped API token (`--token-file` of one), to compare
- [ ] Findings written below under "Step 0 findings", answering every question in "What the
      capture must answer"
- [ ] Decision with the user: support twg (then write `devc-sbx-twg`, extending `services.jira`),
      support only part of it, or stay on acli plus REST groups. Recorded here with the reason.

## Contract: the script

```
capture.sh --site NAME.atlassian.net --email YOU@EXAMPLE.COM --token-file PATH
           [--project KEY] [--space KEY] [--writes] [--enriched]
           [--bitbucket-token-file PATH --bitbucket-workspace NAME]
           [--twg-version VERSION] [--out DIR]
```

- **Shape**: copy `capture/jira`'s: `capture.sh` builds the image and starts the container,
  `run.sh` drives the steps inside it, `addon.py` is the mitmproxy addon, `summarize.py` writes
  `summary.md`. The state file between steps has `phase`, `command`, `placeholders`, `swap`,
  `block` and `refuse`, as in Jira's. No code shared between the two folders.
- **Image**: Ubuntu 24.04 (the sandbox's base). twg is installed by Atlassian's install script
  (`https://teamwork-graph.atlassian.com/cli/install`) at the version given (default: the
  current stable, recorded in the summary). The image also has mitmproxy. twg runs as `vscode`
  **without a controlling terminal** (no `-t`), as an agent's would. `TWG_AGENT_DEFAULTS=1`,
  `TWG_USER` = the email, `TWG_TOKEN` = a placeholder, and `HTTPS_PROXY`, `NODE_EXTRA_CA_CERTS`
  and `SSL_CERT_FILE` point at mitmproxy, as the sandbox sets them. A first step without the CA
  variables records whether twg trusts the CA without them.
- **The addon** swaps the placeholder for the real token on Atlassian hosts **in whatever form
  twg sends it**: `Authorization: Basic` (email:token, as acli does), `Bearer`, or another
  header. It logs which form it was. The real token and a decoded Basic header are never written
  (credentials are logged as `real`, `placeholder:<name>`, `other`, as Jira's addon does). Per
  request it logs method, host, path, query keys, content type, body size and auth form. For a
  GraphQL request it also logs:
  - `operationName`, and the operation type (query or mutation);
  - persisted-query `extensions` (a hash instead of the query text?);
  - the top-level fields, the query text's length, and a stable hash of the normalized text;
  - the variables' keys, each value classed: an ARI (`ari:cloud:<product>:<cloudId>:<type>/…`
    with the cloud id replaced by `<cloudId>`), an issue key, a cloud id, `<string>`,
    `<number>`;
  - the response's top-level `errors` codes and `extensions` (no data).

  CONNECT hosts tunnelled rather than intercepted are logged too.
- **Block modes** (Jira's): `all` and `non-atlassian`, to see which other hosts (upgrade
  manifests, skills downloads, telemetry) twg can work without. **Refuse mode**: a 403 answer to
  a chosen GraphQL operation in the shape devc-sbx's proxy would send, to see what twg prints to
  the agent.
- **Token handling**: Jira's. Mode 0600 or exit 2, mounted read-only where only root (the proxy)
  can read it, never printed, and a last scan of the output for the token (and for the Bitbucket
  token when given).
- **Output** (default `./twg-capture-<time>/`): `summary.md` (shareable: no site content, no
  ids, no email), `requests.jsonl`, `commands.jsonl`, `transcript.txt` (twg's output, holding
  site data; review before sharing), `help/` (`twg help` and `twg help-map` output, and
  `--help` for every command group driven), `files.txt` (what twg wrote under `~/.config/twg/`
  and elsewhere in the home), `mitmdump.log`.

## What the script drives

Each step is a named command (`GROUP:WHAT`, candidate group names as in Jira's capture).

1. **`setup`**: `twg --version`, `twg doctor`, and a first command with no saved login. Does it
   prompt, refuse, or run on the environment alone? Does it start a background helper (refresh
   timer, upkeep) or download skills?
2. **Reads (always)**:
   - Jira: `workitem get`, `workitem query` (JQL), `workitem search`, board, sprint, filter,
     dashboard and field reads;
   - Confluence: `search query --cql`, `search text`, `space list|get`, `content get|list`,
     comments and attachments list;
   - `resolve` (natural-language references), `people`/`user` lookups, `notifications`,
     `capabilities`, `integrations list`.
3. **Writes (`--writes`)**, on throwaway items labelled `devcsbx-capture-<time>` in `--project`
   and `--space`, all deleted at the end, leftovers named:
   - Jira: `workitem create|update|transition|link|unlink|delete`, `comment create`,
     `worklog add`, `watcher add|remove`, `vote add|remove`, `create-bulk`, `bulk-transition`;
   - Confluence: `content create|update|publish|move|trash|purge`, a comment, a label if twg has
     one.
4. **Enriched (`--enriched`; spends Rovo credits)**: one each of `rovo search`,
   `context jira workitem`, `collaborators`, `work search`, with `--show-cost`. Shows whether
   these work with an API token, and what tells them apart on the wire from free calls.
5. **Bitbucket (`--bitbucket-token-file`)**, reads only: repo list, PR list, PR get, pipeline
   latest. Records its host, auth form, and whether it is REST.
6. **Proxy behaviour**: the block-mode runs and the refuse-mode run above, on one read and one
   write.
7. **Stability**: steps 2 and 3 run again after `twg upgrade --channel beta` (or a second pinned
   version given with `--twg-version`), and the summary diffs operation names and query hashes
   between the two versions.

## What the capture must answer

- **Auth**: the header form, and whether it is the same classic token acli uses. Which commands
  fail with an API token, and what error they give. Same with a scoped token, if that run was
  made.
- **Hosts**: every host per command, including the site host (`*.atlassian.net`), REST paths on
  `api.atlassian.com` besides `/graphql`, upgrade, skills and telemetry hosts. Does twg work with
  `non-atlassian` blocked?
- **Proxy and CA**: does every request go through `HTTPS_PROXY`? Does it trust the CA from
  `NODE_EXTRA_CA_CERTS`, from `SSL_CERT_FILE`, or neither?
- **GraphQL shape**: is the query text sent, or persisted hashes? Is `operationName` present and
  unique per command? Are mutations one per request? What are the top-level fields per command?
  Do the arguments name the site by cloud id or ARIs, so other sites can be refused? Do they name
  the project or space, so a later plan could scope by them?
- **Free vs Enriched**: what marks a billable call in the request (an operation, a field, an
  argument), so the proxy could keep it out.
- **Stability**: how many operations or query hashes changed between the two versions.
- **Refusals**: what twg shows the agent for a 403 on `/graphql`.
- **State**: what twg writes in the home (`~/.config/twg/`), any background process it starts,
  and whether anything it writes would hold a real credential (it should only ever see the
  placeholder).

## Validation

- `capture.sh --help` prints the usage, and the token-file checks give exit 2.
- The host run completes, `summary.md` has a section per step run, and the token scan finds
  nothing.
- After `--writes`, nothing labelled `devcsbx-capture-*` remains in the project or space (the
  script's last check).

## Existing touchpoints

- `devc-sbx/capture/jira/` (`capture.sh`, `run.sh`, `addon.py`, `summarize.py`, `Dockerfile`):
  the model to copy (state file, placeholders, block and refuse modes, token scan).
- `devc-sbx/proxy/catalog/jira.json` and `.plans/archived/devc-sbx-jira-groups.md`: the current
  Jira groups. The summary should map each twg command to the acli-based group it overlaps, if
  any, so the decision can see what twg adds.
- `devc-sbx/proxy/internal/ghapi/graphql.go`: how GitHub GraphQL is judged today. It is the
  reference for what "GraphQL support" would mean in a later plan, not something this plan
  changes.

## Concept boundaries

- **twg vs acli**: both are Atlassian CLIs using the same site and possibly the same token.
  `services.jira` today means acli. Nothing here changes that.
- **Teamwork Graph** is Atlassian's GraphQL gateway (`/graphql` on `api.atlassian.com`). It is
  not GitHub's GraphQL, and `ghapi` code doesn't apply to it as-is.
- **Enriched** is Atlassian's term for Rovo-credit commands. It is not a devc-sbx group.
- **Capture groups** (`GROUP:WHAT`) are working names, not catalog names.

## .gitignore

- `twg-capture-*/` in the root `.gitignore`, beside `jira-capture-*/` (the transcript holds site
  data and the email).
