#!/usr/bin/env bash
# The devc-sbx-gcloud capture pass, inside the capture container (started by capture.sh).
# gcloud runs as vscode with a stand-in token; the proxy (addon.py, as root) holds the login,
# mints access tokens and swaps them in on *.googleapis.com, as devc-sbx's proxy will.
# Writes to /out: requests.jsonl (addon), commands.jsonl, transcript.txt, mitmdump.log,
# summary.md (summarize.py). No secret is written; a last scan checks /out for them.
set -uo pipefail

: "${CAP_PROJECT:?}"
OUT=/out
STATE_DIR=/cap-state
VS_HOME=/home/vscode
PROXY=http://127.0.0.1:8080
STANDIN_FILE=/run/devc-sbx/services/gcloud
P_PLAIN=DEVCSBX_GCLOUD_CAPTURE
P_PREFIXED=ya29.DEVCSBX_GCLOUD_CAPTURE

mkdir -p "$STATE_DIR" /root/cap-secrets
chmod 755 "$STATE_DIR"
chmod 700 /root/cap-secrets
: >/root/cap-secrets/minted.txt
for f in requests.jsonl commands.jsonl transcript.txt; do : >"$OUT/$f"; done

say() { printf '== %s\n' "$*" >&2; printf '== %s\n' "$*" >>"$OUT/transcript.txt"; }

fatal() { # fatal CODE MESSAGE
  local code=$1; shift
  say "FATAL: $*"
  [ -n "${CAP_UID:-}" ] && chown -R "$CAP_UID:${CAP_GID:-$CAP_UID}" "$OUT" 2>/dev/null
  exit "$code"
}

# The login, checked as JSON before anything runs (capture.sh checked it with grep).
if ! [ -s /root/secrets/adc.json ]; then
  fatal 2 "the ADC file is not in the container (/root/secrets/adc.json is missing or empty).
   Docker Desktop's file sharing can serve a stale view of a file that was moved or replaced:
   restart Docker Desktop, or pass --adc-file a fresh copy at a new path (install -m 600 OLD NEW)."
fi
if ! why=$(python3 - <<'EOF'
import json, sys
try:
    v = json.load(open("/root/secrets/adc.json"))
except ValueError:
    sys.exit("it is not JSON")
if not isinstance(v, dict) or v.get("type") != "authorized_user":
    sys.exit("it is not a user login")
for k in ("client_id", "client_secret", "refresh_token"):
    if not isinstance(v.get(k), str) or not v[k]:
        sys.exit(f"it has no {k}")
EOF
); then
  fatal 2 "the ADC file: $why; run: gcloud auth application-default login"
fi

# What addon.py reads per request.
PHASE=setup
write_state() { # write_state COMMAND
  python3 - "$STATE_DIR/state.json" "$PHASE" "$1" "$P_PLAIN" "$P_PREFIXED" <<'EOF'
import json, os, sys
path, phase, command, plain, prefixed = sys.argv[1:]
with open(path + ".tmp", "w") as f:
    json.dump({"phase": phase, "command": command,
               "placeholders": {"plain": plain, "prefixed": prefixed}}, f)
os.chmod(path + ".tmp", 0o644)
os.replace(path + ".tmp", path)
EOF
}
write_state ""

# ---- the proxy ----
CAP_PROJECT="$CAP_PROJECT" /opt/mitm/bin/mitmdump -q --listen-host 127.0.0.1 -p 8080 \
  -s /cap/addon.py --set block_global=false >"$OUT/mitmdump.log" 2>&1 &
MITM_PID=$!
for _ in $(seq 100); do [ -f /root/.mitmproxy/mitmproxy-ca-cert.pem ] && break; sleep 0.2; done
[ -f /root/.mitmproxy/mitmproxy-ca-cert.pem ] || fatal 1 "mitmproxy wrote no CA; see mitmdump.log"
cp /root/.mitmproxy/mitmproxy-ca-cert.pem /usr/local/share/ca-certificates/capture.crt
update-ca-certificates >/dev/null 2>&1
up=0
for _ in $(seq 100); do (exec 3<>/dev/tcp/127.0.0.1/8080) 2>/dev/null && { up=1; break; }; sleep 0.2; done
# mitmdump keeps running when its script fails to load, so also check the log for the error.
sleep 0.5
if [ "$up" != 1 ] || ! kill -0 "$MITM_PID" 2>/dev/null || grep -q 'error in script\|Traceback' "$OUT/mitmdump.log"; then
  fatal 1 "the proxy did not start cleanly; mitmdump.log:
$(cat "$OUT/mitmdump.log")"
fi

# The stand-in file, as the sandbox has it: root-owned, read-only for everyone.
mkdir -p "$(dirname "$STANDIN_FILE")"
standin() { printf '%s\n' "$1" >"$STANDIN_FILE"; chmod 444 "$STANDIN_FILE"; }
standin "$P_PLAIN"
STANDIN=plain

# gcloud as vscode through the proxy, set up only through the environment devc-sbx will give it.
# PROXY_PROPS is filled in only if gcloud ignores HTTPS_PROXY (see setup:proxy-env).
PROXY_PROPS=()
NO_PROJECT=0
gcloud_env() {
  local e=("HOME=$VS_HOME" USER=vscode PATH=/usr/local/bin:/usr/bin:/bin TERM=dumb
    "HTTPS_PROXY=$PROXY" "HTTP_PROXY=$PROXY" "https_proxy=$PROXY" "http_proxy=$PROXY"
    NO_PROXY= no_proxy=
    "CLOUDSDK_AUTH_ACCESS_TOKEN_FILE=$STANDIN_FILE"
    CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE=/etc/ssl/certs/ca-certificates.crt
    CLOUDSDK_CORE_DISABLE_USAGE_REPORTING=true
    # gRPC (logging tail) reads its own roots, not gcloud's property.
    GRPC_DEFAULT_SSL_ROOTS_FILE_PATH=/etc/ssl/certs/ca-certificates.crt
    "${PROXY_PROPS[@]}")
  [ "$NO_PROJECT" = 1 ] || e+=("CLOUDSDK_CORE_PROJECT=$CAP_PROJECT")
  printf '%s\0' "${e[@]}"
}

# cap NAME ARGS…: one gcloud run, labelled in every log line. 60 s timeout; failures recorded.
LAST_OUT="" LAST_EXIT=0
cap() {
  local name=$1; shift
  local env=()
  mapfile -d '' env < <(gcloud_env)
  write_state "$name"
  local start end
  start=$(date +%s.%N)
  LAST_OUT=$(timeout 60 runuser -u vscode -- env -i "${env[@]}" gcloud --quiet "$@" 2>&1)
  LAST_EXIT=$?
  end=$(date +%s.%N)
  {
    printf -- '---- [%s] %s (exit %s)\n$ gcloud --quiet %s\n' "$PHASE" "$name" "$LAST_EXIT" "$*"
    printf '%s\n' "$LAST_OUT" | head -c 20000
    printf '\n'
  } >>"$OUT/transcript.txt"
  python3 - "$OUT/commands.jsonl" "$PHASE" "$name" "$LAST_EXIT" "$start" "$end" "$STANDIN" \
    "${#PROXY_PROPS[@]}" "$CAP_PROJECT" "$@" <<'EOF'
import json, re, sys
path, phase, name, code, start, end, standin, props, project, *argv = sys.argv[1:]
argv = [re.sub(r"\d{6,}", "{number}", a.replace(project, "{project}")) for a in argv]
with open(path, "a") as f:
    f.write(json.dumps({"phase": phase, "command": name, "argv": argv, "exit": int(code),
                        "start": float(start), "end": float(end), "standin": standin,
                        "proxy_properties": props != "0"}) + "\n")
EOF
  printf '   %-40s exit %s\n' "$PHASE/$name" "$LAST_EXIT" >&2
  write_state ""
}

# requests_for NAME: how many requests the proxy logged for the last run of command NAME.
requests_for() {
  python3 - "$OUT/requests.jsonl" "$PHASE" "$1" <<'EOF'
import json, sys
path, phase, name = sys.argv[1:]
n = 0
for line in open(path):
    r = json.loads(line)
    if r.get("kind") == "request" and r.get("phase") == phase and r.get("command") == name:
        n += 1
print(n)
EOF
}

# ---- 0. version (no network expected) ----
PHASE=version
cap version version
say "gcloud: $(printf '%s' "$LAST_OUT" | head -1)"

# ---- 1. setup: does gcloud take the proxy from the environment, and the plain stand-in? ----
PHASE=setup
cap proxy-env logging logs list --limit 1
if [ "$(requests_for proxy-env)" = 0 ]; then
  say "gcloud sent nothing through HTTPS_PROXY; retrying with its proxy properties"
  PROXY_PROPS=(CLOUDSDK_PROXY_TYPE=http CLOUDSDK_PROXY_ADDRESS=127.0.0.1 CLOUDSDK_PROXY_PORT=8080)
  cap proxy-properties logging logs list --limit 1
  [ "$(requests_for proxy-properties)" = 0 ] && say "gcloud sent nothing through its proxy properties either; see transcript.txt"
fi
LAST_SETUP=$LAST_EXIT
if [ "$LAST_SETUP" != 0 ]; then
  say "the plain stand-in failed; retrying with a ya29.-prefixed one"
  standin "$P_PREFIXED"
  STANDIN=prefixed
  cap standin-prefixed logging logs list --limit 1
  if [ "$LAST_EXIT" != 0 ]; then
    say "the prefixed stand-in failed too; going on with the plain one (see transcript.txt)"
    standin "$P_PLAIN"
    STANDIN=plain
  fi
fi
say "stand-in in use: $STANDIN"
cap config-list config list
cap auth-list auth list
cap print-access-token auth print-access-token
case $LAST_OUT in
  *DEVCSBX_GCLOUD_CAPTURE*) say "print-access-token printed the stand-in" ;;
  *) say "print-access-token did NOT print the stand-in" ;;
esac

# ---- 2. logging.read:read ----
PHASE=logging.read
cap read:read logging read 'severity>=DEFAULT' --limit 5
cap read:read-fresh logging read 'severity>=DEFAULT' --limit 5 --freshness 1h --order asc
cap read:read-json logging read 'severity>=DEFAULT' --limit 5 --format json
cap read:read-paged logging read 'severity>=DEFAULT' --limit 1500 --format 'value(timestamp)'
NO_PROJECT=1
cap read:read-project-flag logging read 'severity>=DEFAULT' --limit 5 --project "$CAP_PROJECT"
NO_PROJECT=0

# ---- 3. logging.read:views ----
cap views:read-view logging read 'severity>=DEFAULT' --limit 5 \
  --bucket _Default --location global --view _AllLogs

# ---- 4. logging.read:list ----
cap list:logs logging logs list
cap list:sinks logging sinks list
cap list:buckets logging buckets list
cap list:views logging views list --bucket _Default --location global
cap list:metrics logging metrics list
cap list:resource-descriptors logging resource-descriptors list

# ---- 5. logging.read:describe ----
cap describe:sink logging sinks describe _Default
cap describe:bucket logging buckets describe _Default --location global
cap describe:settings logging settings describe --project "$CAP_PROJECT"

# ---- 6. logging.tail (expected to need gRPC) ----
PHASE=logging.tail
cap tail:tail beta logging tail 'severity>=DEFAULT' --buffer-window 2s &
TAIL_PID=$!
sleep 10
pkill -TERM -u vscode -f 'logging tail' 2>/dev/null
wait "$TAIL_PID" 2>/dev/null

# ---- 7. refusal probes: request shapes the proxy must refuse (bogus ids; Google refuses them) ----
PHASE=refusal-probes
cap probe:organization logging read 'severity>=DEFAULT' --limit 1 --organization 123456789012
cap probe:folder logging read 'severity>=DEFAULT' --limit 1 --folder 123456789012
cap probe:billing-account logging read 'severity>=DEFAULT' --limit 1 \
  --billing-account 000000-000000-000000

# ---- the end: summary, then make sure no secret is anywhere in /out ----
sleep 1
CAP_PROJECT="$CAP_PROJECT" CAP_ADC_MODE="${CAP_ADC_MODE:-}" \
  /opt/mitm/bin/python /cap/summarize.py "$OUT" >"$OUT/summary.md" 2>>"$OUT/mitmdump.log" ||
  say "summarize.py failed; see mitmdump.log"
scan=0
python3 - "$OUT" <<'EOF' || scan=1
import json, os, sys
adc = json.load(open("/root/secrets/adc.json"))
secrets = [adc["refresh_token"], adc["client_secret"]]
secrets += [l.strip() for l in open("/root/cap-secrets/minted.txt") if l.strip()]
secrets = [s.encode() for s in secrets if len(s) >= 8]
bad = []
for root, _, files in os.walk(sys.argv[1]):
    for name in files:
        p = os.path.join(root, name)
        data = open(p, "rb").read()
        hit = False
        for s in secrets:
            if s in data:
                data = data.replace(s, b"[SECRET-REDACTED]")
                hit = True
        if hit:
            open(p, "wb").write(data)
            bad.append(p)
if bad:
    print("A SECRET WAS FOUND (now redacted) IN: " + ", ".join(bad), file=sys.stderr)
    sys.exit(1)
print("secrets: not in any output file", file=sys.stderr)
EOF
[ -n "${CAP_UID:-}" ] && chown -R "$CAP_UID:${CAP_GID:-$CAP_UID}" "$OUT" 2>/dev/null
if [ "$scan" != 0 ]; then
  say "FAILED: the last scan found a secret in the output (redacted in place); do not share it"
  exit 1
fi
say "done: summary.md (shareable), transcript.txt and requests.jsonl (hold your log data; review before sharing)"
exit 0
