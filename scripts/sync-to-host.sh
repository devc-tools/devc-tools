#!/usr/bin/env bash
# Copies this checkout into /host, so the machine running this devc-sbx sandbox can run the
# tools from source, unreleased. Run it in the sandbox:
#
#   scripts/sync-to-host.sh [dest]      # default: /host/devc-tools-dev
#
# Copies what git would commit, uncommitted changes included, and no .git (devc-sbx would
# freeze a repo in mount/). Replaces the previous copy whole, so deleted files go too.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
dest="${1:-/host/devc-tools-dev}"
dest="${dest%/}"
marker=.synced

if [ -e "$dest" ] && [ ! -f "$dest/$marker" ]; then
  echo "sync-to-host: $dest exists and is not a previous copy; not replacing it" >&2
  exit 1
fi

tmp="$(mktemp -d "$dest.tmp.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
chmod 755 "$tmp"

git -C "$root" ls-files -z --cached --others --exclude-standard |
  (cd "$root" && while IFS= read -r -d '' f; do
    # A tracked file deleted in the working tree is still listed.
    if [ -e "$f" ] || [ -L "$f" ]; then printf '%s\0' "$f"; fi
  done) |
  tar -C "$root" --null --files-from=- -cf - |
  tar -C "$tmp" -xf -

printf '%s %s\n' \
  "$(git -C "$root" describe --tags --always --dirty)" \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$tmp/$marker"

rm -rf "$dest"
mv "$tmp" "$dest"
echo "sync-to-host: $(cat "$dest/$marker") -> $dest"
