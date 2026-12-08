"""Summarise a devc-sbx-jira capture (/out) as Markdown on stdout, answering the plan's step 0.

Shareable: paths are templated (work item keys, ids, UUIDs), the site's name is replaced by
{site}, and no Jira content, email or credential is included. Usage: summarize.py OUT_DIR
"""

import collections
import json
import os
import re
import sys

out = sys.argv[1]


def jsonl(name):
    path = os.path.join(out, name)
    if not os.path.exists(path):
        return []
    with open(path) as f:
        return [json.loads(line) for line in f if line.strip()]


reqs = [r for r in jsonl("requests.jsonl") if r.get("kind") == "request"]
connects = [r for r in jsonl("requests.jsonl") if r.get("kind") == "connect"]
tls_fail = [r for r in jsonl("requests.jsonl") if r.get("kind") == "tls_failed_client"]
cmds = jsonl("commands.jsonl")


def host(h):
    return re.sub(r"^[^.]+\.atlassian\.net$", "{site}.atlassian.net", h or "")


def template(path):
    p = re.sub(r"\b[A-Z][A-Z0-9_]+-\d+\b", "{KEY}", path)
    p = re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", "{uuid}", p)
    p = re.sub(r"(?<=/project/)[A-Z][A-Z0-9_]+(?=/|$)", "{PROJECT}", p)
    p = re.sub(r"(?<!/api)/\d+(?=/|$)", "/{id}", p)
    return p


def auth(r):
    a = r.get("auth")
    if not a:
        return "none"
    s = a["scheme"]
    if "user" in a:
        s += f"({a['user']}:{a.get('secret')})"
    else:
        s += f"({a.get('secret')})"
    return s + (" →swapped" if r.get("swapped") else "")


def p(*a):
    print(*a)


p("# devc-sbx-jira capture summary\n")
ver = next((c for c in cmds if c["command"] == "version"), None)
p(f"acli version run: exit {ver['exit'] if ver else '?'} (the version string is in transcript.txt)\n")

# ---- commands ----
p("## Commands\n")
p("| phase | command | exit | requests |")
p("| --- | --- | --- | --- |")
by_cmd = collections.Counter((r.get("phase"), r.get("command")) for r in reqs)
for c in cmds:
    p(f"| {c['phase']} | {c['command']} | {c['exit']} | {by_cmd.get((c['phase'], c['command']), 0)} |")

# ---- Q1: hosts ----
p("\n## Hosts (Q1)\n")
p("| host | CONNECTs | requests | auth seen |")
p("| --- | --- | --- | --- |")
hosts = collections.OrderedDict()
for c in connects:
    hosts.setdefault(host(c["host"]), {"connects": 0, "reqs": 0, "auth": set()})["connects"] += 1
for r in reqs:
    h = hosts.setdefault(host(r["host"]), {"connects": 0, "reqs": 0, "auth": set()})
    h["reqs"] += 1
    h["auth"].add(auth(r).replace(" →swapped", ""))
for h, v in hosts.items():
    p(f"| {h} | {v['connects']} | {v['reqs']} | {', '.join(sorted(v['auth']))} |")
if tls_fail:
    p("\n**TLS refused by acli** (it does not trust the proxy CA, or pins):")
    for t in tls_fail:
        p(f"- {t.get('phase')}/{t.get('command')}: {host(t.get('sni'))}: {t.get('error')}")

# ---- Q2: where credentials travel ----
p("\n## Credentials outside `Authorization` (Q2)\n")
odd = [r for r in reqs if r.get("seen_in")]
if not odd:
    p("None: no placeholder or real token in a URL, body, cookie or other header.")
for r in odd:
    p(f"- {r['phase']}/{r['command']}: {r['method']} {host(r['host'])}{template(r['path'])}: {r['seen_in']}")
cookies = sorted({n for r in reqs for n in r.get("cookie_names", [])})
set_cookies = sorted({n for r in reqs for n in r.get("set_cookie_names", [])})
p(f"\nCookie names sent: {', '.join(cookies) or 'none'}. Set-Cookie names received: {', '.join(set_cookies) or 'none'}.")
schemes = collections.Counter(auth(r).split(" ")[0] for r in reqs if host(r["host"]).endswith(("atlassian.net", "atlassian.com")))
p(f"\nAuth forms on Atlassian hosts: {dict(schemes)}")
unswapped = [r for r in reqs if (r.get("auth") or {}).get("secret", "").startswith("placeholder") and not r.get("swapped")
             and r.get("phase") != "login-noswap"]
for r in unswapped:
    p(f"- placeholder NOT swapped: {r['phase']}/{r['command']} {r['method']} {host(r['host'])}{template(r['path'])} ({auth(r)})")

# ---- Q3/Q4: login ----
p("\n## Login (Q3, Q4)\n")
for phase in ("login-offline", "login-bare", "login-prefixed", "login-noswap"):
    cs = [c for c in cmds if c["phase"] == phase]
    rs = [r for r in reqs if r.get("phase") == phase and r.get("command") == "login"]
    cn = [c for c in connects if c.get("phase") == phase and c.get("command") == "login"]
    p(f"- **{phase}**: " + ", ".join(f"{c['command']} exit {c['exit']}" for c in cs)
      + f"; login sent {len(rs)} request(s), {len(cn)} CONNECT(s)"
      + (": " + "; ".join(f"{r['method']} {template(r['path'])} → {r['status']}" for r in rs) if rs else ""))
p("\nFiles written (from files.txt):\n")
p("```")
try:
    p(open(os.path.join(out, "files.txt")).read().rstrip())
except OSError:
    p("(none)")
p("```")

# ---- Q5: non-GET requests per phase ----
p("\n## Requests by phase (Q5: the reads that are not GETs)\n")
for phase in ("reads", "allowlist"):
    rs = [r for r in reqs if r.get("phase") == phase]
    if not rs:
        continue
    p(f"### {phase}\n")
    p("| command | method | host | path | query keys | body keys | status |")
    p("| --- | --- | --- | --- | --- | --- | --- |")
    seen = set()
    for r in rs:
        key = (r["command"], r["method"], host(r["host"]), template(r["path"]), r["status"])
        if key in seen:
            continue
        seen.add(key)
        bk = r.get("body_json_keys")
        p(f"| {r['command']} | {r['method']} | {host(r['host'])} | `{template(r['path'])}` | "
          f"{','.join(r.get('query_keys') or [])} | {','.join(bk) if isinstance(bk, list) else (bk or '')} | {r['status']} |")
    p("")
read_posts = sorted({f"{r['method']} {template(r['path'])}" for r in reqs
                     if r.get("phase") == "reads" and r["method"] not in ("GET", "HEAD", "OPTIONS")})
p("**Non-GET requests made by read commands** (the read-only allowlist candidates):\n")
for x in read_posts or ["none"]:
    p(f"- `{x}`")

# ---- groups (devc-sbx-jira-groups step 0): the writes phase, command names GROUP:WHAT ----
writes = [r for r in reqs if r.get("phase") == "writes" and ":" in (r.get("command") or "")]
if writes:
    p("\n## Requests per group (devc-sbx-jira-groups step 0)\n")
    p("Command names are `GROUP:WHAT`; `lookup` calls only find ids and belong to no group. "
      "Analytics (`as.atlassian.com`) and Sentry are left out.\n")
    exits = {}
    for c in cmds:
        if c["phase"] == "writes":
            exits.setdefault(c["command"], []).append(c["exit"])
    groups = collections.OrderedDict()
    for r in writes:
        g, _, what = r["command"].partition(":")
        if g == "lookup" or r["host"] in ("as.atlassian.com",) or "sentry" in (r["host"] or ""):
            continue
        groups.setdefault(g, []).append((what, r))
    for g, items in groups.items():
        p(f"### {g}\n")
        p("| command (exits) | method | host | path | query keys | body keys | status |")
        p("| --- | --- | --- | --- | --- | --- | --- |")
        seen = set()
        for what, r in items:
            key = (what, r["method"], host(r["host"]), template(r["path"]), r["status"])
            if key in seen:
                continue
            seen.add(key)
            bk = r.get("body_json_keys")
            ex = ",".join(str(e) for e in exits.get(r["command"], []))
            p(f"| {what} ({ex}) | {r['method']} | {host(r['host'])} | `{template(r['path'])}` | "
              f"{','.join(r.get('query_keys') or [])} | "
              f"{','.join(bk) if isinstance(bk, list) else (bk or '')} | {r['status']} |")
        p("")
    quiet = [c for c in cmds if c["phase"] == "writes" and ":" in c["command"]
             and not c["command"].startswith("lookup:")
             and not any(r.get("command") == c["command"] for r in writes)]
    if quiet:
        p("Commands that made no request: " + ", ".join(f"`{c['command']}` (exit {c['exit']})" for c in quiet))

# ---- Q6: refusals ----
p("\n## How acli shows a proxy refusal (Q6)\n")
p("See transcript.txt, phase `refusal` and `allowlist` (acli's own words). Exits: "
  + ", ".join(f"{c['phase']}/{c['command']} {c['exit']}" for c in cmds if c["phase"] in ("refusal", "allowlist")))

p("\n## Other\n")
uas = sorted({r.get("user_agent") or "" for r in reqs})
p(f"User-Agents: {', '.join(f'`{u}`' for u in uas) or 'none'}")
vers = sorted({r.get("http_version") or "" for r in reqs})
p(f"\nHTTP versions: {', '.join(vers)}")
if not reqs:
    p("\n**No requests were captured.** acli may ignore HTTPS_PROXY; see transcript.txt and mitmdump.log.")
