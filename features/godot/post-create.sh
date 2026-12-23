#!/bin/sh
# godot create-time step — repair ownership of any volume mounted at a `.godot` directory.
#
# This Feature declares no mount of its own. A consumer who wants a project's `.godot/` cache
# off a bind-mounted workspace declares a named volume there in their own devcontainer.json, one
# per project. Such a volume first comes up root-owned, and Godot running as the remote user then
# cannot write into it. This hook finds every mount point named `.godot` and gives it to the
# remote user, wherever the projects are and however many there are. With no such mount it does
# nothing: a `.godot/` that Godot creates itself is already the user's.
#
# install.sh copies this file to /usr/local/share/devc-features/godot/post-create.sh at image
# build time and bakes the Feature's option into the assignment below; the manifest's
# `postCreateCommand` names that copy. The devcontainer CLI runs it **as the remote user**, and
# runs every Feature-declared postCreateCommand *before* the one the consumer's own
# devcontainer.json declares.
#
# No `godot --version` smoke check here — the binary was already proven to run at build time
# (install.sh's own summary line would have failed the build otherwise).
set -e

# --- baked by install.sh from the Feature's options -------------------------------------
# Kept in `${VAR:-default}` form here so this file is readable and runnable straight out of the
# repo. install.sh rewrites this line to the configured literal and fails the build if the
# rewrite does not take, so a rename here cannot silently un-wire the option.
FIX_GODOT_DIR_OWNERSHIP="${FIX_GODOT_DIR_OWNERSHIP:-true}"
# ------------------------------------------------------------------------------------------

[ "$FIX_GODOT_DIR_OWNERSHIP" = true ] || exit 0

# MOUNTINFO is overridable for the offline test harness only.
MOUNTINFO="${MOUNTINFO:-/proc/self/mountinfo}"
[ -r "$MOUNTINFO" ] || exit 0

uid="$(id -u)"
gid="$(id -g)"

# Field 5 of mountinfo is the mount point, with space, tab, newline and backslash written as
# octal escapes (\040, \011, \012, \134). Only mount points whose last component is exactly
# `.godot` are touched. The escapes are decoded with printf %b, which wants a leading 0.
awk '{ print $5 }' "$MOUNTINFO" | while IFS= read -r raw; do
  case "$raw" in
    */.godot) ;;
    *) continue ;;
  esac
  dir="$(printf '%b' "$(printf '%s' "$raw" | sed 's/\\\([0-7][0-7][0-7]\)/\\0\1/g')")"
  [ -d "$dir" ] || continue
  # Already the user's: skip, so a rebuild over a large existing cache costs nothing.
  [ "$(stat -c '%u' "$dir" 2>/dev/null)" = "$uid" ] && continue
  # Best-effort: sudo -n so it cannot hang, never fails the create.
  command -v sudo >/dev/null 2>&1 &&
    sudo -n chown -R "$uid:$gid" "$dir" 2>/dev/null || true
done
