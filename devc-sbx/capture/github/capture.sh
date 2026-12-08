#!/usr/bin/env bash
# The devc-sbx-gh-api capture pass (plan step 0), run on your machine (Docker, a logged-in gh,
# Deno, this checkout):
#
#   capture.sh --repo OWNER/REPO [--name NAME] [--out DIR] [--keep] [--yes]
#
# USE A THROWAWAY TEST REPO. For the length of the run, a sandbox's proxy forwards every GitHub
# API request with your real GitHub token and applies no rule, and the script WRITES TO THE REPO:
# it creates two branches with a file each, two PRs (merges one into the default branch, closes
# the other), review comments, an issue (closes it, then deletes it: needs admin), a label, a
# release with its tag and assets (deleted again), and a workflow file on the default branch
# (dispatched, its run cancelled, rerun, cancelled and deleted; the file removed again). It never
# edits, closes or deletes anything it did not create; the merge commit, the workflow file's two
# commits and the closed PRs stay.
#
# What it does: starts a volume sandbox NAME (default gh-capture; it must not exist) with
# DEVC_SBX_CAPTURE_GITHUB_API=1 (the proxy's log-only capture mode; your config.jsonc otherwise
# applies), runs driver.sh in it (each candidate gh command of the plan's draft Operations
# table), collects the proxy's log, writes the report and removes the sandbox (--keep: leaves it
# running, still in capture mode; remove it with `devc-sbx rm NAME`).
#
# Output (default ./gh-capture-<time>/):
#   report.md        each command's API requests, then each group's distinct requests: the
#                    catalog's input (holds the repo's name and object ids; no token, no bodies)
#   proxy.log        the proxy's log lines (the same, raw)
#   commands.tsv     each command's start, end, exit, group, name and argv
#   transcript.txt   each command's output: your repo's data, review before sharing
#
# DEVC_SBX overrides the devc-sbx command (default: deno run … on this checkout's cli/main.ts).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
checkout=$(cd "$here/../../.." && pwd)
repo="" name=gh-capture out="" keep=0 yes=0

usage() { sed -n '2,5p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
while [ $# -gt 0 ]; do
  case $1 in
    --repo) repo=${2:-}; shift 2 ;;
    --name) name=${2:-}; shift 2 ;;
    --out) out=${2:-}; shift 2 ;;
    --keep) keep=1; shift ;;
    --yes) yes=1; shift ;;
    -h|--help) usage ;;
    *) echo "capture.sh: unknown argument $1" >&2; usage ;;
  esac
done
[ -n "$repo" ] || usage
if ! [[ $repo =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$ ]]; then
  echo "capture.sh: --repo must be OWNER/REPO (got $repo)" >&2; exit 2
fi

if [ -n "${DEVC_SBX:-}" ]; then
  read -r -a sbx <<<"$DEVC_SBX"
else
  sbx=(deno run --allow-run --allow-read --allow-write --allow-env --allow-sys --allow-net
    "$checkout/devc-sbx/cli/main.ts")
fi
for tool in docker gh deno; do
  command -v "$tool" >/dev/null || { echo "capture.sh: $tool is not on PATH" >&2; exit 3; }
done
gh auth status >/dev/null 2>&1 || { echo "capture.sh: gh is not logged in (gh auth login)" >&2; exit 3; }
docker info >/dev/null 2>&1 || { echo "capture.sh: Docker is not running" >&2; exit 3; }

# The repo, read on this machine (not through the sandbox).
info=$(gh repo view "$repo" --json nameWithOwner,viewerPermission,isArchived,defaultBranchRef \
  --jq '[.nameWithOwner, .viewerPermission, (.isArchived|tostring), .defaultBranchRef.name] | @tsv') ||
  { echo "capture.sh: cannot read $repo with your gh login" >&2; exit 2; }
IFS=$'\t' read -r full perm archived base <<<"$info"
case $perm in
  ADMIN|MAINTAIN|WRITE) ;;
  *) echo "capture.sh: your permission on $full is $perm; the writes need WRITE (ADMIN for issue delete)" >&2; exit 2 ;;
esac
[ "$archived" = false ] || { echo "capture.sh: $full is archived" >&2; exit 2; }

if "${sbx[@]}" status "$name" >/dev/null 2>&1; then
  echo "capture.sh: a sandbox named $name exists; remove it (devc-sbx rm $name) or pass --name" >&2
  exit 2
fi

cat >&2 <<EOF

  ==========================================================================================
  devc-sbx GitHub API capture on $full (default branch $base, your permission: $perm)

  USE A THROWAWAY TEST REPO. This run WRITES TO $full: branches, PRs (one MERGED into
  $base), review comments, an issue (closed, deleted), a label, a release and tag, a workflow
  file on $base with its runs. Only objects it creates are closed or deleted; the merge
  commit, the workflow file's commits and the closed PRs stay.

  The sandbox "$name" runs with the proxy's capture mode on: every GitHub API request from it
  goes out with YOUR REAL TOKEN, no rule applied. It is removed at the end$([ "$keep" = 1 ] && echo ' (not: --keep)').
  ==========================================================================================

EOF
if [ "$yes" != 1 ]; then
  if [ ! -t 0 ]; then
    echo "capture.sh: not a terminal; pass --yes to run without the confirmation" >&2; exit 2
  fi
  read -r -p "Type the repo name ($full) to go on: " answer
  [ "$answer" = "$full" ] || { echo "capture.sh: not confirmed; nothing done" >&2; exit 1; }
fi

id=$(date +%Y%m%d%H%M%S)
out=${out:-$PWD/gh-capture-$id}
mkdir -p "$out"
out=$(cd "$out" && pwd)

started=0
finish() {
  local code=$?
  if [ "$started" = 1 ]; then
    docker logs "devc-sbx-$name-proxy" >"$out/proxy.log" 2>&1 ||
      echo "capture.sh: could not read the proxy's log" >&2
    if [ "$keep" = 1 ]; then
      echo "capture.sh: --keep: $name is still running IN CAPTURE MODE; remove it with: devc-sbx rm $name --yes" >&2
    else
      echo "removing the sandbox $name…" >&2
      "${sbx[@]}" rm "$name" --yes </dev/null >/dev/null ||
        echo "capture.sh: removing $name failed; run: devc-sbx rm $name --yes" >&2
    fi
  fi
  # The real token must be in no output file; redacted if it is.
  local tok
  tok=$(gh auth token 2>/dev/null || true)
  if [ -n "$tok" ] && grep -rlF -- "$tok" "$out" >/dev/null 2>&1; then
    grep -rlF -- "$tok" "$out" | while read -r f; do
      sed -i.bak "s/$tok/[REAL-TOKEN-REDACTED]/g" "$f" && rm -f "$f.bak"
      echo "capture.sh: YOUR TOKEN WAS IN $f (redacted); please report this" >&2
    done
  fi
  exit "$code"
}
trap finish EXIT

echo "starting the sandbox $name in capture mode…" >&2
started=1
(cd "$out" && DEVC_SBX_CAPTURE_GITHUB_API=1 "${sbx[@]}" up --name "$name" </dev/null) >&2

echo "running the gh commands (run $id)…" >&2
"${sbx[@]}" exec "$name" -- bash -c "$(cat "$here/driver.sh")" driver.sh "$full" "$id" </dev/null >&2 ||
  echo "capture.sh: the driver exited non-zero; collecting what it wrote" >&2
for f in commands.tsv transcript.txt; do
  "${sbx[@]}" exec "$name" -- cat "/tmp/gh-capture/$f" </dev/null >"$out/$f" ||
    echo "capture.sh: could not copy $f out of the sandbox" >&2
done
docker logs "devc-sbx-$name-proxy" >"$out/proxy.log" 2>&1
deno run --allow-read "$here/report.ts" "$out" "$full" >"$out/report.md" ||
  echo "capture.sh: the report failed; proxy.log and commands.tsv are there" >&2

echo >&2
echo "done. The catalog's input: $out/report.md (repo name and ids, no tokens or bodies)" >&2
echo "Review before sharing: $out/transcript.txt (your repo's data)" >&2
