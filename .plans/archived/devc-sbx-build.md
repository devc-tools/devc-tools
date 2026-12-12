---
status: done
completed: 2026-12-07
---

# devc-sbx-build — `devc-sbx build` replaces a running sandbox

No plan doc: implemented directly. This file holds its write-up, moved from PLAN.md's Completed list when that list was retired.

## Outcome

`devc-sbx build [folder] [--max-repos N]` is `up`
that replaces a running sandbox instead of stopping at "already up" (devc's `build` name and
meaning). It reads the credentials before removing anything, so a failure there leaves the
running sandbox; volumes and the network are kept. Every "down and up" hint in messages and the
README now says `devc-sbx build`. Tests: build replaces a running sandbox (token read before
`docker rm`), a credential failure removes nothing, `parseArgs`; 154 passed. **Not run
(host):** `devc-sbx build` on a running sandbox.
