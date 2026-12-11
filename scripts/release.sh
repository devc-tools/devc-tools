#!/bin/bash
# One command for a devc-tools release. Run it, answer its prompts, and it takes whatever step
# comes next — bump, commit, push, preflight, tag, wait for release.yml, npm publish — from
# wherever the last run (or a step done by hand) left off.
#
#   bash scripts/release.sh status   # say where the release stands and what is next; change nothing
#   bash scripts/release.sh run      # do the next steps, asking before each outward one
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
#   6. wait for release.yml (gh run watch). A failed run offers a rerun of its failed jobs, or
#      deleting the tag so a fix can be re-cut (only while no GitHub release exists for it).
#   7. npm publish core, last, because an npm version can never be reused
#
# Every outward step (commit, push, tag, npm publish, deleting a tag) asks first.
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

if [ -t 1 ]; then
  BOLD=$'\033[1m'
  PLAIN=$'\033[0m'
else
  BOLD=''
  PLAIN=''
fi
step() {
  echo
  echo "${BOLD}== $*${PLAIN}"
}
info() { echo "   $*"; }
warn() { echo "   !! $*"; }
die() {
  echo
  echo "release: $*" >&2
  exit 1
}

# Prompts read the terminal rather than stdin, so `release.sh | tee log` still asks.
# RELEASE_SH_TTY replaces the terminal for a test harness feeding the answers from a file.
TTY_IN="${RELEASE_SH_TTY:-/dev/tty}"
confirm() { # confirm <question>; default no
  local reply
  read -r -p "   $1 [y/N] " reply <&3 || return 1
  case "$reply" in
    y | Y | yes | YES) return 0 ;;
    *) return 1 ;;
  esac
}
ask() { # ask <prompt> -> the answer on stdout (the prompt goes to the terminal)
  local reply
  read -r -p "   $1 " reply <&3 || return 1
  printf '%s' "$reply"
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

# --- environment -------------------------------------------------------------------------------

for c in git deno npm; do
  command -v "$c" > /dev/null 2>&1 || die "$c is not on PATH"
done
has_gh=0
if command -v gh > /dev/null 2>&1 && gh auth status > /dev/null 2>&1; then has_gh=1; fi

if [ "$status_only" -eq 0 ]; then
  if [ -f /.dockerenv ] && [ "$allow_container" -eq 0 ]; then
    die "this looks like the devcontainer. Run it on the host (the preflight builds against the host's devc-core/node_modules), or use 'status' to only look."
  fi
  # One descriptor for every prompt, so answers fed from a file are read in order. The braces
  # matter: a bare `exec 3< x 2> /dev/null` would silence stderr for the rest of the script.
  { exec 3< "$TTY_IN"; } 2> /dev/null ||
    die "no terminal to ask on (each outward step asks first). 'status' works without one."
fi

branch="$(git symbolic-ref --quiet --short HEAD)" || die "HEAD is detached. Check out $BRANCH."
[ "$branch" = "$BRANCH" ] || die "on branch $branch. Releases are cut from $BRANCH."

repo_slug="$(git remote get-url "$REMOTE" | sed -E 's#^(git@github\.com:|ssh://git@github\.com/|https://github\.com/)##; s#\.git$##')"
repo_owner="${repo_slug%%/*}"
upstream="$REMOTE/$BRANCH"

# --- where things stand ------------------------------------------------------------------------

gather() {
  git fetch --quiet "$REMOTE" "$BRANCH" ||
    die "could not fetch $REMOTE. Every decision here depends on what origin has."

  ver="$(read_const devc/help.ts)"
  [ -n "$ver" ] || die "could not read VERSION from devc/help.ts"
  tag="v$ver"
  core_v="$(read_json devc-core/package.json)"
  [ -n "$core_v" ] || die "could not read the version from devc-core/package.json"

  # The peeled line (^{}) comes last when the tag is annotated, so tail -1 is always a commit.
  remote_tag_sha="$(git ls-remote "$REMOTE" "refs/tags/$tag" "refs/tags/$tag^{}" | tail -1 | cut -f1)" ||
    die "could not list $REMOTE's tags"
  local_tag_sha="$(git rev-parse -q --verify "refs/tags/$tag^{commit}" 2> /dev/null || true)"
  head_sha="$(git rev-parse HEAD)"
  ahead="$(git rev-list --count "$upstream..HEAD")"
  behind="$(git rev-list --count "HEAD..$upstream")"

  local published
  published="$(npm view @devc-tools/core versions --json 2> /dev/null)"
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
    read -r run_id run_status run_conclusion run_url << EOF
$(gh run list --repo "$repo_slug" --workflow release.yml --branch "$tag" --event push --limit 1 \
      --json databaseId,status,conclusion,url \
      --jq '.[0] // empty | "\(.databaseId) \(.status) \(if .conclusion == "" then "-" else .conclusion end) \(.url)"' \
      2> /dev/null)
EOF
    if gh release view "$tag" --repo "$repo_slug" > /dev/null 2>&1; then gh_release=1; fi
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
  step "where things stand"
  info "$BRANCH        $(git rev-parse --short HEAD), $ahead ahead and $behind behind $upstream"
  local t
  if [ -n "$remote_tag_sha" ]; then
    t="tag $tag is on $REMOTE"
    case "$(release_state)" in
      published) t="$t, GitHub release published" ;;
      unknown) t="$t (release.yml status unknown without gh)" ;;
      no-run) t="$t, but no release.yml run found for it" ;;
      running) t="$t, release.yml $run_status" ;;
      failed) t="$t, release.yml $run_conclusion and no GitHub release" ;;
    esac
  elif [ -n "$local_tag_sha" ]; then
    t="tag $tag exists only locally: in flight"
  else
    t="no tag $tag yet: in flight"
  fi
  info "binaries    $ver, $t"
  if [ "$core_on_npm" -eq 1 ]; then
    info "core        $core_v, on npm"
  else
    info "core        $core_v, not on npm: in flight"
  fi
  [ -z "$dirty_release" ] || info "uncommitted version files:$dirty_release"
  [ -z "$dirty_other" ] || info "other uncommitted changes:$dirty_other"
  [ "$has_gh" -eq 1 ] || info "gh          not installed or not logged in: release.yml cannot be watched"
}

next_step() {
  if [ -n "$dirty_other" ]; then
    echo "commit or stash the changes outside the version files"
  elif [ "$behind" -gt 0 ]; then
    echo "pull: $BRANCH is behind $upstream"
  elif [ "$binaries_pending" -eq 0 ] && [ "$core_pending" -eq 0 ]; then
    case "$(release_state)" in
      running) echo "wait for release.yml on $tag" ;;
      failed | no-run) echo "deal with release.yml on $tag ('release.sh run' offers a rerun or a re-cut)" ;;
      *) echo "nothing in flight: 'release.sh run' starts a new release" ;;
    esac
  elif [ -n "$dirty_release" ]; then
    echo "commit the version bump"
  elif [ "$ahead" -gt 0 ]; then
    echo "push $ahead commit(s) to $upstream"
  elif [ "$binaries_pending" -eq 1 ]; then
    echo "preflight, then tag and push $tag"
  else
    case "$(release_state)" in
      running | failed | no-run) echo "release.yml on $tag has to go green before core is published" ;;
      *) echo "publish @devc-tools/core@$core_v" ;;
    esac
  fi
}

# --- the steps ---------------------------------------------------------------------------------

start_release() {
  step "start a release"
  [ -z "$dirty_release" ] ||
    die "version files are modified, but neither version is in flight:$dirty_release
release: revert them (git checkout --$dirty_release) or commit them yourself."

  suggest "$ver"
  info "binaries are at $ver (released as $tag)"
  local nv
  nv="$(ask "new binaries version: [p]atch $next_patch, [m]inor $next_minor, any X.Y.Z[-rc.N], or blank for none:")" ||
    die "no answer"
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
  local cv='' core_changed=1 sugg
  if git cat-file -e "$remote_tag_sha^{commit}" 2> /dev/null &&
    git diff --quiet "$remote_tag_sha" HEAD -- devc-core \
      ':!devc-core/package.json' ':!devc-core/package-lock.json'; then
    core_changed=0
  fi
  if [ "$core_changed" -eq 1 ]; then
    suggest "$core_v"
    sugg="${nv:-$next_patch}"
    info "devc-core/ changed since $tag; @devc-tools/core is at $core_v (on npm)"
    cv="$(ask "publish core too? new core version ([enter] for $sugg, n for no):")" || die "no answer"
    case "$cv" in
      '') cv="$sugg" ;;
      n | N | no) cv='' ;;
    esac
    [ -z "$cv" ] || valid_version "$cv" || die "'$cv' does not look like X.Y.Z (or X.Y.Z-suffix)"
  else
    info "devc-core/ unchanged since $tag: core stays at $core_v"
  fi

  if [ -z "$nv" ] && [ -z "$cv" ]; then
    info "nothing to release."
    exit 0
  fi
  if [ -n "$nv" ]; then
    step "bump the binaries to $nv"
    RELEASE_SH_DRIVER=1 bash scripts/bump-version.sh "$nv" || die "bump-version.sh failed"
  fi
  if [ -n "$cv" ]; then
    step "bump @devc-tools/core to $cv"
    RELEASE_SH_DRIVER=1 bash scripts/bump-core-version.sh "$cv" || die "bump-core-version.sh failed"
  fi
}

commit_bump() {
  [ -n "$dirty_release" ] || return 0
  step "commit the version bump"
  # shellcheck disable=SC2086 # word-split on purpose: a list of paths without spaces
  git --no-pager diff --stat -- $dirty_release

  local f bin=0 core=0 msg
  for f in $dirty_release; do
    if in_list "$f" "$BINARY_FILES"; then bin=1; else core=1; fi
  done
  if [ "$bin" -eq 1 ] && [ "$core" -eq 1 ]; then
    msg="Release $tag and @devc-tools/core $core_v"
  elif [ "$bin" -eq 1 ]; then
    msg="Release $tag"
  else
    msg="@devc-tools/core $core_v"
  fi
  info "commit message: $msg"
  confirm "Commit these files?" || die "stopped before committing."
  # shellcheck disable=SC2086
  git add -- $dirty_release && git commit --quiet -m "$msg" || die "git commit failed"
}

# The Features a push touches, each with what publish-feature.yml will make of it. A Feature
# publishes only when its version moved and it is on features/PUBLISH_ALLOWLIST.txt.
feature_notes() {
  local ids id f old new note
  ids="$(git diff --name-only "$upstream" HEAD -- features/ | cut -d/ -f2 | sort -u)"
  [ -n "$ids" ] || return 0
  info "Features this push touches (publish-feature.yml runs on it):"
  for id in $ids; do
    f="features/$id/devcontainer-feature.json"
    [ -f "$f" ] || continue
    old="$(git show "$upstream:$f" 2> /dev/null | read_json)"
    new="$(read_json "$f")"
    if ! grep -Eq "^[[:space:]]*$id[[:space:]]*\$" features/PUBLISH_ALLOWLIST.txt; then
      note="not on PUBLISH_ALLOWLIST.txt: does not publish"
    elif [ -z "$old" ]; then
      note="new, publishes $new"
    elif [ "$old" = "$new" ]; then
      note="CHANGED BUT STILL $new: this change does not publish (fine if it is only tests or docs)"
    else
      note="$old -> $new, publishes"
    fi
    info "  $id: $note"
  done
}

push_main() {
  [ "$ahead" -gt 0 ] || return 0
  step "push $BRANCH"
  git --no-pager log --oneline "$upstream..HEAD" | sed 's/^/   /'
  feature_notes
  confirm "Push these $ahead commit(s) to $upstream?" || die "stopped before pushing."
  git push "$REMOTE" "$BRANCH" || die "git push failed"
}

preflight_done=0
released_now=0
run_preflight() {
  step "preflight (scripts/preflight-core-publish.sh)"
  # shellcheck disable=SC2086 # flags only, never empty-quoted
  RELEASE_SH_DRIVER=1 bash scripts/preflight-core-publish.sh $preflight_flags ||
    die "the preflight failed. Fix it on $BRANCH, then run 'release.sh run' again."
  preflight_done=1
}

tag_release() {
  step "tag $tag"
  if [ -n "$local_tag_sha" ] && [ "$local_tag_sha" != "$head_sha" ]; then
    warn "a local tag $tag already exists, at $(git log -1 --format='%h %s' "$local_tag_sha"), not at HEAD"
    confirm "Delete that local tag (it is not on $REMOTE) and tag HEAD instead?" ||
      die "stopped: tag $tag is local and not at HEAD."
    git tag -d "$tag" > /dev/null || die "git tag -d $tag failed"
    local_tag_sha=''
  fi
  info "HEAD is $(git log -1 --format='%h %s')"
  confirm "Tag it $tag and push the tag to $REMOTE? This starts release.yml." ||
    die "stopped before tagging."
  if [ -z "$local_tag_sha" ]; then git tag "$tag" || die "git tag $tag failed"; fi
  # One tag by name, never --tags.
  git push "$REMOTE" "refs/tags/$tag" || die "pushing $tag failed. Run 'release.sh run' again to retry."
}

actions_url() { echo "https://github.com/$repo_slug/actions/workflows/release.yml"; }

# A failed run with no GitHub release: nothing is published yet (the proxy image may be, and a
# re-cut overwrites it), so the tag can still be retried or taken back.
handle_failed_run() {
  warn "release.yml for $tag did not succeed${run_conclusion:+ ($run_conclusion)}: ${run_url:-$(actions_url)}"
  warn "no GitHub release exists for $tag, so it can still be retried or re-cut."
  local choice
  choice="$(ask "[r]erun its failed jobs, [d]elete tag $tag (here and on $REMOTE) to fix and re-cut, or [q]uit?")" ||
    die "no answer"
  case "$choice" in
    r | R)
      [ -n "$run_id" ] || die "there is no run to rerun. Check $(actions_url)"
      gh run rerun "$run_id" --failed --repo "$repo_slug" || die "gh run rerun failed"
      watch_release
      ;;
    d | D)
      confirm "Delete tag $tag from $REMOTE and locally?" || die "stopped."
      git push "$REMOTE" ":refs/tags/$tag" || die "deleting $tag on $REMOTE failed"
      if git rev-parse -q --verify "refs/tags/$tag" > /dev/null; then git tag -d "$tag" > /dev/null; fi
      info "tag $tag deleted. Commit the fix to $BRANCH, then run 'release.sh run' again: it tags the new HEAD."
      exit 0
      ;;
    *) die "stopped. Run 'release.sh run' again when ready." ;;
  esac
}

watch_release() {
  step "release.yml for $tag"
  if [ "$has_gh" -eq 0 ]; then
    info "watch it at $(actions_url)"
    confirm "Has release.yml for $tag finished green?" ||
      die "run 'release.sh run' again once it has (or to deal with a failure)."
    return 0
  fi
  local id='' i
  for i in $(seq 1 20); do
    id="$(gh run list --repo "$repo_slug" --workflow release.yml --branch "$tag" --event push \
      --limit 1 --json databaseId --jq '.[0].databaseId // empty' 2> /dev/null)"
    [ -n "$id" ] && break
    sleep 3
  done
  [ -n "$id" ] || die "no release.yml run appeared for $tag after a minute. Check $(actions_url)"
  info "watching run $id. Ctrl-C is safe: run 'release.sh run' again to pick the wait back up."
  if gh run watch "$id" --repo "$repo_slug" --exit-status --interval 30; then
    info "release.yml is green: https://github.com/$repo_slug/releases/tag/$tag"
    return 0
  fi
  gather
  handle_failed_run
}

# For a tag already on origin: make sure its release finished before anything else happens.
settle_existing_tag() {
  case "$(release_state)" in
    running) watch_release ;;
    no-run)
      warn "$tag is on $REMOTE, but no release.yml run was found for it."
      watch_release
      ;;
    failed) handle_failed_run ;;
  esac
}

publish_core() {
  step "publish @devc-tools/core@$core_v"
  # The preflight is what builds and smoke-tests dist/ (an unbuilt dist/ publishes an empty
  # package), so a run that resumes here runs it again.
  [ "$preflight_done" -eq 1 ] || run_preflight
  # With gh, settle_existing_tag or watch_release has already seen it go green; without, a
  # tag cut by this run was asked about in watch_release.
  if [ "$has_gh" -eq 0 ] && [ "$released_now" -eq 0 ]; then
    confirm "Is release.yml for $tag green? (core is published only after the binaries release)" ||
      die "run 'release.sh run' again once it is."
  fi
  confirm "Run npm publish --access public in devc-core/? An npm version can never be reused." ||
    die "stopped before npm publish."
  (cd devc-core && npm publish --access public) ||
    die "npm publish failed. If you are logged out: npm login, then run 'release.sh run' again."
  info "published: https://www.npmjs.com/package/@devc-tools/core/v/$core_v"
}

# The proxy image has to be public for a released devc-sbx to pull it, and ghcr.io makes a new
# package private. Best-effort: a token without read:packages just skips this.
check_proxy_visibility() {
  [ "$has_gh" -eq 1 ] || return 0
  local vis
  vis="$(gh api "/orgs/$repo_owner/packages/container/devc-sbx-proxy" --jq .visibility 2> /dev/null || true)"
  if [ "$vis" = private ]; then
    warn "ghcr.io/$repo_owner/devc-sbx-proxy is private, so a released devc-sbx cannot pull it."
    warn "make it public once: https://github.com/orgs/$repo_owner/packages/container/devc-sbx-proxy/settings"
  fi
}

# --- main --------------------------------------------------------------------------------------

gather
report

if [ "$status_only" -eq 1 ]; then
  echo
  info "next: $(next_step)"
  exit 0
fi

[ -z "$dirty_other" ] ||
  die "there are uncommitted changes outside the version files. Commit or stash them first."
[ "$behind" -eq 0 ] || die "$BRANCH is $behind commit(s) behind $upstream. Pull (rebase) first."

# A tag already on origin finishes first. If it was deleted to re-cut, this exits.
[ "$binaries_pending" -eq 1 ] || settle_existing_tag

if [ "$binaries_pending" -eq 0 ] && [ "$core_pending" -eq 0 ]; then
  start_release
  gather
fi

commit_bump
gather
push_main
gather

if [ "$binaries_pending" -eq 1 ]; then
  run_preflight
  tag_release
  watch_release
  released_now=1
  gather
fi

if [ "$core_pending" -eq 1 ]; then
  publish_core
fi

[ "$released_now" -eq 0 ] || check_proxy_visibility

step "done"
gather
case "$(release_state)" in
  published) info "binaries $ver: released, https://github.com/$repo_slug/releases/tag/$tag" ;;
  unknown) info "binaries $ver: tagged $tag (check the release with gh, or on GitHub)" ;;
  *) info "binaries $ver: $(release_state)" ;;
esac
if [ "$core_on_npm" -eq 1 ]; then info "core $core_v: on npm"; else info "core $core_v: not on npm"; fi
