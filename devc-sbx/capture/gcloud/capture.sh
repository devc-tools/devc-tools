#!/usr/bin/env bash
# The devc-sbx-gcloud capture pass (plan step 0), run on a machine with Docker.
#
#   capture.sh --project PROJECT_ID [--adc-file PATH] [--gcloud VERSION] [--out DIR]
#
# Builds a throwaway image (Debian, google-cloud-cli from Google's apt repo, mitmproxy), runs
# gcloud as `vscode` with a stand-in token behind a logging proxy that holds your Google login,
# mints access tokens from it and swaps them in on *.googleapis.com, the way devc-sbx's proxy
# will. gcloud itself only ever sees the stand-in. Read-only: it reads PROJECT_ID's logs and
# logging settings, and sends three reads aimed at bogus organization, folder and billing ids.
#
# The login: the Application Default Credentials file `gcloud auth application-default login`
# writes (default ~/.config/gcloud/application_default_credentials.json), mode 0600. It is
# mounted read-only where only the proxy (root) can read it, never printed, and a last scan
# checks the output for its secrets and every access token minted.
#
# Output (default ./gcloud-capture-<time>/):
#   summary.md       answers to the plan's questions; shareable (no project id, no log entries)
#   transcript.txt   every gcloud command and its output: holds your log entries, review first
#   requests.jsonl   one line per request: hosts, paths, body structure, never credentials
#   commands.jsonl, mitmdump.log
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
project="" adc_file="$HOME/.config/gcloud/application_default_credentials.json" version="" out=""

usage() { sed -n '2,4p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
while [ $# -gt 0 ]; do
  case $1 in
    --project) project=${2-}; shift 2 ;;
    --adc-file) adc_file=${2-}; shift 2 ;;
    --gcloud) version=${2-}; shift 2 ;;
    --out) out=${2-}; shift 2 ;;
    -h|--help) usage ;;
    *) echo "capture.sh: unknown argument $1" >&2; usage ;;
  esac
done
[ -n "$project" ] || usage

if ! [[ $project =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]; then
  echo "capture.sh: --project must be a project id (6-30 characters: a-z, 0-9, -; got $project)" >&2
  exit 2
fi
if [ -n "$version" ] && ! [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "capture.sh: --gcloud must be a version like 503.0.0 (got $version)" >&2; exit 2
fi

relogin='run: gcloud auth application-default login'
[ -f "$adc_file" ] && [ -s "$adc_file" ] || {
  echo "capture.sh: $adc_file is missing or empty; $relogin" >&2; exit 2; }
adc_file=$(cd "$(dirname "$adc_file")" && pwd)/$(basename "$adc_file")
mode=$(stat -c %a "$adc_file" 2>/dev/null || stat -f %Lp "$adc_file")
echo "ADC file mode: $mode" >&2
if [ "${mode: -2}" != "00" ]; then
  echo "capture.sh: $adc_file is readable by others (mode $mode); run: chmod 600 $adc_file" >&2
  exit 2
fi
# A user login, not a service account key or a workload identity config. Checked again, as JSON,
# in the container before anything runs.
if ! grep -Eq '"type"[[:space:]]*:[[:space:]]*"authorized_user"' "$adc_file"; then
  echo "capture.sh: $adc_file is not a user login; $relogin" >&2; exit 2
fi
for k in client_id client_secret refresh_token; do
  grep -q "\"$k\"" "$adc_file" || { echo "capture.sh: $adc_file has no $k; $relogin" >&2; exit 2; }
done

out=${out:-$PWD/gcloud-capture-$(date +%Y%m%d-%H%M%S)}
mkdir -p "$out"
out=$(cd "$out" && pwd)

image=devc-sbx-gcloud-capture
echo "building $image (google-cloud-cli ${version:-latest} from Google's apt repo, mitmproxy)…" >&2
docker build -q --build-arg "GCLOUD_VERSION=$version" -t "$image" "$here" >/dev/null

echo "running the capture against project $project (read-only)…" >&2
set +e
docker run --rm \
  -v "$adc_file:/root/secrets/adc.json:ro" \
  -v "$out:/out" \
  -e CAP_PROJECT="$project" -e CAP_ADC_MODE="$mode" \
  -e CAP_UID="$(id -u)" -e CAP_GID="$(id -g)" \
  "$image"
status=$?
set -e

echo >&2
if [ "$status" != 0 ]; then
  echo "the capture failed (exit $status); see $out/transcript.txt and $out/mitmdump.log" >&2
  exit "$status"
fi
echo "done. Share:   $out/summary.md" >&2
echo "Review first:  $out/transcript.txt (your log entries)" >&2
