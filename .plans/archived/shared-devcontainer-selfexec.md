---
status: done
completed: 2026-12-10
---

# shared-devcontainer-selfexec — the embedded devcontainer CLI runner in its own module

`devc/devcontainer_selfexec.ts` (the `DevcontainerRunner` that re-execs the running binary with
`__devcontainer` so a `deno compile` binary carries the devcontainer CLI) moves to a top-level
module, `devcontainer-selfexec/devcontainer_selfexec.ts`, beside `version-info/`. devc and
devc-sbx both import it from there, and devc-sbx no longer imports anything from `devc/`.

It does not go into devc-core: core is runtime-neutral and published to npm, and its
`portability-check` (`devc-core/package.json`) refuses `Deno.` and `jsr:`, which this module is
made of.

Design: [design/devc-web-sandboxes.md](../design/devc-web-sandboxes.md) (decision 3).

**Status: ready** (2026-12-10).

## Checklist

- [x] `git mv devc/devcontainer_selfexec.ts devcontainer-selfexec/devcontainer_selfexec.ts`;
      contents unchanged except comments that name its old path
- [x] devc's importers use the new path: `devc/main.ts`, `devc/container.ts`, `devc/herdr.ts`,
      `devc/web/host_starts.ts`, `devc/web/project_control.ts`,
      `devc/tests/devcontainer_selfexec_test.ts`, `devc/tests/permission_parity_test.ts`
- [x] devc-sbx's importers use the new path: `devc-sbx/cli/commands.ts`, `devc-sbx/cli/main.ts`,
      `devc-sbx/cli/tests/e2e_test.ts`
- [x] `devc/deno.json` `check` task: `devcontainer_selfexec.ts` →
      `../devcontainer-selfexec/devcontainer_selfexec.ts`
- [x] Comments naming `devc/devcontainer_selfexec.ts` point at the new path:
      `devc-core/devcontainer.ts`, `devc-core/README.md`, `scripts/bash_aliases.sh`,
      `devc-sbx/cli/deno.json`, `features/*/test/run-features-test.sh` (12 files, one line each),
      `.plans/design/devc-design.md`
- [x] Validation passes

## Existing touchpoints

- `devc/devcontainer_selfexec.ts` — exports `DEVCONTAINER_SUBCOMMAND`, `SelfExecRuntime`,
  `devcontainerArgv`, `currentRuntime`, `selfExecDevcontainerRunner`,
  `runEmbeddedDevcontainerCli`. Imports `jsr:@std/path`, `@devc-tools/core/devcontainer.ts`
  (type only) and, dynamically, `npm:@devcontainers/cli/devcontainer.js`.
- `version-info/` — the precedent for a top-level folder of plain `.ts` files with no
  `deno.json`, imported by relative path from several packages (it has no imports of its own).
- `devc-sbx/cli/deno.json` — already maps this module's specifiers (`jsr:@std/path`,
  `@devc-tools/core/`, `npm:@devcontainers/cli`) because devc-sbx imports it across packages
  today: the proof that a module outside a package resolves through the importer's map.

## Contracts

- Path: `devcontainer-selfexec/devcontainer_selfexec.ts` at the repo root. No `deno.json` in the
  folder: its bare and `jsr:`/`npm:` specifiers resolve through the importing package's import
  map, as they do for devc-sbx's import of it today. Both `devc/deno.json` and `devc-sbx/cli/deno.json` already map
  `jsr:@std/path`, `@devc-tools/core/` and `npm:@devcontainers/cli`; keep them.
- Exports and behavior unchanged (same names, same signatures).
- After this plan, `grep -rn "\.\./devc/" devc-sbx/` finds nothing.

## Concept boundaries

- **`devcontainer-selfexec/`** is not `devc-core`: it is the Deno delivery of the devcontainer
  CLI, not container logic. devc-core's own `nodeDevcontainerRunner` (Node, `node_modules`) stays
  where it is.
- `devc/herdr.ts` imports only the `SelfExecRuntime` type; its own `sidecarArgv` stays in devc.

## Validation

- In `devc/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`.
- At the repo root: `deno fmt --check devcontainer-selfexec/` and
  `deno lint devcontainer-selfexec/`.
- In `devc-sbx/cli/`: `deno fmt --check`, `deno lint`, `deno task check`, `deno task test`.
- In `devc-core/`: `deno task check`, `npm run portability-check` (unchanged, still passes).
- In `devc/`: `deno task build`, then `./devc __devcontainer --version` prints the pinned
  devcontainer CLI version (`0.88.0`) — the compiled binary still embeds and runs it (the
  binary is gitignored).
- `grep -rn "devc/devcontainer_selfexec" --exclude-dir=archived --exclude-dir=node_modules .`
  finds nothing outside `.plans/PLAN.md`'s history entries.

## Outcome

the
embedded devcontainer CLI runner (`DevcontainerRunner` re-execing the binary with
`__devcontainer`) moved from `devc/devcontainer_selfexec.ts` to a top-level
`devcontainer-selfexec/devcontainer_selfexec.ts`, beside `version-info/`, with no `deno.json`
of its own (specifiers resolve through the importer's map). Not devc-core: it is Deno-only.
devc and devc-sbx import it from there; devc-sbx no longer imports from `devc/`. Exports
unchanged; comments naming the old path updated. No host checks.
