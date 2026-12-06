# devc-sbx-workspace-paths — mount under /workspaces like devc, as an option

Today devc-sbx mounts the folder, its repos, worktrees and frozen git pieces at their own host
paths (`/Users/<you>/…`). devc mirrors projects to `/workspaces/<path under code root>`. Claude
Code keys sessions by working-directory path, so the same project gets different session keys in
the two, and the user's existing sessions and plans use `/workspaces/…`. The user's repos use
relative worktree pointers (`git worktree add --relative-paths` / `worktree.useRelativePaths`),
which work at any mount location.

Decided with the user (2026-12-05): support both layouts. `host` stays the default (least
surprising for others; works with git's default absolute pointers); `workspaces` matches devc
for users who already normalized on it. This also fixes the layout the later devc-web-sandboxes
plan builds on (devc web is to move onto sbx; the user shares `~/.config/devc/.claude` with
sandboxes during the transition, accepting that a sandboxed agent can plant hooks that run in
devc containers until devc web runs everything on sbx).

**Status: draft.** The implementing agent fills in exact touchpoints and contracts from the code
first (as `.plans/devc-sbx-egress-private.md` did), then implements; it may run unattended.

## Running unattended

Go, git and deno here; no Docker, no `gh`. Choices the plan leaves open: decide, record under
"Implementation notes", continue; stop only for something weakening the threat model in
`.plans/design/devc-sbx.md`.

## Checklist

- [ ] Fill in Existing touchpoints and exact Contracts from the current code
- [ ] Config: `paths` in `~/.config/devc-sbx/config.jsonc` (below), validated, defaulted
- [ ] Mount planning in `workspaces` mode: every target (folder, repos, worktrees, frozen git
      pieces, a worktree's primary outside the folder) mapped through devc-core's code-root
      mapping; `workspaceMount`/`workspaceFolder` to match
- [ ] Refusals in `workspaces` mode (below)
- [ ] `status`/`up` summary shows the mode and the mapped path
- [ ] User-devcontainer guards: the "protected targets" set follows the mapped targets
- [ ] README section; design doc decision bullet
- [ ] Tests (unit with the fake runner; e2e gated on `DEVC_SBX_E2E=1` covers one `workspaces` run)

## Contracts (to be made exact)

```jsonc
"paths": {
  "mode": "host",              // "host" (default) | "workspaces"
  "codeRoots": ["~/code"]      // required for "workspaces"; folders mapped to /workspaces/<rel>
}
```

- Mapping is devc's own: reuse `devc-core/workspace_mirror.ts` / `mounts.ts` (`defaultTarget`,
  `longestRootAncestor`) so devc and devc-sbx always agree. devc-sbx keeps its own `codeRoots`
  (it reads no devc config).
- `workspaces` refusals (exit 2, naming the path): the folder is under no code root (list them);
  a worktree or primary pointer (`.git` file `gitdir:`, `worktrees/<n>/gitdir`, `commondir`) is
  absolute — suggest `git worktree repair --relative-paths`; two sources mapping to one target.
- The audit is unchanged (it reads host paths on the host). The clones volume is unchanged.
- Profiles later: `paths` is an ordinary config key; nothing profile-specific.

## Concept boundaries

- devc's "workspace mirror" (`mirrorCodeRoots`) is the mapping being reused; devc-sbx's
  `workspaces` mode is not devc's setting and does not read it.

## Validation

- `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`.
- devc-core `deno task check` / `deno task test` if touched (2 pre-existing failures in this
  container: default_config_test materialized config, git_dirs_test cliWorktreeMounts).

## Host checks (the user)

- `paths.mode: "workspaces"` on a real code folder with relative worktrees: `up`, `pwd` in the
  sandbox is `/workspaces/<rel>`, `claude --resume` lists existing devc-container sessions for
  that project (with the shared Claude home), commit and push from a worktree, clean audit at
  `down`.

## Implementation notes
