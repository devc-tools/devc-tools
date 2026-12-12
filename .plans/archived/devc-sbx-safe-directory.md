---
status: done
completed: 2026-12-07
---

# devc-sbx-safe-directory — `safe.directory = *` in the sandbox's system gitconfig

No plan doc: implemented directly. This file holds its write-up, moved from PLAN.md's Completed list when that list was retired.

## Outcome

the user's `git push` in a bind-mode sandbox
on Docker Desktop failed with "detected dubious ownership" (the mount shows the host user's uid;
devc sets `safe.directory` through the git-container-config Feature, devc-sbx had nothing).
`gitconfigText` now writes `[safe] directory = *` into the sandbox's `/etc/gitconfig`.
Reproduced in the dev container (a repo chowned to 501:20, global and system config off: refused
without it, works with the generated file); unit test; 152 passed. README bullet. **Not run
(host):** `git push` from the sandbox after `down`/`up`.
