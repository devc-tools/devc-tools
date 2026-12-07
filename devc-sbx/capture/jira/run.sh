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

# ---- the proxy ----
/opt/mitm/bin/mitmdump -q --listen-host 127.0.0.1 -p 8080 -s /cap/addon.py \
  --set block_global=false >"$OUT/mitmdump.log" 2>&1 &
for _ in $(seq 100); do [ -f /root/.mitmproxy/mitmproxy-ca-cert.pem ] && break; sleep 0.2; done
cp /root/.mitmproxy/mitmproxy-ca-cert.pem /usr/local/share/ca-certificates/capture.crt
update-ca-certificates >/dev/null 2>&1
for _ in $(seq 100); do (exec 3<>/dev/tcp/127.0.0.1/8080) 2>/dev/null && break; sleep 0.2; done
say "proxy up; acli $(acli --version 2>&1 | head -1)"

# acli as vscode through the proxy, the proxy CA in the system store (as in the sandbox).
ACLI=(runuser -u vscode -- env -i "HOME=$VS_HOME" USER=vscode PATH=/usr/local/bin:/usr/bin:/bin
  "HTTPS_PROXY=$PROXY" "HTTP_PROXY=$PROXY" "https_proxy=$PROXY" "http_proxy=$PROXY"
  NO_PROXY= no_proxy= TERM=dumb acli)

# cap NAME ARGS…  (stdin, if any, comes from CAP_STDIN): one acli run, labelled in every log line.
LAST_OUT="" LAST_EXIT=0 CAP_STDIN=""
cap() {
  local name=$1; shift
  write_state "$name"
  local start end
  start=$(date +%s.%N)
  LAST_OUT=$(printf '%s' "$CAP_STDIN" | timeout 120 "${ACLI[@]}" "$@" 2>&1)
  LAST_EXIT=$?
  end=$(date +%s.%N)
  CAP_STDIN=""
  {
    printf -- '---- [%s] %s (exit %s)\n$ acli %s\n' "$PHASE" "$name" "$LAST_EXIT" "$*"
    printf '%s\n' "$LAST_OUT" | head -c 20000
    printf '\n'
  } >>"$OUT/transcript.txt"
  python3 - "$OUT/commands.jsonl" "$PHASE" "$name" "$LAST_EXIT" "$start" "$end" "$@" <<'EOF'
import json, sys
path, phase, name, code, start, end, *argv = sys.argv[1:]
with open(path, "a") as f:
    f.write(json.dumps({"phase": phase, "command": name, "argv": argv, "exit": int(code),
                        "start": float(start), "end": float(end)}) + "\n")
EOF
  printf '   %-40s exit %s\n' "$PHASE/$name" "$LAST_EXIT" >&2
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
    v = json.loads(t[min(starts):]) if starts else None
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

  # ---- 5. writes (only with --writes): one throwaway work item, deleted at the end ----
  if [ "$CAP_WRITES" = 1 ] && [ -n "$CAP_PROJECT" ]; then
    PHASE=writes
    cap create jira workitem create --project "$CAP_PROJECT" --type Task \
      --summary "devc-sbx capture test (safe to delete)" --json
    NEW=$(printf '%s' "$LAST_OUT" | grep -oE "\\b$CAP_PROJECT-[0-9]+\\b" | head -1)
    if [ -n "$NEW" ]; then
      say "created $NEW"
      cap comment-create jira workitem comment create --key "$NEW" --body "capture comment" --json
      cap edit jira workitem edit --key "$NEW" --summary "devc-sbx capture test (edited)" --yes --json
      cap assign jira workitem assign --key "$NEW" --assignee @me --yes --json
      cap unassign jira workitem assign --key "$NEW" --remove-assignee --yes --json
      cap transition jira workitem transition --key "$NEW" --status "In Progress" --yes --json
      cap delete jira workitem delete --key "$NEW" --yes --json
      [ "$LAST_EXIT" = 0 ] || say "DELETE FAILED: remove $NEW by hand"
    else
      say "create did not report a key; the other writes skipped (check $CAP_PROJECT for a stray item)"
    fi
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
