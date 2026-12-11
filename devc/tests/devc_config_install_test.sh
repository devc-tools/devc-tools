#!/bin/bash
# Runs the devc-config Feature's install.sh as the current user against temp dirs (every path it
# writes is overridable) and checks its herdr-core half: the state directory, the link from the
# user's ~/.local/state/herdr-core, and zsh's zshenv hook, each once however often it runs.
set -uo pipefail

INSTALL="${1:?usage: devc_config_install_test.sh /path/to/install.sh}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fails=0
check() { # check <desc> <condition-as-args...>
  local desc="$1"
  shift
  if "$@"; then echo "  ok   $desc"; else
    echo "  FAIL $desc"
    fails=$((fails + 1))
  fi
}

run_install() {
  SHARE_DIR="$WORK/share" HC_STATE_DIR="$WORK/var/herdr-core" ETC_DIR="$WORK/etc" \
    _REMOTE_USER="$(id -un)" _REMOTE_USER_HOME="$WORK/home" \
    sh "$INSTALL" > "$WORK/out" 2>&1
}

mkdir -p "$WORK/home" "$WORK/etc/zsh"
run_install
check "install exits 0" test $? -eq 0
check "state dir made" test -d "$WORK/var/herdr-core"
check "state dir is 0700" test "$(stat -c %a "$WORK/var/herdr-core")" = 700
check "linked from ~/.local/state/herdr-core" \
  test "$(readlink "$WORK/home/.local/state/herdr-core")" = "$WORK/var/herdr-core"
if command -v zsh >/dev/null 2>&1; then
  check "zshenv sources devc-env.sh" \
    grep -qF '. /etc/profile.d/devc-env.sh' "$WORK/etc/zsh/zshenv"
fi

run_install
if command -v zsh >/dev/null 2>&1; then
  check "the hook is appended once" \
    test "$(grep -c 'devc-env.sh' "$WORK/etc/zsh/zshenv")" -eq 1
fi

# An existing ~/.local/state/herdr-core (a directory the user made) is left alone.
rm -rf "$WORK/home" && mkdir -p "$WORK/home/.local/state/herdr-core"
run_install
check "an existing state path is kept" \
  test -d "$WORK/home/.local/state/herdr-core" -a ! -L "$WORK/home/.local/state/herdr-core"

[ "$fails" -eq 0 ] || exit 1
