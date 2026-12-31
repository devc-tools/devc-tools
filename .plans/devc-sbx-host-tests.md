---
status: in-progress
---

# devc-sbx — host test cases

Checks that need a real host (Docker, a logged-in `gh`, real services) and so were not run where
the code was built. Tick them as you get to them while using the tool; note the date and anything
odd beside a case. Plans that leave host checks add them here.

Run devc-sbx from the checkout (`deno run -A devc-sbx/cli/main.ts …`, written `devc-sbx` below)
unless an installed one is current. `~/.config/devc-sbx/config.jsonc` is "the config".

## Gated e2e

- [ ] `DEVC_SBX_E2E=1 deno task test` in `devc-sbx/cli` (the Claude e2e needs
      `services.claude`; the Jira one the `DEVC_SBX_E2E_JIRA_*` variables): all pass

## Sandbox basics

- [ ] `devc-sbx init --global`, then `devc-sbx init --host --path ~/sbx/t2`, clone repos into
      `~/sbx/t2/mount/`, `cd ~/sbx/t2 && devc-sbx up`: host mode at `/workspaces`, repos and
      worktrees frozen (their `.git/config` and hooks read-only in the sandbox)
- [ ] `workspace.target: "host"` in a host home's config: everything at its own host path
- [ ] A volume sandbox: clone inside, `down`, `up` again: the clone is still there; `devc-sbx rm`
      lists unpushed work and removes the volume
- [ ] Podman as Docker: `up`, `exec`, `down`
- [ ] Changing `agents` on a running sandbox: `up` lists it under `needs build:`; `devc-sbx build`
      applies it

## `devc.jsonc` mounts of git repos (devc-sbx-user-mount-freezes)

- [ ] `devc.jsonc` with
      `"mounts": ["type=bind,source=${localEnv:HOME}/code/other-repo,target=/workspaces/other"]`:
      `devc-sbx up` prints `mount ~/code/other-repo at /workspaces/other · 1 repo frozen` and no
      git repo warning; in the sandbox `echo x >> /workspaces/other/.git/config` is refused
      (read-only file system); commit and push in `/workspaces/other` still work
- [ ] The same with a folder of repos as the source: every repo's `.git/config` read-only
- [ ] The same mount with `,readonly`: no freezes, no `mount` line, no warning
- [ ] `devc-sbx status` shows the `mount` line after `repos:`
- [ ] Relative worktrees, on a terminal, with a target, a repo never given a relative worktree:
      `up` asks `[y/N]`; Enter leaves `.git/config` unchanged, warns, and the next `up` does not
      ask; in the sandbox `git worktree add ../x -b x` fails with "could not write config file";
      the printed commands run on the host make it work without a rebuild
- [ ] The same, answering `y`: the keys are written and `git worktree add` works in the sandbox

## `appPort` (devc-sbx-app-port)

A server for these: `python3 -m http.server 5184 --bind 0.0.0.0` in the sandbox.

- [ ] `"appPort": 5184` in `devc.jsonc`, `up`: `http://localhost:5184` loads on the host; another
      device on the network cannot reach it
- [ ] The same with Vite (`vite --host 0.0.0.0 --port 5184`): hot reload works
- [ ] `"0.0.0.0:5184:5184"`: another device on the network reaches it
- [ ] Change the port and run `up`: the sandbox container's id is unchanged and a program running
      in it survives; no `needs build:`
- [ ] From the sandbox, no way out is added: `curl --noproxy '*' https://example.com` fails, and so
      does connecting to either of the forwarder's addresses (`docker inspect
      devc-sbx-<name>-forward`), on ports 5184 and 20000
- [ ] Another sandbox cannot reach the port directly
- [ ] The host port already in use: a warning, exit 0, no `-forward` container left; free it, `up`:
      the port is open
- [ ] `down` leaves neither the `-int` nor the `-host` network
- [ ] Podman as Docker: the first and last of these

## Credentials and `services`

- [ ] GitHub with no `credential`: `gh auth token` is used (pushes to a listed repo work)
- [ ] GitHub with `"credential": { "source": { "env": "GH_X" } }`: works with `GH_X` set; `up`
      fails with a clear error when it is unset
- [ ] A `file` source with mode 0644: refused with the `chmod 600` command
- [ ] Inside the sandbox, `env`, `/run/devc-sbx/services/*` and `docker inspect` of the sandbox
      show only placeholders (`DEVCSBX_…`), never a real token
- [ ] `devc-sbx policy` on a running sandbox ([devc-sbx-policy-cmd](archived/devc-sbx-policy-cmd.md),
      README § Seeing the policy): the rules come from the running proxy (`docker exec`); every
      configured service with its applied groups; credential sources shown as written; no
      prompt, no keychain or `gh` run
- [ ] `devc-sbx policy jira` and `policy github`: every group, the applied ones marked `✓`; the
      rules read well against acli's and gh's requests; `⚠` notes on `issue.read`, `repo.read`
- [ ] `devc-sbx policy` on a stopped sandbox: `not running` in the heading, the image's rules on
      the policy last applied
- [ ] `devc-sbx policy --config` with Jira configured but never brought up: `{cloudId}` kept,
      the cloud id "not known until devc-sbx up"; `policy jira --config` with no
      `services.jira`: not configured, with how to add it
- [ ] `devc-sbx policy` against a sandbox whose proxy was started before this change: the note
      on stderr, the current image's rules

## Claude (`services.claude`)

- [ ] `claude setup-token` into a 0600 file; `"claude": { "credential": { "source": { "file": … } } }`;
      `up`: `claude` works without `/login`; onboarding, `/status`, `/usage` behave
- [ ] A new token in the file, `up` on the running sandbox: applied live, claude keeps working
- [ ] A Console API key (`sk-ant-api03-`) instead: works; switching kinds lists `needs build:`
- [ ] Without `services.claude`: `up` says each sandbox keeps its own login

## Custom service

- [ ] A bearer-token API (any you have) as a custom service with one `GET` rule: that request
      works through the sandbox's client, another path is refused with `devc-sbx: services.<name>: …`
- [ ] With no `allow`: `services:` line shows `(no access)`; every request on its hosts refused
- [ ] Changing `credential.target.env` on a running sandbox: listed under `needs build:`
- [ ] The placeholder sent in another header than `auth` names: refused

## GitHub API (`gh`)

Config for these: `"allow": ["user.read"]` at the top of `services.github`; a test repo listed
with `push` rules and `"allow": ["repo.read", …]`.

- [ ] `gh auth status`: refused without `user.read`, works with it
- [ ] `gh pr view`, `gh pr list`, `gh issue list`, `gh run list`: work with `repo.read`; refused
      without it
- [ ] `gh pr create`, `gh pr comment`: work with `pr.create`, `pr.comment`
- [ ] `gh pr merge`: refused until `pr.merge` is listed **and** a push rule covers the base
      (`"pushDefaultBranch": { "branch": "main" }` for the default branch)
- [ ] `gh pr merge --delete-branch`: refused without a rule matching the head branch with
      `"delete": true`
- [ ] A PR that adds a file under `.github/workflows/`, `workflows: false`: `gh pr merge` refused
- [ ] `gh release create v0.0.1-test`: needs `release.create` and a `tags` rule matching it;
      `gh release delete --cleanup-tag`: needs a tag rule with `"delete": true`
- [ ] `gh pr list --search "…"` (scoped to the repo) works with `repo.read`; `gh search prs` with
      no `repo:` refused without `search.read`
- [ ] `gh api graphql -f query='{ viewer { repositories(first: 5) { nodes { name } } } }'`: refused
- [ ] A repo not listed: every `gh` API call for it refused
- [ ] Node and PR lookups against real GitHub (only tested against a fake): `gh pr comment`,
      `gh pr review --comment`, resolving a review thread all work on a listed repo

## Jira (`services.jira`)

Needs a machine with Jira access.

- [ ] `allow: ["issue.read"]`: `acli jira workitem search`, `workitem view`, `project list` work
- [ ] No `allow`: `up` does not log acli in; `services:` shows `jira (no access)`; adding
      `issue.read` and `up` logs it in
- [ ] A write (`acli jira workitem comment create`) refused with `issue.read` only (acli prints a
      generic error; the proxy log has the reason)

Groups ([devc-sbx-jira-groups](archived/devc-sbx-jira-groups.md), README § Jira groups). Use a
test project and throwaway work items (`acli jira workitem create --project <KEY> --type Task
--summary 'devc-sbx test'`). For each case: with `allow: ["issue.read", "<group>"]` the command
works; with `allow: ["issue.read"]` alone it is refused (acli's generic error; the proxy log
names the method and path). `up` applies a changed `allow` to a running sandbox.

- [ ] The plan's own check: `allow: ["issue.read", "comment.add"]`: `workitem comment create`
      works, `workitem edit --summary …` is refused; with `issue.delete` absent, `workitem
      delete` is refused
- [ ] `issue.create`: `workitem create`, a sub-task (`--parent`), `create-bulk --from-json`,
      `clone`
- [ ] `issue.edit`: `workitem edit` (summary, `--labels`, `--remove-labels`), `assign`,
      `assign --remove-assignee`; `edit --jql …` refused without `issue.read`
- [ ] `issue.transition`: `workitem transition --status 'In Progress'`
- [ ] `issue.delete`: `workitem delete`, `delete --jql …`
- [ ] `issue.archive`: `workitem archive`, `unarchive`
- [ ] `comment.add`: `workitem comment create`, `comment create --jql …`
- [ ] `comment.edit`: `workitem comment update`, `comment create --edit-last`
- [ ] `comment.delete`: `workitem comment delete`
- [ ] `worklog.add`: `curl` with the stand-in (Basic, user your email), `POST
      …/rest/api/3/issue/<key>/worklog` with `{"timeSpentSeconds": 60}`
- [ ] `worklog.edit`: the same, `PUT …/rest/api/3/issue/<key>/worklog/<id>`
- [ ] `worklog.delete`: the same, `DELETE …/rest/api/3/issue/<key>/worklog/<id>`
- [ ] `issue.edit`'s REST edit ([devc-sbx-jira-rest-edit](archived/devc-sbx-jira-rest-edit.md)): `curl`
      with the stand-in, `PUT …/rest/api/3/issue/<key>` with
      `{"fields": {"<customfield_id>": …}}` returns 204 and the change is in the issue's
      history; `{"update": {"comment": [{"add": {"body": …}}]}}` and `…/issue/archive` are
      refused (403, the reason in the proxy log); without `issue.edit` the first is refused
- [ ] Jira's REST calls in the other groups ([devc-sbx-jira-rest](archived/devc-sbx-jira-rest.md)): with
      `allow: ["issue.read", "issue.create", "issue.transition", "comment.add"]`, `curl` with the
      stand-in as a bearer creates an issue (`POST …/issue`), comments on it, and transitions it
      with `{"transition": {"id": …}, "fields": {"resolution": {"name": "Done"}}}` (a workflow
      with resolution on that transition's screen; Jira answers 400 without); the issue's
      history shows the status **and** the resolution change; the same with `"summary"` in
      `fields` is refused (403, the reason in the response)
- [ ] One REST call per other group: `DELETE …/issue/<key>`, `PUT …/issue/<key>/assignee`,
      `PUT` and `DELETE …/issue/<key>/comment/<id>`, `DELETE …/attachment/<id>`,
      `DELETE …/issue/<key>/watchers?accountId=…`, `POST …/issueLink`, `DELETE …/issueLink/<id>`
- [ ] `attachment.add`: `curl -F file=@x.txt -H 'X-Atlassian-Token: no-check'` to
      `…/rest/api/3/issue/<key>/attachments`
- [ ] `attachment.delete`: `workitem attachment delete`
- [ ] `watcher.delete`: `workitem watcher remove`
- [ ] `link.add`: `workitem link create --out <key> --in <key> --type Blocks`
- [ ] `link.delete`: `workitem link delete --id <id>`
- [ ] A company site (the capture ran on a free personal site): the same paths, no other
      request refused

## Google Cloud (`services.gcloud`) ([devc-sbx-gcloud](archived/devc-sbx-gcloud.md))

Needs a Google account with read access to a project's logs. Run `gcloud auth
application-default login` on the Mac first; config `projects: ["<p>"]`, `allow:
["logging.read"]`.

- [ ] `up` prints `gcloud (1 project, logging.read)`; `gcloud logging read 'severity>=DEFAULT'
      --limit 5` in the sandbox prints entries
- [ ] `gcloud logging read … --project <another project>` is refused (403; the proxy log names
      `"<…>" is not a listed project`); `--organization <id>` is refused
- [ ] `gcloud logging logs list` works; `gcloud logging sinks list` and `gcloud logging sinks
      delete x` are refused
- [ ] `gcloud config list` exits 0 (Resource Manager is not intercepted)
- [ ] An hour or more later, the same `logging read` still works (the proxy minted a new token)
- [ ] `cat /run/devc-sbx/services/gcloud` shows only the stand-in; `gcloud auth
      print-access-token` prints the same
- [ ] Without `logging.read` (`allow: []`, `up`), the read is refused; `services:` shows
      `gcloud (no access)`
- [ ] Artifact Registry ([devc-sbx-gcloud-artifacts](archived/devc-sbx-gcloud-artifacts.md)), with a
      Maven repo you can read in `artifacts` and `artifacts.read` in `allow`, after `devc-sbx
      build`: `curl -sS -o /dev/null -D - -u "oauth2accesstoken:$(cat
      /run/devc-sbx/services/gcloud)" https://<a listed repo>/<path to a .jar>` answers 200 with
      `Devc-Sbx-Credential: injected`. A redirect (302, 307) to a path outside the repo means the
      group's rules need that path too
- [ ] The same `curl` with `-X PUT`, and on a repo that is not listed, is the proxy's 403
- [ ] `gcloud config config-helper --format='json(credential)'` in the sandbox prints the stand-in and
      `"token_expiry": "2099-12-31T23:59:59Z"`
- [ ] A Gradle project using the Artifact Registry plugin compiles with `--refresh-dependencies` and an
      empty `GRADLE_USER_HOME` (`gradle dependencies` is not enough: it can exit 0 with entries
      marked `FAILED`); the proxy log has no refusal on the Maven host
- [ ] A revoked login (`gcloud auth application-default revoke` on the Mac, then `up`): `up` is
      exit 1 with the re-login line

## Cloudflare (`services.cloudflare`) ([devc-sbx-cloudflare](archived/devc-sbx-cloudflare.md))

**What this checks**: wrangler in a sandbox can work on the resources its config lists and nothing
else in the account. Everything here passed against a fake Cloudflare (2026-12-31); nothing has run
against the real one. Background: devc-sbx/README.md § Cloudflare and § Cloudflare groups. The code
that judges requests is `devc-sbx/proxy/internal/cfapi`; the groups are
`devc-sbx/proxy/catalog/cloudflare.json`.

**Who does what.** "Mac" steps run on the user's machine, where Docker, the config and the proxy's
log are. "Sandbox" steps run in the test sandbox: a shell from `devc-sbx exec cf-test`, or an agent
in it. An agent never asks for, reads or prints the real token; the user saves it themselves.

### Setup (Mac)

1. A checkout of this repo that has `devc-sbx/cli/cloudflare.ts`, and devc-sbx run from it (see the
   top of this file). An installed release from before this work (v0.33.0) refuses the config. The
   first `up` builds the proxy image, a minute or two.
2. A Cloudflare API token, one account, **no zone permissions**, saved in
   `~/.config/devc-sbx/cf-test-token` (chmod 600). Permissions: README § Cloudflare, step 1. The
   account needs R2 or Queues only for the optional case at the end.
3. In the Cloudflare dashboard, a KV namespace `other-ns`: the resource the sandbox must not reach.
   Note its ID, and the account ID.
4. `devc-sbx init --volume --path ~/sbx/cf-test`, then add these to
   `~/sbx/cf-test/.devc-sbx/config.jsonc`, keeping its `workspace`:

   ```jsonc
   // The default image has no Node, which wrangler needs.
   "image": "mcr.microsoft.com/devcontainers/javascript-node:22",
   "services": {
     "cloudflare": {
       "credential": { "source": { "file": "~/.config/devc-sbx/cf-test-token" } },
       "account": "<account ID>",
       "allow": ["account.read"],
       "workers": { "sbx-t*": ["worker.deploy", "worker.secret", "worker.tail"] },
       "kv": { "sbx-t-*": ["kv.read", "kv.write", "kv.create"] },
       "pages": { "sbx-t-site": ["pages.create", "pages.deploy"] }
     }
   }
   ```

5. `cd ~/sbx/cf-test && devc-sbx up`. After a later config edit, `devc-sbx up` again applies it live.

The proxy's log, for any refusal: `docker logs devc-sbx-cf-test-proxy 2>&1 | grep '"op":"cloudflare"'`
(its `reason` says what was missing).

### Test project (sandbox)

In `/workspaces/t`: `npm init -y && npm i wrangler@4.177.0` (the version this was built from; try the
latest too). wrangler finds the token and account in its environment: no login.

`wrangler.jsonc` (put in the ID the first `kv namespace create` prints):

```jsonc
{
  "name": "sbx-t",
  "main": "src/index.js",
  "compatibility_date": "2026-01-01",
  "workers_dev": true,
  "assets": { "directory": "public" },
  "kv_namespaces": [{ "binding": "KV", "id": "<ID of sbx-t-a>" }],
  "durable_objects": {
    "bindings": [{ "name": "COUNTER", "class_name": "Counter" }]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["Counter"] }]
}
```

`public/index.html`: any text. `src/index.js`:

```js
import { DurableObject } from 'cloudflare:workers';
export class Counter extends DurableObject {
  async next() {
    const n = ((await this.ctx.storage.get('n')) ?? 0) + 1;
    await this.ctx.storage.put('n', n);
    return n;
  }
}
export default {
  async fetch(_req, env) {
    const n = await env.COUNTER.get(env.COUNTER.idFromName('a')).next();
    console.log('hit', n);
    return Response.json({ n, kv: await env.KV.get('k'), secret: !!env.X });
  },
};
```

A second worker, `/workspaces/t/b`, that uses the first one's Durable Object. `b/src/index.js`:
`export default { fetch: () => new Response('b') };` and `b/wrangler.jsonc`:

```jsonc
{
  "name": "sbx-t-b",
  "main": "src/index.js",
  "compatibility_date": "2026-01-01",
  "workers_dev": false,
  "durable_objects": {
    "bindings": [
      { "name": "COUNTER", "class_name": "Counter", "script_name": "sbx-t" }
    ]
  }
}
```

### Cases, in this order

"Refused" means wrangler prints an error starting `devc-sbx: services.cloudflare:`.

- [ ] Mac: `up` prints `cloudflare (1 worker, 1 kv, 1 pages, account.read)`
- [ ] `npx wrangler whoami` names the account; `echo $CLOUDFLARE_API_TOKEN` starts `DEVCSBX_`
- [ ] `npx wrangler kv namespace create sbx-t-a` works; the same with `nope` is refused
- [ ] `npx wrangler deploy` works. `https://sbx-t.<subdomain>.workers.dev/index.html` shows the
      static page and `/x` answers JSON whose `n` grows with each request
- [ ] `npx wrangler kv key put k v --namespace-id <ID of sbx-t-a> --remote` works, and `/x` shows
      it; on the ID of `other-ns` it is refused, naming `other-ns`
- [ ] With the ID of `other-ns` in `wrangler.jsonc`, `deploy` is refused, naming it. Put the ID back
- [ ] `echo s | npx wrangler secret put X` works (`/x`: `secret` is true)
- [ ] `npx wrangler tail sbx-t --format pretty` shows `hit` for a request made meanwhile (the capture
      connected but never saw a line)
- [ ] Change the code, `deploy`, then `npx wrangler rollback -y`: the old code answers
- [ ] With `"routes": [{ "pattern": "sbx-t.example.com", "custom_domain": true }]` added, `deploy`
      uploads the code, then is refused with the dashboard hint. Remove it
- [ ] `curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN"
      https://api.cloudflare.com/client/v4/zones` is refused
- [ ] Pages: a folder with `pub/index.html` and `functions/api.js`
      (`export const onRequest = () => new Response('f');`). `npx wrangler pages project create
      sbx-t-site --production-branch main`, then `npx wrangler pages deploy pub --project-name
      sbx-t-site --branch main`: the page and `/api` answer
- [ ] Sizes (the capture's were tiny): a few hundred files in `public/`, and a module of some MiB
      imported by the worker: both deploy
- [ ] Deleting, first without the permission: in `wrangler.jsonc` remove `durable_objects` and add
      the migration `{ "tag": "v2", "deleted_classes": ["Counter"] }`; `deploy` is refused, naming
      `worker.delete`. Undo the edit. `npx wrangler delete` is refused too
- [ ] Mac: add `"worker.delete"` to `sbx-t*`, `up`. Deploy `b` (`cd b && npx wrangler deploy`). Back in
      `/workspaces/t`, `npx wrangler delete --force` is refused by the proxy, and plain `npx
      wrangler delete` is refused **by Cloudflare**, as `sbx-t-b` uses its Durable Object. This is
      known only from wrangler's source. If it deletes `sbx-t`, the guard does not hold: record it
      and tell the user
- [ ] `npx wrangler delete` in `b` works; then the `deleted_classes` deploy works; then `npx wrangler
      delete` of `sbx-t` works
- [ ] Optional: the same create, use and refuse-unlisted steps for D1, R2 and queues, with their
      groups added

### When a case fails

A refusal that should have passed: the log's `reason` names the method and path, or the part of the
body, that no rule covers. Then it is a missing path in the catalog, or a missing key or type in
`cfapi/bodies.go`. Something that passed and should not have is a security bug: keep the exact
request, and add it to `cfapi_test.go` with the fix.

### Clean up (Mac)

In the dashboard delete what is left of `sbx-t`, `sbx-t-b`, `sbx-t-site`, `sbx-t-a` and `other-ns`;
revoke the API token; `devc-sbx rm cf-test`; delete `~/sbx/cf-test` and
`~/.config/devc-sbx/cf-test-token`.

## Sandbox homes (devc-sbx-homes, devc-sbx-home-only)

- [ ] `devc-sbx init --volume --path ~/sbx/t1 && cd ~/sbx/t1 && devc-sbx up`: `/workspaces` is a
      volume, `/host` is `~/sbx/t1/mount`; a file written to `/host/x` appears on the Mac
- [ ] A repo cloned into a volume home's `mount/`: frozen at `/host/<repo>` (its `.git/config`
      read-only in the sandbox)
- [ ] `/tmp/h` a host home (`init --host`) whose config adds one repo, `/tmp/h/mount/aaa` a repo:
      `cd /tmp/h/mount/aaa && devc-sbx up` → sandbox `h`, `home: /tmp/h (host; config:
      config.jsonc + .devc-sbx/config.jsonc)`, `mount /tmp/h/mount at /workspaces`;
      `/workspaces/aaa` in the sandbox; `devc-sbx policy` lists both files' repos; `status` from
      `/tmp/h` shows the `home:` line; `ls` shows the home
- [ ] Edit `workspace.mode` after `up`: `status` shows the drift line; `rm` then `up` applies it
- [ ] `devc-sbx up` in `~/Downloads`: exit 2 pointing at `init`; `devc-sbx up ~/x`: exit 2 (no PATH)
- [ ] `up --name h2` in `/tmp/h`: a second sandbox with the same config; bare `status` there
      asks for a name
- [ ] `/tmp/h/.devc-sbx/devc.jsonc` with a `containerEnv` value: it is in the sandbox, over the
      global file's
- [ ] In the sandbox `h`, `mkdir -p /workspaces/x/.devc-sbx`; on the host
      `cd /tmp/h/mount/x && devc-sbx up` → refused (inside a folder the sandbox mounts);
      `cd /tmp/h && devc-sbx up` still works
- [ ] `devc-sbx init --host --path /tmp/h/mount/y` → refused (inside another home)
- [ ] `devc-sbx policy --config` in `/tmp/h`: the layered config's rules

## GitHub profiles and wildcards (devc-sbx-github-profiles)

- [ ] A profile used by two repos (`"o/a": "work"`, `"o/b": { "use": "work", "workflows": true }`):
      `up` prints `services: github (2 repos, …)`; in each, a push to a branch the profile allows
      passes, one it does not is refused with its usual message; `devc-sbx policy github` shows
      `o/a (profile work)`
- [ ] A home's `.devc-sbx/config.jsonc` redefining `work`: `up` and `status` print
      `profile "work" redefined by …/.devc-sbx/config.jsonc`, and the home's rules apply
- [ ] Editing the profile with the sandbox running: `up` reports each repo that uses it in
      `policy updated:` lines, and the new rules apply without a rebuild
- [ ] `"acme/*": "readonly"` with a real org (`readonly` = `{ "allow": ["repo.read"] }`): `git
      clone` of an org repo not listed by name works with the token (a private one included),
      `gh repo view acme/<repo>` works, a push is refused with
      `devc-sbx: acme/<repo> (via acme/*) has no push rules`, and the proxy log line has
      `"via":"acme/*"`
- [ ] An exact entry overriding the pattern for one repo (`"acme/one": { "push": [{ "branch":
      "agent/*" }] }` beside `"acme/*": "readonly"`): pushing `agent/x` to `acme/one` passes;
      the same push to another org repo is refused `(via acme/*)`
- [ ] A repo of another owner under `"acme/*"`: unlisted (`egress` decides), as before

## Installable devc-sbx and the released proxy image ([devc-sbx-install](archived/devc-sbx-install.md))

- [ ] Release dry run (`workflow_dispatch`, `dry_run`): the `release-<tag>` artifact holds the
      four `devc-sbx-<version>-<target>.tar.gz` assets and `install-devc-sbx.sh` (its stamp
      lines `DEVC_RELEASE_VERSION='<tag>'` and `DEVC_DEFAULT_TOOLS='sbx'`); both legs of
      `sandbox-proxy-image` built and smoke-tested their platform and pushed nothing;
      `sandbox-proxy-image-tag` only printed its dry-run line
- [ ] After the first real release: ghcr.io has `devc-sbx-proxy:<v>` (multi-arch, amd64 and
      arm64) beside the per-platform `:<v>-amd64` / `:<v>-arm64`; make the `devc-sbx-proxy`
      package public (the first push creates it private); `docker pull
      ghcr.io/devc-tools/devc-sbx-proxy:<v>` works logged out, on the Mac (arm64) and on an
      amd64 host; `docker run --rm ghcr.io/devc-tools/devc-sbx-proxy:<v> version` prints
      `devc-sbx-proxy <v>`
- [ ] On the Mac: `install-devc-sbx.sh` installs only `devc-sbx` (no `devc`, no `devc-bridge`);
      `devc-sbx --version` prints `devc-sbx <v>`; in a home, `devc-sbx up` prints
      `Pulling the proxy image ghcr.io/devc-tools/devc-sbx-proxy:<v>…`, pulls it and starts the
      sandbox; `devc-sbx policy` works
- [ ] `install.sh` with no `DEVC_TOOLS` installs `devc-sbx` beside `devc` (Mac and Linux)
- [ ] Before a release exists: a locally built binary (`deno task build` in `devc-sbx/cli`) with
      `DEVC_SBX_PROXY_IMAGE=devc-sbx-proxy:dev` (built once from the checkout) starts a sandbox,
      and pulls nothing
- [ ] After an upgrade (a running sandbox from an older release, or from a checkout's
      `devc-sbx-proxy:dev`, then the released binary): `devc-sbx status` and `up` list
      `proxy image is …; the sandbox's proxy runs …` under `needs build:`; `devc-sbx build` moves
      the proxy to the new image and the item is gone

## JSON for programs ([devc-sbx-json-surface](archived/devc-sbx-json-surface.md))

- [ ] `devc-sbx ls --json | jq .` with a running and a stopped sandbox: states and ids right
      (`containerId` the full id `docker ps --no-trunc` shows)
- [ ] `devc-sbx connection <n> | jq .`, then
      `docker exec -u <remoteUser> -w <remoteWorkspaceFolder> <containerId> pwd` works

## devc web sandboxes ([devc-web-sandboxes](archived/devc-web-sandboxes.md))

On the Mac, with `devc-sbx` on `PATH` (or `DEVC_SBX`) and `devc web` running the checkout's
server (`--live-yolo`, or an updated `devc`):

- [ ] A host-mode and a volume-mode sandbox (one running, one stopped) are listed as projects with
      the sandbox mark (title "Runs in a devc-sbx sandbox"); the proxy containers are not
- [ ] **Start sandbox** on the stopped one runs `devc-sbx up --path <home>` in herdr-core session
      `devcd` (the output streams in the page; restarting devc web mid-start keeps following it);
      it then shows as running, its repos listed (volume mode: the workspace's repos and
      `/host`'s)
- [ ] Terminals: a new terminal opens on machine `devc-sbx-<name>` in the repo's folder; devc web
      never adds or updates that machine itself
- [ ] Files: a repo's tree, open, edit and save, Go to file (volume mode too); the home's own
      files list from the host
- [ ] Git: ↑↓ counts, changes to commit, the Commits section, Fetch and Pull, all by the
      sandbox's git (nothing appears under `~/.cache/devc/web/git` for a sandbox repo)
- [ ] PR review works for a repo the proxy allows; for one it doesn't, the review shows the
      proxy's refusal (devc web itself offers every GitHub repo)
- [ ] A commit's files and a file's diff open from the Commits section (volume mode too)
- [ ] **New worktree…** on a repo inside the workspace: from an origin branch (tracks it), a PR
      (its list comes from the sandbox's `gh`) and a local branch; the worktree shows as a card and
      opens terminals; on a host-mode sandbox it also resolves on the host
      (`git -C <home>/mount/<repo>.worktrees/<name> status`); **Delete worktree…** removes it
- [ ] Volume mode: an open file tile follows a change made in the sandbox within ~5 s
- [ ] Push of an allowed branch pushes; a push the proxy refuses (the default branch, a
      workflow change) shows the proxy's refusal as the Push error
- [ ] **Stop sandbox…** runs `devc-sbx down <name>`; it shows as stopped; there is no Remove item
- [ ] Without `devc-sbx` anywhere: no sandbox kind and no error line; with a `devc-sbx` whose
      JSON `version` is newer: one `devc web:` error line and no sandboxes

## A home's `.devcontainer/` and `/sbx-home` ([devc-sbx-home-devcontainer](archived/devc-sbx-home-devcontainer.md))

- [ ] A home with `.devcontainer/devc.jsonc` setting `initializeCommand: ".devcontainer/init.sh"`,
      `postCreateCommand: "/sbx-home/.devcontainer/post-create.sh"` and a local Feature
      `./my-feature`: all three take effect, the post-create after the `agents` Feature's setup
- [ ] In the sandbox: `/sbx-home` is read-only (`touch` fails), shows an edit made on the host
      at once, `/sbx-home/.devc-sbx` and `/sbx-home/mount` are empty and read-only, and
      `/workspaces` is writable as before (host mode; volume mode with `/host`)
- [ ] Opening the home folder in VS Code: no "Reopen in Container" offer
- [ ] An old home: the move message, then `up` works; a sandbox built before this change shows
      `needs build: home mounted at /sbx-home`, and `build` fixes it
- [ ] devc web: a sandbox from a home still shows as a sandbox (not as a devcontainer of the
      home), and a second sandbox from the same home (`up --name`) shows separately

## Agents' access file ([devc-sbx-access-file](archived/devc-sbx-access-file.md))

- [ ] In a built sandbox, `cat /etc/devc-sbx/policy.txt` shows the rules `status` prints; editing
      a repo's rules and running `up` changes what `cat` shows without a rebuild
- [ ] A sandbox built before this change shows `needs build: policy file at
      /etc/devc-sbx/policy.txt`, and `build` fixes it; Claude in the sandbox reads the file when
      asked what it may do

## Proxy image tagged by source ([devc-sbx-proxy-image-by-source](archived/devc-sbx-proxy-image-by-source.md))

- [ ] Release dry run (`workflow_dispatch`, `dry_run`) with the proxy unchanged since the last
      published `:src-…` image: both sandbox-proxy-image legs log `proxy unchanged:
      ghcr.io/devc-tools/devc-sbx-proxy:src-<16> already published` and skip every later step,
      the tag job logs the same, nothing is pushed
- [ ] Release dry run with a proxy change: both architectures build, the smoke test prints
      `devc-sbx-proxy src-<16>`, the label check passes, and every binary leg's
      "devc-sbx embeds the gate's proxy source hash" step passes
- [ ] After the first real release with this change: ghcr.io has `:src-<16>` (multi-arch) and
      `:cache-amd64`/`:cache-arm64`, no `:<version>` for that release; `docker run --rm
      ghcr.io/devc-tools/devc-sbx-proxy:src-<16> version` prints `devc-sbx-proxy src-<16>`;
      `docker image inspect` shows the `devc-sbx.source` label with the full hash
- [ ] A sandbox started on the previous release lists its proxy once after upgrading (under
      `config changed:`, `proxy image …:src-<16> (the sandbox's proxy runs …:<old version>)`, since
      [devc-sbx-proxy-swap](archived/devc-sbx-proxy-swap.md)); after the `up` that replaces it, a
      following release with no proxy change lists nothing and `up` runs no `docker pull`
- [ ] A release that changes the proxy code only: the build log shows the `apk add` layer
      `CACHED` (from `:cache-<arch>`), and a pull on the host downloads only the binary layer

## The installer pulls the proxy image ([devc-sbx-install-pull](archived/devc-sbx-install-pull.md))

- [ ] On the Mac with Docker running, the release's `install.sh` (or `install-devc-sbx.sh`)
      prints `devc-tools: getting the devc-sbx proxy image…` and `proxy image: … (pulled)`;
      running it again prints `(already here)`; the next `devc-sbx up` prints no
      `Pulling the proxy image` line
- [ ] With Docker Desktop quit: the installer prints `devc-tools: Docker is not running; the
      first devc-sbx up downloads the proxy image` and exits 0
- [ ] `DEVC_NO_PULL=1` with Docker running: nothing about the proxy image is printed

## `up` replaces an out-of-date proxy ([devc-sbx-proxy-swap](archived/devc-sbx-proxy-swap.md))

- [ ] On a running sandbox, change the proxy (from a checkout: edit a file under
      `devc-sbx/proxy/`; or install a release that changed it). `devc-sbx status` lists
      `proxy image … (the sandbox's proxy runs …)` under `config changed:`; `devc-sbx up` prints
      `proxy replaced: <old> → <new>`. `docker ps` shows the same sandbox container ID as before
      and a new proxy container; a program running in a Herdr terminal is still running; in the
      sandbox, `git fetch` and `gh api user` work through the new proxy
- [ ] `docker ps -a` after the swap: no `devc-sbx-<name>-proxy-next` left over

## `egress.public` and `egress.private` ([devc-sbx-egress-public-private](archived/devc-sbx-egress-public-private.md))

- [ ] On the VPN, a sandbox with `"egress": { "public": ["*"], "private": ["*.<vpn domain>"] }`:
      `curl` reaches one VPN host on two different ports; `devc-sbx status` shows
      `this machine and local network: only *.<vpn domain>`
- [ ] The same host without the `private` entry: refused with `add "<host>:<port>" to
      egress.private to open it`
- [ ] A config still holding `egress.allow`: `devc-sbx up` exits 2 with `egress.allow: renamed;
      use "public", and "private" for hosts on your VPN or local network`

## Service details and placeholder-only hosts ([devc-sbx-service-details](archived/devc-sbx-service-details.md))

- [ ] A sandbox built before this change lists `needs build: service details at
      /etc/devc-sbx/services`; after `devc-sbx build`, `ls /etc/devc-sbx/services` in the sandbox
      shows `github.txt` and one file per configured service, and `policy.txt` ends with the
      `details` list and has a `token:` row per service
- [ ] With Jira `issue.read` + `issue.edit`: `cat /etc/devc-sbx/services/jira.txt` shows your
      email, site and cloud id, and every rule path with the cloud id; the file's curl example
      returns your Jira user; its `PUT …/issue/<key>` with `{"fields":{"customfield_…":"x"}}`
      edits the field
- [ ] `curl -u <email>:wrong …/rest/api/3/myself` gets `devc-sbx: services.jira: only the
      sandbox's placeholder is accepted here, …`; `curl -sI` with no credential shows
      `devc-sbx-credential: none`, with the stand-in `devc-sbx-credential: injected`
- [ ] `gh api user` works; `curl -H "Authorization: token ghp_x" https://api.github.com/user` is
      refused with the GitHub message; `git fetch` and `git push` still work; acli and Claude
      Code still work
- [ ] Removing `issue.edit` from `allow` and running `devc-sbx up`: `jira.txt` shows `issue.edit`
      unmarked, without a rebuild

## devc web: sandboxes on another machine ([devc-web-remote-sandboxes](archived/devc-web-remote-sandboxes.md))

With `sandboxHosts` naming the machine in `~/.config/devc/config.jsonc`, and `devc web` restarted:

- [ ] Sleep the Mac for a few minutes, wake it: the machine shows as unreachable, then its sandboxes
      and terminals come back with no action; the same with the network dropped
- [ ] After that, `pgrep -af "docker events"` on the machine lists one process, not one per drop
- [ ] In a repo its policy allows: a PR review (files, a thread, a reply) and a Push
- [ ] A logged-in agent there: working, done and blocked show on its card, and an open file follows
      its edit
