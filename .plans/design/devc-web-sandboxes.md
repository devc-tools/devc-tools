# devc web on devc-sbx — design

How devc web shows and drives devc-sbx sandboxes, and what that changes in devc, devc-core,
devc-sbx and devc-bridge. Decided with the user 2026-12-10. The plans that build it are listed
at the end, in the order to build them.

## Decisions

1. **devc-sbx stays standalone, and is installable.** It ships as a compiled binary with its own
   installer, and devc-tools' installer includes it (devc-sbx-install). It never needs devc, devc web or devc-desktop installed, and
   never imports from `devc/`. devc web uses devc-sbx **as a program** (`devc-sbx …` and its
   JSON output), never as a library: devc never requires devc-sbx. devc web shows sandboxes when
   devc-sbx can be found and shows none, without an error, when it can't.
   - Why a program and not a library: one implementation owns devc-sbx's state
     (`~/.cache/devc-sbx/<name>/`, records, `applied.json`). A devc binary that bundled devc-sbx
     code would be a second copy, of possibly another version, writing the same state; devc-sbx
     refuses records an older version made.
2. **No proxy at the devc-core level.** The proxy is devc-sbx's; devc-core never learns about
   sandboxes, the proxy or devc-bridge's GitHub path. Which GitHub path a project uses is the
   choice of its devc web environment kind (`PrBackend` and Push per kind), not of whoever starts
   the container.
3. **The dependency graph is one-way:** devc → devc-core; devc-sbx → devc-core; both → the
   shared `devcontainer-selfexec/` module; devc web → `devc-sbx` (the program, optional).
   `devcontainer_selfexec.ts` is Deno-only (`Deno.execPath`, `deno compile`, an `npm:`
   specifier), so it cannot live in devc-core, which is runtime-neutral and published to npm
   (its `portability-check` refuses `Deno.` and `jsr:`); it is not devc's either. It moves to a
   top-level module, as `version-info/` is.
4. **devc-core is not split now.** devc-sbx uses a few hundred lines of it directly (merge,
   substitution, mount checks, exec argv, posix, errors, two key lists), but `overlay.ts` and
   `container.ts` pull in most of core. A split into a small devcontainer base and devc's own
   layer is the right shape later; it is not needed for anything below. Copying the code into
   devc-sbx is ruled out: devc-sbx promises devc's merge, and copies would drift.
5. **Herdr through herdr-core (`hc`) everywhere**, not only for sandboxes: devc web and
   devc-desktop talk to the Mac's own herdr-core, and every environment is an `hc` machine
   (`--via` a command that execs into it). This removes the per-environment Herdr plumbing
   (finding `herdr` in a container, starting `herdr server` there, relaying its API over
   `docker exec`) and gives sandboxes terminals for free. A survey of herdr-core's API comes first.
6. **devc-bridge stays for devc containers, as it is.** Nothing is removed from it. Where it
   cannot reach (sandboxes; host projects have no bridge either), devc web provides the same
   feature its own way:
   - keep-awake: devc web runs `caffeinate` on the Mac from the agent status it already
     receives (for every kind; a second `caffeinate` beside the bridge's is harmless). The
     bridge's keep-awake stays because it works without devc web running.
   - `task-add` and `show`: an outbox inside the environment that devc web reads over its exec
     path (no network, no token; works in volume mode). Whether devc containers also move to it
     is devc-web-outbox's D0.
     Removing the bridge is not planned.
7. **Sandboxes get GitHub through the proxy only.** PR review runs the same `gh-pr-*` recipes in
   the sandbox with its own `gh` (placeholder token; the proxy's `allow` groups decide); Push is
   `git push` in the sandbox (the proxy's push, tag and workflow rules decide). devc web adds no
   gate of its own.
8. **Git status for sandboxes is read in the sandbox**, in both modes: one path, works in volume
   mode, and keeps devc-sbx's rule that the host does not run git in `mount/`.

## What devc web needs from devc-sbx

All through the `devc-sbx` program:

| Need                                                          | How                                                                           |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| The sandboxes: name, mode, home, folder, state, container id  | `devc-sbx ls --json`                                                          |
| How to exec into a running one, and the GitHub repos it lists | `devc-sbx connection [--name NAME]` (JSON)                                    |
| Start, stop, rebuild                                          | `devc-sbx up --path HOME`, `devc-sbx down NAME`, `devc-sbx build --path HOME` |
| Terminals                                                     | herdr-core machine `devc-sbx-<name>` (devc-sbx already adds it)               |

devc web builds exec argv from the connection JSON with devc-core's `dockerExecArgv`, so it
reaches a sandbox exactly as `devc-sbx exec` does (the single connection path rule).

## Shape

```
devc web (on the Mac)
 ├─ ContainerSource  (devcontainer.local_folder label)  → devc-bridge PrBackend / gh-push
 ├─ HostSource       (projects on this machine)         → host gh PrBackend
 └─ SandboxSource    (devc-sbx.role=sandbox label; devc-sbx ls/connection)
                                                       → in-sandbox gh PrBackend / git push
 ├─ terminals: the Mac's herdr-core, one machine per environment
 ├─ keep-awake: caffeinate while any agent works (leader server only)
 └─ outbox: task-add / show requests read from each environment over exec
```

## Build order

| # | Plan                                                               | Ready                         |
| - | ------------------------------------------------------------------ | ----------------------------- |
| 1 | [shared-devcontainer-selfexec](../shared-devcontainer-selfexec.md) | yes                           |
| 2 | [devc-sbx-json-surface](../devc-sbx-json-surface.md)               | yes                           |
| 3 | [core-git-files-split](../core-git-files-split.md)                 | yes                           |
| 4 | [devc-web-host-keepawake](../devc-web-host-keepawake.md)           | yes                           |
| 5 | [devc-sbx-install](../devc-sbx-install.md)                         | yes (defaults D1–D3), after 1 |
| 6 | [herdr-core-api-survey](../herdr-core-api-survey.md)               | on the Mac, with the user     |
| 7 | [devc-web-hc](../devc-web-hc.md)                                   | after 6                       |
| 8 | [devc-web-sandboxes](../devc-web-sandboxes.md)                     | after 2, 5 and 7              |
| 9 | [devc-web-outbox](../devc-web-outbox.md)                           | decisions open                |

1–5 do not depend on the survey, so they can be built while it waits for the Mac (5 after 1,
whose module it compiles).
