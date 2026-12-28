"""Summarise a devc-sbx-cloudflare capture as Markdown on stdout, answering the plan's questions.

Shareable: addon.py has already replaced every value with what it is; names in the run's notes are
labelled here. Usage: summarize.py OUT_DIR
"""

import collections
import json
import os
import re
import sys

out = sys.argv[1]


def jsonl(name):
    with open(os.path.join(out, name)) as f:
        return [json.loads(line) for line in f if line.strip()]


log, cmds = jsonl("requests.jsonl"), jsonl("commands.jsonl")
with open(os.path.join(out, "notes.json")) as f:
    extra = json.load(f)
reqs = [r for r in log if r["kind"] == "request"]
API = "api.cloudflare.com"
WRITES = ("POST", "PUT", "PATCH", "DELETE")
# Requests that belong to no group: every command makes them, or the script does.
SCRIPT_GROUPS = ("setup", "resolve", "cleanup")


def label(text):
    for k in sorted(extra["known"], key=len, reverse=True):
        text = text.replace(k, extra["known"][k])
    return text


def p(*a):
    print(*a)


def cell(v):
    return str("" if v is None else v).replace("|", "\\|").replace("\n", " ")


def table(head, rows):
    p("| " + " | ".join(head) + " |")
    p("| " + " | ".join("---" for _ in head) + " |")
    for r in rows:
        p("| " + " | ".join(cell(c) for c in r) + " |")
    p()


def path(r):
    s = re.sub(r"^/client/v4", "", r["path"])
    return (r["host"] if r["host"] != API else "") + s


def fence(v):
    p("```json")
    p(json.dumps(v, indent=1, ensure_ascii=False))
    p("```")
    p()


def flat_parts(ps, depth=0):
    for x in ps:
        yield depth, x
        yield from flat_parts(x.get("parts") or [], depth + 1)


def structures(r):
    """Every JSON structure in a request's body, with where it was."""
    b = r.get("body") or {}
    if "json" in b:
        yield "body", b["json"]
    for _, x in flat_parts(b.get("parts") or []):
        if "json" in x:
            yield f"part {x['name']}", x["json"]


p("# devc-sbx-cloudflare capture summary\n")
for n in extra["notes"]:
    p("- " + label(n))
p()

p("## Commands\n")
count = collections.Counter(r["command"] for r in reqs)
errs = collections.defaultdict(list)
for r in reqs:
    for e in r.get("api_errors") or []:
        t = f"{e['code']} {e['message']}"
        if t not in errs[r["command"]]:
            errs[r["command"]].append(t)
table(["command", "exit", "seconds", "requests", "API errors"],
      [(c["command"], c["exit"], c["seconds"], count[c["command"]], "; ".join(errs[c["command"]])) for c in cmds])

p("## Hosts\n")
p("`direct` connections ignored the proxy settings: in a sandbox, which has no other way out, they fail.\n")
hosts = collections.OrderedDict()
for r in log:
    h = hosts.setdefault((r["host"], bool(r.get("direct"))),
                         {"n": 0, "how": set(), "auth": set(), "cmds": [], "failed": 0})
    h["how"].add({"connect": "CONNECT only", "request": "intercepted", "tls_failed": "TLS REFUSED by the client",
                  "tunnelled": "tunnelled", "opened": "opened, no request"}[r["kind"]] + (f", {r['upgrade']}" if r.get("upgrade") else ""))
    if r["kind"] == "request":
        h["n"] += 1
        h["auth"].add(r["auth"])
        h["failed"] += r.get("status") is None or r["status"] >= 400
    if r["command"] not in h["cmds"]:
        h["cmds"].append(r["command"])
table(["host", "direct", "seen as", "requests", "failed", "auth", "commands"],
      [(h, "DIRECT" if d else "", "; ".join(sorted(v["how"] - ({"CONNECT only", "opened, no request"} if len(v["how"]) > 1 else set()))),
        v["n"], v["failed"], "; ".join(sorted(v["auth"])),
        "all" if len(v["cmds"]) > 20 else ", ".join(v["cmds"])) for (h, d), v in hosts.items()])

p("## Credentials\n")
other = collections.OrderedDict()
for r in reqs:
    if r["auth"].startswith("other") or r["credential_headers"]:
        k = (r["method"], path(r), f"{r['auth_scheme']}: {r['auth']}",
             "; ".join(f"{a}: {b}" for a, b in r["credential_headers"].items()))
        other.setdefault(k, r["command"])
p("Requests carrying a credential other than the placeholder:\n")
table(["method", "path", "Authorization", "other credential headers", "first seen in"],
      [(*k, c) for k, c in other.items()])
odd = sorted({f"{r['method']} {path(r)}: in the {', '.join(r['token_elsewhere'])}" for r in reqs if r["token_elsewhere"]})
p("The placeholder outside `Authorization`: " + ("; ".join(odd) if odd else "never") + "\n")
missed = sorted({f"{r['method']} {r['host']}" for r in reqs if r["auth"] == "placeholder" and not r["swapped"]})
p("The placeholder sent to a host other than the API, or not as Bearer: " + ("; ".join(missed) if missed else "never") + "\n")

p("## Requests per group\n")
p("`resolve` calls are the script's own lookups by ID or name, not wrangler's.\n")
groups = collections.OrderedDict()
for r in reqs:
    if r["command"] and ":" in r["command"]:
        g, _, what = r["command"].partition(":")
        if g != "setup":
            groups.setdefault(g, collections.OrderedDict()).setdefault(
                (r["method"], path(r), ",".join(r["query_keys"]), r.get("status")), []).append(what)
for g, rows in groups.items():
    p(f"### {g}\n")
    table(["method", "path", "query keys", "status", "commands"],
          [(m, f"`{u}`", q, s, ", ".join(dict.fromkeys(w))) for (m, u, q, s), w in rows.items()])

own = [r for r in reqs if (r["command"] or "").partition(":")[0] not in SCRIPT_GROUPS]

p("## Lists and other reads that name no resource\n")
p("GETs on the API whose path holds no resource of the run; the commands here need them allowed or refused gracefully.\n")
reads = collections.OrderedDict()
for r in own:
    # A resource is a label with a `:` (a name or ID the run made), or the zone's.
    if r["method"] == "GET" and r["host"] == API and not re.search(r"<[\w-]+:|<zone|<prefix>", r["path"]):
        reads.setdefault((path(r), ",".join(r["query_keys"])), []).append(r["command"])
table(["path", "query keys", "commands"], [(f"`{u}`", q, ", ".join(dict.fromkeys(c))) for (u, q), c in reads.items()])

p("## Multipart bodies\n")
p("Part order, sizes and where each part ends; an indented part is inside the one above.\n")
multi = [r for r in own if (r.get("body") or {}).get("parts")]
for r in multi:
    p(f"**{r['command']}** {r['method']} `{path(r)}` ({r['body']['bytes']} bytes, "
      f"Content-Length {'sent' if r['content_length'] else 'NOT sent'})\n")
    table(["part", "content type", "bytes", "ends at"],
          [("↳ " * d + (x["name"] or "?"), x["content_type"], x["bytes"], x["ends_at"] if not d else "")
           for d, x in flat_parts(r["body"]["parts"])])
meta = [(r, [x["name"] for x in r["body"]["parts"]]) for r in multi]
meta = [(r, names) for r, names in meta if "metadata" in names]
if meta:
    late = sorted({f"{r['method']} {path(r)}" for r, names in meta if names[0] != "metadata"})
    p(f"`metadata` is the first part in {sum(n[0] == 'metadata' for _, n in meta)} of {len(meta)} bodies that have one"
      + (f"; not in {', '.join(late)}" if late else "") + ".\n")
    big = max((r for r, _ in meta), key=lambda r: r["body"]["bytes"])
    size = max(x["bytes"] for r, _ in meta for x in r["body"]["parts"] if x["name"] == "metadata")
    p(f"Largest such body: {big['body']['bytes']} bytes ({big['command']}); largest `metadata`: {size} bytes.\n")

p("## Binding types\n")
p("Every object in a `bindings` list, by type.\n")
types = collections.OrderedDict()


def bindings(v):
    if isinstance(v, dict):
        for k, x in v.items():
            if k == "bindings" and isinstance(x, list):
                for b in x:
                    if isinstance(b, dict):
                        types.setdefault(str(b.get("type")), [])
                        if b not in types[str(b.get("type"))]:
                            types[str(b.get("type"))].append(b)
            bindings(x)
    elif isinstance(v, list):
        for x in v:
            bindings(x)


for r in own:
    for _, s in structures(r):
        bindings(s)
table(["type", "shapes"], [(t, " · ".join(f"`{json.dumps(b)}`" for b in bs)) for t, bs in types.items()])

p("## JSON bodies of writes\n")
p("One of each distinct structure. Strings are replaced by what they are.\n")
seen = set()
for r in own:
    if r["host"] != API or r["method"] not in WRITES:
        continue
    for where, s in structures(r):
        key = (r["method"], path(r), where, json.dumps(s, sort_keys=True))
        if key in seen:
            continue
        seen.add(key)
        p(f"**{r['method']} `{path(r)}`**, {where} ({r['command']})\n")
        fence(s)

p("## Responses that give an ID its name\n")
p("What each create and each lookup by ID or name returned.\n")
seen = set()
for r in reqs:
    group = (r["command"] or "").partition(":")[0]
    if (r.get("status") or 500) >= 400 or r["host"] != API or not isinstance(r.get("response"), dict):
        continue
    if group == "resolve" or (group.endswith(".create") and r["method"] == "POST"):
        key = (r["method"], path(r))
        if key not in seen:
            seen.add(key)
            p(f"**{r['method']} `{path(r)}`** ({r['command']})\n")
            fence(r["response"])
if not reqs:
    p("**No requests were captured.** See transcript.txt and mitmdump.log.")
