# plans — plan state for `.plans/`

The plans' markdown files are the store. This script owns what is derived from them (the
index files) and the operations that touch several files at once; `check` is the contract.
Run it from anywhere in the repo:

```sh
deno task plans index                       # regenerate the index files
deno task plans check                       # the contract; CI runs it
deno task plans defer <slug>                # [ ] → [~], status: done, completed: today
deno task plans archive <slug>              # move to archived/, fix links to and from it
deno task plans deferred [--older-than 90d] # list deferred items (read-only)
```

## A plan's state

Each plan (`.plans/<slug>.md`, or `.plans/archived/<slug>.md` once archived) starts with:

```markdown
---
status: in-progress
depends_on: [devc-web-git-fetch]
completed: 2026-12-11
---

# <slug> — one line on what it does
```

`status` is one of `pending`, `ready`, `in-progress`, `done`. `depends_on` (optional) names
plans that must be done first. `completed` is set on done plans only.

- `pending`: not ready to implement (design or decisions open). `ready`: designed; it shows
  under **Ready** once every `depends_on` plan is done, else under **Blocked**.
- The H1's text after `<slug> —` is the plan's one-line summary in every index.
- Checkboxes: `[ ]` open, `[x]` done, `[~]` deferred (done for now; listed under Deferred
  checks), `[-]` waived (write `— waived: reason`). A done plan has no `[ ]` left; dependents
  unblock when a plan is done, deferred items notwithstanding.
- Only `status`, `depends_on` and `completed` are allowed; everything else is the plan's prose.

## Generated files — never edit by hand

- `.plans/PLAN.md`: open plans (in progress, ready, blocked, pending), the standing rules
  (embedded from `.plans/STANDING.md`, which is hand-written), the newest deferred checks, and
  the most recently done plans.
- `.plans/DEFERRED.md`: every `[~]` item, newest plan first.
- `.plans/archived/INDEX.md`: every done plan, newest first.

Output depends only on the files (dates come from frontmatter, never git), so it is the same
on any clone. Upper-case file names in `.plans/` are never plans.

## `check`

Fails on: a stale or hand-edited generated file; a plan without frontmatter, with an unknown
key or status, or with `completed` missing or malformed on a done plan (or present on one
that is not); an archived plan that is not done; a done plan with `[ ]` left; a `depends_on`
naming no plan, or a cycle; a broken relative link in any plan, `STANDING.md` or generated
file. Age never fails it. It runs from `tests/workflow_guards_test.sh`.

Tests: `deno test -A scripts/plans/`.

## Portability

The tool knows only `.plans/`: plans at its top level and in `archived/`, `STANDING.md`, and
the three generated files. It checks nothing else, so a project's design docs and other
folders can live wherever it likes (`archive` still fixes links to a moved plan in any
markdown under `.plans/`). Project-specific wording belongs in `STANDING.md`, never in the
tool. Messages say `plans <command>`; this repo runs it as `deno task plans <command>`.
