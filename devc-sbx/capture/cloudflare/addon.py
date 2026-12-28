"""mitmproxy addon for the devc-sbx-cloudflare capture pass.

Logs every request wrangler makes (one JSON line each in requests.jsonl) and, like the planned
devc-sbx proxy, swaps a placeholder API token for the real one in `Authorization: Bearer` on
api.cloudflare.com only.

No value is logged, only structure: a string in a body becomes what it is (`<account>`,
`<kv-id:main>`, `<jwt from …>`, `<string>`), except under SHOWN_KEYS. The names of the resources
the run makes come from state.json; their IDs, and the account's own names, are learnt from the
API's responses. Credentials are logged only as what they are.

state.json, rewritten by run.py before each command:
  command      copied into each log line
  placeholder  the stand-in the swap recognises
  known        {literal: label}: the account ID, the zone, the run's resource names
"""

import json
import os
import re
import time

from mitmproxy import http

TOKEN_FILE = os.environ.get("CAP_TOKEN_FILE", "/root/secrets/cloudflare-token")
STATE_FILE = os.environ.get("CAP_STATE_FILE", "/cap-state/state.json")
LOG_FILE = os.path.join(os.environ.get("CAP_OUT", "/out"), "requests.jsonl")
API = "api.cloudflare.com"

# Strings shown as they are: enumerations the proxy would have to understand, never user data.
SHOWN_KEYS = {"type", "usage_model", "strategy", "action", "environment", "status"}
NAME_KEYS = ("name", "title", "queue_name")
ID_KEYS = ("id", "uuid", "queue_id")
CRED_HEADER = re.compile(r"token|auth|secret|cookie|api-?key", re.I)
JWT = re.compile(r"^[\w-]{8,}\.[\w-]{8,}\.[\w-]*$")
MAX_ITEMS = 40

with open(TOKEN_FILE) as f:
    TOKEN = f.read().strip()

learnt = {}   # literal -> label, from responses
issued = {}   # credential -> "METHOD path" of the response that issued it (memory only)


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


def labels(st):
    return {**learnt, **(st.get("known") or {})}


def redact(text, st):
    """text with every known literal replaced by its label, and IDs and addresses by their kind."""
    text = text or ""
    known = labels(st)
    for literal in sorted(known, key=len, reverse=True):
        if len(literal) >= 6:
            text = text.replace(literal, known[literal])
    text = re.sub(r"(^|\.)(?!developers\.)[a-z0-9-]+\.workers\.dev", r"\1<subdomain>.workers.dev", text)
    text = re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", "<uuid>", text)
    text = re.sub(r"(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])", "<hex32>", text)
    return re.sub(r"[\w.+-]+@[\w-]+\.[\w.-]+", "<email>", text)


def credential(secret, st):
    if not secret:
        return "empty"
    if secret == TOKEN:
        return "real"
    if secret == st.get("placeholder"):
        return "placeholder"
    if secret in issued:
        return "other: issued by " + issued[secret]
    return "other: a JWT" if JWT.match(secret) else "other"


def shape_string(s, st, key):
    known = labels(st)
    if s in known:
        return known[s]
    if s in issued or s in (TOKEN, st.get("placeholder")):
        return f"<{credential(s, st)}>"
    if JWT.match(s) and s.count(".") == 2 and len(s) > 60:
        return "<jwt>"
    if key in SHOWN_KEYS and re.fullmatch(r"[\w./-]{1,60}", s):
        return redact(s, st)
    inside = sorted({v for k, v in known.items() if len(k) >= 6 and k in s})
    if inside:
        return "<string containing " + ", ".join(inside) + ">"
    if re.match(r"https?://", s):
        return "<url>"
    if re.fullmatch(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", s):
        return "<uuid>"
    return "<hex32>" if re.fullmatch(r"[0-9a-f]{32}", s) else "<string>"


def shape(v, st, key=None):
    """The structure of a JSON value: every key, no values."""
    if isinstance(v, dict):
        out = {redact(k, st): shape(x, st, k) for k, x in list(v.items())[:MAX_ITEMS]}
        if len(v) > MAX_ITEMS:
            out["…"] = f"{len(v) - MAX_ITEMS} more keys"
        return out
    if isinstance(v, list):
        out = []
        for x in v:
            s = shape(x, st, key)
            if s not in out:
                out.append(s)
        return out[:MAX_ITEMS]
    if isinstance(v, str):
        return shape_string(v, st, key)
    if v is None or isinstance(v, bool):
        return v
    return "<number>"


def parse_json(content):
    try:
        return json.loads(content)
    except ValueError:
        return None


def parts(content, boundary, st):
    """A multipart body's parts in order: name, content type, size, where it ends, JSON structure.
    A part that is itself multipart (Pages' _worker.bundle) is listed inside it."""
    out, end = [], 0
    sep = b"--" + boundary
    for chunk in (b"\r\n" + content).split(b"\r\n" + sep)[1:]:
        end += len(sep) + len(chunk) + 2
        if chunk.startswith(b"--"):
            break
        head, _, body = chunk.partition(b"\r\n\r\n")
        head = head.decode("utf-8", "replace")
        name = re.search(r'\bname="([^"]*)"', head)
        ctype = re.search(r"content-type:\s*([^\r\n]+)", head, re.I)
        p = {"name": redact(name.group(1), st) if name else None,
             "content_type": redact(re.sub(r"boundary=.*", "boundary=…", ctype.group(1)), st) if ctype else None,
             "filename": "filename=" in head, "bytes": len(body), "ends_at": end - 2}
        inner = re.match(rb"--([^\r\n]+)\r\ncontent-disposition", body, re.I)
        if inner:
            p["parts"] = parts(body, inner.group(1), st)
        elif body[:1] in (b"{", b"[") and (v := parse_json(body)) is not None:
            p["json"] = shape(v, st)
        out.append(p)
    return out


def body_info(msg, st):
    content = msg.get_content(strict=False) or b""
    info = {"bytes": len(content)}
    ctype = msg.headers.get("content-type", "")
    m = re.search(r'boundary="?([^";]+)', ctype)
    if ctype.startswith("multipart/") and m:
        info["parts"] = parts(content, m.group(1).encode(), st)
    elif content[:1] in (b"{", b"["):
        v = parse_json(content)
        if v is not None:
            info["json"] = shape(v, st)
    return info


def learn(v, source, st):
    """Remember IDs of the run's resources, the account's own names, and issued credentials."""
    if isinstance(v, list):
        for x in v:
            learn(x, source, st)
    if not isinstance(v, dict):
        return
    known = labels(st)
    name = next((known[v[k]] for k in NAME_KEYS if isinstance(v.get(k), str) and v[k] in known), None)
    for k in ID_KEYS:
        i = v.get(k)
        if not isinstance(i, str):
            continue
        if name and len(i) >= 6 and i not in known:
            kind, _, which = name.strip("<>").partition(":")
            learnt[i] = f"<{kind}-id{':' + which if which else ''}>"
        if known.get(i) == "<account>" and isinstance(v.get("name"), str):
            learnt[v["name"]] = "<account-name>"
    for k, x in v.items():
        if isinstance(x, str):
            if k == "email" and "@" in x:
                learnt[x] = "<email>"
            elif k == "subdomain" and "." not in x and x:
                learnt[x] = "<subdomain>"
            elif k in ("jwt", "token", "preview_token") and len(x) >= 16:
                issued.setdefault(x, source)
        else:
            learn(x, source, st)


def direct(client):
    """True when the connection was caught on its way out, not sent to the proxy."""
    return getattr(client.proxy_mode, "type_name", "") == "transparent"


class Capture:
    def http_connect(self, flow: http.HTTPFlow):
        st = state()
        write({"kind": "connect", "command": st.get("command"),
               "host": redact(flow.request.host, st), "port": flow.request.port})

    def request(self, flow: http.HTTPFlow):
        st = state()
        req = flow.request
        scheme, _, secret = req.headers.get("authorization", "").partition(" ")
        cred = credential(secret.strip(), st) if scheme else "none"
        path = redact(req.path.split("?")[0], st)
        others = {}
        for k, v in req.headers.items():
            if CRED_HEADER.search(k) and k.lower() != "authorization":
                others[k.lower()] = credential(v, st)
        carried = [w for w, blob in (("url", req.url.encode()), ("body", req.get_content(strict=False) or b""))
                   for s in (st.get("placeholder"), TOKEN) if s and s.encode() in blob]
        info = {
            "kind": "request", "command": st.get("command"),
            "method": req.method, "host": redact(req.pretty_host, st), "port": req.port,
            "scheme": req.scheme, "path": path,
            "query_keys": sorted(redact(k, st) for k in req.query.keys()),
            "auth_scheme": scheme.lower() or None, "auth": cred, "swapped": False,
            "credential_headers": others, "token_elsewhere": carried,
            "content_type": re.sub(r"boundary=.*", "boundary=…", req.headers.get("content-type", "")) or None,
            "content_length": req.headers.get("content-length"),
            "body": body_info(req, st),
            "upgrade": req.headers.get("upgrade"), "direct": direct(flow.client_conn),
        }
        if req.pretty_host == API and scheme.lower() == "bearer" and cred == "placeholder":
            req.headers["authorization"] = "Bearer " + TOKEN
            info["swapped"] = True
        flow.metadata["cap"] = info
        flow.metadata["is_api"] = req.pretty_host == API

    def response(self, flow: http.HTTPFlow):
        self._log(flow, None)

    def error(self, flow: http.HTTPFlow):
        self._log(flow, str(flow.error))

    def tls_established_client(self, data):
        # A direct connection has no CONNECT line, and may close without ever sending a request.
        if direct(data.context.client):
            st = state()
            write({"kind": "opened", "command": st.get("command"),
                   "host": redact(data.context.client.sni or "?", st), "direct": True})

    def tls_failed_client(self, data):
        # The client refused our certificate: it pins, or does not trust the CA it was given.
        st = state()
        write({"kind": "tls_failed", "command": st.get("command"),
               "host": redact(data.context.client.sni or "?", st),
               "direct": direct(data.context.client), "error": redact(str(data.conn.error), st)})

    def tcp_start(self, flow):
        st = state()
        write({"kind": "tunnelled", "command": st.get("command"),
               "host": redact(str((flow.server_conn.address or ["?"])[0]), st),
               "direct": direct(flow.client_conn)})

    def _log(self, flow, err):
        st = state()
        line = dict(flow.metadata.get("cap") or {})
        if not line:
            return
        resp = flow.response
        line.update(status=resp.status_code if resp else None, error=redact(err, st) if err else None)
        if resp and flow.metadata.get("is_api"):
            v = parse_json(resp.get_content(strict=False) or b"")
            source = f"{line['method']} {line['path']}"
            if resp.status_code < 400:
                learn(v, source, st)
            if isinstance(v, dict):
                if v.get("errors"):
                    line["api_errors"] = [
                        {"code": e.get("code"), "message": redact(str(e.get("message")), st)[:300]}
                        for e in v["errors"] if isinstance(e, dict)]
                result = v.get("result")
                # A list may hold the account's other resources: its first item's keys only.
                if isinstance(result, list):
                    first = result[0] if result else None
                    line["response"] = {"list_of": sorted(first) if isinstance(first, dict) else None}
                else:
                    line["response"] = shape(result, st)
        # The IDs in this very path may only now be known.
        for k in ("path", "host"):
            line[k] = redact(line[k], st)
        write(line)


addons = [Capture()]
