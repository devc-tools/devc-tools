#!/bin/sh
# devc-config Feature install — place the create-time script, and prepare the container for
# herdr-core terminals (devc web): a state directory on devc's volume, and zsh's hook into the
# login environment file devc mounts.
#
# Runs as root at image *build* time. The workspace is not mounted yet, so there is nothing here
# to read from it and nothing to resolve — the two fenced blocks in post-create.sh do all of
# that themselves, at create time.
#
# There are no options: the two candidate hook paths and the bashrc marker are hardcoded inside
# those fences. See features/CONTRIBUTING.md for why.
set -e

# /usr/local/share/devc-features/<id>/ is the Feature namespace, kept separate from devc's own
# /usr/local/share/devc/ so "did devc put this here, or a Feature?" stays answerable.
# Overridable for the test harness.
SHARE_DIR="${SHARE_DIR:-/usr/local/share/devc-features/devc-config}"

FEATURE_DIR="$(cd "$(dirname "$0")" && pwd)"

mkdir -p "$SHARE_DIR"
# Plain cp rather than `install -o root`: this runs as root, so the copy is root-owned either
# way, and no ownership flag means the script still runs unprivileged in the test harness.
#
# No chown of anything, here or after. The create-time hook runs as the remote user but only
# ever *reads* $SHARE_DIR — nothing is written there at create time, so there is no ownership
# handover to make.
cp "$FEATURE_DIR/post-create.sh" "$SHARE_DIR/post-create.sh"
chmod 0755 "$SHARE_DIR/post-create.sh"

echo "devc-config: create-time script installed at $SHARE_DIR/post-create.sh"

# --- herdr-core ------------------------------------------------------------------------------
#
# devc web reaches this container as a herdr-core machine. Its core keeps its state (terminals,
# its id) under the remote user's ~/.local/state/herdr-core; devc mounts a per-project volume at
# $HC_STATE_DIR so a rebuilt container keeps it, and this links the one to the other. Created
# here, owned by the remote user, so a new volume starts with that owner and mode (Docker copies
# an image directory's ownership into an empty named volume). A path that already exists in the
# user's home is left alone.
HC_STATE_DIR="${HC_STATE_DIR:-/var/lib/devc/herdr-core}"
REMOTE_USER="${_REMOTE_USER:-root}"
REMOTE_HOME="${_REMOTE_USER_HOME:-$(getent passwd "$REMOTE_USER" 2>/dev/null | cut -d: -f6)}"
if id "$REMOTE_USER" >/dev/null 2>&1 && [ -n "$REMOTE_HOME" ]; then
  mkdir -p "$HC_STATE_DIR"
  chown "$REMOTE_USER": "$HC_STATE_DIR"
  chmod 0700 "$HC_STATE_DIR"
  # ~/.local and ~/.local/state made as the user's, never left root-owned in their home.
  for d in "$REMOTE_HOME/.local" "$REMOTE_HOME/.local/state"; do
    if [ ! -e "$d" ]; then
      mkdir -p "$d"
      chown "$REMOTE_USER": "$d"
    fi
  done
  link="$REMOTE_HOME/.local/state/herdr-core"
  if [ ! -e "$link" ] && [ ! -L "$link" ]; then
    ln -s "$HC_STATE_DIR" "$link"
    chown -h "$REMOTE_USER": "$link"
  fi
  echo "devc-config: herdr-core state at $HC_STATE_DIR"
fi

# devc mounts the container's environment (containerEnv, image ENV and remoteEnv) at
# /etc/profile.d/devc-env.sh, so every login shell — and so every herdr-core terminal — has it.
# Login bash reads /etc/profile.d; zsh does not, so hook it into the zshenv it reads on every
# start (Debian's /etc/zsh/zshenv, else /etc/zshenv). Marker-guarded.
ETC_DIR="${ETC_DIR:-/etc}"
if command -v zsh >/dev/null 2>&1; then
  zshenv="$ETC_DIR/zshenv"
  [ -d "$ETC_DIR/zsh" ] && zshenv="$ETC_DIR/zsh/zshenv"
  marker='# devc:login-env'
  if ! grep -qF "$marker" "$zshenv" 2>/dev/null; then
    printf '%s\n%s\n' "$marker" \
      '[ -r /etc/profile.d/devc-env.sh ] && . /etc/profile.d/devc-env.sh' \
      >> "$zshenv"
  fi
fi
