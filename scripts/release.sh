#!/bin/bash
# One command for a devc-tools release. Run it, confirm its plan once, and it takes every step
# that is left — bump, commit, push, preflight, tag, wait for release.yml, npm publish — from
# wherever the last run (or a step done by hand) left off.
#
#   bash scripts/release.sh status   # say where the release stands and what is next; change nothing
#   bash scripts/release.sh run      # list the steps left, confirm once, do them
#   bash scripts/release.sh          # this help (so does -h / --help)
#
# What it releases:
#   - the binaries — devc, devc-bridge, devc-sbx and devc-sbx's proxy image — on one vX.Y.Z
#     tag, which .github/workflows/release.yml builds and publishes
#   - @devc-tools/core, optionally, on its own version: a manual `npm publish`
# Features (features/) publish themselves on a push to main (publish-feature.yml). When this
# script pushes, it lists the Features the push touches and warns about one whose version did
# not move (its change will not publish).
#
# It keeps no state of its own. Each run reads where things stand from the checkout, origin,
# the npm registry and (with gh) GitHub, so it can be stopped at any prompt, or Ctrl-C'd while
# it waits on release.yml, and simply run again:
#   - the binaries' version (devc/help.ts) has no tag on origin -> that version is in flight
#   - core's version (devc-core/package.json) is not on npm     -> core is in flight
#   - neither                                                   -> it offers to start a release
#
# The order it holds to, and why:
#   1. bump (scripts/bump-version.sh, scripts/bump-core-version.sh)
#   2. commit the bump: only the version files. Any other uncommitted change stops it.
#   3. push main: a tag must name a commit origin already has
#   4. scripts/preflight-core-publish.sh: release.yml's gates, while a failure is still free
#   5. tag vX.Y.Z and push that one tag (never --tags: this checkout has local-only tags)
#   6. wait for release.yml. A failed run offers a rerun of its failed jobs, a re-cut of the tag
#      from HEAD, or deleting the tag (only while no GitHub release exists for it).
#   7. npm publish core, last, because an npm version can never be reused
#
# It asks which versions to release (with no source changes since the last tag, first whether to
# release at all), then lists everything it will do (npm publish included) and
# confirms once. After that it asks again only when something needs a decision: a failed
# release.yml, or without gh, whether release.yml is green. What was confirmed is HEAD as it was
# then: if someone else's commit lands on this checkout meanwhile, it stops before pushing it.
#
# Options (after the command):
#   --skip-install     passed to the preflight: reuse devc-core/node_modules
#   --allow-container  run inside the devcontainer anyway (passed to the preflight too)
#
# Run it on the host, as the preflight requires (devc-core/node_modules is the host's). It
# needs git, deno and npm. gh is optional: without it, the wait on release.yml becomes a
# question you answer after looking at the Actions tab.
#
# Bash 3.2-compatible (macOS /bin/bash): no associative arrays, no mapfile, and no empty-array
# expansions under `set -u`.
set -uo pipefail

cd "$(dirname "$0")/.."

BRANCH=main
REMOTE=origin
# The command that does the next steps, as the messages that point to it spell it out.
RUN_CMD='bash scripts/release.sh run'

# The help: the header block above, everything from line 2 until the first non-comment line.
usage() { awk 'NR > 1 { if ($0 !~ /^#/) exit; sub(/^# ?/, ""); print }' "$0"; }

# Doing anything takes a command: with no arguments this only prints the help.
case "${1:-}" in
  status) status_only=1 ;;
  run) status_only=0 ;;
  '' | -h | --help | help)
    usage
    exit 0
    ;;
  *)
    echo "unknown command: $1 (status or run; no arguments for the help)" >&2
    exit 2
    ;;
esac
shift

allow_container=0
preflight_flags=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    --skip-install) preflight_flags="$preflight_flags --skip-install" ;;
    --allow-container)
      allow_container=1
      preflight_flags="$preflight_flags --allow-container"
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      exit 2
      ;;
  esac
  shift
done

# --- output and prompts ------------------------------------------------------------------------

# One line per step: `ok` when it is done, `warn` for something to know, `die` to stop. What
# the bump scripts and the preflight print goes to a log, shown only when one of them fails.

if [ -t 1 ]; then
  TTY_OUT=1
  DIM=$'\033[2m'
  RED=$'\033[31m'
  GREEN=$'\033[32m'
  YELLOW=$'\033[33m'
  PLAIN=$'\033[0m'
else
  TTY_OUT=0
  DIM=''
  RED=''
  GREEN=''
  YELLOW=''
  PLAIN=''
fi
ok() { echo "${GREEN}✓${PLAIN} $*"; }
warn() { echo "${YELLOW}!${PLAIN} $*"; }
note() { echo "  ${DIM}$*${PLAIN}"; }
die() {
  echo "${RED}✗${PLAIN} $*" >&2
  exit 1
}

# Prompts read the terminal rather than stdin, so `release.sh run | tee log` still asks.
# RELEASE_SH_TTY replaces the terminal for a test harness feeding the answers from a file.
TTY_IN="${RELEASE_SH_TTY:-/dev/tty}"
confirm() { # confirm <question>; default no
  local reply
  read -r -p "? $1 [y/N] " reply <&3 || return 1
  case "$reply" in
    y | Y | yes | YES) return 0 ;;
    *) return 1 ;;
  esac
}
ask() { # ask <prompt> -> the answer on stdout (the prompt goes to the terminal)
  local reply
  read -r -p "? $1 " reply <&3 || return 1
  printf '%s' "$reply"
}

# A spinner, on a terminal only. Frames are an array, not a string sliced by character: bash
# 3.2 slices bytes outside a UTF-8 locale, which would cut a braille frame in half.
SPIN_FRAMES=(⠋ ⠙ ⠹ ⠸ ⠼ ⠴ ⠦ ⠧ ⠇ ⠏)
spin_i=0
spin_pids='' # what the spinner is waiting on; cleanup stops whatever is left of them
spin_frame() { # spin_frame <label>: draws the next frame over the current line, cursor hidden
  printf '\r\033[K\033[?25l%s %s' "${SPIN_FRAMES[spin_i % 10]}" "${DIM}$1${PLAIN}"
  spin_i=$((spin_i + 1))
}
spin_clear() { printf '\r\033[K\033[?25h'; }
spin_for() { # spin_for <seconds> <label>: animates for that long, or just sleeps off a terminal
  local n=$(($1 * 10))
  if [ "$TTY_OUT" -eq 0 ]; then
    sleep "$1"
    return
  fi
  while [ "$n" -gt 0 ]; do
    spin_frame "$2"
    sleep 0.1
    n=$((n - 1))
  done
}

# spin_wait <label>: waits until every process in $spin_pids has exited, spinning on a
# terminal, then empties the list. Exit statuses are the caller's to collect.
spin_wait() {
  local pid alive=1
  while [ "$alive" -eq 1 ]; do
    alive=0
    for pid in $spin_pids; do
      if kill -0 "$pid" 2> /dev/null; then
        alive=1
        break
      fi
    done
    [ "$alive" -eq 1 ] || break
    if [ "$TTY_OUT" -eq 1 ]; then spin_frame "$1"; fi
    sleep 0.1
  done
  [ "$TTY_OUT" -eq 0 ] || [ "$spin_i" -eq 0 ] || spin_clear
  spin_pids=''
}

LOG_DIR=''
keep_logs=0
work_dir() { # creates the run's scratch directory on first use
  [ -n "$LOG_DIR" ] || LOG_DIR="$(mktemp -d "${TMPDIR:-/tmp}/release-sh.XXXXXX")"
}
# On any exit, Ctrl-C included: stop a step still running behind the spinner, give the cursor
# back, and keep a log only when its step failed. The step is stopped as a whole tree: a
# script's background job ignores SIGINT, so Ctrl-C never reached it, and killing only its top
# process would leave npm or deno running on.
kill_tree() {
  local child
  for child in $(pgrep -P "$1" 2> /dev/null); do kill_tree "$child"; done
  kill "$1" 2> /dev/null
}
cleanup() {
  local pid
  for pid in $spin_pids; do kill_tree "$pid"; done
  [ "$spin_i" -eq 0 ] || spin_clear
  [ -z "$LOG_DIR" ] || [ "$keep_logs" -eq 1 ] || rm -rf "$LOG_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
# quietly <step> <log-name> <command...>: runs the command with its output in a log. On a
# terminal a spinner stands in while it runs. On failure: the log's FAIL lines (the
# preflight's) or its last lines, and the log's path, then stop.
quietly() {
  local msg="$1" log
  work_dir
  log="$LOG_DIR/$2.log"
  shift 2
  local rc pid
  "$@" > "$log" 2>&1 &
  pid=$!
  spin_pids="$pid"
  spin_wait "$msg"
  wait "$pid"
  rc=$?
  if [ "$rc" -eq 0 ]; then
    ok "$msg"
    return 0
  fi
  keep_logs=1
  echo "${RED}✗${PLAIN} $msg failed" >&2
  if grep -q '^  FAIL' "$log"; then
    grep '^  FAIL' "$log" | sed 's/^  FAIL /  /' >&2
  else
    tail -n 20 "$log" | sed 's/^/  /' >&2
  fi
  echo "  full log: $log" >&2
  exit 1
}

# --- reading versions --------------------------------------------------------------------------
#
# The same portable (BSD sed) readers as bump-version.sh and preflight-core-publish.sh.
# read_json reads stdin when given no file.

read_const() { sed -n "s/^export const VERSION = '\(.*\)';\$/\1/p" "$1" | head -1; }
read_json() {
  sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' ${1+"$1"} | head -1
}

# suggest <version>: sets next_patch / next_minor. A prerelease X.Y.Z-rc.N suggests X.Y.Z as
# its patch, the version it was a candidate for.
suggest() {
  local base="${1%%-*}" maj min pat
  IFS=. read -r maj min pat << EOF
$base
EOF
  if [ "$base" != "$1" ]; then
    next_patch="$base"
  else
    next_patch="$maj.$min.$((pat + 1))"
  fi
  next_minor="$maj.$((min + 1)).0"
}

valid_version() {
  case "$1" in
    [0-9]*.[0-9]*.[0-9]*) return 0 ;;
    *) return 1 ;;
  esac
}

# The files a bump moves: bump-version.sh's five and bump-core-version.sh's four. The only
# uncommitted changes this script will commit.
BINARY_FILES='devc/help.ts devc-bridge/host/version.ts devc-bridge/client/version.ts devc-sbx/cli/version.ts devc/deno.json'
CORE_FILES='devc-core/package.json devc-core/package-lock.json devc/deno.lock devc-bridge/host/deno.lock'
in_list() { case " $2 " in *" $1 "*) return 0 ;; esac; return 1; }

# What each binary is built from, devc-core and the shared modules included: every binary takes
# devc-core from source. Tests and Markdown are left out: a change only to them ships nothing.
BINARY_SOURCES='devc devc-bridge devc-sbx'
SHARED_SOURCES='devc-core devcontainer-selfexec version-info'
SOURCE_EXCLUDES=":(exclude,glob)**/tests/** :(exclude,glob)**/*_test.ts :(exclude,glob)**/*.md"

# changed_since <commit> <dir...>: the dirs with source changes between <commit> and HEAD.
changed_since() {
  local base="$1" d out=''
  shift
  for d in "$@"; do
    # shellcheck disable=SC2086 # the excludes are separate pathspecs
    git diff --quiet "$base" HEAD -- "$d" $SOURCE_EXCLUDES || out="$out $d"
  done
  printf '%s' "${out# }"
}

# --- environment -------------------------------------------------------------------------------

for c in git deno npm; do
  command -v "$c" > /dev/null 2>&1 || die "$c is not on PATH"
done
has_gh=0
# `gh auth token` reads the stored login without a network round trip, unlike `gh auth status`.
if command -v gh > /dev/null 2>&1 && gh auth token > /dev/null 2>&1; then has_gh=1; fi

if [ "$status_only" -eq 0 ]; then
  if [ -f /.dockerenv ] && [ "$allow_container" -eq 0 ]; then
    die "this looks like the devcontainer. Run it on the host (the preflight builds against the host's devc-core/node_modules), or use 'status' to only look."
  fi
  # One descriptor for every prompt, so answers fed from a file are read in order. The braces
  # matter: a bare `exec 3< x 2> /dev/null` would silence stderr for the rest of the script.
  { exec 3< "$TTY_IN"; } 2> /dev/null ||
    die "no terminal to ask on (the release is confirmed first). 'status' works without one."
fi

branch="$(git symbolic-ref --quiet --short HEAD)" || die "HEAD is detached. Check out $BRANCH."
[ "$branch" = "$BRANCH" ] || die "on branch $branch. Releases are cut from $BRANCH."

repo_slug="$(git remote get-url "$REMOTE" | sed -E 's#^(git@github\.com:|ssh://git@github\.com/|https://github\.com/)##; s#\.git$##')"
repo_owner="${repo_slug%%/*}"
upstream="$REMOTE/$BRANCH"

# --- where things stand ------------------------------------------------------------------------

gather() {
  ver="$(read_const devc/help.ts)"
  [ -n "$ver" ] || die "could not read VERSION from devc/help.ts"
  tag="v$ver"
  core_v="$(read_json devc-core/package.json)"
  [ -n "$core_v" ] || die "could not read the version from devc-core/package.json"

  # Every network call at once, each into its own file, behind one spinner: one after
  # another they were most of the wait before anything printed. gh's two are asked even
  # when the tag turns out not to be on origin, and then ignored.
  work_dir
  local d="$LOG_DIR/gather"
  rm -rf "$d" && mkdir -p "$d"
  (
    git fetch --quiet "$REMOTE" "$BRANCH" > /dev/null 2>&1
    echo $? > "$d/fetch.rc"
  ) &
  spin_pids="$!"
  (
    # The peeled line (^{}) comes last when the tag is annotated, so tail -1 is a commit.
    git ls-remote "$REMOTE" "refs/tags/$tag" "refs/tags/$tag^{}" > "$d/tag" 2> /dev/null
    echo $? > "$d/tag.rc"
  ) &
  spin_pids="$spin_pids $!"
  npm view @devc-tools/core versions --json > "$d/npm" 2> /dev/null &
  spin_pids="$spin_pids $!"
  if [ "$has_gh" -eq 1 ]; then
    # Several, with their commits: --branch matches the tag's *name*, so a tag deleted and
    # re-cut still lists the old tag's runs. The one wanted is picked by commit below.
    gh run list --repo "$repo_slug" --workflow release.yml --branch "$tag" --event push --limit 20 \
      --json databaseId,status,conclusion,url,headSha \
      --jq '.[] | "\(.headSha) \(.databaseId) \(.status) \(if .conclusion == "" then "-" else .conclusion end) \(.url)"' \
      > "$d/run" 2> /dev/null &
    spin_pids="$spin_pids $!"
    (gh release view "$tag" --repo "$repo_slug" > /dev/null 2>&1 && touch "$d/release") &
    spin_pids="$spin_pids $!"
  fi
  spin_wait "checking $REMOTE, npm and GitHub"

  [ "$(cat "$d/fetch.rc" 2> /dev/null)" = 0 ] ||
    die "could not fetch $REMOTE. Every decision here depends on what origin has."
  [ "$(cat "$d/tag.rc" 2> /dev/null)" = 0 ] || die "could not list $REMOTE's tags"
  remote_tag_sha="$(tail -1 "$d/tag" | cut -f1)"
  local_tag_sha="$(git rev-parse -q --verify "refs/tags/$tag^{commit}" 2> /dev/null || true)"
  head_sha="$(git rev-parse HEAD)"
  # Source changes since the current tag, which make a new release worth cutting. Only when the
  # tag is on origin (otherwise that release is still in flight) and its commit is here.
  unreleased=''
  if [ -n "$remote_tag_sha" ] && git cat-file -e "$remote_tag_sha^{commit}" 2> /dev/null; then
    # shellcheck disable=SC2086 # lists of dirs
    unreleased="$(changed_since "$remote_tag_sha" $BINARY_SOURCES $SHARED_SOURCES)"
  fi
  ahead="$(git rev-list --count "$upstream..HEAD")"
  behind="$(git rev-list --count "HEAD..$upstream")"

  local published
  published="$(cat "$d/npm")"
  [ -n "$published" ] || die "could not reach the npm registry. Whether core is in flight is read from it."
  core_on_npm=0
  # grep -F: as a regex, `0.2.1` would also match `0x2y1`.
  if printf '%s' "$published" | tr -d ' \n' | grep -Fq "\"$core_v\""; then core_on_npm=1; fi

  binaries_pending=0
  [ -n "$remote_tag_sha" ] || binaries_pending=1
  core_pending=$((1 - core_on_npm))

  dirty_release=''
  dirty_other=''
  local line path
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    path="${line:3}"
    if in_list "$path" "$BINARY_FILES $CORE_FILES"; then
      dirty_release="$dirty_release $path"
    else
      dirty_other="$dirty_other
$line"
    fi
  done << EOF
$(git status --porcelain)
EOF

  # release.yml's latest tag-push run for $tag, and whether its GitHub release exists. Only
  # with gh, and only once the tag is on origin.
  run_id=''
  run_status=''
  run_conclusion=''
  run_url=''
  gh_release=0
  if [ "$has_gh" -eq 1 ] && [ -n "$remote_tag_sha" ]; then
    # The newest run of the tag's commit (gh lists newest first).
    local sha
    read -r sha run_id run_status run_conclusion run_url << EOF
$(grep "^$remote_tag_sha " "$d/run" | head -1)
EOF
    [ ! -f "$d/release" ] || gh_release=1
  fi
}

# Whether the current tag's release is known to be published: its GitHub release exists. Without
# gh there is no way to know, so that answers "unknown".
release_state() {
  if [ "$binaries_pending" -eq 1 ]; then
    echo pending
  elif [ "$has_gh" -eq 0 ]; then
    echo unknown
  elif [ "$gh_release" -eq 1 ]; then
    echo published
  elif [ -z "$run_id" ]; then
    echo no-run
  elif [ "$run_status" != completed ]; then
    echo running
  else
    echo failed
  fi
}

report() {
  local b c m line
  m="$(git rev-parse --short HEAD)"
  [ "$ahead" -eq 0 ] || m="$m · $ahead unpushed"
  [ "$behind" -eq 0 ] || m="$m · $behind behind $upstream"
  case "$(release_state)" in
    pending)
      if [ -n "$local_tag_sha" ]; then b="$tag tagged locally only"; else b="not tagged yet"; fi
      ;;
    published) b="$tag released" ;;
    unknown) b="$tag tagged" ;;
    no-run) b="$tag tagged, no release.yml run found" ;;
    running) b="$tag tagged, release.yml $run_status" ;;
    failed) b="$tag tagged, release.yml $run_conclusion" ;;
  esac
  if [ "$core_on_npm" -eq 1 ]; then c="on npm"; else c="not on npm yet"; fi
  echo "main      $m"
  echo "binaries  $ver · $b"
  echo "core      $core_v · $c"
  [ -z "$unreleased" ] || echo "changed   since $tag: $unreleased"
  # shellcheck disable=SC2086 # counts the words of a path list
  [ -z "$dirty_release" ] || warn "$(set -- $dirty_release; echo $#) uncommitted version files (a bump not yet committed)"
  if [ -n "$dirty_other" ]; then
    warn "other uncommitted changes:"
    printf '%s\n' "$dirty_other" | while IFS= read -r line; do [ -z "$line" ] || note "$line"; done
  fi
  [ "$has_gh" -eq 1 ] || warn "no gh (or not logged in): release.yml cannot be watched"
}

# In the order `run` takes things: a tag already on origin is settled before anything else.
next_step() {
  if [ -n "$dirty_other" ]; then
    echo "commit or stash the changes outside the version files"
    return
  elif [ "$behind" -gt 0 ]; then
    echo "pull: $BRANCH is behind $upstream"
    return
  fi
  case "$(release_state)" in
    running)
      echo "wait for release.yml on $tag, or watch it with: $RUN_CMD"
      return
      ;;
    failed | no-run)
      echo "deal with release.yml on $tag (it offers a rerun or a re-cut): $RUN_CMD"
      return
      ;;
  esac
  if [ "$binaries_pending" -eq 0 ] && [ "$core_pending" -eq 0 ]; then
    if [ -n "$unreleased" ]; then
      echo "release $unreleased (changed since $tag): $RUN_CMD"
    else
      echo "nothing in flight or changed since $tag"
    fi
  elif [ -n "$dirty_release" ]; then
    echo "commit the version bump: $RUN_CMD"
  elif [ "$ahead" -gt 0 ]; then
    echo "push $ahead commit(s): $RUN_CMD"
  elif [ "$binaries_pending" -eq 1 ]; then
    echo "preflight, then tag and push $tag: $RUN_CMD"
  else
    echo "publish @devc-tools/core@$core_v: $RUN_CMD"
  fi
}

# --- the steps ---------------------------------------------------------------------------------

# What to bump, as chosen; empty for "not this one".
new_ver=''
new_core=''
choose_versions() {
  [ -z "$dirty_release" ] ||
    die "version files are modified, but neither version is in flight. Revert them (git checkout --$dirty_release) or commit them yourself."

  local nv='' want=1
  if [ -n "$unreleased" ]; then
    note "changed since $tag: $unreleased"
    # shellcheck disable=SC2086 # a list of dirs
    git --no-pager log --format='%h %s' "$remote_tag_sha..HEAD" -- $unreleased | head -8 | cut -c1-90 |
      while IFS= read -r l; do note "  $l"; done
  elif git cat-file -e "$remote_tag_sha^{commit}" 2> /dev/null; then
    note "no source changes since $tag (devc, devc-bridge, devc-sbx, devc-core)"
    confirm "Release the binaries anyway?" || want=0
  else
    note "$tag's commit is not in this checkout, so what changed since it is unknown"
  fi
  suggest "$ver"
  if [ "$want" -eq 1 ]; then
    nv="$(ask "Binaries version: [p]atch $next_patch, [m]inor $next_minor, X.Y.Z, or blank to skip:")" ||
      die "no answer"
  fi
  case "$nv" in
    p | patch) nv="$next_patch" ;;
    m | minor) nv="$next_minor" ;;
  esac
  if [ -n "$nv" ]; then
    valid_version "$nv" || die "'$nv' does not look like X.Y.Z (or X.Y.Z-suffix)"
    [ -z "$(git ls-remote "$REMOTE" "refs/tags/v$nv")" ] || die "v$nv is already a tag on $REMOTE"
  fi

  # Core only moves when it is published, and is only worth publishing when devc-core/ changed
  # since the last release. Its version has tracked the binaries', so that is the suggestion.
  local cv='' sugg
  if ! git cat-file -e "$remote_tag_sha^{commit}" 2> /dev/null ||
    ! git diff --quiet "$remote_tag_sha" HEAD -- devc-core \
      ':!devc-core/package.json' ':!devc-core/package-lock.json'; then
    suggest "$core_v"
    sugg="${nv:-$next_patch}"
    cv="$(ask "devc-core/ changed since $tag. Core version: [enter] $sugg, X.Y.Z, or n to skip:")" ||
      die "no answer"
    case "$cv" in
      '') cv="$sugg" ;;
      n | N | no) cv='' ;;
    esac
    [ -z "$cv" ] || valid_version "$cv" || die "'$cv' does not look like X.Y.Z (or X.Y.Z-suffix)"
  fi

  if [ -z "$nv" ] && [ -z "$cv" ]; then
    ok "nothing to release"
    exit 0
  fi
  new_ver="$nv"
  new_core="$cv"
}

bump_message() { # bump_message <binaries 0|1> <core 0|1> <tag> <core version>
  if [ "$1" -eq 1 ] && [ "$2" -eq 1 ]; then
    echo "Release $3 and @devc-tools/core $4"
  elif [ "$1" -eq 1 ]; then
    echo "Release $3"
  else
    echo "@devc-tools/core $4"
  fi
}

# Which halves the uncommitted version files belong to: sets dirty_bin / dirty_core.
dirty_halves() {
  local f
  dirty_bin=0
  dirty_core=0
  for f in $dirty_release; do
    if in_list "$f" "$BINARY_FILES"; then dirty_bin=1; else dirty_core=1; fi
  done
}

check_tree() {
  [ -z "$dirty_other" ] ||
    die "there are uncommitted changes outside the version files. Commit or stash them first."
  [ "$behind" -eq 0 ] || die "$BRANCH is $behind commit(s) behind $upstream. Pull (rebase) first."
}

# The one confirmation: lists every step left, from the state gathered and the versions chosen.
# `confirm_plan recut` is for a failed tag that is deleted and cut again.
approved_head=''
confirm_plan() {
  local recut=0 p_tag="$tag" p_core="$core_v" bin="$binaries_pending" core="$core_pending"
  local n="$ahead" msg='' what
  if [ "${1:-}" = recut ]; then
    recut=1
    bin=1
  fi
  if [ -n "$new_ver" ]; then
    p_tag="v$new_ver"
    bin=1
  fi
  if [ -n "$new_core" ]; then
    p_core="$new_core"
    core=1
  fi
  if [ -n "$new_ver$new_core" ]; then
    dirty_bin=0
    dirty_core=0
    [ -z "$new_ver" ] || dirty_bin=1
    [ -z "$new_core" ] || dirty_core=1
    msg="$(bump_message "$dirty_bin" "$dirty_core" "$p_tag" "$p_core")"
  elif [ -n "$dirty_release" ]; then
    dirty_halves
    msg="$(bump_message "$dirty_bin" "$dirty_core" "$p_tag" "$p_core")"
  fi

  echo "This will:"
  [ "$recut" -eq 0 ] || echo "  - delete the failed tag $tag, here and on $REMOTE"
  [ -z "$new_ver" ] || echo "  - bump the binaries $ver → $new_ver"
  [ -z "$new_core" ] || echo "  - bump core $core_v → $new_core"
  if [ -n "$msg" ]; then
    echo "  - commit \"$msg\""
    n=$((n + 1))
  fi
  if [ "$n" -gt 0 ]; then
    echo "  - push $n commit(s) to $upstream"
    if [ "$ahead" -gt 0 ]; then
      git --no-pager log --format='%h %s' "$upstream..HEAD" | head -5 | cut -c1-90 |
        while IFS= read -r l; do note "    $l"; done
      [ "$ahead" -le 5 ] || note "    … and $((ahead - 5)) more"
      feature_notes
    fi
  fi
  echo "  - run the preflight"
  if [ "$bin" -eq 1 ]; then
    if [ "$recut" -eq 0 ] && [ -z "$new_ver" ] && [ -n "$local_tag_sha" ] &&
      { [ "$local_tag_sha" != "$head_sha" ] || [ -n "$msg" ]; }; then
      echo "  - move the local tag $tag, now at $(git log -1 --format='%h %s' "$local_tag_sha" | cut -c1-60)"
    fi
    echo "  - tag $p_tag, push it, and wait for release.yml to publish the binaries"
  fi
  [ "$core" -eq 0 ] ||
    echo "  - npm publish @devc-tools/core@$p_core (an npm version can never be reused)"

  if [ "$bin" -eq 1 ]; then what="Release $p_tag"; else what="Publish @devc-tools/core@$p_core"; fi
  confirm "$what?" || die "stopped: nothing was changed"
  approved_head="$head_sha"
}

# Other people and agents commit on this checkout too; only what was listed goes out.
check_head() {
  [ "$(git rev-parse HEAD)" = "$approved_head" ] ||
    die "HEAD moved since you confirmed (now $(git log -1 --format='%h %s' | cut -c1-60)). '$RUN_CMD' lists the steps again."
}

apply_bump() {
  [ -z "$new_ver" ] ||
    quietly "bump binaries $ver → $new_ver" bump-version \
      env RELEASE_SH_DRIVER=1 bash scripts/bump-version.sh "$new_ver"
  [ -z "$new_core" ] ||
    quietly "bump core $core_v → $new_core" bump-core-version \
      env RELEASE_SH_DRIVER=1 bash scripts/bump-core-version.sh "$new_core"
  new_ver=''
  new_core=''
}

commit_bump() {
  [ -n "$dirty_release" ] || return 0
  local msg
  check_head
  dirty_halves
  msg="$(bump_message "$dirty_bin" "$dirty_core" "$tag" "$core_v")"
  # Only the version files, whatever else is staged.
  # shellcheck disable=SC2086 # word-split on purpose: a list of paths without spaces
  git commit --quiet -m "$msg" -- $dirty_release || die "git commit failed"
  [ "$(git rev-parse HEAD^)" = "$approved_head" ] ||
    die "another commit landed under the bump. '$RUN_CMD' lists the steps again."
  approved_head="$(git rev-parse HEAD)"
  ok "committed \"$msg\""
}

# Feature lines for a push: the ones that will publish, and a warning for one that changed but
# kept its version (that change does not publish). Features off PUBLISH_ALLOWLIST.txt never
# publish, so they are not mentioned.
feature_notes() {
  local ids id f old new
  ids="$(git diff --name-only "$upstream" HEAD -- features/ | cut -d/ -f2 | sort -u)"
  for id in $ids; do
    f="features/$id/devcontainer-feature.json"
    [ -f "$f" ] || continue
    grep -Eq "^[[:space:]]*$id[[:space:]]*\$" features/PUBLISH_ALLOWLIST.txt || continue
    old="$(git show "$upstream:$f" 2> /dev/null | read_json)"
    new="$(read_json "$f")"
    if [ "$old" = "$new" ]; then
      warn "Feature $id changed but is still $new: this change will not publish"
    else
      note "Feature $id ${old:-new} → $new will publish"
    fi
  done
}

push_main() {
  [ "$ahead" -gt 0 ] || return 0
  check_head
  git push --quiet "$REMOTE" "$approved_head:refs/heads/$BRANCH" || die "git push failed"
  ok "pushed $BRANCH"
}

preflight_done=0
released_now=0
run_preflight() {
  # shellcheck disable=SC2086 # flags only, never empty-quoted
  quietly "preflight" preflight \
    env RELEASE_SH_DRIVER=1 bash scripts/preflight-core-publish.sh $preflight_flags
  preflight_done=1
}

tag_release() {
  check_head
  if [ -n "$local_tag_sha" ] && [ "$local_tag_sha" != "$approved_head" ]; then
    git tag -d "$tag" > /dev/null || die "git tag -d $tag failed"
    local_tag_sha=''
  fi
  if [ -z "$local_tag_sha" ]; then git tag "$tag" "$approved_head" || die "git tag $tag failed"; fi
  # One tag by name, never --tags.
  # A minute early, for clock skew: watch_release ignores runs created before this, so a commit
  # re-cut under the same tag is not mistaken for its old, failed run.
  tag_pushed_at="$(iso_utc $(($(date +%s) - 60)))"
  git push --quiet "$REMOTE" "refs/tags/$tag" || die "pushing $tag failed. '$RUN_CMD' again retries."
  ok "pushed tag $tag"
}

tag_pushed_at=''
iso_utc() { # iso_utc <epoch>: GitHub's createdAt format, with BSD (macOS) or GNU date
  date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ 2> /dev/null || date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ
}

actions_url() { echo "https://github.com/$repo_slug/actions/workflows/release.yml"; }

delete_tag() {
  git push --quiet "$REMOTE" ":refs/tags/$tag" || die "deleting $tag on $REMOTE failed"
  if git rev-parse -q --verify "refs/tags/$tag" > /dev/null; then git tag -d "$tag" > /dev/null; fi
  ok "deleted $tag"
}

# A failed run with no GitHub release: nothing is published yet (the proxy image may be, and a
# re-cut overwrites it), so the tag can still be retried or taken back.
handle_failed_run() {
  warn "release.yml for $tag ${run_conclusion:-failed}, no GitHub release yet: ${run_url:-$(actions_url)}"
  local choice
  choice="$(ask "[r]erun failed jobs, re-[c]ut $tag from HEAD, [d]elete $tag and stop, or [q]uit?")" || die "no answer"
  case "$choice" in
    r | R)
      [ -n "$run_id" ] || die "there is no run to rerun. Check $(actions_url)"
      gh run rerun "$run_id" --failed --repo "$repo_slug" > /dev/null || die "gh run rerun failed"
      ok "rerunning the failed jobs"
      watch_release
      ;;
    c | C)
      gather
      check_tree
      confirm_plan recut
      delete_tag
      gather
      ;;
    d | D)
      delete_tag
      note "commit the fix, then '$RUN_CMD' re-cuts $tag from HEAD"
      exit 0
      ;;
    *) die "stopped. '$RUN_CMD' picks it back up." ;;
  esac
}

# Polls the run rather than `gh run watch`, whose full-screen refresh is most of a release's
# output: one line per status change (on a terminal, one line kept up to date).
watch_release() {
  if [ "$has_gh" -eq 0 ]; then
    confirm "Is release.yml for $tag green? ($(actions_url))" ||
      die "run '$RUN_CMD' again once it is (or to deal with a failure)"
    return 0
  fi
  local id='' i s c last='' start now sha
  # The run is the tag's commit's, created after this run pushed the tag (if it did): --branch
  # alone also matches the runs of an earlier tag of the same name.
  sha="$(git rev-parse -q --verify "refs/tags/$tag^{commit}" 2> /dev/null || true)"
  sha="${sha:-$remote_tag_sha}"
  for i in $(seq 1 20); do
    id="$(gh run list --repo "$repo_slug" --workflow release.yml --branch "$tag" --event push \
      --limit 20 --json databaseId,headSha,createdAt \
      --jq "[.[] | select(.headSha == \"$sha\" and .createdAt >= \"$tag_pushed_at\")][0].databaseId // empty" \
      2> /dev/null)"
    [ -n "$id" ] && break
    sleep 3
  done
  [ -n "$id" ] || die "no release.yml run appeared for $tag after a minute. Check $(actions_url)"
  note "release.yml: https://github.com/$repo_slug/actions/runs/$id (Ctrl-C is safe: '$RUN_CMD' resumes)"
  start="$(date +%s)"
  while :; do
    read -r s c << EOF
$(gh run view "$id" --repo "$repo_slug" --json status,conclusion --jq '"\(.status) \(.conclusion)"' 2> /dev/null)
EOF
    [ "$s" = completed ] && break
    now="$(date +%s)"
    if [ "$TTY_OUT" -eq 0 ] && [ "$s" != "$last" ]; then echo "… release.yml ${s:-?}"; fi
    last="$s"
    spin_for 20 "release.yml ${s:-?} ($(((now - start) / 60))m)"
  done
  [ "$TTY_OUT" -eq 0 ] || spin_clear
  if [ "$c" = success ]; then
    ok "release.yml green: https://github.com/$repo_slug/releases/tag/$tag"
    return 0
  fi
  gather
  handle_failed_run
}

# For a tag already on origin: make sure its release finished before anything else happens.
settle_existing_tag() {
  case "$(release_state)" in
    running | no-run) watch_release ;;
    failed) handle_failed_run ;;
  esac
}

publish_core() {
  # The preflight is what builds and smoke-tests dist/ (an unbuilt dist/ publishes an empty
  # package), so a run that resumes here runs it again.
  [ "$preflight_done" -eq 1 ] || run_preflight
  # With gh, settle_existing_tag or watch_release has already seen it go green; without, a
  # tag cut by this run was asked about in watch_release.
  if [ "$has_gh" -eq 0 ] && [ "$released_now" -eq 0 ]; then
    confirm "Is release.yml for $tag green? (core publishes only after the binaries)" ||
      die "run '$RUN_CMD' again once it is"
  fi
  check_head
  # Not quietly: npm may ask for a one-time password or a browser login.
  (cd devc-core && npm publish --access public --loglevel warn) ||
    die "npm publish failed. If logged out: npm login, then '$RUN_CMD' again."
  ok "published @devc-tools/core@$core_v"
}

# The proxy image has to be public for a released devc-sbx to pull it, and ghcr.io makes a new
# package private. Best-effort: a token without read:packages just skips this.
check_proxy_visibility() {
  [ "$has_gh" -eq 1 ] || return 0
  local vis
  vis="$(gh api "/orgs/$repo_owner/packages/container/devc-sbx-proxy" --jq .visibility 2> /dev/null || true)"
  [ "$vis" = private ] || return 0
  warn "ghcr.io/$repo_owner/devc-sbx-proxy is private; released devc-sbx cannot pull it. Make it public once:"
  note "https://github.com/orgs/$repo_owner/packages/container/devc-sbx-proxy/settings"
}

# --- main --------------------------------------------------------------------------------------

gather
report

if [ "$status_only" -eq 1 ]; then
  echo
  echo "next      $(next_step)"
  exit 0
fi
echo

check_tree

# A tag already on origin finishes first. Choosing to re-cut it confirms the plan there.
[ "$binaries_pending" -eq 1 ] || settle_existing_tag

if [ "$binaries_pending" -eq 0 ] && [ "$core_pending" -eq 0 ]; then
  choose_versions
fi
[ -n "$approved_head" ] || confirm_plan
apply_bump
gather
commit_bump
gather
push_main
gather

# A loop, not a single pass: a run that fails and is re-cut comes back here with the binaries in
# flight again.
while [ "$binaries_pending" -eq 1 ]; do
  commit_bump
  gather
  push_main
  gather
  run_preflight
  tag_release
  watch_release
  released_now=1
  gather
done

if [ "$core_pending" -eq 1 ]; then
  publish_core
fi

[ "$released_now" -eq 0 ] || check_proxy_visibility
ok "done"
