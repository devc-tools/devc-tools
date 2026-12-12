---
status: done
completed: 2026-12-07
---

# devc-sbx: update the Herdr machine automatically on `up`

**Complete (2026-12-07); the rebuild check passed on the host; the other two host checks not run.** Every `down`/`up` recreates the sandbox without herdr-core in it, so
the user must run `hc machine update <name>` after each one. `up` should do that itself when the
sandbox is already added to the user's `hc`; the first `hc machine add` stays an opt-in.

This reverses one decision of [devc-sbx-herdr-core](devc-sbx-herdr-core.md) ("`up`
never runs `hc`"), at the user's request (2026-12-07): `up` now runs `hc machine ls` and
`hc machine update` on the host. It still never runs `hc machine add`.

## Step 0: capture (the user, on the Mac)

The herdr-core docs (`docs/machines.md`, `docs/commands.md`, master) give `hc machine ls [--json]`
and `hc machine update <MACHINE>` but no JSON fields, no exit codes, and nothing on `update` with
the local core stopped or the machine unreachable. Before implementing, record here:

```sh
hc machine ls --json; echo "exit=$?"
hc machine ls --json no-such-machine 2>&1; echo "exit=$?"
# right after devc-sbx down && devc-sbx up, before any update:
hc machine update <name>; echo "exit=$?"
```

Settle from it: the JSON's shape (top-level array or object; the name field; whether the `--via`
command is present, and under what key); exit codes; what `update` prints on success.

**Captured (hc 0.1.23, the user's Mac, 2026-12-07):**

- `hc machine ls --json` exits 0 with an object: `{"machines":[{...}]}`. Each entry has `name`,
  `via` (boolean: `true` for a `--via` machine), `target` (for a `--via` machine, the `--via`
  command exactly as given, unquoted), `state` (`unreachable` right after a rebuild), `why`, `host`,
  `id`, `version`, and others.
- `hc machine ls --json <extra>` is a usage error: exit 2, JSON `{"error":{...}}` on stdout.
- `hc machine update <name>` right after a rebuild exits 0 and prints
  `<name> now runs hc 0.1.23; its terminals kept running`.

So the `--via` command is present (`target`): "listed" is `name` equal, `via === true`, and
`target` ending in `exec <shellQuote(folder)> -- sh -c` (the folder part only, so a devc-sbx
run from another path still matches).

## Behavior (agreed with the user, 2026-12-07)

At the end of `up`, in place of the two unconditional `herdr:` lines:

| What `up` finds                                     | What it prints                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| `hc` not on `PATH`, or `hc machine ls --json` fails | both lines, as today (it cannot tell)                               |
| `hc` works, this sandbox is not listed              | only `herdr: add it to Herdr once: hc machine add …`                |
| listed, and `hc machine update <name>` succeeded    | `herdr: updated <name> in Herdr`                                    |
| listed, and the update failed                       | the reason, then `herdr: after a rebuild: hc machine update <name>` |

"Listed" means an entry whose name is `<name>` (the `herdrMachineName` rule). If step 0 shows
the `--via` command in the JSON, it must also contain this sandbox's folder (as `herdrLines`
quotes it); a same-named machine with another `--via` counts as not listed, so `up` never copies
hc onto an unrelated machine. If the JSON has no `--via`, match by name only and note the risk in
the README.

`hc` runs through `Deps.runner` (captured, no TTY); a missing binary (`isMissingBinary`) is the
first row. Nothing here changes exit codes: `up` succeeds whatever `hc` does.

## Checklist

- [x] Step 0 captured and recorded above.
- [x] `up`: the four cases above, after `Open a shell…`'s preceding lines as today.
- [x] Tests (`commands_test.ts`, fake runner): each row; a same-named machine with another
      `--via` (if `--via` is present); `hc` missing.
- [x] README "Herdr" section: `up` updates an added sandbox itself.
- [x] `deno fmt` on touched files.

## Validation

- [x] `cd devc-sbx/cli && deno task check && deno task test` passes.
- [~] Host: a sandbox not added: `up` prints only the `add` line.
- [x] Host: after adding it, `down`/`up` prints `herdr: updated <name> in Herdr`, and
      `hc machine ls` shows it connected with no manual update.
- [~] Host: with `hc` off `PATH`, `up` prints both lines.

## Relevant Files

- `devc-sbx/cli/commands.ts`
- `devc-sbx/cli/tests/commands_test.ts`
- `devc-sbx/README.md`
- `.plans/PLAN.md`

## Outcome

`up` and
`build` ask `hc machine ls --json` whether the sandbox is added (a `--via` machine of its name
whose `target` execs this folder). Added: `up` runs `hc machine update <name>` and prints
`herdr: updated <name> in Herdr` (on failure, the reason and the manual command). Not added: only
the `add` line. `hc` missing or unreadable: both lines. `up`'s exit code never depends on `hc`.
Host: a rebuild of an added sandbox updated it (the user, 2026-12-07). Not run (host): a
sandbox not added prints only the `add` line; with `hc` off `PATH`, both lines.
