---
status: done
completed: 2026-12-07
---

# devc-sbx-placeholders-upper-case — placeholders are `DEVCSBX_` + 40 base62

No plan doc: implemented directly. This file holds its write-up, moved from PLAN.md's Completed list when that list was retired.

## Outcome

new stand-ins are `DEVCSBX_` + 40
base62 (`sk-ant-oat01-DEVCSBX_…` for Claude), so they are told from real tokens at a glance. The
CLI (`PLACEHOLDER_RE`, `CLAUDE_PLACEHOLDER_RE`), the proxy (`placeholderRe`,
`anthropicPlaceholderRe`) and `policy.schema.json` accept `DEVCSBX_` or `devcsbx_`, so a
sandbox started before still reloads; mixed case is refused. `deno task check`/`test` (152
passed). **Not run:** `go test ./...` in devc-sbx/proxy (no Go in the dev container; the new
`TestPlaceholderCase`); host: `up` rebuilds the proxy image and shows `DEVCSBX_` stand-ins;
`reload` on a sandbox still holding a `devcsbx_` one. The jira capture script keeps its own
`devcsbx_` markers.
