---
status: done
completed: 2026-12-06
---

# devc-sbx-config-layout — sandbox settings, then services; `workspace.target`

`~/.config/devc-sbx/config.jsonc` grew key by key (`github`, `egress`, `clones`, `agents`,
`herdr`, `git`, `image`, `unsafe`, `paths`) in the order plans added them. More services are
coming (`claude` from devc-sbx-claude-credential, `jira` later), and devc-sbx-workspace-modes
adds a workspace mode. This plan fixes the file's layout before those land: the sandbox
settings first, then a `services` section with one block per credential-holding service.
`paths` folds into `workspace`, whose target now defaults to `/workspaces`.

Design: `.plans/design/devc-sbx.md`. After devc-sbx-workspace-paths (implemented); before
devc-sbx-workspace-modes and devc-sbx-claude-credential, which are updated to this shape.

**Status: implemented** (2026-12-06). Host checks are the user's (below).

## Decided with the user (2026-12-06)

1. **Layout.** General sandbox settings first, alphabetized (`agents`, `egress`, `git`,
   `herdr`, `image`, `workspace`), except `unsafe`, which goes last among them on purpose (each
   entry weakens the sandbox). Then a `services` section holding per-service blocks: `github`
   first, others alphabetical after (`claude` from devc-sbx-claude-credential, `jira` later).
   Inside a block, keys go in the order a user would set them (e.g. egress `mode`, `private`,
   `allow`, `deny`), not alphabetical. The starter config is rewritten in this order with its
   comments, with section comments (a "Sandbox" and a "Services" heading comment).
2. **`github` moves to `services.github`** (same contents: `repos`, `unlisted`). Services are
   not flattened into top-level settings.
3. **`paths` folds into `workspace`**: `"workspace": { "target": "/workspaces" }`. `target`
   defaults to **`/workspaces`**. This **reverses** devc-sbx-workspace-paths' decision of
   2026-12-05 that the host layout is the default. Allowed values: an absolute path passing the
   existing target validation (reserved roots etc.), or the string `"host"`, meaning the
   host-path layout (the folder at its own path). In this plan `workspace` has only `target`;
   `workspace.mode` (`"bind"` | `"volume"`, `"host"` valid only in bind mode, volume mode at
   `/workspaces` by default) is added by devc-sbx-workspace-modes, updated accordingly.
4. **Old keys are refused, no silent migration**: a top-level `github` is exit 2 saying to move
   it under `services.github`; `paths` is exit 2 saying it is now `workspace.target`. `clones`
   stays as it is (workspace-modes removes it); meanwhile it sits alphabetically among the
   sandbox settings.
5. **Consequence**: with `/workspaces` the default, worktree links must be relative unless
   `"target": "host"`. The refusal for absolute links names the worktree and suggests both
   `git worktree repair --relative-paths` and `"workspace": { "target": "host" }`.

## Checklist

- [x] Config: `SandboxConfig` reordered; `services.github`, `workspace.target`
      (default `/workspaces`, `"host"`); `onlyKeys` lists; old keys refused
- [x] Starter config rewritten in the new order with Sandbox / Services heading comments
- [x] Callers: policy resolution (`config.services.github`), `planWithConfig`
      (`"host"` → no target), `up`/`status` summary lines, `reload`'s closing line
- [x] Refusal messages (absolute links, a git dir outside the folder) name the worktree and
      suggest `"workspace": { "target": "host" }`
- [x] Tests: config (defaults, starter order, old keys, `workspace.target`), commands, folder,
      policy, e2e configs
- [x] README: "The config file" (layout, upgrade note), the `workspace` section, `reload`
- [x] Design doc: config example, decision bullet, mount-layout bullet, Shape line, Sub-plans
- [x] `.plans/PLAN.md` Completed entry

## Existing touchpoints

- `devc-sbx/cli/config.ts` — `SandboxConfig`, `validateConfig` (top-level `onlyKeys`),
  `mountTarget` (the target validation), `RESERVED_TARGET_ROOTS`, `STARTER_CONFIG`.
- `devc-sbx/cli/policy.ts` — `resolvePolicy` reads the GitHub repos and `unlisted`.
- `devc-sbx/cli/commands.ts` — `planWithConfig` (the one place the config's target reaches
  `planFolder`), the `up` and `status` layout lines, `reload`'s "take down and up" line.
- `devc-sbx/cli/folder.ts` — `layoutLine`, `assertRelativePointers`, `chooseLayout` (refusal
  texts). `planFolder`'s `target?: string` API is unchanged (absent = host layout).
- `devc-sbx/cli/user_devcontainer.ts` — `GuardContext.containerFolder` doc comment only.
- Tests: `tests/config_test.ts`, `tests/commands_test.ts`, `tests/folder_test.ts`,
  `tests/policy_test.ts`, `tests/e2e_test.ts`.
- Docs: `devc-sbx/README.md`, `.plans/design/devc-sbx.md`.

## Contracts

### Config (`~/.config/devc-sbx/config.jsonc`)

Top-level keys, in file order: `agents`, `clones`, `egress`, `git`, `herdr`, `image`,
`workspace`, `unsafe`, `services`. Anything else: `config: <key>: unknown key`, exit 2.

```jsonc
"workspace": { "target": "/workspaces" }, // default; or "host"
"services": { "github": { "repos": { … }, "unlisted": "refuse" } }
```

- `workspace` optional; only `target` (others: `config: workspace.<key>: unknown key`).
  `target` absent → `"/workspaces"`. `"host"` → the host layout. Otherwise the existing target
  validation under the key `workspace.target`; a relative value says
  `must be an absolute path or "host"`.
- `services` optional; only `github` for now (others: `config: services.<key>: unknown key`).
  `services.github` has the old `github` block's contents and validation, errors keyed
  `services.github.…` (e.g. `config: services.github.repos["o/r"].workflows: …`).
- Refused old keys, checked before the unknown-key check, exit 2:
  - `config: github: moved; put this block under "services": { "github": { … } } (same contents)`
  - `config: paths: renamed; "paths": { "target": … } is now "workspace": { "target": … } (default "/workspaces"; "host" for the folder at its own path)`
- `SandboxConfig`: `{ agents, clones, egress, git, herdr, image, workspace: { target: string },
  unsafe, services: { github: GitHubService } }` with `GitHubService = { repos, unlisted }`;
  `HOST_TARGET = 'host'` and `DEFAULT_TARGET = '/workspaces'` exported.
- The `egress.deny` refusal for GitHub hosts says `governed by the services.github repo rules`.
- The policy file (`policy.json`) is unchanged: the CLI resolves `services.github` into its
  `github` block. No proxy or schema change.

### Starter config

In the order above, `// ---- Sandbox ----` and `// ---- Services ----` heading comments;
`git`, `image` and `unsafe` commented out as before; `"workspace": { "target": "/workspaces" }`
written out; still validates and equals the defaults (tested, with the key order).

### Summary lines

- `up`: `workspace: the folder is <target> in the sandbox` or
  `workspace: host (the folder is at its own path)` (was `paths: …`).
- `status`: `workspace: …` the same, with the running-sandbox suffix as before.
- `reload`: `Changes to agents, clones, git, herdr, image, workspace, unsafe or the user devcontainer take "down" and "up".`

### Refusals with a target

- Absolute links: `the worktree <checkout>: <file> holds an absolute path (<value>), which does not exist in the sandbox at workspace.target <target>. Run "git worktree repair --relative-paths" in <checkout> (git 2.48+), or set "workspace": { "target": "host" } to mount the folder at its own path`
  (a linked checkout: `the checkout <checkout>: … Make its gitdir: line relative, or set …`).
- Git dir outside the folder: `… with workspace.target <target> only the folder is mounted, … Run "devc-sbx up" in a folder that holds both, or set "workspace": { "target": "host" } to mount the folder at its own path`.

## Concept boundaries

- `workspace.target` (devc-sbx's config) vs devcontainer.json's `workspaceFolder` /
  `workspaceMount` (owned keys refused in the user file) and the devcontainer CLI's
  `--workspace-folder` (the host folder).
- `services.github` (the user's config) vs the policy file's `github` block (resolved, read by
  the proxy; unchanged).
- `"host"` as a target value vs `PathLayout.mode: 'host'` in `folder.ts` (the latter is what the
  former produces).

## Validation

- `cd devc-sbx/cli && deno fmt --check && deno lint && deno task check && deno task test`.

## Host checks (the user)

- Upgrade `~/.config/devc-sbx/config.jsonc`: move the top-level `github` block under
  `"services": { "github": … }`, and replace `"paths": { "target": … }` by
  `"workspace": { "target": … }` (or remove it: `/workspaces` is the default). Before editing,
  `devc-sbx up` refuses the old file with the two messages above. (Or regenerate: move the old
  file aside, `devc-sbx init`, copy the repos in.)
- `up` on `~/code-sbx` with no `workspace` key: `workspace: the folder is /workspaces in the
  sandbox`; `pwd` is `/workspaces`.

## Implementation notes

Implemented 2026-12-06. Choices the decisions left open:

- **Old keys refused before the unknown-key check**, so a config with both `github` and an
  unknown key reports `github` first, with its message.
- **`"host"` is resolved in `planWithConfig`** (to `planFolder`'s absent target);
  `planFolder`'s API and `FolderPlan.layout` are unchanged, so the folder tests' host/target
  comparisons stand.
- **The commands tests' base config is `"workspace": { "target": "host" }`**, keeping the many
  tests that assert host paths meaningful; the default (`/workspaces`) has its own test (no
  `workspace` key), and the clones-path-inside-the-folder test sets `"host"` (under
  `/workspaces` that overlap cannot happen with a host path). The first e2e test (git's
  default absolute worktree links) sets `"host"`; the second now relies on the default.
- **`status` without a valid config** still plans in the host layout and prints no
  `workspace:` line, as before.
- `SandboxConfig`'s fields and `validateConfig`'s order follow the file's order.

Validation run here: in `devc-sbx/cli/`, `deno fmt --check`, `deno lint`, `deno task check`
clean; `deno task test` 113 passed, 0 failed, 2 ignored (the e2e tests). Go untouched (the
policy file is unchanged).

## Outcome

`config.jsonc` reordered: sandbox
settings first, alphabetical (`agents`, `clones`, `egress`, `git`, `herdr`, `image`,
`workspace`) with `unsafe` last on purpose, then `services` (`github` first; `claude`, `jira`
later). `github` moved to `services.github` (same contents); `paths` folded into
`workspace.target`, which now **defaults to `/workspaces`** (reversing workspace-paths' host
default; `"host"` keeps the folder at its own path). Old top-level `github` and `paths` are
exit 2 naming where they went; no silent migration. Absolute worktree links are refused under
a target, naming the worktree and suggesting `git worktree repair --relative-paths` or
`"workspace": { "target": "host" }`. Starter config rewritten with Sandbox/Services headings;
`up`/`status` print `workspace: …`. Deno tests 113 pass (2 e2e ignored). **Still to run by
the user:** upgrade `~/.config/devc-sbx/config.jsonc` (move `github` under `services`; rename
`paths` to `workspace` or remove it) or regenerate it with `init`; then `up` on `~/code-sbx`
with defaults gives `/workspaces`.
