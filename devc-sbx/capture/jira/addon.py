"""mitmproxy addon for the devc-sbx-jira capture pass.

Logs every request acli makes (one JSON line each in /out/requests.jsonl) and, like the planned
devc-sbx proxy, swaps a placeholder API token for the real one inside `Authorization: Basic` on
Atlassian hosts. It never writes the real token or a decoded Basic header: credentials are logged
only as what they are ("real", "placeholder:<name>", "other") and where they were seen.

Driven by /cap-state/state.json, which run.sh rewrites between steps:
  phase, command      labels copied into each log line
  placeholders        {name: value} the swap recognises
  swap                swap a placeholder for the real token (Atlassian hosts, matching email only)
  block               "none" | "all" (refuse every CONNECT) | "non-atlassian" (allowlist test)
  refuse              regex on "<METHOD> <path>": answer 403 in Jira's error shape (error test)
"""

import base64
import json
import os
import re
import time

from mitmproxy import http

TOKEN_FILE = os.environ.get("CAP_TOKEN_FILE", "/root/secrets/jira-token")
STATE_FILE = os.environ.get("CAP_STATE_FILE", "/cap-state/state.json")
LOG_FILE = os.environ.get("CAP_LOG_FILE", "/out/requests.jsonl")
EMAIL = os.environ.get("CAP_EMAIL", "")
ATLASSIAN = re.compile(r"(^|\.)atlassian\.(net|com)$")

with open(TOKEN_FILE) as f:
    TOKEN = f.read().strip()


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


def classify(secret, st):
    if not secret:
        return "empty"
    if TOKEN and secret == TOKEN:
        return "real"
    for name, value in (st.get("placeholders") or {}).items():
        if secret == value:
            return "placeholder:" + name
    return "other"


def contains(blob, st):
    """Which credentials (by class) appear anywhere in blob (bytes or str)."""
    if isinstance(blob, str):
        blob = blob.encode()
    found = []
    if TOKEN and TOKEN.encode() in blob:
        found.append("real")
    for name, value in (st.get("placeholders") or {}).items():
        if value and value.encode() in blob:
            found.append("placeholder:" + name)
    return found


def json_keys(content):
    try:
        v = json.loads(content)
    except (ValueError, UnicodeDecodeError):
        return None
    return sorted(v.keys()) if isinstance(v, dict) else "<" + type(v).__name__ + ">"


def jira_error(msg):
    return http.Response.make(
        403,
        json.dumps({"errorMessages": [msg], "errors": {}}),
        {"Content-Type": "application/json;charset=UTF-8"},
    )


class Capture:
    def http_connect(self, flow: http.HTTPFlow):
        st = state()
        host = flow.request.host
        block = st.get("block", "none")
        refused = block == "all" or (block == "non-atlassian" and not ATLASSIAN.search(host))
        write({"kind": "connect", "phase": st.get("phase"), "command": st.get("command"),
               "host": host, "port": flow.request.port, "refused": refused})
        if refused:
            flow.response = http.Response.make(403, b"refused by the capture's allowlist test")

    def request(self, flow: http.HTTPFlow):
        st = state()
        req = flow.request
        info = {"auth": None, "swapped": False, "seen_in": {}}
        auth = req.headers.get("authorization", "")
        scheme, _, rest = auth.partition(" ")
        if auth:
            a = {"scheme": scheme.lower()}
            if scheme.lower() == "basic":
                try:
                    user, _, pw = base64.b64decode(rest).decode().partition(":")
                    a["user"] = "email" if user == EMAIL else "other"
                    a["secret"] = classify(pw, st)
                except ValueError:
                    a["secret"] = "undecodable"
            else:
                a["secret"] = classify(rest.strip(), st)
            info["auth"] = a
            if (st.get("swap") and a.get("scheme") == "basic" and a.get("user") == "email"
                    and a.get("secret", "").startswith("placeholder:")
                    and ATLASSIAN.search(req.host)):
                req.headers["authorization"] = "Basic " + base64.b64encode(
                    f"{EMAIL}:{TOKEN}".encode()).decode()
                info["swapped"] = True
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
        refuse = st.get("refuse")
        if refuse and re.search(refuse, f"{req.method} {req.path}"):
            info["refused_by_test"] = True
            flow.response = jira_error(
                f"devc-sbx: services.jira.write is false; {req.method} {req.path.split('?')[0]} is a write")

    def response(self, flow: http.HTTPFlow):
        self._log(flow, None)

    def error(self, flow: http.HTTPFlow):
        self._log(flow, str(flow.error))

    def tls_failed_client(self, data):
        # The client refused our certificate: acli pins, or does not trust the system store.
        st = state()
        write({"kind": "tls_failed_client", "phase": st.get("phase"), "command": st.get("command"),
               "sni": data.context.client.sni, "error": str(data.conn.error)})

    def _log(self, flow, err):
        st = state()
        req, resp = flow.request, flow.response
        info = flow.metadata.get("cap", {})
        content = req.raw_content or b""
        write({
            "kind": "request",
            "phase": st.get("phase"),
            "command": st.get("command"),
            "method": req.method,
            "scheme": req.scheme,
            "host": req.host,
            "port": req.port,
            "http_version": req.http_version,
            "path": req.path.split("?")[0],
            "query_keys": sorted(req.query.keys()),
            "user_agent": req.headers.get("user-agent"),
            "content_type": req.headers.get("content-type"),
            "body_bytes": len(content),
            "body_json_keys": json_keys(content) if content else None,
            "cookie_names": sorted(req.cookies.keys()),
            "auth": info.get("auth"),
            "swapped": info.get("swapped", False),
            "seen_in": info.get("seen_in", {}),
            "refused_by_test": info.get("refused_by_test", False),
            "status": resp.status_code if resp else None,
            "resp_content_type": resp.headers.get("content-type") if resp else None,
            "set_cookie_names": sorted(resp.cookies.keys()) if resp else [],
            "error": err,
        })


addons = [Capture()]
