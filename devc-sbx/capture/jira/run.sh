#!/usr/bin/env bash
# The devc-sbx-jira capture pass, inside the capture container (started by capture.sh).
# acli runs as vscode with a placeholder token; the proxy (addon.py, as root) holds the real one
# and swaps it in on Atlassian hosts, as the planned devc-sbx proxy would.
# Writes to /out: requests.jsonl (addon), commands.jsonl, transcript.txt, files.txt, help/,
# summary.md (summarize.py). The real token is never written; a last scan checks /out for it.
set -uo pipefail

: "${CAP_SITE:?}" "${CAP_EMAIL:?}"
CAP_ISSUE="${CAP_ISSUE:-}"
CAP_PROJECT="${CAP_PROJECT:-}"
CAP_WRITES="${CAP_WRITES:-0}"
OUT=/out
STATE_DIR=/cap-state
VS_HOME=/home/vscode
PROXY=http://127.0.0.1:8080

mkdir -p "$OUT/help" "$STATE_DIR"
chmod 755 "$STATE_DIR"
for f in requests.jsonl commands.jsonl transcript.txt files.txt; do : >"$OUT/$f"; done

say() { printf '== %s\n' "$*" >&2; printf '== %s\n' "$*" >>"$OUT/transcript.txt"; }

# Two placeholders: one bare, one shaped like a classic API token (ATATT3xFfGF0…).
base62() { python3 -c 'import secrets,string;a=string.ascii_letters+string.digits;print("".join(secrets.choice(a) for _ in range(40)))'; }
P_BARE="devcsbx_$(base62)"
P_PREFIXED="ATATT3xFfGF0devcsbx_$(base62)"

# What addon.py reads per request. Set these, then call cap (which writes the state file).
PHASE=setup SWAP=1 BLOCK=none REFUSE=
write_state() { # write_state COMMAND
  python3 - "$STATE_DIR/state.json" "$PHASE" "$1" "$SWAP" "$BLOCK" "$REFUSE" "$P_BARE" "$P_PREFIXED" <<'EOF'
import json, os, sys
path, phase, command, swap, block, refuse, bare, prefixed = sys.argv[1:]
with open(path + ".tmp", "w") as f:
    json.dump({"phase": phase, "command": command, "swap": swap == "1", "block": block,
               "refuse": refuse or None,
               "placeholders": {"bare": bare, "prefixed": prefixed}}, f)
os.chmod(path + ".tmp", 0o644)
os.replace(path + ".tmp", path)
EOF
}
write_state ""

# Stop before anything runs: without the token the proxy cannot start, and every acli command
# would fail looking like an authentication problem.
fatal() {
  say "FATAL: $*"
  [ -n "${CAP_UID:-}" ] && chown -R "$CAP_UID:${CAP_GID:-$CAP_UID}" "$OUT" 2>/dev/null
  exit 1
}
if ! [ -f /root/secrets/jira-token ] || ! [ -s /root/secrets/jira-token ]; then
  fatal "the token file is not in the container (/root/secrets/jira-token is missing, empty or not a file).
   Docker Desktop's file sharing can serve a stale view of a file that was moved or replaced:
   restart Docker Desktop, or pass --token-file a fresh copy at a new path (install -m 600 OLD NEW)."
fi

# ---- the proxy ----
/opt/mitm/bin/mitmdump -q --listen-host 127.0.0.1 -p 8080 -s /cap/addon.py \
  --set block_global=false >"$OUT/mitmdump.log" 2>&1 &
MITM_PID=$!
for _ in $(seq 100); do [ -f /root/.mitmproxy/mitmproxy-ca-cert.pem ] && break; sleep 0.2; done
[ -f /root/.mitmproxy/mitmproxy-ca-cert.pem ] || fatal "mitmproxy wrote no CA; see mitmdump.log"
cp /root/.mitmproxy/mitmproxy-ca-cert.pem /usr/local/share/ca-certificates/capture.crt
update-ca-certificates >/dev/null 2>&1
up=0
for _ in $(seq 100); do (exec 3<>/dev/tcp/127.0.0.1/8080) 2>/dev/null && { up=1; break; }; sleep 0.2; done
# mitmdump keeps running when its script fails to load, so also check the log for the error.
sleep 0.5
if [ "$up" != 1 ] || ! kill -0 "$MITM_PID" 2>/dev/null || grep -q 'error in script\|Traceback' "$OUT/mitmdump.log"; then
  fatal "the proxy did not start cleanly; mitmdump.log:
$(cat "$OUT/mitmdump.log")"
fi
say "proxy up; acli $(acli --version 2>&1 | head -1)"

# acli as vscode through the proxy, the proxy CA in the system store (as in the sandbox).
ACLI=(runuser -u vscode -- env -i "HOME=$VS_HOME" USER=vscode PATH=/usr/local/bin:/usr/bin:/bin
  "HTTPS_PROXY=$PROXY" "HTTP_PROXY=$PROXY" "https_proxy=$PROXY" "http_proxy=$PROXY"
  NO_PROXY= no_proxy= TERM=dumb acli)

# cap NAME ARGS…  (stdin, if any, comes from CAP_STDIN): one acli run, labelled in every log line.
LAST_OUT="" LAST_EXIT=0 CAP_STDIN=""
cap() {
  local name=$1; shift
  run_logged "$name" "acli $*" "${ACLI[@]}" "$@"
}

# run_logged NAME DISPLAY CMD…: run CMD (stdin from CAP_STDIN) labelled NAME; DISPLAY is what the
# transcript and commands.jsonl show (never a credential, not even a placeholder).
run_logged() {
  local name=$1 display=$2; shift 2
  write_state "$name"
  local start end
  start=$(date +%s.%N)
  LAST_OUT=$(printf '%s' "$CAP_STDIN" | timeout 120 "$@" 2>&1)
  LAST_EXIT=$?
  end=$(date +%s.%N)
  CAP_STDIN=""
  {
    printf -- '---- [%s] %s (exit %s)\n$ %s\n' "$PHASE" "$name" "$LAST_EXIT" "$display"
    printf '%s\n' "$LAST_OUT" | head -c 20000
    printf '\n'
  } >>"$OUT/transcript.txt"
  python3 - "$OUT/commands.jsonl" "$PHASE" "$name" "$LAST_EXIT" "$start" "$end" "$display" <<'EOF'
import json, sys
path, phase, name, code, start, end, display = sys.argv[1:]
with open(path, "a") as f:
    f.write(json.dumps({"phase": phase, "command": name, "argv": display.split(" ")[1:],
                        "display": display, "exit": int(code),
                        "start": float(start), "end": float(end)}) + "\n")
EOF
  printf '   %-40s exit %s\n' "$PHASE/$name" "$LAST_EXIT" >&2
}

# rest NAME METHOD PATH [CURL ARGS…]: Jira's REST API v3 through Atlassian's gateway (the host and
# prefix acli uses), as vscode through the proxy, Basic auth with the placeholder (swapped by the
# proxy). Exit 22 on an HTTP error; the body is kept either way.
rest() {
  local name=$1 method=$2 path=$3; shift 3
  local url="https://api.atlassian.com/ex/jira/$CLOUD_ID/rest/api/3$path"
  run_logged "$name" "curl -X $method /ex/jira/{cloudId}/rest/api/3$path" \
    runuser -u vscode -- env -i "HOME=$VS_HOME" PATH=/usr/bin:/bin \
    "HTTPS_PROXY=$PROXY" "https_proxy=$PROXY" \
    curl -sS --fail-with-body -X "$method" -u "$CAP_EMAIL:$USE" \
    -H 'Accept: application/json' "$@" "$url"
}

login() { # login NAME PLACEHOLDER
  CAP_STDIN="$2"$'\n'
  cap "$1" jira auth login --site "$CAP_SITE" --email "$CAP_EMAIL" --token
}

# A fresh acli state: nothing of acli's under the home, and a marker for "files written since".
fresh_home() {
  rm -rf "$VS_HOME/.config/acli" "$VS_HOME/.acli" "$VS_HOME/.local/share/acli" "$VS_HOME/.cache/acli"
  touch /tmp/cap-marker
  sleep 1
}

# Files under the home written since the marker; which hold a placeholder (never their contents).
snapshot_files() {
  {
    printf -- '---- %s\n' "$1"
    find "$VS_HOME" -newer /tmp/cap-marker -type f 2>/dev/null | sort | while read -r f; do
      printf '%s  %s bytes  mode %s' "${f#"$VS_HOME"/}" "$(stat -c %s "$f")" "$(stat -c %a "$f")"
      grep -qF "$P_BARE" "$f" && printf '  holds:placeholder:bare'
      grep -qF "$P_PREFIXED" "$f" && printf '  holds:placeholder:prefixed'
      printf '\n'
    done
  } >>"$OUT/files.txt"
}

# json_get EXPR: evaluate a Python expression over the JSON in LAST_OUT (as v); empty on failure.
json_get() {
  printf '%s' "$LAST_OUT" | python3 -c "
import json, sys
t = sys.stdin.read()
starts = [p for p in (t.find('['), t.find('{')) if p >= 0]
try:
    v = json.JSONDecoder().raw_decode(t[min(starts):])[0] if starts else None
    r = $1
    print('' if r is None else r)
except Exception:
    pass
"
}

# ---- 0. version and the command tree (no network expected) ----
PHASE=version
cap version --version
help_tree() { # help_tree WORDS…: save the help of this command and recurse into subcommands
  local file="$OUT/help/$(IFS=_; echo "$*").txt"
  "${ACLI[@]}" "$@" --help >"$file" 2>&1
  awk '/^Available Commands:/{f=1;next} /^[^ ]/{f=0} f && NF{print $1}' "$file" |
    while read -r sub; do
      case $sub in help|completion) ;; *) help_tree "$@" "$sub" ;; esac
    done
}
help_tree jira
say "help for every jira subcommand saved in help/"

# ---- 1. login ----
# 1a. Every CONNECT refused: does login check the token online, or only store it?
PHASE=login-offline BLOCK=all
fresh_home
login login "$P_BARE"
cap status jira auth status
snapshot_files "after login with every connection refused (bare placeholder)"
BLOCK=none

# 1b. Bare placeholder, swapped by the proxy: does acli check the token's format locally?
PHASE=login-bare
fresh_home
login login "$P_BARE"
BARE_OK=$LAST_EXIT
cap status jira auth status
cap project-list jira project list --limit 3 --json
BARE_WORKS=$LAST_EXIT
snapshot_files "after login with the bare placeholder"

# 1c. Prefixed placeholder.
PHASE=login-prefixed
fresh_home
login login "$P_PREFIXED"
cap status jira auth status
cap project-list jira project list --limit 3 --json
PREFIXED_WORKS=$LAST_EXIT
snapshot_files "after login with the prefixed placeholder"

# 1d. No swap: what acli says when the server refuses the token (also: does it retry, or fall back?).
PHASE=login-noswap SWAP=0
fresh_home
login login "$P_PREFIXED"
cap project-list jira project list --limit 3 --json
SWAP=1

# The rest uses the placeholder that worked, bare preferred (no local format check needed).
if [ "$BARE_OK" = 0 ] && [ "$BARE_WORKS" = 0 ]; then USE=$P_BARE; say "using the bare placeholder"
elif [ "$PREFIXED_WORKS" = 0 ]; then USE=$P_PREFIXED; say "using the prefixed placeholder"
else
  say "neither placeholder worked; see transcript.txt (login-bare, login-prefixed). Reads skipped."
  USE=""
fi

if [ -n "$USE" ]; then
  PHASE=login
  fresh_home
  login login "$USE"
  snapshot_files "after the login used for the reads"

  # ---- 2. reads ----
  PHASE=reads
  cap auth-status jira auth status
  cap project-list jira project list --limit 5 --json
  [ -n "$CAP_PROJECT" ] || CAP_PROJECT=$(json_get "(v if isinstance(v, list) else v.get('values', []))[0]['key']")
  cap project-list-recent jira project list --recent --json
  if [ -n "$CAP_PROJECT" ]; then
    cap project-view jira project view --key "$CAP_PROJECT" --json
    cap search jira workitem search --jql "project = $CAP_PROJECT ORDER BY created DESC" --limit 5 --json
    [ -n "$CAP_ISSUE" ] || CAP_ISSUE=$(json_get "(v if isinstance(v, list) else v.get('issues', []))[0]['key']")
    cap search-count jira workitem search --jql "project = $CAP_PROJECT" --count
    cap search-csv jira workitem search --jql "project = $CAP_PROJECT ORDER BY created DESC" --limit 5 --csv
    cap board-search jira board search --project "$CAP_PROJECT" --json
    BOARD=$(json_get "(v if isinstance(v, list) else v.get('values', []))[0]['id']")
  else
    say "no project found or given (--project); project reads skipped"
    BOARD=""
  fi
  if [ -n "$CAP_ISSUE" ]; then
    cap view jira workitem view "$CAP_ISSUE" --json
    cap view-all jira workitem view "$CAP_ISSUE" --fields '*all' --json
    cap comment-list jira workitem comment list --key "$CAP_ISSUE" --json
  else
    say "no work item found or given (--issue); work item reads skipped"
  fi
  if [ -n "$BOARD" ]; then
    cap board-sprints jira board list-sprints --id "$BOARD" --json
    SPRINT=$(json_get "(v if isinstance(v, list) else v.get('values', v.get('sprints', [])))[0]['id']")
    [ -n "$SPRINT" ] && cap sprint-workitems jira sprint list-workitems --board "$BOARD" --sprint "$SPRINT" --json
  fi
  cap filter-list jira filter list --my --json
  cap filter-search jira filter search --json
  cap dashboard-search jira dashboard search --limit 5 --json
  snapshot_files "after the reads (caches?)"

  # ---- 3. allowlist: only Atlassian hosts reachable ----
  PHASE=allowlist BLOCK=non-atlassian
  cap project-list jira project list --limit 3 --json
  [ -n "$CAP_ISSUE" ] && cap view jira workitem view "$CAP_ISSUE" --json
  BLOCK=none

  # ---- 4. how acli shows the proxy's refusal (403, Jira's error body) ----
  PHASE=refusal
  REFUSE='^GET /rest/api/[0-9]+/project'
  cap project-list jira project list --limit 3 --json
  REFUSE='^POST /rest/api/[0-9]+/search'
  [ -n "$CAP_PROJECT" ] && cap search jira workitem search --jql "project = $CAP_PROJECT" --limit 3 --json
  REFUSE='.'
  [ -n "$CAP_ISSUE" ] && cap view jira workitem view "$CAP_ISSUE" --json
  REFUSE=

  # ---- 5. writes (only with --writes): every candidate `allow` group (devc-sbx-jira-groups) ----
  # Throwaway work items in CAP_PROJECT, all labelled with this run's label so the bulk (--jql)
  # commands touch nothing else; deleted at the end. Command names are GROUP:WHAT; GROUP is
  # "lookup" for the REST calls that only find ids (not part of any group's capture) and "read"
  # for read commands met on the way. REST (curl) is used only where acli has no command.
  if [ "$CAP_WRITES" = 1 ] && [ -n "$CAP_PROJECT" ]; then
    PHASE=writes
    RUN_LABEL="devcsbx-capture-$(date +%s)"
    MINE="project = $CAP_PROJECT AND labels = \"$RUN_LABEL\""
    CREATED=()
    keys_in_out() { printf '%s' "$LAST_OUT" | grep -oE "\\b$CAP_PROJECT-[0-9]+\\b" | sort -u; }
    track() { local k; for k in $(keys_in_out); do
      [[ " ${CREATED[*]} " == *" $k "* ]] || CREATED+=("$k"); done; }
    say "writes: label $RUN_LABEL in $CAP_PROJECT"

    # Lookups: the cloud id (acli's gateway path), my account id, the project's work item types.
    write_state "lookup:tenant-info"
    CLOUD_ID=$(runuser -u vscode -- env -i PATH=/usr/bin:/bin "HTTPS_PROXY=$PROXY" \
      curl -sS "https://$CAP_SITE/_edge/tenant_info" | python3 -c 'import json,sys;print(json.load(sys.stdin)["cloudId"])' 2>/dev/null)
    [ -n "$CLOUD_ID" ] || say "no cloud id from /_edge/tenant_info: REST steps will fail"
    rest lookup:myself GET /myself
    ME=$(json_get "v['accountId']")
    rest lookup:issuetypes GET "/issue/createmeta/$CAP_PROJECT/issuetypes"
    TASK_TYPE=$(json_get "next((t['name'] for t in v.get('issueTypes', v.get('values', [])) if t['name'] == 'Task'), None) or next(t['name'] for t in v.get('issueTypes', v.get('values', [])) if not t.get('subtask'))")
    SUB_TYPE=$(json_get "next(t['name'] for t in v.get('issueTypes', v.get('values', [])) if t.get('subtask'))")
    TASK_TYPE=${TASK_TYPE:-Task}
    say "types: task '$TASK_TYPE', sub-task '${SUB_TYPE:-none}'"

    # issue.create: one at a time, a sub-task, and create-bulk.
    cap issue.create:create jira workitem create --project "$CAP_PROJECT" --type "$TASK_TYPE" \
      --summary "devc-sbx capture A (safe to delete)" --label "$RUN_LABEL" --json
    A=$(keys_in_out | head -1); track
    cap issue.create:create jira workitem create --project "$CAP_PROJECT" --type "$TASK_TYPE" \
      --summary "devc-sbx capture B (safe to delete)" --label "$RUN_LABEL" --json
    B=$(keys_in_out | head -1); track
    S=""
    if [ -n "$A" ] && [ -n "$SUB_TYPE" ]; then
      cap issue.create:subtask jira workitem create --project "$CAP_PROJECT" --type "$SUB_TYPE" \
        --parent "$A" --summary "devc-sbx capture sub-task (safe to delete)" --label "$RUN_LABEL" --json
      S=$(keys_in_out | grep -vx "$A" | head -1); track
    fi
    printf 'summary,projectKey,issueType,label\n%s,%s,%s,%s\n%s,%s,%s,%s\n' \
      "devc-sbx capture bulk 1 (safe to delete)" "$CAP_PROJECT" "$TASK_TYPE" "$RUN_LABEL" \
      "devc-sbx capture bulk 2 (safe to delete)" "$CAP_PROJECT" "$TASK_TYPE" "$RUN_LABEL" >/tmp/bulk.csv
    chmod 644 /tmp/bulk.csv
    cap issue.create:create-bulk jira workitem create-bulk --from-csv /tmp/bulk.csv --yes
    track
    say "created: ${CREATED[*]:-none}"

    if [ -z "$A" ] || [ -z "$B" ]; then
      say "create did not report two keys; the other groups skipped"
    else
      # Search is eventually consistent: wait until the new items show up for --jql.
      for _ in $(seq 20); do
        rest lookup:indexed GET "/search/jql?fields=key&maxResults=50&jql=$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$MINE")"
        # create-bulk prints no keys: take them from the search.
        for k in $(json_get "' '.join(i['key'] for i in v['issues'])"); do
          [[ " ${CREATED[*]} " == *" $k "* ]] || CREATED+=("$k"); done
        [ "$(json_get "len(v['issues'])")" -ge "$([ -n "$S" ] && echo 5 || echo 4)" ] 2>/dev/null && break
        sleep 3
      done

      # issue.edit (assign is an edit of one field)
      cap issue.edit:summary jira workitem edit --key "$A" --summary "devc-sbx capture A (edited)" --yes --json
      cap issue.edit:description jira workitem edit --key "$A" --description "capture description" --yes --json
      cap issue.edit:labels-add jira workitem edit --key "$A" --labels "$RUN_LABEL,$RUN_LABEL-extra" --yes --json
      cap issue.edit:labels-remove jira workitem edit --key "$A" --remove-labels "$RUN_LABEL-extra" --yes --json
      cap issue.edit:assign jira workitem assign --key "$A" --assignee @me --yes --json
      cap issue.edit:unassign jira workitem assign --key "$A" --remove-assignee --yes --json
      cap issue.edit:edit-jql jira workitem edit --jql "$MINE" --description "capture bulk description" --yes --json
      cap issue.edit:assign-jql jira workitem assign --jql "$MINE" --assignee @me --yes --json

      # issue.transition: to the first transition Jira offers A, then the others by JQL.
      rest lookup:transitions GET "/issue/$A/transitions"
      TARGET=$(json_get "v['transitions'][0]['to']['name']")
      if [ -n "$TARGET" ]; then
        cap issue.transition:transition jira workitem transition --key "$A" --status "$TARGET" --yes --json
        cap issue.transition:transition-jql jira workitem transition --jql "$MINE AND key != $A" \
          --status "$TARGET" --ignore-errors --yes --json
      else
        say "no transition offered for $A; issue.transition skipped"
      fi

      # comment.add / comment.edit / comment.delete (and the comment reads acli offers)
      cap comment.add:create jira workitem comment create --key "$A" --body "capture comment" --json
      cap comment.add:create-jql jira workitem comment create --jql "$MINE" --body "capture bulk comment" --json
      cap comment.add:edit-last jira workitem comment create --key "$A" --edit-last --body "capture comment (edit-last)" --json
      cap read:comment-list jira workitem comment list --key "$A" --json
      cap read:comment-visibility-group jira workitem comment visibility --group
      cap read:comment-visibility-role jira workitem comment visibility --role --project "$CAP_PROJECT"
      rest lookup:comments GET "/issue/$A/comment"
      CID=$(json_get "v['comments'][-1]['id']")
      if [ -n "$CID" ]; then
        cap comment.edit:update jira workitem comment update --key "$A" --id "$CID" --body "capture comment (updated)"
        cap comment.delete:delete jira workitem comment delete --key "$A" --id "$CID"
      else
        say "no comment id on $A; comment.edit and comment.delete skipped"
      fi

      # worklog.*: acli has no worklog commands, REST only.
      rest worklog.add:rest POST "/issue/$A/worklog" -H 'Content-Type: application/json' \
        --data '{"timeSpentSeconds": 60}'
      WID=$(json_get "v['id']")
      if [ -n "$WID" ]; then
        rest worklog.edit:rest PUT "/issue/$A/worklog/$WID" -H 'Content-Type: application/json' \
          --data '{"timeSpentSeconds": 120}'
        rest worklog.delete:rest DELETE "/issue/$A/worklog/$WID"
      else
        say "worklog add failed (time tracking off in $CAP_PROJECT?); worklog.edit and .delete skipped"
      fi

      # link.add / link.delete: one link, then two from a CSV; ids from the issue's links.
      cap read:link-type jira workitem link type --json
      # acli wants the type's name ("Blocks"), whatever its help says about outward descriptions.
      LINK_TYPE=$(json_get "(v if isinstance(v, list) else v.get('issueLinkTypes', v.get('values', [])))[0]['name']")
      LINK_TYPE=${LINK_TYPE:-Blocks}
      cap link.add:create jira workitem link create --out "$A" --in "$B" --type "$LINK_TYPE" --yes
      C=${S:-}
      for k in "${CREATED[@]}"; do [ -z "$C" ] && [ "$k" != "$A" ] && [ "$k" != "$B" ] && C=$k; done
      if [ -n "$C" ]; then
        printf 'outward,inward,type\n%s,%s,%s\n%s,%s,%s\n' "$A" "$C" "$LINK_TYPE" "$B" "$C" "$LINK_TYPE" >/tmp/links.csv
        chmod 644 /tmp/links.csv
        cap link.add:create-csv jira workitem link create --from-csv /tmp/links.csv --yes
      fi
      cap read:link-list jira workitem link list --key "$A" --json
      rest lookup:links GET "/issue/$A?fields=issuelinks"
      LINKS=($(json_get "' '.join(l['id'] for l in v['fields']['issuelinks'])"))
      if [ "${#LINKS[@]}" -gt 0 ]; then
        cap link.delete:delete jira workitem link delete --id "${LINKS[0]}" --yes
        if [ "${#LINKS[@]}" -gt 1 ]; then
          cap link.delete:delete-many jira workitem link delete --id "$(IFS=,; echo "${LINKS[*]:1}")" --yes
        fi
      else
        say "no links on $A; link.delete skipped"
      fi

      # attachment.add (REST only: acli cannot add one) / attachment.delete
      printf 'devc-sbx capture attachment\n' >/tmp/capture.txt
      chmod 644 /tmp/capture.txt
      rest attachment.add:rest POST "/issue/$A/attachments" -H 'X-Atlassian-Token: no-check' \
        -F 'file=@/tmp/capture.txt;type=text/plain'
      AID=$(json_get "v[0]['id']")
      cap read:attachment-list jira workitem attachment list --key "$A" --json
      if [ -n "$AID" ]; then
        cap attachment.delete:delete jira workitem attachment delete --id "$AID"
      else
        say "attachment add failed; attachment.delete skipped"
      fi

      # Commands outside the plan's table, to decide whether they get a group.
      cap read:watcher-list jira workitem watcher list --key "$A" --json
      cap read:list-watchers jira workitem list-watchers --key "$A" --json
      [ -n "$ME" ] && cap other.watcher-remove:remove jira workitem watcher remove --key "$A" --user "$ME"
      cap other.clone:clone jira workitem clone --key "$A" --to-project "$CAP_PROJECT" --yes --json
      track
      cap other.archive:archive jira workitem archive --key "$B" --yes --json
      cap other.unarchive:unarchive jira workitem unarchive --key "$B" --yes --json
      [ "$LAST_EXIT" = 0 ] || say "unarchive of $B failed (archiving needs Jira Premium; if $B was archived, unarchive and delete it by hand)"

      # issue.delete: one key, then the rest by JQL.
      if [ -n "$S" ]; then
        cap issue.delete:delete jira workitem delete --key "$S" --yes --json
      else
        cap issue.delete:delete jira workitem delete --key "${CREATED[-1]}" --yes --json
      fi
      cap issue.delete:delete-jql jira workitem delete --jql "$MINE" --yes --json
    fi

    # Clean-up: anything still there (the search index lags; a clone may not carry the label).
    for k in "${CREATED[@]}"; do
      rest lookup:exists GET "/issue/$k?fields=key"
      if [ "$LAST_EXIT" = 0 ]; then
        cap cleanup:delete jira workitem delete --key "$k" --yes --json
        [ "$LAST_EXIT" = 0 ] || say "DELETE FAILED: remove $k by hand"
      fi
    done
    say "writes done; created and deleted: ${CREATED[*]:-none}"
  fi

  # ---- 6. logout: does the stored placeholder go? ----
  PHASE=logout
  cap logout jira auth logout
  snapshot_files "after logout"
fi

# ---- the end: summary, then make sure the real token is nowhere in /out ----
sleep 1
/opt/mitm/bin/python /cap/summarize.py "$OUT" >"$OUT/summary.md" 2>>"$OUT/mitmdump.log" ||
  say "summarize.py failed; see mitmdump.log"
python3 - "$OUT" <<'EOF'
import os, sys
token = open("/root/secrets/jira-token").read().strip().encode()
bad = []
for root, _, files in os.walk(sys.argv[1]):
    for name in files:
        p = os.path.join(root, name)
        data = open(p, "rb").read()
        if token and token in data:
            open(p, "wb").write(data.replace(token, b"[REAL-TOKEN-REDACTED]"))
            bad.append(p)
print("REAL TOKEN FOUND AND REDACTED IN: " + ", ".join(bad) if bad else "real token: not in any output file",
      file=sys.stderr)
EOF
say "done: summary.md (shareable), transcript.txt and requests.jsonl (hold your Jira data; review before sharing)"
[ -n "${CAP_UID:-}" ] && chown -R "$CAP_UID:${CAP_GID:-$CAP_UID}" "$OUT" 2>/dev/null
exit 0
