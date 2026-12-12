<!-- Hand-written. `plans index` embeds everything below the H1 into PLAN.md. -->

# Standing rules

### Plans

- **PLAN.md, DEFERRED.md and archived/INDEX.md are generated.** Change a plan's state in its
  frontmatter (`status`, `depends_on`, `completed`) and checkboxes, then run
  `deno task plans index`; `deno task plans check` is the contract. Usage and the contract:
  the header of [plans.mjs](plans.mjs) (it also runs on Node: `node .plans/plans.mjs …`).
- **Checkboxes:** `[ ]` open, `[x]` done, `[~]` deferred (done for now, still outstanding),
  `[-]` waived (`— waived: reason`). A plan is done, and can be archived, only with no `[ ]`
  left: `deno task plans defer <slug>` turns what is left into `[~]` and marks it done;
  `deno task plans archive <slug>` moves it and fixes links.
- **Deferred items** stay on their line in the plan and are listed below under Deferred
  checks (newest 5 plans item by item, 10 more as counts) and all in
  [DEFERRED.md](DEFERRED.md); `deno task plans deferred [--older-than 90d]` prints them with
  file and line. To clear one, edit it in the plan to `[x]` or `[-] … — waived: reason` and
  run `deno task plans index`. A `[~]` never fails `check`, however old.
- **Reading archived plans:** they are history, not current behavior. Each ends with an
  `## Outcome` saying what was built. In particular, plans named `devc-tui-*` describe the
  predecessor tool in `devc-tui/`, which became `devc/` — its config dir is `~/.config/devc/`,
  it no longer mirrors selections into a `.code-workspace`, and the sidebar/step wizard those
  plans built has been replaced (see `.plans/design/wizard/` for the current screens). Current
  behavior lives in `.plans/design/devc-design.md` and `devc/README.md`.
- **Deferred checks and the runbook:** `docs/maintainers/manual-verification.md` is the how-to
  for the release-side manual checks; the deferred list is what is still outstanding.
- **Host checks for devc-sbx** are gathered in
  [devc-sbx-host-tests.md](devc-sbx-host-tests.md); plans that leave host checks add them
  there.

### Feature work

The conventions every Feature plan has inherited, kept because they still bind new ones. The
baseline-splitting plans they were written to introduce are all complete and archived. Read
[design/devc-feature-split.md](design/devc-feature-split.md) first: it settles, once, which
pieces **can** be a Feature (a Feature can declare no `initializeCommand`, no read-only
mount, and no string mount).

- **A Feature with a host-coupled half is still not devc-only.** A host bind
  mount and an `initializeCommand` belong to the **consumer's
  `devcontainer.json`**, which every devcontainer project has; devc is one
  consumer and writes those lines for you. `devc-bridge` works exactly this way
  (it declares no mounts; non-devc projects copy one line from its README).
  Hence the rule every plan proves with a scenario: **`"<feature>": {}` must
  install cleanly and do something useful**, and no option may default to a
  devc path.
- **Copy, don't move.** A plan that extracts something out of `devc-core/default/`
  leaves it running exactly as it does today. A baseline referencing an
  unpublished `ghcr.io` ref breaks every `devc up` — the failure
  [devc-bridge-feature](archived/devc-bridge-feature.md) already had to reverse
  once. The swap onto the published Features has landed
  ([devc-swap-baseline-features](archived/devc-swap-baseline-features.md)), but the rule
  still holds for anything not yet swapped.
- **A new Feature starts at its own `0.1.0`**, not the repo's version —
  [feature-independent-versions](archived/feature-independent-versions.md)
  unpinned Features from the `v*` tag. Bump a Feature's `version` in the commit
  that changes it; a push to `main` under `features/` publishes it from its own
  matrix job, gated by `features/PUBLISH_ALLOWLIST.txt`.
- **Adding a Feature is just adding a directory.**
  [features-collection](archived/features-collection.md) made `features/` a real
  collection: no edit to `publish-feature.yml`, and `features/README.md` gains a
  row.
- **Break a Feature before devc consumes it, not after.** Once devc's bundled
  config declares a Feature at the floating `:0` tag and that config is baked
  into a released binary, `:0` floats forward into every already-shipped binary
  on its users' next container create — so a breaking change then needs a
  coordinated release or a deprecation window. `agents` `0.2.0` took this window;
  [feature-git-container-config-fixed-identity](archived/feature-git-container-config-fixed-identity.md)
  was sequenced to take it too.
