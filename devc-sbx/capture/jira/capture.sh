#!/usr/bin/env bash
# The devc-sbx-jira capture pass (plan step 0), run on a machine with Docker.
#
#   capture.sh --site NAME.atlassian.net --email YOU@EXAMPLE.COM --token-file PATH
#              [--project KEY] [--issue KEY-123] [--writes] [--out DIR]
#
# Builds a throwaway image (Ubuntu, acli from Atlassian's apt repo, mitmproxy), runs acli as
# `vscode` behind a logging proxy that holds your real API token and swaps it for a placeholder
# on Atlassian hosts only, the way devc-sbx's proxy will. acli itself only ever sees placeholders.
#
# The token file: a classic API token (id.atlassian.com/manage-profile/security/api-tokens),
# mode 0600. It is mounted read-only where only the proxy (root) can read it, never printed, and
# a last scan checks the output for it.
#
# Read-only by default. --writes also drives every candidate `allow` group of
# .plans/devc-sbx-jira-groups.md in --project (or the first project listed): it creates five
# throwaway work items (two Tasks, a sub-task, two through create-bulk), all labelled
# devcsbx-capture-<time>, then edits, assigns, transitions, comments (add, edit, delete), logs
# work (REST), links, attaches (REST) and deletes an attachment, removes you as a watcher, clones,
# archives and unarchives, and deletes them all, one by key and the rest by JQL on that label.
# Everyone watching the project sees these. Anything left over is named at the end.
#
# Output (default ./jira-capture-<time>/):
#   summary.md       answers to the plan's questions, requests per group with --writes;
#                    shareable (no Jira content, ids, email)
#   transcript.txt   every acli command and its output: holds your Jira data, review first
#   requests.jsonl   one line per request: hosts and paths, never credentials
#   commands.jsonl, files.txt, help/ (acli's help for every jira subcommand), mitmdump.log
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
site="" email="" token_file="" project="" issue="" writes=0 out=""

usage() { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
while [ $# -gt 0 ]; do
  case $1 in
    --site) site=$2; shift 2 ;;
    --email) email=$2; shift 2 ;;
    --token-file) token_file=$2; shift 2 ;;
    --project) project=$2; shift 2 ;;
    --issue) issue=$2; shift 2 ;;
    --writes) writes=1; shift ;;
    --out) out=$2; shift 2 ;;
    -h|--help) usage ;;
    *) echo "capture.sh: unknown argument $1" >&2; usage ;;
  esac
done
[ -n "$site" ] && [ -n "$email" ] && [ -n "$token_file" ] || usage

site=${site#https://}; site=${site%%/*}
if ! [[ $site =~ ^[a-z0-9][a-z0-9-]*\.atlassian\.net$ ]]; then
  echo "capture.sh: --site must be NAME.atlassian.net (got $site)" >&2; exit 2
fi
token_file=$(cd "$(dirname "$token_file")" && pwd)/$(basename "$token_file")
[ -s "$token_file" ] || { echo "capture.sh: $token_file is missing or empty" >&2; exit 2; }
mode=$(stat -c %a "$token_file" 2>/dev/null || stat -f %Lp "$token_file")
if [ "${mode: -2}" != "00" ]; then
  echo "capture.sh: $token_file is readable by others (mode $mode); run: chmod 600 $token_file" >&2
  exit 2
fi
if [ "$(tr -d '[:space:]' <"$token_file" | wc -c)" -lt 20 ]; then
  echo "capture.sh: $token_file does not look like an API token" >&2; exit 2
fi

out=${out:-$PWD/jira-capture-$(date +%Y%m%d-%H%M%S)}
mkdir -p "$out"
out=$(cd "$out" && pwd)

image=devc-sbx-jira-capture
echo "building $image (acli from Atlassian's apt repo, mitmproxy)…" >&2
docker build -q -t "$image" "$here" >/dev/null

echo "running the capture against $site (read-only$([ "$writes" = 1 ] && echo ', plus --writes'))…" >&2
docker run --rm \
  -v "$token_file:/root/secrets/jira-token:ro" \
  -v "$out:/out" \
  -e CAP_SITE="$site" -e CAP_EMAIL="$email" \
  -e CAP_PROJECT="$project" -e CAP_ISSUE="$issue" -e CAP_WRITES="$writes" \
  -e CAP_UID="$(id -u)" -e CAP_GID="$(id -g)" \
  "$image"

echo >&2
echo "done. Share:   $out/summary.md" >&2
echo "Review first:  $out/transcript.txt (your Jira data), $out/help/ (fine to share)" >&2
