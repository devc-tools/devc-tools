---
status: done
completed: 2026-12-07
---

# devc-sbx on herdr-core: sandboxes as Herdr machines

`herdr: true` stops installing the Herdr TUI (`herdr`, from `herdr.dev/install.sh`) and instead
makes the sandbox a machine that herdr-core (`hc`) on the user's computer can add, so the new
Herdr app (macOS app, built on herdr-core) shows the sandbox's terminals. Nothing is installed in
the image: the user's own `hc` copies itself in with `hc machine add --install` (and
`hc machine update` after a rebuild), through `devc-sbx exec`, so no SSH server, no published
port and no egress entry are needed. The core's state (terminal records, history, saved screens,
and the app's spaces, tabs and splits for that machine) lives on a per-sandbox Docker volume, so
it survives `down`/`up` and rebuilds.

devc (not devc-sbx) is unchanged and keeps installing the TUI in its containers (devc web and
devc-desktop drive it). The agents Feature's `installHerdr` option is unchanged; devc-sbx just
stops setting it.

## What was established (2026-12-07, herdr-core 0.1.23, Herdr app 0.1.20)

- The Herdr app talks only to herdr-core, never to the TUI's server, and lists the machines the
  local core has added (`machine.list`); machines added with `--temp` are hidden (herdr-app
  `src/window.rs`). So a machine added from the CLI shows up in the app.
- `hc machine add --name N --via '<command>'` runs `<command> '<line>'` locally; the line runs on
  the destination: `sh -c 'p=$(command -v herdr-core) || p=$HOME/.local/bin/herdr-core; … exec
  "$p" connect'`. The command must pass bytes both ways unchanged, ask nothing, and not request a
  PTY. `--via` requires `--name`.
- `--install` (and `hc machine update N`) probes `uname -sm` there; same OS and CPU copies the
  local binary, otherwise the **local** core downloads its own version's release for that target
  from `releases.herdr.dev` and pipes it through the connection into
  `$HOME/.local/bin/herdr-core` (plus an `hc` symlink if none). The sandbox downloads nothing.
  Only `machine add` and `machine update` install; a newer local core never updates a machine on
  its own. An incompatible machine shows `needs_update` and the app says
  `run hc machine update N`.
- Tested locally with hc 0.1.23 and a loopback `--via 'env -i HOME=<dir> … sh -c'`: install,
  `run --on`, `ls`, `read` worked; the remote terminal survived stopping the local core, and the
  local core reconnected to it. Not tested against Docker.
- State: `${XDG_STATE_HOME:-~/.local/state}/herdr-core/<session>/`. Sockets go to
  `$XDG_RUNTIME_DIR/herdr-core/`, else `/run/user/<uid>/herdr-core/` if it exists, else the state
  directory. Neither is set or present in the sandbox, so sockets land on the state volume; that
  is fine on a named volume (the Docker VM's filesystem), which is why this is a volume and not a
  bind mount.
- Call-backs: a machine may call `terminal.send|get|read|wait` only on the local terminals that
  started work on it (`CALLS_BACK`, herdr-core `remote.rs`). Opening sandbox terminals from the
  app gives the sandbox no reach; a host agent that runs `hc run --on <sandbox> …` can be typed
  into by the sandbox. The README states this.
- Running programs never survive a container recreate. Terminals started with `--keep` (and the
  app's kept panes) come back as a fresh shell in their folder; programs that emit OSC 7577
  (pi does) resume.

## Decisions

- No `hc` in the image; `--install` from the user's `hc`, so the sandbox runs the user's version.
- The volume target is fixed at `/home/vscode/.local/state/herdr-core`, the same home the agents
  Feature and `CLAUDE_CONFIG_DIR` already assume. An image whose remote user lives elsewhere gets
  a volume nothing uses; the README says so.
- `up` prints the `hc` commands; it never runs `hc` or changes anything outside the sandbox.
- No `XDG_RUNTIME_DIR` in `containerEnv`.

## Checklist

- [x] `featuresFor` (`devc-sbx/cli/sandbox_config.ts`): no `installHerdr` key in the agents
      Feature's options; the agents Feature is added only when `agents` is non-empty (no longer
      for `herdr` alone). Doc comment updated.
- [x] Volume name `devc-sbx-<id>-herdr-core` (a helper beside `workspaceVolumeName` in
      `devc-sbx/cli/resources.ts`), created by `up` with `docker.ensureVolume(name,
      { [LABEL_ID]: id })` before the sandbox starts, only when `config.herdr` is true. Created
      in both workspace modes.
- [x] `buildDevcontainerConfig`: when `config.herdr`, the sandbox layer's `mounts` gains
      `type=volume,source=devc-sbx-<id>-herdr-core,target=/home/vscode/.local/state/herdr-core`
      (the spec carries the volume name). Absent when `herdr` is false.
- [x] `dockerfileText`: when `herdr` is true, the `RUN` line gains this, after the CA step and
      any volume-target step, appended as one more line continuation the way the volume-target
      `mkdir` is:

      ```sh
      && if [ -d /home/vscode ]; then o=$(stat -c %u:%g /home/vscode); for d in /home/vscode/.local /home/vscode/.local/state /home/vscode/.local/state/herdr-core; do [ -d "$d" ] || { mkdir "$d" && chown "$o" "$d"; }; done; chmod 700 /home/vscode/.local/state/herdr-core; fi
      ```
      Reason (gotcha): a new named volume copies the mount point's owner and mode from the image
      on first use; without this the directory (and any missing parent Docker creates) is
      root-owned and the core cannot create its session directory.
- [x] `up` summary, when `config.herdr`, two lines before `Open a shell in it with "devc-sbx
      exec".`, each indented two spaces like the other summary lines:
      `herdr: add it to Herdr once: hc machine add --name <name> --install --via <via>`
      `herdr: after a rebuild: hc machine update <name>`
      - `<name>`: the folder's basename, lowercased, each character outside `[a-z0-9._-]`
      replaced by `-`, leading characters that are not `[a-z0-9]` dropped, cut to 32
      characters; `sandbox` if that leaves nothing (hc's own `clean_name` rule).
      - `<via>`: `shellQuote(<self> exec <shellQuote(folder)> -- sh -c)`, `shellQuote` from
      `devc-core/mount_check.ts`. `<self>` is `shellQuote(Deno.execPath())` when the basename
      of `Deno.execPath()` is not `deno` (a compiled binary); otherwise
      `shellQuote(Deno.execPath())`, then `run --allow-run --allow-read --allow-write
      --allow-env --allow-sys --allow-net`, then `shellQuote(<abs path of
      devc-sbx/cli/main.ts>)`, the path from
      `new URL(Deno.mainModule)` (the user's shell alias is not visible to the core's `sh`).
      The output is one line a user can paste into `sh`/`zsh`.
- [x] `devc-sbx exec <folder> -- cmd…` writes nothing to stdout of its own (only the command's
      output) and does not pass `-t` when stdin is not a terminal; fix if either is false
      (the connection is a byte protocol).
- [x] Config text: the starter config comment (`devc-sbx/cli/config.ts`, `// Install the Herdr
      terminal multiplexer.`) becomes `// Make the sandbox a Herdr machine (herdr-core);
      "up" prints the hc command to add it.`; the `reload` message is unchanged.
- [x] `devc-sbx/README.md`: the config example comment for `herdr`; a "Herdr" section: what
      `herdr: true` does, the two printed commands, `hc` installed from
      <https://releases.herdr.dev/core/install.sh> or the Herdr app on the user's computer, the
      state volume (kept by `down`, removed by `rm`), what survives a rebuild (state and layout,
      not running programs), the `/home/vscode` assumption, the login-output rule (nothing on
      stdout from the remote user's login), and the call-back exposure (a host agent running work
      in the sandbox can be typed into from the sandbox). Remove "Herdr" from the list of
      installed tools if present.
- [x] `.plans/design/devc-sbx-config.md` `### herdr` and the example comment;
      `.plans/design/devc-sbx.md` example comment, if it describes the TUI.
- [x] Tests (`devc-sbx/cli/tests/sandbox_config_test.ts`, `commands_test.ts`): Features without
      `installHerdr`, and no agents Feature for `{ agents: [], herdr: true }`; the mount present
      only with `herdr: true`; the Dockerfile fragment present only with `herdr: true`; `up`
      creates the labelled volume only with `herdr: true` and prints both lines with the exact
      `<name>`/`<via>` for a folder with a space and a `'` in it; the name rule's cases
      (`My Repo` → `my-repo`, `.dotted` → `dotted`, `___` → `sandbox`, a 40-character name cut
      to 32).
- [x] `deno fmt` on touched files.

## Validation

- [x] `cd devc-sbx/cli && deno task check && deno task test` passes.
- [x] `featuresFor(validateConfig({ agents: [], herdr: true }))` has only the GitHub CLI Feature.
- [~] Host: `devc-sbx up` in a folder with `herdr: true` prints the two `herdr:` lines;
  `docker volume ls --filter label=devc-sbx.id=<id>` lists `devc-sbx-<id>-herdr-core`;
  `devc-sbx exec -- ls -ld ~/.local/state/herdr-core` shows the remote user as owner, mode
  `drwx------`.
- [~] Host: pasting the printed `hc machine add` line succeeds (hc copies itself in); `hc machine
      ls` shows the machine `connected`; `hc run --bg --on <name> --keep --name w sh` then
  `hc read <name>/w` works; the Herdr app lists the machine and opens a terminal in it.
- [~] Host: `echo hi | devc-sbx exec <folder> -- cat | od -c` shows exactly `h i \n` (no extra
  bytes on stdout).
- [~] Host: `devc-sbx down && devc-sbx up`, then `hc machine update <name>`: the machine
  reconnects; the kept terminal `w` comes back as a fresh shell; the Herdr app shows the
  same spaces and tabs as before.
- [~] Host: `devc-sbx rm` lists and removes `devc-sbx-<id>-herdr-core`.
- [~] Host: with `herdr: false`, `up` prints no `herdr:` lines and creates no herdr volume.

## Relevant Files

- `devc-sbx/cli/sandbox_config.ts`
- `devc-sbx/cli/resources.ts`
- `devc-sbx/cli/commands.ts`
- `devc-sbx/cli/config.ts`
- `devc-sbx/cli/tests/sandbox_config_test.ts`
- `devc-sbx/cli/tests/commands_test.ts`
- `devc-sbx/README.md`
- `.plans/design/devc-sbx-config.md`
- `.plans/design/devc-sbx.md` (checked: its example has no comment describing the TUI; unchanged)
- `devc-sbx/cli/tests/helpers.ts` (`fakeDeps` gains `self`)
- `.plans/PLAN.md`

## Outcome

sandboxes as Herdr machines
(2026-12-07). `herdr: true` no longer installs the Herdr TUI: the agents Feature drops
`installHerdr` and is added only for a non-empty `agents`. `up` creates a labelled
`devc-sbx-<id>-herdr-core` volume (both workspace modes) mounted at
`/home/vscode/.local/state/herdr-core`, the Dockerfile makes that directory (and missing
parents) owned by `/home/vscode`'s owner, mode 700, and the summary prints
`herdr: add it to Herdr once: hc machine add --name <name> --install --via '<self> exec <folder> -- sh -c'`
and `herdr: after a rebuild: hc machine update <name>` (name by hc's `clean_name`; `<self>` the
compiled binary or `deno run … main.ts`). `exec` needed no change (no `-t` without a terminal,
nothing of its own on stdout). Starter config comment, README "Herdr" section and
devc-sbx-config.md `### herdr` updated. `deno task check` and `deno task test` (148 passed) in
devc-sbx/cli. **Not run (host):** `up` prints the two lines, the volume is listed by label and
`~/.local/state/herdr-core` is the remote user's, `drwx------`; pasting the `hc machine add`
line, `hc machine ls` connected, `hc run --bg --on <name> --keep --name w sh` and
`hc read <name>/w`, the Herdr app opening a terminal; `echo hi | devc-sbx exec <folder> -- cat |
od -c` is exactly `h i \n`; `down`/`up` then `hc machine update <name>` reconnects, `w` comes
back as a fresh shell, the app keeps its spaces and tabs; `rm` removes the volume; `herdr: false`
prints no `herdr:` lines and makes no volume (moot since the follow-up). Follow-up
(2026-12-07): the `herdr` key is removed (exit 2, "removed; every sandbox is a Herdr machine
now"): every sandbox gets the volume, the Dockerfile step and the two `herdr:` lines. Host: remove
`"herdr"` from `~/.config/devc-sbx/config.jsonc` before the next `up`.
