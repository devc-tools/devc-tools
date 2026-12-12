# devc-tools shell integration — one shell function per tool in this repo.
#
# Source this from your ~/.bashrc (or ~/.bash_aliases):
#   source /path/to/devc-tools/scripts/bash_aliases.sh
#
# Each function runs its tool straight from source via Deno — no compile step:
#   devc-bridge2 start | stop | status | restart
#   devc2 config | up | attach | claude | exec | build | mounts | stop | down | status
#   sbx2 init | up | build | down | rm | status | ls | policy | exec | version   (devc-sbx)
#
# `sbx` is the exception: a short name for the *installed* `devc-sbx` on PATH, not source.
#
# On macOS, `devcd` opens the built devc-desktop app (devc-desktop/dist/<arch>/devcd.app).
#
# The from-source tools carry a `2` suffix so they don't shadow the installed `devc` /
# `devc-sbx` / `devc-bridge` binaries on PATH — both can coexist, and the plain names always
# mean the released build. The installed binaries (install.sh, or install-devc-sbx.sh for
# devc-sbx alone) are the normal way to run these tools; the functions here are for running
# them from a checkout while developing them.
#
# Sourcing also exports $DEVC_BIN (the same from-source invocation as the `devc2` function)
# for non-shell callers that can't see shell functions.
#
# Requires Deno 2.9+ on PATH. `devc-bridge2 start` backgrounds this same from-source
# invocation with its `run` subcommand — nothing is built. Only the opt-in menu-bar
# tray needs `deno desktop` (macOS GUI); see devc-bridge/host's `dev` task.

# Permissions every tool here runs with. Kept in one variable so the shell functions and
# the exported $DEVC_BIN invocation below can't drift apart.
#
# This set must stay in step with SOURCE_CHILD_PERMISSIONS in
# devcontainer-selfexec/devcontainer_selfexec.ts,
# whose own doc comment says so — they are the same permissions for the same code. `--allow-sys`
# is here for the embedded devcontainer CLI: it calls `os.release()` while starting any real
# subcommand, and without the permission dies on a bare `Object.release (ext:deno_node/os.ts)`
# stack. It surfaces only when the CLI runs in *this* process (`devc __devcontainer …`, which
# `features/*/test/run-features-test.sh` uses); devc's own `up` path spawns a child carrying
# SOURCE_CHILD_PERMISSIONS instead, which is why the drift went unnoticed. `--version` and
# `--help` short-circuit ahead of the call, so neither is a test of it.
_DEVC_TOOLS_PERMS="--allow-read --allow-write --allow-run --allow-env --allow-net --allow-sys"

# Resolve the repo root from THIS file, at source time, so the functions work regardless
# of the caller's cwd. Guarded so a bad path fails loudly, not silently.
if _devc_tools_root="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." 2>/dev/null && pwd)"; then
  export DEVC_TOOLS_ROOT="$_devc_tools_root"
  export DEVC_BRIDGE_MAIN="$DEVC_TOOLS_ROOT/devc-bridge/host/main.ts"
  export DEVC_MAIN="$DEVC_TOOLS_ROOT/devc/main.ts"
  export DEVC_SBX_MAIN="$DEVC_TOOLS_ROOT/devc-sbx/cli/main.ts"
  unset _devc_tools_root

  # `devc2` below is a bash function — invisible to anything that spawns child processes
  # directly (e.g. Node's child_process.spawn, which resolves commands from PATH only and
  # never sees shell functions). Exporting the same invocation as $DEVC_BIN lets any such
  # consumer run devc from source too, with no separate setup: sourcing this file is enough.
  #
  # An explicit `export DEVC_BIN=...` from elsewhere (e.g. pointing at a compiled binary)
  # still wins — but a value *this file* set on an earlier source does not. That distinction
  # is the whole point of the marker below. This used to be a plain `:=`, which assigns only
  # when unset, so re-sourcing after editing _DEVC_TOOLS_PERMS above left the old string in
  # place and the change appeared not to work: the shell kept a DEVC_BIN missing the new
  # flag, and only a brand-new terminal picked it up. Comparing against the marker lets a
  # re-source update its own value while still yielding to anyone else's.
  _devc_bin_default="deno run $_DEVC_TOOLS_PERMS $DEVC_MAIN"
  if [ -z "${DEVC_BIN:-}" ] || [ "${DEVC_BIN:-}" = "${DEVC_BIN_FROM_ALIASES:-}" ]; then
    DEVC_BIN="$_devc_bin_default"
  fi
  unset _devc_bin_default
  export DEVC_BIN
  # Exported so a subshell that re-sources this file can still tell "we set this" from
  # "someone else set this" — without it, any nested source would treat our own value as
  # foreign and refuse to refresh it.
  export DEVC_BIN_FROM_ALIASES="$DEVC_BIN"
else
  echo "devc-tools: could not locate the repo root above ${BASH_SOURCE[0]:-$0}" >&2
fi

# Run one tool's entrypoint from source. $1 = tool name (for errors), $2 = entrypoint.
_devc_tools_run() {
  local name="$1" main="$2"
  shift 2
  if [ -z "$main" ] || [ ! -f "$main" ]; then
    echo "$name: entrypoint not found ($main); re-source scripts/bash_aliases.sh" >&2
    return 1
  fi
  # Unquoted on purpose: the perms must word-split into separate flags.
  deno run $_DEVC_TOOLS_PERMS "$main" "$@"
}

devc-bridge2() { _devc_tools_run devc-bridge2 "${DEVC_BRIDGE_MAIN:-}" "$@"; }

devc2() { _devc_tools_run devc2 "${DEVC_MAIN:-}" "$@"; }

# Started as `sbx2` (exec -a) rather than `deno`, so devc-sbx's help and messages say `sbx2 …`.
sbx2() {
  if [ -z "${DEVC_SBX_MAIN:-}" ] || [ ! -f "$DEVC_SBX_MAIN" ]; then
    echo "sbx2: entrypoint not found ($DEVC_SBX_MAIN); re-source scripts/bash_aliases.sh" >&2
    return 1
  fi
  # Unquoted on purpose: the perms must word-split into separate flags.
  (exec -a sbx2 deno run $_DEVC_TOOLS_PERMS "$DEVC_SBX_MAIN" "$@")
}

# Short name for the installed devc-sbx binary on PATH (the released build, not this checkout).
# `exec -a` starts it under the name `sbx`, so its help and messages say `sbx …`; the subshell
# keeps the exec from replacing this shell.
sbx() { (exec -a sbx devc-sbx "$@"); }

# macOS only: opens devc-desktop's built app for this Mac's CPU, as `npm run build:mac` in
# devc-desktop/ packs it (dist/mac-arm64/ for Apple silicon, dist/mac/ for Intel).
if [ "$(uname -s)" = Darwin ]; then
  devcd() {
    local dir=mac
    [ "$(uname -m)" = arm64 ] && dir=mac-arm64
    local app="${DEVC_TOOLS_ROOT:-}/devc-desktop/dist/$dir/devcd.app"
    if [ ! -d "$app" ]; then
      echo "devcd: $app not found; run 'npm run build:mac' in devc-desktop/" >&2
      return 1
    fi
    open "$app"
  }
fi

# Adding a tool: export its <TOOL>_MAIN above, then one function line here.
