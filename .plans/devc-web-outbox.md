---
status: pending
---

# devc-web-outbox — placeholder: agents reach devc web from sandboxes

**Status: deferred** (2026-12-10). Not designed; kept so the idea is not lost. **Do not
implement**: an agent given this plan stops and reports that it is a placeholder. Build only if
`task-add` or `show` turn out to be wanted from sandboxes.

devc containers reach devc web through devc-bridge (`task-add` today, `show` as planned in
[devc-show](devc-show.md)), and stay that way. Sandboxes cannot reach the bridge: the proxy
refuses `host.docker.internal`. The idea: the agent writes a request file into a folder inside
its own environment, and devc web, which already execs into every environment, picks it up
(no network, no token, nothing written on the Mac by the environment).

Context: [design/devc-web-sandboxes.md](design/devc-web-sandboxes.md).
