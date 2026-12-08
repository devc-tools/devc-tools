#!/usr/bin/env bash
# The devc-sbx-gh-api capture pass, inside the capture sandbox (run by capture.sh through
# `devc-sbx exec`, never by hand):
#
#   driver.sh OWNER/REPO RUN_ID
#
# Runs each candidate `gh` command of the plan's draft Operations table as the sandbox user, with
# the sandbox's placeholder GH_TOKEN; the proxy (in its GitHub API capture mode) swaps in the real
# token and logs every request. Reads run on OWNER/REPO and the account. Writes run on OWNER/REPO
# only, and everything they change is an object this run creates (names carry RUN_ID): two
# branches, a file on each, two PRs (one merged, one closed), an issue (closed, then deleted), a
# label, a release with its tag and assets (deleted), a workflow file on the default branch with
# its runs (cancelled, deleted; the file is removed again). Nothing that existed before is edited,
# closed or deleted.
#
# Writes to $OUT (/tmp/gh-capture): commands.tsv (start, end, exit, group, name, argv per
# command; start and end in seconds since the epoch, this kernel's clock, which the proxy's
# container shares) and transcript.txt (each command's output, cut at 4000 bytes: your repo's
# data, review before sharing).
# The GraphQL documents are single-quoted on purpose: their $variables are GraphQL's.
# shellcheck disable=SC2016
set -uo pipefail

REPO=${1:?OWNER/REPO}
ID=${2:?RUN_ID}
OUT=/tmp/gh-capture
mkdir -p "$OUT"
: >"$OUT/commands.tsv"
: >"$OUT/transcript.txt"
cd "$OUT" || exit 1

export GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 GH_PAGER=cat NO_COLOR=1 GH_SPINNER_DISABLED=1
if [ -z "${GH_TOKEN:-}" ]; then
  echo "driver.sh: GH_TOKEN is not set in the sandbox; is this a devc-sbx sandbox?" >&2
  exit 1
fi

LAST="" LAST_EXIT=0
# cap GROUP NAME CMD…: one command, timed, its output in the transcript.
cap() {
  local group=$1 name=$2
  shift 2
  local start end
  start=$(date +%s.%N)
  LAST=$(timeout 300 "$@" 2>&1 </dev/null)
  LAST_EXIT=$?
  end=$(date +%s.%N)
  printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$start" "$end" "$LAST_EXIT" "$group" "$name" \
    "$(printf '%s ' "$@" | tr '\t\n' '  ' | cut -c1-400)" >>"$OUT/commands.tsv"
  {
    printf -- '---- %s %s (exit %s)\n$ %s\n' "$group" "$name" "$LAST_EXIT" "$*"
    printf '%s\n' "$LAST" | head -c 4000
    printf '\n'
  } >>"$OUT/transcript.txt"
  printf '  %-22s %-30s exit %s\n' "$group" "$name" "$LAST_EXIT" >&2
  # Keeps each command's requests apart from the next one's.
  sleep 0.3
}
say() { printf '== %s\n' "$*" >&2; printf '== %s\n' "$*" >>"$OUT/transcript.txt"; }
# last: the last command's output, when it succeeded; else empty.
last() { [ "$LAST_EXIT" = 0 ] && printf '%s' "$LAST" | tail -n 1; }

OWNER=${REPO%%/*}
NAME=${REPO#*/}
BR1=devc-sbx-capture-$ID-a
BR2=devc-sbx-capture-$ID-b
LABEL=devc-sbx-capture-$ID
TAG=devc-sbx-capture-$ID
WF=devc-sbx-capture-$ID.yml
TITLE="devc-sbx capture $ID (safe to delete)"

say "capture run $ID on $REPO; gh $(gh --version | head -1)"

# ---- account ----
cap user.read auth-status gh auth status
cap user.read api-user gh api user --jq .login
cap user.read status gh status
cap user.read repo-list gh repo list --limit 5

# ---- repo.read ----
cap repo.read repo-view gh repo view "$REPO"
cap repo.read repo-view-json gh repo view "$REPO" --json name,owner,defaultBranchRef,viewerPermission,isPrivate
cap repo.read default-branch gh repo view "$REPO" --json defaultBranchRef --jq .defaultBranchRef.name
BASE=$(last)
cap repo.read repo-clone gh repo clone "$REPO" "$OUT/clone" -- --depth 1
cap repo.read label-list gh label list -R "$REPO"
cap repo.read search-prs gh search prs --repo "$REPO" --limit 5
cap repo.read search-issues gh search issues --repo "$REPO" --limit 5
if [ -z "$BASE" ]; then
  say "could not read $REPO's default branch; the writes are skipped"
  exit 0
fi

# ---- setup: two branches with a file each (REST, as gh api; not a gh command of their own) ----
cap setup base-sha gh api "repos/$REPO/git/ref/heads/$BASE" --jq .object.sha
BASE_SHA=$(last)
for br in "$BR1" "$BR2"; do
  cap setup "create-branch-${br: -1}" gh api -X POST "repos/$REPO/git/refs" -f "ref=refs/heads/$br" -f "sha=$BASE_SHA"
  cap setup "put-file-${br: -1}" gh api -X PUT "repos/$REPO/contents/devc-sbx-capture/$ID-${br: -1}.txt" \
    -f "message=devc-sbx capture $ID" -f "content=$(printf 'capture %s\nline 2\nline 3\n' "$ID" | base64 | tr -d '\n')" \
    -f "branch=$br"
done
cap setup label-create gh label create "$LABEL" -R "$REPO" --description "devc-sbx capture $ID" --color ededed

# ---- pr.create ----
cap pr.create pr-create gh pr create -R "$REPO" --head "$BR1" --base "$BASE" --title "$TITLE" --body "capture body"
PR1=$(last | grep -oE '[0-9]+$')
cap pr.create pr-create-draft gh pr create -R "$REPO" --head "$BR2" --base "$BASE" --draft --title "$TITLE (draft)" --body "capture body"
PR2=$(last | grep -oE '[0-9]+$')

if [ -n "$PR1" ]; then
  # ---- pr.read ----
  cap pr.read pr-list gh pr list -R "$REPO"
  cap pr.read pr-list-search gh pr list -R "$REPO" --state all --search "devc-sbx capture"
  cap pr.read pr-view gh pr view "$PR1" -R "$REPO"
  cap pr.read pr-view-comments gh pr view "$PR1" -R "$REPO" --comments
  cap pr.read pr-view-json gh pr view "$PR1" -R "$REPO" --json number,title,state,headRefName,reviews,reviewDecision,statusCheckRollup,files,commits,comments
  cap pr.read pr-diff gh pr diff "$PR1" -R "$REPO"
  cap pr.read pr-checks gh pr checks "$PR1" -R "$REPO"
  cap pr.read pr-status gh pr status -R "$REPO"
  cap pr.read pr-node-id gh pr view "$PR1" -R "$REPO" --json id --jq .id
  PR1_ID=$(last)
  cap pr.read pr-head-sha gh pr view "$PR1" -R "$REPO" --json headRefOid --jq .headRefOid
  PR1_SHA=$(last)

  # ---- pr.edit ----
  cap pr.edit pr-edit gh pr edit "$PR1" -R "$REPO" --title "$TITLE (edited)" --body "capture body (edited)"
  cap pr.edit pr-edit-add-label gh pr edit "$PR1" -R "$REPO" --add-label "$LABEL"
  cap pr.edit pr-edit-remove-label gh pr edit "$PR1" -R "$REPO" --remove-label "$LABEL"
  [ -n "$PR2" ] && cap pr.edit pr-ready gh pr ready "$PR2" -R "$REPO"
  [ -n "$PR2" ] && cap pr.edit pr-ready-undo gh pr ready "$PR2" -R "$REPO" --undo

  # ---- pr.comment ----
  cap pr.comment pr-comment gh pr comment "$PR1" -R "$REPO" --body "capture comment"
  cap pr.comment pr-comment-edit-last gh pr comment "$PR1" -R "$REPO" --edit-last --body "capture comment (edited)"

  # ---- pr.review: gh pr review, then devc-bridge's review GraphQL (as gh api graphql) ----
  cap pr.review pr-review-comment gh pr review "$PR1" -R "$REPO" --comment --body "capture review"
  if [ -n "$PR1_ID" ] && [ -n "$PR1_SHA" ]; then
    FILE=devc-sbx-capture/$ID-a.txt
    cap pr.review gql-add-review gh api graphql \
      -f query='mutation($id:ID!,$commit:GitObjectID!){addPullRequestReview(input:{pullRequestId:$id,commitOID:$commit}){pullRequestReview{id}}}' \
      -f id="$PR1_ID" -f commit="$PR1_SHA" --jq .data.addPullRequestReview.pullRequestReview.id
    REVIEW=$(last)
    if [ -n "$REVIEW" ]; then
      cap pr.review gql-add-thread gh api graphql \
        -f query='mutation($review:ID!,$path:String!,$line:Int!,$side:DiffSide!,$body:String!){addPullRequestReviewThread(input:{pullRequestReviewId:$review,path:$path,line:$line,side:$side,body:$body}){thread{id comments(first:1){nodes{id}}}}}' \
        -f review="$REVIEW" -f path="$FILE" -F line=2 -f side=RIGHT -f body="capture thread" \
        --jq '.data.addPullRequestReviewThread.thread | .id + " " + .comments.nodes[0].id'
      THREAD=$(last | cut -d' ' -f1)
      COMMENT=$(last | cut -d' ' -f2)
      [ -n "$COMMENT" ] && cap pr.review gql-update-comment gh api graphql \
        -f query='mutation($id:ID!,$body:String!){updatePullRequestReviewComment(input:{pullRequestReviewCommentId:$id,body:$body}){pullRequestReviewComment{id}}}' \
        -f id="$COMMENT" -f body="capture thread (edited)"
      cap pr.review gql-submit-review gh api graphql \
        -f query='mutation($id:ID!,$body:String!){submitPullRequestReview(input:{pullRequestReviewId:$id,event:COMMENT,body:$body}){pullRequestReview{id}}}' \
        -f id="$REVIEW" -f body="capture review (submitted)"
      if [ -n "$THREAD" ]; then
        cap pr.read gql-review-threads gh api graphql \
          -f query='query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:20){nodes{id isResolved comments(first:5){nodes{id author{login}}}}}}}}' \
          -f owner="$OWNER" -f name="$NAME" -F number="$PR1"
        cap pr.read gql-thread-node gh api graphql \
          -f query='query($id:ID!){node(id:$id){__typename ... on PullRequestReviewThread{isResolved pullRequest{number repository{nameWithOwner}}}}}' \
          -f id="$THREAD"
        cap pr.comment gql-thread-reply gh api graphql \
          -f query='mutation($thread:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$thread,body:$body}){comment{id}}}' \
          -f thread="$THREAD" -f body="capture reply"
        cap pr.review gql-resolve-thread gh api graphql \
          -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' -f id="$THREAD"
        cap pr.review gql-unresolve-thread gh api graphql \
          -f query='mutation($id:ID!){unresolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' -f id="$THREAD"
      fi
    fi
    # A pending review discarded, as gh-pr-pending-review does.
    cap pr.review gql-add-review-2 gh api graphql \
      -f query='mutation($id:ID!,$commit:GitObjectID!){addPullRequestReview(input:{pullRequestId:$id,commitOID:$commit}){pullRequestReview{id}}}' \
      -f id="$PR1_ID" -f commit="$PR1_SHA" --jq .data.addPullRequestReview.pullRequestReview.id
    REVIEW2=$(last)
    [ -n "$REVIEW2" ] && cap pr.review gql-delete-review gh api graphql \
      -f query='mutation($id:ID!){deletePullRequestReview(input:{pullRequestReviewId:$id}){pullRequestReview{id}}}' \
      -f id="$REVIEW2"
    cap pr.review gql-mark-viewed gh api graphql \
      -f query='mutation($id:ID!,$path:String!){markFileAsViewed(input:{pullRequestId:$id,path:$path}){pullRequest{id}}}' \
      -f id="$PR1_ID" -f path="$FILE"
    cap pr.review gql-unmark-viewed gh api graphql \
      -f query='mutation($id:ID!,$path:String!){unmarkFileAsViewed(input:{pullRequestId:$id,path:$path}){pullRequest{id}}}' \
      -f id="$PR1_ID" -f path="$FILE"
  fi

  # ---- pr.close (the draft PR), pr.merge (the first) ----
  if [ -n "$PR2" ]; then
    cap pr.close pr-close gh pr close "$PR2" -R "$REPO" --comment "capture: closing"
    cap pr.close pr-reopen gh pr reopen "$PR2" -R "$REPO"
    cap pr.close pr-close-delete-branch gh pr close "$PR2" -R "$REPO" --delete-branch
  fi
  cap pr.merge pr-merge gh pr merge "$PR1" -R "$REPO" --squash --delete-branch
else
  say "no PR was created; the PR commands are skipped"
fi

# ---- issues ----
cap issue.create issue-create gh issue create -R "$REPO" --title "$TITLE" --body "capture body"
ISSUE=$(last | grep -oE '[0-9]+$')
cap issue.read issue-list gh issue list -R "$REPO"
cap issue.read issue-status gh issue status -R "$REPO"
if [ -n "$ISSUE" ]; then
  cap issue.read issue-view gh issue view "$ISSUE" -R "$REPO"
  cap issue.read issue-view-comments gh issue view "$ISSUE" -R "$REPO" --comments
  cap issue.read issue-view-json gh issue view "$ISSUE" -R "$REPO" --json number,title,state,labels,comments,assignees
  cap issue.edit issue-edit gh issue edit "$ISSUE" -R "$REPO" --title "$TITLE (edited)" --body "capture body (edited)"
  cap issue.edit issue-edit-add-label gh issue edit "$ISSUE" -R "$REPO" --add-label "$LABEL"
  cap issue.edit issue-edit-assign gh issue edit "$ISSUE" -R "$REPO" --add-assignee @me
  cap issue.comment issue-comment gh issue comment "$ISSUE" -R "$REPO" --body "capture comment"
  cap issue.comment issue-comment-edit-last gh issue comment "$ISSUE" -R "$REPO" --edit-last --body "capture comment (edited)"
  cap issue.close issue-close gh issue close "$ISSUE" -R "$REPO" --comment "capture: closing"
  cap issue.close issue-reopen gh issue reopen "$ISSUE" -R "$REPO"
  cap issue.close issue-close-not-planned gh issue close "$ISSUE" -R "$REPO" --reason "not planned"
  # Not in the draft table: needs admin on the repo.
  cap issue.delete issue-delete gh issue delete "$ISSUE" -R "$REPO" --yes
fi

# ---- actions: a workflow_dispatch workflow on the default branch (needs the token's workflow
# scope), dispatched, cancelled, rerun, cancelled, its runs deleted, the file removed ----
cap actions.read workflow-list gh workflow list -R "$REPO"
cap actions.read run-list gh run list -R "$REPO" --limit 5
WF_YAML=$(printf 'name: devc-sbx capture %s\non: workflow_dispatch\njobs:\n  wait:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo capture; sleep 90\n' "$ID")
cap setup put-workflow gh api -X PUT "repos/$REPO/contents/.github/workflows/$WF" \
  -f "message=devc-sbx capture $ID: workflow" -f "content=$(printf '%s\n' "$WF_YAML" | base64 | tr -d '\n')" \
  -f "branch=$BASE" --jq .content.sha
WF_SHA=$(last)
if [ -n "$WF_SHA" ]; then
  sleep 5
  cap actions.read workflow-view gh workflow view "$WF" -R "$REPO"
  cap actions.dispatch workflow-run gh workflow run "$WF" -R "$REPO" --ref "$BASE"
  RUN=""
  for i in 1 2 3 4 5 6 7 8 9 10; do
    sleep 3
    cap actions.read "run-list-workflow-$i" gh run list -R "$REPO" --workflow "$WF" --limit 1 --json databaseId --jq '.[0].databaseId'
    RUN=$(last)
    [ -n "$RUN" ] && break
  done
  if [ -n "$RUN" ]; then
    cap actions.read run-view gh run view "$RUN" -R "$REPO"
    cap actions.read run-view-json gh run view "$RUN" -R "$REPO" --json status,conclusion,jobs
    cap actions.cancel run-cancel gh run cancel "$RUN" -R "$REPO"
    for i in 1 2 3 4 5 6 7 8 9 10; do
      sleep 3
      cap actions.read "run-status-$i" gh run view "$RUN" -R "$REPO" --json status --jq .status
      [ "$(last)" = completed ] && break
    done
    cap actions.read run-view-log gh run view "$RUN" -R "$REPO" --log
    cap actions.rerun run-rerun gh run rerun "$RUN" -R "$REPO"
    sleep 5
    cap actions.cancel run-cancel-2 gh run cancel "$RUN" -R "$REPO"
    for i in 1 2 3 4 5 6 7 8 9 10; do
      sleep 3
      cap actions.read "run-status-2-$i" gh run view "$RUN" -R "$REPO" --json status --jq .status
      [ "$(last)" = completed ] && break
    done
    # Not in the draft table.
    cap actions.delete run-delete gh run delete "$RUN" -R "$REPO"
  else
    say "the dispatched run did not show up; the run commands are skipped"
  fi
  cap setup delete-workflow gh api -X DELETE "repos/$REPO/contents/.github/workflows/$WF" \
    -f "message=devc-sbx capture $ID: workflow removed" -f "sha=$WF_SHA" -f "branch=$BASE"
else
  say "the workflow file could not be written (no workflow scope? gh auth refresh -s workflow); the actions writes are skipped"
fi

# ---- releases ----
printf 'capture asset %s\n' "$ID" >"$OUT/asset-a.txt"
printf 'capture asset %s (2)\n' "$ID" >"$OUT/asset-b.txt"
cap release.read release-list gh release list -R "$REPO"
cap release.create release-create gh release create "$TAG" "$OUT/asset-a.txt" -R "$REPO" --target "$BASE" --title "$TITLE" --notes "capture notes"
if [ "$LAST_EXIT" = 0 ]; then
  cap release.read release-view gh release view "$TAG" -R "$REPO"
  cap release.read release-download gh release download "$TAG" -R "$REPO" -p 'asset-*' -D "$OUT/download" --clobber
  cap release.edit release-edit gh release edit "$TAG" -R "$REPO" --notes "capture notes (edited)"
  cap release.create release-upload gh release upload "$TAG" "$OUT/asset-b.txt" -R "$REPO"
  cap release.delete release-delete-asset gh release delete-asset "$TAG" asset-b.txt -R "$REPO" --yes
  cap release.delete release-delete gh release delete "$TAG" -R "$REPO" --yes --cleanup-tag
fi

# ---- cleanup of what is left (the merged PR's branch is already deleted) ----
cap setup label-delete gh label delete "$LABEL" -R "$REPO" --yes
for br in "$BR1" "$BR2"; do
  cap setup "delete-branch-${br: -1}" gh api -X DELETE "repos/$REPO/git/refs/heads/$br"
done

say "done"
