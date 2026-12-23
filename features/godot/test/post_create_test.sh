#!/bin/bash
# post-create.sh — the chown of every mount point named `.godot`, found through mountinfo, and
# the hook being a no-op everywhere else.
#
#   bash features/godot/test/post_create_test.sh
#
# Offline: the repo's post-create.sh is baked the way install.sh's own bake() would (verified
# against the real install.sh in install_options_test.sh), then run with MOUNTINFO pointing at a
# fixture file, `sudo` stubbed so the chown is observable without root, and `stat` stubbed so a
# directory can look root-owned without being so.
set -uo pipefail

FEATURE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fails=0
check() { # check <desc> <condition-as-args...>
  local desc="$1"; shift
  if "$@"; then echo "  ok   $desc"; else echo "  FAIL $desc"; fails=$((fails + 1)); fi
}

REAL_STAT="$(command -v stat)"
BIN="$WORK/bin"
mkdir -p "$BIN"
cat > "$BIN/sudo" << 'SUDO'
#!/bin/sh
echo "$*" >> "$SUDO_LOG"
SUDO
# `stat -c %u DIR` answers 0 for a directory listed in $ROOT_OWNED, the real answer otherwise.
cat > "$BIN/stat" << STAT
#!/bin/sh
last=""; for a in "\$@"; do last="\$a"; done
if [ "\${1:-}" = -c ] && [ "\${2:-}" = %u ] && grep -qxF -- "\$last" "\$ROOT_OWNED" 2>/dev/null; then
  echo 0; exit 0
fi
exec "$REAL_STAT" "\$@"
STAT
chmod +x "$BIN/sudo" "$BIN/stat"

# A PATH with no `sudo` on it at all, built from real binaries by name rather than by directory:
# the real sudo very likely shares a directory with the tools the hook also needs.
NOSUDO="$WORK/nosudo-path"
mkdir -p "$NOSUDO"
for tool in sh id awk sed grep printf cat true false; do
  p="$(command -v "$tool" 2> /dev/null)" || continue
  [ "${p#/}" != "$p" ] && ln -sf "$p" "$NOSUDO/$tool"
done
ln -sf "$BIN/stat" "$NOSUDO/stat"

# setup <name> [FIXGODOTDIROWNERSHIP=...] — a baked hook, an empty mountinfo fixture and an empty
# root-owned list.
setup() {
  local name="$1"; shift
  local fix='true' kv
  for kv in "$@"; do
    case "$kv" in FIXGODOTDIROWNERSHIP=*) fix="${kv#*=}" ;; esac
  done
  D="$WORK/$name"
  rm -rf "$D"; mkdir -p "$D"
  SUDO_LOG="$D/sudo.log"; MI="$D/mountinfo"; ROOT_OWNED="$D/root-owned"
  : > "$SUDO_LOG"; : > "$MI"; : > "$ROOT_OWNED"
  HOOK="$D/post-create.sh"
  cp "$FEATURE_DIR/post-create.sh" "$HOOK"
  sed -i -e "s|^FIX_GODOT_DIR_OWNERSHIP=.*|FIX_GODOT_DIR_OWNERSHIP=\"$fix\"|" "$HOOK"
  # Mounts every container has, none of them `.godot`.
  mount_line / >> "$MI"
  mount_line /proc >> "$MI"
}

# mount_line <mount point, already mountinfo-escaped> — one line in the kernel's format.
mount_line() {
  echo "36 35 98:0 / $1 rw,relatime master:1 - ext4 /dev/vda1 rw"
}

# mount_godot <dir> [root] — create <dir>, list it as a mount point, optionally root-owned.
mount_godot() {
  mkdir -p "$1"
  mount_line "$(printf '%s' "$1" | sed -e 's/\\/\\134/g' -e 's/ /\\040/g')" >> "$MI"
  [ "${2:-}" = root ] && printf '%s\n' "$1" >> "$ROOT_OWNED"
  return 0
}

run_hook() { # run_hook [ENV=val ...]
  ( cd "$D" && env PATH="$BIN:$PATH" SUDO_LOG="$SUDO_LOG" ROOT_OWNED="$ROOT_OWNED" \
    MOUNTINFO="$MI" "$@" sh "$HOOK" ) > "$D/out" 2> "$D/err"
  status=$?
}

ME="$(id -u):$(id -g)"

echo "case 1: one root-owned .godot mount — chowned, recursively, non-interactively"
setup c1
mount_godot "$D/ws/.godot" root
run_hook
check "the hook succeeds" test "$status" -eq 0
check "it says nothing" bash -c "[ ! -s '$D/out' ] && [ ! -s '$D/err' ]"
check "sudo was called once" test "$(wc -l < "$SUDO_LOG")" -eq 1
check "with chown -R to the remote user, on the mount point" \
  grep -qxF -- "-n chown -R $ME $D/ws/.godot" "$SUDO_LOG"

echo "case 2: several projects, mounts anywhere — each root-owned one is chowned"
setup c2
mount_godot "$D/ws/game-a/.godot" root
mount_godot "$D/ws/nested/game-b/.godot" root
mount_godot "$D/elsewhere/.godot" root
run_hook
check "the hook succeeds" test "$status" -eq 0
check "three chowns" test "$(wc -l < "$SUDO_LOG")" -eq 3
check "game-a" grep -qxF -- "-n chown -R $ME $D/ws/game-a/.godot" "$SUDO_LOG"
check "game-b" grep -qxF -- "-n chown -R $ME $D/ws/nested/game-b/.godot" "$SUDO_LOG"
check "outside the workspace too" grep -qxF -- "-n chown -R $ME $D/elsewhere/.godot" "$SUDO_LOG"

echo "case 3: a .godot mount already the user's — skipped (a rebuild over a large cache)"
setup c3
mount_godot "$D/ws/.godot"
run_hook
check "the hook succeeds" test "$status" -eq 0
check "sudo was never called" test ! -s "$SUDO_LOG"

echo "case 4: no .godot mount at all — even with a root-owned .godot folder — no-op"
setup c4
mkdir -p "$D/ws/.godot"
printf '%s\n' "$D/ws/.godot" >> "$ROOT_OWNED"
run_hook
check "the hook succeeds" test "$status" -eq 0
check "silently" bash -c "[ ! -s '$D/out' ] && [ ! -s '$D/err' ]"
check "sudo was never called" test ! -s "$SUDO_LOG"

echo "case 5: only a last component of exactly .godot counts"
setup c5
mount_godot "$D/ws/.godot-old" root
mount_godot "$D/ws/x.godot" root
mount_godot "$D/ws/.godot/inner" root
run_hook
check "the hook succeeds" test "$status" -eq 0
check "sudo was never called" test ! -s "$SUDO_LOG"

echo "case 6: a mount point with a space and a backslash — mountinfo's escapes are decoded"
setup c6
mount_godot "$D/my game/.godot" root
mount_godot "$D/back\\slash/.godot" root
run_hook
check "the hook succeeds" test "$status" -eq 0
check "the space one, by its real path" grep -qxF -- "-n chown -R $ME $D/my game/.godot" "$SUDO_LOG"
check "the backslash one, by its real path" \
  grep -qxF -- "-n chown -R $ME $D/back\\slash/.godot" "$SUDO_LOG"

echo "case 7: listed in mountinfo but gone — skipped"
setup c7
mount_line "$D/ws/.godot" >> "$MI"
run_hook
check "the hook succeeds" test "$status" -eq 0
check "sudo was never called" test ! -s "$SUDO_LOG"

echo "case 8: fixGodotDirOwnership false — no-op even with a root-owned mount"
setup c8 FIXGODOTDIROWNERSHIP=false
mount_godot "$D/ws/.godot" root
run_hook
check "the hook succeeds" test "$status" -eq 0
check "sudo was never called" test ! -s "$SUDO_LOG"

echo "case 9: no sudo on PATH — best-effort, never fails the create"
setup c9
mount_godot "$D/ws/.godot" root
run_hook PATH="$NOSUDO"
check "the hook still succeeds" test "$status" -eq 0

echo "case 10: sudo refuses (no passwordless sudo) — still never fails the create"
setup c10
mount_godot "$D/ws/.godot" root
mount_godot "$D/ws/b/.godot" root
printf '#!/bin/sh\necho "$*" >> "$SUDO_LOG"\nexit 1\n' > "$D/sudo"
chmod +x "$D/sudo"
run_hook PATH="$D:$BIN:$PATH"
check "the hook still succeeds" test "$status" -eq 0
check "and still tried every mount" test "$(wc -l < "$SUDO_LOG")" -eq 2

echo "case 11: no readable mountinfo — no-op"
setup c11
run_hook MOUNTINFO="$D/missing"
check "the hook succeeds" test "$status" -eq 0
check "sudo was never called" test ! -s "$SUDO_LOG"

echo
if [ "$fails" -eq 0 ]; then echo "ALL PASS"; else echo "$fails FAILED"; exit 1; fi
