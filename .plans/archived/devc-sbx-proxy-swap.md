---
status: done
depends_on: [devc-sbx-proxy-image-by-source]
completed: 2026-12-16
---

# devc-sbx-proxy-swap — `up` replaces only the proxy of a running sandbox when its image is out of date

When a running sandbox's proxy runs another image than this devc-sbx uses, `up` and `status`
list it under `needs build:`, and `build` replaces both containers. The sandbox container is
then created again, its lifecycle commands run again, and programs running in it are lost.
But the proxy keeps no state of its own: the CA and check clones are in the shared volume, and
the policy and credentials are host files it binds. The sandbox reaches it by its network
alias. So `up` can replace the proxy container alone.

## Decided with the user (2026-12-16)

1. **A proxy image change is applied by `up`, like a policy change.** It is no longer a
   `needs build:` item, except in the two cases below.
2. **The new proxy is created before the old one is removed**, so a bad image or a failed
   create leaves the running sandbox as it was.
3. **Connections in flight drop** during the swap (a second or two). That is accepted and
   documented. Agents' git and `gh` calls fail once and are retried by whoever made them.
4. **Not swapped (they stay `needs build:` items):** a proxy started for the GitHub API capture
   pass (`devc-sbx.capture` label), and a new image whose CA certificate differs from the one
   the sandbox trusts (`paths.caCert`). The CA lives in the shared volume, so this should never
   happen, but a sandbox must never be given a proxy it does not trust.

## Contracts

### When `up` swaps

On a running sandbox (`converge`), after the policy and credential files are written and before
the Herdr step, when [devc-sbx-proxy-image-by-source](devc-sbx-proxy-image-by-source.md)'s
`proxyImageItem` would give an item, the proxy has no `devc-sbx.capture` label, and the CA
check passes:

1. Get the image as `start` does (`ensureProxyImage`: pull when missing, or build the local
   one). Its existing stderr line (`Pulling the proxy image <ref>…`) stays.
2. Read the new image's CA with the same `ca-cert` run `start` uses. If it differs from
   `paths.caCert`, do not swap: the `needs build:` item is
   `proxy image is <wanted ref>; its CA differs from the sandbox's`.
3. Remove a leftover `devc-sbx-<name>-proxy-next` if there is one (`docker rm -f`, ignoring
   "no such container").
4. `docker create` the new proxy as `devc-sbx-<name>-proxy-next`. Its arguments are exactly
   `start`'s `docker run -d` arguments for the proxy (labels, network and alias, user, volume,
   binds, command line, `--listen-net` from the internal network's subnets as read now). The
   only differences are `create` for `run -d` and the name. Factor the argument list into one
   function both use, so they cannot drift.
5. `docker rm -f` the old proxy; `docker rename` the new one to `devc-sbx-<name>-proxy`;
   `docker start` it; `docker network connect bridge devc-sbx-<name>-proxy` (as `start` does).
6. No SIGHUP afterwards: the new process reads the files at start.

Output, among the `policy updated:` lines, after them:

```
proxy replaced: <old ref> → <new ref>
```

Failures:

- Steps 1–4 fail: exit 1, `devc-sbx: could not prepare the new proxy (<reason>); the running
  one is unchanged`. The `-next` container is removed if it was created.
- Step 5 or later fails: exit 1, `devc-sbx: the sandbox has no working proxy (<reason>); run
  "devc-sbx build <name>"`, with the command as `commandFor` writes it.

### Leftover `-next` containers

A container named `devc-sbx-<name>-proxy-next` carries the proxy's labels, so while it exists,
listing a sandbox's containers by label sees two proxies. Every place that picks a sandbox's
proxy by role (`byRole` and the listing behind `ls`, `status` and `up`) ignores a container
whose name ends in `-proxy-next`. `rm` removes it with the rest (it already removes by label).

### `status`

A proxy image that `up` would swap is shown under `config changed:` (not `needs build:`) as

```
proxy image <wanted ref> (the sandbox's proxy runs <running ref>)
```

and counts as a change for the existing hint (`apply the policy change(s)`). The two cases `up`
does not swap stay under `needs build:` with their item text. `status` reads the CA only when
the wanted image is already present (`docker image inspect`). It never pulls: when the image is
absent, the line is shown under `config changed:`.

### What does not change

`build` still replaces both containers. `applied.json` records nothing about the proxy image.
`down`, `rm` and a stopped sandbox's start are unchanged.

## Checklist

- [x] The proxy's create arguments in one function, used by `start` (`run -d`) and the swap
      (`create`)
- [x] The swap in `converge`, in the order above, with its output line and both failure
      messages
- [x] The capture-proxy and CA cases stay `needs build:` items
- [x] `-proxy-next` ignored when picking a sandbox's proxy
- [x] `status`: the swappable case under `config changed:`
- [x] README: "`up` on a running sandbox" gains the proxy swap; the "Install" paragraph about
      upgrades says the next `up` moves a running sandbox to the new proxy (no `build`);
      `.plans/design/devc-sbx-cli-surface.md`, its `up` on a running sandbox example
- [x] Host checks added to `.plans/devc-sbx-host-tests.md`
- [x] Tests (below)

## Validation

From `devc-sbx/cli`.

- [x] `deno task check`, `deno lint` and `deno task test` pass
- [x] A swap test (fake runner): a running sandbox whose proxy's source label differs. `up`
      runs, in order, `docker create` with `start`'s proxy arguments except `create` and the
      `-proxy-next` name (assert the argument lists are equal after that substitution),
      `rm -f` of the old proxy, `rename`, `start`, `network connect bridge`. It sends no
      `kill -s HUP`, prints `proxy replaced: <old> → <new>`, prints no `needs build:`, and
      exits 0
- [x] A swap with a policy change in the same `up`: the policy lines, then the swap line; the
      new proxy is created after `policy.json` is written; no HUP
- [x] Failure tests: `create` fails → exit 1 with the "running one is unchanged" message, the
      old proxy never removed; `start` fails → exit 1 with the `build` message
- [x] A capture proxy and a CA mismatch: no create or rm; the `needs build:` item as specified
- [x] A leftover `devc-sbx-<name>-proxy-next` container in `docker ps`: `status` and `ls` show
      the real proxy, and a swap removes the leftover first
- [x] `status` on a sandbox `up` would swap: the line under `config changed:`, no
      `needs build:` for it, no pull
- [x] `deno fmt --check` on touched files; `deno task plans check` (repo root) passes
- [~] Host check (deferrable): on a running sandbox, change the proxy (a local checkout:
  edit a proxy source file; or a new release), run `up`: the swap line, the sandbox
  container's ID unchanged (`docker ps`), a program running in it (a Herdr terminal) still
  running, and `git fetch` and `gh api user` working through the new proxy

## Relevant Files

- `devc-sbx/cli/commands.ts` — the shared proxy arguments, `converge`, `status`, `byRole` and
  the container listing, `proxyImageItem`
- `devc-sbx/cli/docker.ts` — `create`, `rename`, `start` if the existing helpers do not cover
  them
- `devc-sbx/cli/tests/commands_test.ts`
- `devc-sbx/README.md`
- `.plans/design/devc-sbx-cli-surface.md`
- `.plans/devc-sbx-host-tests.md`

## Outcome

Built as specified. `start`'s proxy arguments live in `proxyContainerArgs` (used by `run -d` and
the swap's `create`), and its CA read in `readProxyCa`. On a running sandbox, `converge` checks
`proxyImageDrift` after writing policy.json and secrets/: a capture proxy stays a `needs build:`
item; otherwise `swapProxy` gets the image (`ensureProxyImage`), compares its CA with
`paths.caCert` (a difference is the `its CA differs` build item), removes a leftover `-proxy-next`
(`Docker.removeIfExists`), creates `devc-sbx-<name>-proxy-next`, then `rm -f` the old proxy,
`rename`, `start`, `network connect bridge`, and prints `proxy replaced: <old> → <new>`; no
SIGHUP after a swap. A failure before the old proxy is removed HUPs it when files were written
(so it applies them) and reports "the running one is unchanged"; a later failure points at
`build`. `byRole` ignores `-proxy-next`, which covers `ls`, `status` and `up`. `status` lists a
swappable proxy under `config changed:` (counting for the `up` hint), reads the CA only from an
image already present, and never pulls. Verified here: unit tests with the fake runner. Not run:
the host check (listed in [devc-sbx-host-tests.md](../devc-sbx-host-tests.md)).
