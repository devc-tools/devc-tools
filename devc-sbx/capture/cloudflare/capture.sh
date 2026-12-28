#!/usr/bin/env bash
# The devc-sbx-cloudflare capture pass (plan devc-sbx-cloudflare-capture), run on a machine with Docker.
#
#   capture.sh --account ACCOUNT_ID --token-file PATH [--zone NAME] [--wrangler VERSION] [--out DIR]
#
# Builds a throwaway image (Node LTS, wrangler, mitmproxy) and runs wrangler as `vscode` behind a
# logging proxy that holds your real API token and swaps it for a placeholder on api.cloudflare.com
# only, the way devc-sbx's proxy will. wrangler itself only ever sees the placeholder.
#
# THIS WRITES TO YOUR ACCOUNT. It makes workers, a KV namespace, a D1 database, an R2 bucket,
# queues and Pages projects, all named devcsbx-capture-<time>-…, and deletes them at the end
# (also after Ctrl-C), naming anything left over. It touches nothing else. --zone NAME (a zone in
# the account, ideally a throwaway one) also adds a worker route, a custom domain and a TXT record
# under devcsbx-capture-<time>-….NAME; without it those steps are skipped.
#
# The token file: a Cloudflare API token, mode 0600. It is mounted read-only where only the proxy
# (root) can read it, never printed, and a last scan checks the output for it. Its permissions:
#   Account: Workers Scripts Edit, Workers KV Storage Edit, D1 Edit, Workers R2 Storage Edit,
#            Queues Edit, Cloudflare Pages Edit, Workers Tail Read, Account Settings Read
#   User:    User Details Read, Memberships Read (wrangler whoami; optional)
#   Zone:    Zone Read, Workers Routes Edit, DNS Edit (with --zone, that zone only)
# A kind the token or the plan does not cover is reported and skipped; the rest still runs.
#
# Output (default ./cloudflare-capture-<time>/):
#   summary.md       answers to the plan's questions; shareable (no token, account ID or zone name)
#   requests.jsonl   one line per request: hosts, paths and body structure, never values
#   transcript.txt   every command and its output: holds account data, review before sharing
#   commands.jsonl, mitmdump.log
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
account="" token_file="" zone="" wrangler="latest" out=""

usage() { sed -n '2,/^set /p' "$0" | sed -e '$d' -e 's/^# \{0,1\}//'; }
bad() { echo "capture.sh: $*" >&2; exit 2; }
while [ $# -gt 0 ]; do
  case $1 in
    -h|--help) usage; exit 0 ;;
    --account|--token-file|--zone|--wrangler|--out)
      [ $# -ge 2 ] || bad "$1 needs a value"
      case $1 in
        --account) account=$2 ;;
        --token-file) token_file=$2 ;;
        --zone) zone=$2 ;;
        --wrangler) wrangler=$2 ;;
        --out) out=$2 ;;
      esac
      shift 2 ;;
    *) bad "unknown argument $1 (see --help)" ;;
  esac
done

[ -n "$account" ] || bad "--account is required (see --help)"
[[ $account =~ ^[0-9a-f]{32}$ ]] || bad "--account must be 32 lower-case hex characters"
[ -n "$token_file" ] || bad "--token-file is required (see --help)"
[ -f "$token_file" ] && [ -s "$token_file" ] || bad "--token-file $token_file is missing or empty"
token_file=$(cd "$(dirname "$token_file")" && pwd)/$(basename "$token_file")
mode=$(stat -c %a "$token_file" 2>/dev/null || stat -f %Lp "$token_file")
[ "${mode: -2}" = "00" ] ||
  bad "$token_file is readable by others (mode $mode); run: chmod 600 $token_file"
[ "$(wc -w <"$token_file" | tr -d ' ')" = 1 ] || bad "$token_file must hold the token and nothing else"
[ "$(tr -d '[:space:]' <"$token_file" | wc -c)" -ge 20 ] || bad "$token_file does not look like an API token"
if [ -n "$zone" ]; then
  [[ $zone =~ ^[a-z0-9-]+(\.[a-z0-9-]+)+$ ]] || bad "--zone must be a lower-case domain name (got $zone)"
fi
[[ $wrangler =~ ^[0-9A-Za-z.-]+$ ]] || bad "--wrangler must be a version or dist-tag (got $wrangler)"
command -v docker >/dev/null || bad "docker is not installed"

stamp=$(date +%Y%m%d-%H%M%S)
out=${out:-$PWD/cloudflare-capture-$stamp}
mkdir -p "$out"
out=$(cd "$out" && pwd)

image=devc-sbx-cloudflare-capture
echo "building $image (wrangler $wrangler, mitmproxy)…" >&2
# CACHE_DAY: a dist-tag such as `latest` is looked up again each day, not taken from the cache.
docker build -q -t "$image" --build-arg "WRANGLER_VERSION=$wrangler" \
  --build-arg "CACHE_DAY=$(date +%F)" "$here" >/dev/null

echo "running the capture; everything it makes is named devcsbx-capture-$stamp-…" >&2
# NET_ADMIN: inside the container only, to catch connections that ignore the proxy settings.
status=0
docker run --rm --cap-add NET_ADMIN \
  -v "$token_file:/root/secrets/cloudflare-token:ro" \
  -v "$out:/out" \
  -e CAP_ACCOUNT="$account" -e CAP_ZONE="$zone" -e CAP_STAMP="$stamp" \
  -e CAP_UID="$(id -u)" -e CAP_GID="$(id -g)" \
  "$image" || status=$?

echo >&2
if [ -s "$out/summary.md" ]; then echo "Share:         $out/summary.md" >&2; fi
echo "Review first:  $out/transcript.txt (your account's data)" >&2
exit "$status"
