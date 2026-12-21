"""Summarise a devc-sbx-gcloud capture (/out) as Markdown on stdout, answering the plan's step 0.

Shareable: the project id is {project}, long numbers are {number}, and no log entry, account or
credential is included. Usage: summarize.py OUT_DIR (CAP_PROJECT and CAP_ADC_MODE in the env).
"""

import collections
import json
import os
import re
import sys

out = sys.argv[1]
PROJECT = os.environ.get("CAP_PROJECT", "")
ADC_MODE = os.environ.get("CAP_ADC_MODE", "") or "?"


def jsonl(name):
    path = os.path.join(out, name)
    if not os.path.exists(path):
        return []
    with open(path) as f:
        return [json.loads(line) for line in f if line.strip()]


lines = jsonl("requests.jsonl")
reqs = [r for r in lines if r.get("kind") == "request"]
connects = [r for r in lines if r.get("kind") == "connect"]
hellos = [r for r in lines if r.get("kind") == "clienthello"]
tls_fail = [r for r in lines if r.get("kind") == "tls_failed_client"]
mints = [r for r in lines if r.get("kind") == "mint"]
cmds = jsonl("commands.jsonl")


def scrub(s):
    s = str(s or "")
    if PROJECT:
        s = s.replace(PROJECT, "{project}")
    return re.sub(r"\d{6,}", "{number}", s)


def auth(r):
    a = r.get("auth")
    if not a:
        return "none"
    return f"{a['scheme']}({a.get('secret')})" + (" →swapped" if r.get("swapped") else "")


def p(*a):
    print(*a)


def code(v):
    return "`" + scrub(json.dumps(v, sort_keys=True, ensure_ascii=False)) + "`"


transcript = ""
try:
    with open(os.path.join(out, "transcript.txt")) as f:
        transcript = f.read()
except OSError:
    pass
notes = [scrub(l[3:]) for l in transcript.splitlines() if l.startswith("== ")]

p("# devc-sbx-gcloud capture summary\n")
p(f"- ADC file mode as found: `{ADC_MODE}`")
for n in notes:
    p(f"- {n}")

# ---- commands ----
p("\n## Commands\n")
p("| phase | command | argv | stand-in | exit | requests |")
p("| --- | --- | --- | --- | --- | --- |")
by_cmd = collections.Counter((r.get("phase"), r.get("command")) for r in reqs)
for c in cmds:
    argv = " ".join(c.get("argv") or [])
    p(f"| {c['phase']} | {c['command']} | `{argv}` | {c.get('standin')} | {c['exit']} | "
      f"{by_cmd.get((c['phase'], c['command']), 0)} |")

# ---- hosts ----
p("\n## Hosts\n")
p("A host with CONNECTs and no requests was tunnelled or failed before HTTP (see TLS below).\n")
p("| host | phases | CONNECTs | ALPN offered | requests | HTTP versions | auth seen |")
p("| --- | --- | --- | --- | --- | --- | --- |")
hosts = collections.OrderedDict()


def h(name):
    return hosts.setdefault(name, {"connects": 0, "reqs": 0, "alpn": set(), "vers": set(),
                                   "auth": set(), "phases": set()})


for c in connects:
    x = h(c["host"])
    x["connects"] += 1
    x["phases"].add(c.get("phase"))
for c in hellos:
    h(c.get("sni") or "?")["alpn"].add(",".join(c.get("alpn") or []) or "none")
for r in reqs:
    x = h(r["host"])
    x["reqs"] += 1
    x["vers"].add(r.get("http_version") or "?")
    x["auth"].add(auth(r).replace(" →swapped", ""))
    x["phases"].add(r.get("phase"))
for name, x in hosts.items():
    p(f"| {name} | {', '.join(sorted(filter(None, x['phases'])))} | {x['connects']} | "
      f"{'; '.join(sorted(x['alpn']))} | {x['reqs']} | {', '.join(sorted(x['vers']))} | "
      f"{', '.join(sorted(x['auth']))} |")
if tls_fail:
    p("\n**TLS refused by gcloud** (it does not trust the CA it was given):\n")
    for t in tls_fail:
        p(f"- {t.get('phase')}/{t.get('command')}: {t.get('sni')}: {scrub(t.get('error'))}")
else:
    p("\nNo TLS refusals: gcloud trusted the proxy's CA through the system bundle.")

# ---- minting ----
p("\n## Token endpoint (the proxy's minting)\n")
if not mints:
    p("No token minted: no request carried the stand-in to a googleapis.com host.")
for m in mints:
    fields = {k: m[k] for k in ("status", "seconds", "expires_in", "scope", "token_type", "error",
                                "error_description", "error_subtype") if k in m}
    p(f"- {m.get('phase')}/{m.get('command')}: {code(fields)}; answer keys "
      f"{', '.join(m.get('answer_keys') or [])}")

# ---- credentials ----
p("\n## Credentials\n")
odd = [r for r in reqs if r.get("seen_in")]
if not odd:
    p("No credential (stand-in, minted token, login) anywhere but `Authorization`.")
for r in odd:
    p(f"- {r['phase']}/{r['command']}: {r['method']} {r['host']}{r['path']}: {code(r['seen_in'])}")
unswapped = [r for r in reqs if (r.get("auth") or {}).get("secret", "").startswith("placeholder")
             and not r.get("swapped")]
for r in unswapped:
    p(f"- stand-in NOT swapped: {r['phase']}/{r['command']} {r['method']} {r['host']}{r['path']}"
      f"{' (minting failed)' if r.get('mint_failed') else ''}")
schemes = collections.Counter(auth(r) for r in reqs)
p(f"\nAuth forms: {code(dict(schemes))}")

# ---- requests ----
p("\n## Requests per command\n")
for phase in [c for c in dict.fromkeys(c["phase"] for c in cmds)]:
    rs = [r for r in reqs if r.get("phase") == phase]
    if not rs:
        continue
    p(f"### {phase}\n")
    p("| command | method | host | path | query keys | HTTP | status | headers of note |")
    p("| --- | --- | --- | --- | --- | --- | --- | --- |")
    seen = set()
    for r in rs:
        hv = {k: v for k, v in (r.get("header_values") or {}).items()
              if k not in ("user-agent", "content-type")}
        key = (r["command"], r["method"], r["host"], r["path"], r["status"], json.dumps(hv, sort_keys=True))
        if key in seen:
            continue
        seen.add(key)
        p(f"| {r['command']} | {r['method']} | {r['host']} | `{r['path']}` | "
          f"{','.join(r.get('query_keys') or [])} | {r.get('http_version')} | {r['status']} | "
          f"{code(hv) if hv else ''} |")
    p("")

# ---- bodies ----
p("## JSON bodies (structure only)\n")
bodies = collections.OrderedDict()
for r in reqs:
    if r.get("body_structure") is not None:
        k = (r["method"], r["host"], r["path"], json.dumps(r["body_structure"], sort_keys=True))
        bodies.setdefault(k, []).append(f"{r['phase']}/{r['command']}")
if not bodies:
    p("None.")
for (method, host, path, body), where in bodies.items():
    p(f"- {method} {host}`{path}` ({', '.join(sorted(set(where)))}):\n  `{scrub(body)}`")

# ---- answers ----
p("\n## Answers to the plan's questions\n")
by_phase_hosts = collections.defaultdict(set)
for r in reqs:
    by_phase_hosts[r.get("phase")].add(r["host"])
p("**Hosts**: " + "; ".join(f"{ph}: {', '.join(sorted(hs))}" for ph, hs in by_phase_hosts.items())
  + ". Tunnelled or failed hosts: see the Hosts table.\n")
ok_reads = [c for c in cmds if c["phase"] == "logging.read" and c["exit"] == 0]
p(f"**The stand-in**: `{ok_reads[0]['standin'] if ok_reads else 'none worked'}` "
  f"({len(ok_reads)} of {len([c for c in cmds if c['phase'] == 'logging.read'])} logging.read "
  "commands succeeded). Calls besides logging.googleapis.com before a read: "
  + (", ".join(sorted({r['host'] for r in reqs if r.get('phase') == 'logging.read'
                       and r['host'] != 'logging.googleapis.com'})) or "none") + ".\n")
paths = sorted({(r["method"], r["path"]) for r in reqs
                if r.get("phase") == "logging.read" and r["host"] == "logging.googleapis.com"})
p("**`logging.read` paths** (methods and templated paths seen on logging.googleapis.com):\n")
for m, pa in paths or [("none", "")]:
    p(f"- `{m} {pa}`")
keys = collections.Counter()
for r in reqs:
    if r["path"].endswith("entries:list") and isinstance(r.get("body_structure"), dict):
        keys.update(r["body_structure"].keys())
p(f"\n**`entries:list` body keys**: {', '.join(f'`{k}` ({n})' for k, n in keys.items()) or 'none seen'}. "
  "Query keys on it: "
  + (", ".join(sorted({q for r in reqs if r['path'].endswith('entries:list') for q in r.get('query_keys') or []}))
     or "none") + ".\n")
up = sorted({(r.get("header_values") or {}).get("x-goog-user-project") for r in reqs} - {None})
p(f"**x-goog-user-project**: {', '.join(f'`{v}`' for v in up) or 'never sent'}. "
  f"Method overrides: "
  f"{'seen' if any('x-http-method-override' in (r.get('header_names') or []) for r in reqs) else 'none'}.\n")
vers = collections.defaultdict(set)
for r in reqs:
    vers[r.get("phase")].add(r.get("http_version"))
p("**HTTP versions**: " + "; ".join(f"{ph}: {', '.join(sorted(filter(None, v)))}" for ph, v in vers.items()) + ".")
tail = [c for c in cmds if c["phase"] == "logging.tail"]
p(f"`logging tail` exit: {', '.join(str(c['exit']) for c in tail) or 'not run'} (its output is in "
  "transcript.txt).\n")
p(f"**The ADC file's mode**: `{ADC_MODE}` (devc-sbx requires owner-only).\n")
p(f"**The CA**: {'refused, see TLS above' if tls_fail else 'accepted'} with "
  "`CLOUDSDK_CORE_CUSTOM_CA_CERTS_FILE=/etc/ssl/certs/ca-certificates.crt`.")
probes = [r for r in reqs if r.get("phase") == "refusal-probes"]
p("\n**Refusal probes** (what an organization, folder or billing-account read sends):\n")
for r in probes:
    p(f"- {r['command']}: {r['method']} `{r['path']}` → {r['status']}: "
      f"{code(r.get('body_structure')) if r.get('body_structure') else ''}")
if not reqs:
    p("\n**No requests were captured.** gcloud may ignore the proxy; see transcript.txt and mitmdump.log.")
