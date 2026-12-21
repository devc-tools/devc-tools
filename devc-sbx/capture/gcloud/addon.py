"""mitmproxy addon for the devc-sbx-gcloud capture pass.

Logs every request gcloud makes (one JSON line each in /out/requests.jsonl) and, like the planned
devc-sbx proxy, holds the user's Google login (an `authorized_user` Application Default
Credentials file), mints access tokens from it at Google's token endpoint, and swaps
`Authorization: Bearer <stand-in>` for `Authorization: Bearer <access token>` on *.googleapis.com.
It never writes the login, the client secret or an access token to /out: credentials are logged
only as what they are ("placeholder:<name>", "minted", "other"). Every access token minted is
appended to /root/cap-secrets/minted.txt (root only) for run.sh's last scan.

Driven by /cap-state/state.json, which run.sh rewrites between steps:
  phase, command      labels copied into each log line
  placeholders        {name: value} the swap recognises
"""

import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from mitmproxy import http

ADC_FILE = os.environ.get("CAP_ADC_FILE", "/root/secrets/adc.json")
MINTED_FILE = os.environ.get("CAP_MINTED_FILE", "/root/cap-secrets/minted.txt")
STATE_FILE = os.environ.get("CAP_STATE_FILE", "/cap-state/state.json")
LOG_FILE = os.environ.get("CAP_LOG_FILE", "/out/requests.jsonl")
PROJECT = os.environ.get("CAP_PROJECT", "")
TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLEAPIS = re.compile(r"(^|\.)googleapis\.com$")
# Header values worth logging; every other header is logged by name only.
LOGGED_VALUES = ("x-goog-user-project", "x-goog-api-client", "x-http-method-override",
                 "content-encoding", "user-agent", "content-type", "te", "grpc-encoding")

with open(ADC_FILE) as f:
    ADC = json.load(f)

_lock = threading.Lock()
_token = {"value": None, "expires": 0.0}
MINTED = []  # every access token minted, to recognise one coming back from gcloud


def state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def write(line):
    line["t"] = round(time.time(), 3)
    with open(LOG_FILE, "a") as f:
        f.write(json.dumps(line) + "\n")


def mint(st):
    """An access token, minted when there is none or it expires within 5 minutes."""
    with _lock:
        if _token["value"] and time.time() < _token["expires"] - 300:
            return _token["value"]
        body = urllib.parse.urlencode({
            "grant_type": "refresh_token",
            "client_id": ADC["client_id"],
            "client_secret": ADC["client_secret"],
            "refresh_token": ADC["refresh_token"],
        }).encode()
        req = urllib.request.Request(TOKEN_URL, data=body, method="POST", headers={
            "Content-Type": "application/x-www-form-urlencoded"})
        line = {"kind": "mint", "phase": st.get("phase"), "command": st.get("command")}
        start = time.time()
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                status, raw = resp.status, resp.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            line.update({"status": None, "error": type(e).__name__})
            write(line)
            return None
        try:
            answer = json.loads(raw)
        except ValueError:
            answer = None
        line["status"] = status
        line["seconds"] = round(time.time() - start, 3)
        if isinstance(answer, dict):
            line["answer_keys"] = sorted(answer.keys())
            # Not secrets: what the proxy's refresh rule and messages are built from.
            for k in ("expires_in", "scope", "token_type", "error", "error_description",
                      "error_subtype"):
                if k in answer:
                    line[k] = answer[k]
        write(line)
        token = answer.get("access_token") if isinstance(answer, dict) else None
        if status != 200 or not isinstance(token, str) or not token:
            return None
        _token["value"] = token
        _token["expires"] = start + float(answer.get("expires_in") or 0)
        MINTED.append(token)
        with open(MINTED_FILE, "a") as f:
            f.write(token + "\n")
        return token


def classify(secret, st):
    if not secret:
        return "empty"
    for name, value in (st.get("placeholders") or {}).items():
        if secret == value:
            return "placeholder:" + name
    if secret in MINTED:
        return "minted"
    return "other"


def contains(blob, st):
    """Which credentials (by class) appear anywhere in blob (bytes or str)."""
    if isinstance(blob, str):
        blob = blob.encode()
    found = []
    secrets = [("login", ADC.get("refresh_token", "")), ("client_secret", ADC.get("client_secret", ""))]
    secrets += [("minted", t) for t in MINTED]
    secrets += [("placeholder:" + n, v) for n, v in (st.get("placeholders") or {}).items()]
    for name, value in secrets:
        if value and value.encode() in blob and name not in found:
            found.append(name)
    return found


def scrub(s):
    """A string with the project id and long numbers (project numbers, org ids) templated."""
    if PROJECT:
        s = s.replace(PROJECT, "{project}")
    return re.sub(r"\d{6,}", "{number}", s)


RESOURCE = re.compile(r"^(projects|organizations|folders|billingAccounts)/")


def structure(v, key=""):
    """The JSON's shape: keys kept, resource names templated, other strings replaced."""
    if isinstance(v, dict):
        return {k: structure(x, k) for k, x in v.items()}
    if isinstance(v, list):
        return [structure(x, key) for x in v[:5]] + (["…"] if len(v) > 5 else [])
    if isinstance(v, str):
        if RESOURCE.match(v) or (PROJECT and v == PROJECT):
            return scrub(v)
        return "<string>"
    return v  # numbers, booleans, null


def body_structure(content):
    try:
        v = json.loads(content)
    except (ValueError, UnicodeDecodeError):
        return None
    return structure(v)


class Capture:
    def http_connect(self, flow: http.HTTPFlow):
        st = state()
        write({"kind": "connect", "phase": st.get("phase"), "command": st.get("command"),
               "host": flow.request.host, "port": flow.request.port})

    def tls_clienthello(self, data):
        st = state()
        hello = data.client_hello
        write({"kind": "clienthello", "phase": st.get("phase"), "command": st.get("command"),
               "sni": hello.sni, "alpn": [a.decode(errors="replace") for a in hello.alpn_protocols]})

    def tls_failed_client(self, data):
        # The client refused our certificate: gcloud does not trust the CA it was given.
        st = state()
        write({"kind": "tls_failed_client", "phase": st.get("phase"), "command": st.get("command"),
               "sni": data.context.client.sni, "error": str(data.conn.error)})

    def request(self, flow: http.HTTPFlow):
        st = state()
        req = flow.request
        info = {"auth": None, "swapped": False, "seen_in": {}}
        auth = req.headers.get("authorization", "")
        scheme, _, rest = auth.partition(" ")
        if auth:
            a = {"scheme": scheme.lower(), "secret": classify(rest.strip(), st)}
            info["auth"] = a
            if (a["scheme"] == "bearer" and a["secret"].startswith("placeholder:")
                    and GOOGLEAPIS.search(req.host)):
                token = mint(st)
                if token:
                    req.headers["authorization"] = "Bearer " + token
                    info["swapped"] = True
                else:
                    info["mint_failed"] = True
        # Every other place a credential could travel.
        for where, blob in (("url", req.url), ("body", req.raw_content or b""),
                            ("cookie", req.headers.get("cookie", "")),
                            ("other_headers", "\n".join(
                                f"{k}: {v}" for k, v in req.headers.items()
                                if k.lower() not in ("authorization", "cookie")))):
            hits = contains(blob, st)
            if hits:
                info["seen_in"][where] = hits
        flow.metadata["cap"] = info

    def response(self, flow: http.HTTPFlow):
        self._log(flow, None)

    def error(self, flow: http.HTTPFlow):
        self._log(flow, str(flow.error))

    def _log(self, flow, err):
        st = state()
        req, resp = flow.request, flow.response
        info = flow.metadata.get("cap", {})
        content = req.raw_content or b""
        ctype = req.headers.get("content-type", "")
        values = {k: scrub(req.headers[k]) for k in LOGGED_VALUES if k in req.headers}
        write({
            "kind": "request",
            "phase": st.get("phase"),
            "command": st.get("command"),
            "method": req.method,
            "scheme": req.scheme,
            "host": req.host,
            "port": req.port,
            "http_version": req.http_version,
            "path": scrub(req.path.split("?")[0]),
            "query_keys": sorted(req.query.keys()),
            "header_names": sorted({k.lower() for k in req.headers.keys()}),
            "header_values": values,
            "content_type": ctype or None,
            "body_bytes": len(content),
            "body_structure": body_structure(content) if content and "json" in ctype else None,
            "auth": info.get("auth"),
            "swapped": info.get("swapped", False),
            "mint_failed": info.get("mint_failed", False),
            "seen_in": info.get("seen_in", {}),
            "status": resp.status_code if resp else None,
            "resp_content_type": resp.headers.get("content-type") if resp else None,
            "error": err,
        })


addons = [Capture()]
