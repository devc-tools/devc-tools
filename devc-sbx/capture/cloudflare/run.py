"""The devc-sbx-cloudflare capture pass, inside the capture container (started by capture.sh).

wrangler runs as vscode with a placeholder token; the proxy (addon.py, as root) holds the real one
and swaps it in on api.cloudflare.com, as the planned devc-sbx proxy would. Commands are named
GROUP:WHAT, so the summary can list the requests per candidate group; `setup`, `resolve` and
`cleanup` belong to no group.

The real token is used here only by api(), for the first check, for looking up IDs, and for the
last clean-up, which deletes only names that start with this run's prefix.
"""

import json
import os
import pathlib
import re
import secrets
import shutil
import signal
import socket
import string
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

E = os.environ
ACCOUNT, ZONE, STAMP = E["CAP_ACCOUNT"], E.get("CAP_ZONE", ""), E["CAP_STAMP"]
OUT = pathlib.Path(E.get("CAP_OUT", "/out"))
STATE = pathlib.Path(E.get("CAP_STATE_FILE", "/cap-state/state.json"))
TOKEN_FILE = pathlib.Path(E.get("CAP_TOKEN_FILE", "/root/secrets/cloudflare-token"))
WORK = pathlib.Path(E.get("CAP_WORK", "/home/vscode/capture"))
CONFDIR = pathlib.Path(E.get("CAP_CONFDIR", "/root/.mitmproxy"))
CA = pathlib.Path(E.get("CAP_CA", "/usr/local/share/ca-certificates/capture.crt"))
MITM = E.get("CAP_MITM", "/opt/mitm/bin/mitmdump")
PATH = E.get("CAP_PATH", "/usr/local/bin:/usr/bin:/bin")
USER = E.get("CAP_USER", "vscode")       # empty: do not change user (tests)
API = E.get("CAP_API", "https://api.cloudflare.com/client/v4")  # what api() calls
HERE = pathlib.Path(__file__).resolve().parent
PROXY = "http://127.0.0.1:8080"

FAMILY = "devcsbx-capture-"
P = f"{FAMILY}{STAMP}"
MAIN, OTHER = f"{P}-main", f"{P}-other"
KV, KV2, D1, R2 = f"{P}-kv", f"{P}-kv2", f"{P}-d1", f"{P}-r2"
Q1, Q2, PAGES = f"{P}-queue", f"{P}-queue2", f"{P}-pages"
ROUTE_HOST, DOMAIN_HOST, DNS_NAME = (f"{P}-{x}.{ZONE}" for x in ("route", "domain", "txt"))
SECRET = "capture-secret-value"

TOKEN = TOKEN_FILE.read_text().strip()
PLACEHOLDER = "DEVCSBX_" + "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(40))

KNOWN = {ACCOUNT: "<account>", MAIN: "<worker:main>", OTHER: "<worker:other>", KV: "<kv:main>",
         KV2: "<kv:second>", D1: "<d1:main>", R2: "<r2:main>", Q1: "<queue:main>",
         Q2: "<queue:second>", PAGES: "<pages:main>", P: "<prefix>"}
if ZONE:
    KNOWN.update({ZONE: "<zone>", ROUTE_HOST: "<route-host>.<zone>",
                  DOMAIN_HOST: "<domain-host>.<zone>", DNS_NAME: "<dns-name>.<zone>"})

notes = []


def say(msg):
    print("== " + msg, file=sys.stderr)
    with open(OUT / "transcript.txt", "a") as f:
        f.write(f"== {msg}\n")


def note(msg):
    """Something the summary should say; names in it are labelled there."""
    notes.append(msg)
    say(msg)


class Fatal(Exception):
    pass


class Stopped(Exception):
    pass


# ---- the API with the real token, outside the capture ----
def api(method, path, body=None):
    req = urllib.request.Request(API + path, method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {TOKEN}",
                                          "Content-Type": "application/json", "User-Agent": "capture"})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=30) as r:
            status, raw = r.status, r.read()
    except urllib.error.HTTPError as e:
        status, raw = e.code, e.read()
    except OSError as e:
        return 0, {"errors": [{"message": str(e)}]}
    try:
        return status, json.loads(raw)
    except ValueError:
        return status, {}


def errors(v):
    return "; ".join(f"{e.get('code', '')} {e.get('message', '')}".strip()
                     for e in (v.get("errors") or []) if isinstance(e, dict)) or "no message"


def listing(path, key=None, per_page=None):
    """Every item of a list endpoint; None when it cannot be read."""
    items, seen, page = [], set(), 1
    while True:
        q = f"{'&' if '?' in path else '?'}page={page}&per_page={per_page}" if per_page else ""
        status, v = api("GET", path + q)
        if status != 200:
            return None
        got = v.get("result") or []
        if key:
            got = got.get(key) or []
        new = [x for x in got if json.dumps(x, sort_keys=True) not in seen]
        seen.update(json.dumps(x, sort_keys=True) for x in new)
        items += new
        if not per_page or not new or len(got) < per_page:
            return items
        page += 1


A = f"/accounts/{ACCOUNT}"
# kind: (list path, key in result, page size, name field, id field)
KINDS = {
    "worker": (f"{A}/workers/scripts", None, None, "id", "id"),
    "queue": (f"{A}/queues", None, 100, "queue_name", "queue_id"),
    "kv": (f"{A}/storage/kv/namespaces", None, 100, "title", "id"),
    "d1": (f"{A}/d1/database?name={FAMILY}", None, 100, "name", "uuid"),
    "r2": (f"{A}/r2/buckets?name_contains={FAMILY}", "buckets", None, "name", "name"),
    "pages": (f"{A}/pages/projects", None, 10, "name", "name"),
}


def named(kind, prefix):
    """[(name, id)] of a kind whose name starts with prefix; None when the list cannot be read."""
    path, key, per_page, name, ident = KINDS[kind]
    items = listing(path, key, per_page)
    return None if items is None else [(x[name], x[ident]) for x in items if x.get(name, "").startswith(prefix)]


def id_of(kind, name):
    for _ in range(5):   # a new resource can take a moment to be listed
        found = dict(named(kind, name) or [])
        if name in found:
            return found[name]
        time.sleep(1)
    return None


# ---- running commands ----
def set_state(command):
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps({"command": command, "placeholder": PLACEHOLDER, "known": KNOWN}))
    tmp.replace(STATE)


def user_env():
    e = {"HOME": str(WORK.parent), "USER": "vscode", "PATH": PATH, "TERM": "dumb", "NO_COLOR": "1",
         "CLOUDFLARE_API_TOKEN": PLACEHOLDER, "CLOUDFLARE_ACCOUNT_ID": ACCOUNT,
         "NODE_EXTRA_CA_CERTS": str(CA)}
    for k, v in (("HTTPS_PROXY", PROXY), ("HTTP_PROXY", PROXY), ("NO_PROXY", "localhost,127.0.0.1")):
        e[k] = e[k.lower()] = v
    return e


def as_user():
    return {"user": USER, "group": USER, "extra_groups": []} if USER else {}


def start(argv, cwd, stdin=None):
    return subprocess.Popen(argv, cwd=cwd, env=user_env(), start_new_session=True,
                            stdin=stdin or subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, errors="replace", **as_user())


def stop(proc, sig=signal.SIGINT):
    """End a command and everything it started; its output."""
    for s in (sig, signal.SIGKILL):
        try:
            os.killpg(proc.pid, s)
        except ProcessLookupError:
            pass
        try:
            return proc.communicate(timeout=10)[0]
        except subprocess.TimeoutExpired:
            continue
    return ""


def record(name, display, code, output, began):
    with open(OUT / "transcript.txt", "a") as f:
        f.write(f"---- {name} (exit {code})\n$ {display}\n{output[:20000]}\n")
    with open(OUT / "commands.jsonl", "a") as f:
        f.write(json.dumps({"command": name, "exit": code, "seconds": round(time.time() - began, 1)}) + "\n")
    print(f"   {name:<36} exit {code}", file=sys.stderr)


class Result:
    def __init__(self, code, out):
        self.ok, self.code, self.out = code == 0, code, out


def run(name, argv, display=None, cwd=None, stdin=None, timeout=180):
    set_state(name)
    began = time.time()
    proc = start(argv, cwd or WORK / "empty", subprocess.PIPE if stdin is not None else None)
    try:
        out, code = proc.communicate(stdin, timeout=timeout)[0], None
        code = proc.returncode
    except subprocess.TimeoutExpired:
        out, code = stop(proc) + f"\n(stopped after {timeout}s)", "timeout"
    except Stopped:
        stop(proc)
        raise
    record(name, display or " ".join(map(str, argv)), code, out, began)
    return Result(code, out)


def wrangler(name, *args, **kw):
    return run(name, ["wrangler", *map(str, args)], **kw)


def rest(name, method, path, body=None):
    """The REST API through curl with the placeholder, for what wrangler has no command for."""
    argv = ["curl", "-sS", "--fail-with-body", "--cacert", str(CA), "-X", method,
            "-H", f"Authorization: Bearer {PLACEHOLDER}"]
    if body is not None:
        argv += ["-H", "Content-Type: application/json", "--data", json.dumps(body)]
    r = run(name, [*argv, "https://api.cloudflare.com/client/v4" + path], display=f"curl -X {method} {path}")
    try:
        r.result = json.loads(r.out).get("result")
    except (ValueError, AttributeError):
        r.result = None
    return r


# ---- the proxy ----
def start_proxy():
    """mitmdump on 8080; 8081 takes connections vscode opens without the proxy, so they are logged."""
    def redirect(tool):
        return USER and shutil.which(tool) and subprocess.run(
            [tool, "-t", "nat", "-A", "OUTPUT", "-p", "tcp", "-m", "owner", "--uid-owner", USER,
             "-m", "multiport", "--dports", "80,443", "-j", "REDIRECT", "--to-ports", "8081"],
            capture_output=True).returncode == 0
    caught = redirect("iptables")
    argv = [MITM, "-q", "-s", str(HERE / "addon.py"), "--set", f"confdir={CONFDIR}",
            "--mode", "regular@127.0.0.1:8080"]
    if caught:
        argv += ["--mode", "transparent@127.0.0.1:8081"]
    else:
        note("connections that ignore the proxy settings could not be caught (no iptables), so none are listed")
    argv += E.get("CAP_MITM_ARGS", "").split()
    log = open(OUT / "mitmdump.log", "w")
    # Its own session: a Ctrl-C must leave the proxy up for the clean-up.
    proc = subprocess.Popen(argv, stdout=log, stderr=log, start_new_session=True)
    cert = CONFDIR / "mitmproxy-ca-cert.pem"
    for _ in range(100):
        if proc.poll() is not None:
            break
        try:
            socket.create_connection(("127.0.0.1", 8080), 1).close()
            if cert.exists():
                break
        except OSError:
            pass
        time.sleep(0.2)
    text = (OUT / "mitmdump.log").read_text()
    if proc.poll() is not None or not cert.exists() or re.search(r"error in script|Traceback", text, re.I):
        proc.kill()
        raise Fatal(f"the proxy did not start cleanly; mitmdump.log:\n{text}")
    CA.write_bytes(cert.read_bytes())
    CA.chmod(0o644)
    if USER:
        subprocess.run(["update-ca-certificates"], capture_output=True)
    return proc


# ---- the projects wrangler works on ----
MAIN_JS = """import { DurableObject } from "cloudflare:workers";
export class Counter extends DurableObject { async fetch() { return new Response("counter"); } }
export default {
  async fetch(req, env) { console.log("capture tail line"); return new Response("ok VERSION"); },
  async queue(batch) { for (const m of batch.messages) m.ack(); },
};
"""


def write_files(root, files):
    for name, text in files.items():
        p = root / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text if isinstance(text, str) else json.dumps(text, indent=2))
    if USER:
        subprocess.run(["chown", "-R", f"{USER}:", str(WORK)], check=True)


def main_config(have, var="one", drop=(), **extra):
    """The main worker with one binding of each kind that could be made."""
    c = {"name": MAIN, "main": "index.js", "compatibility_date": "2026-01-01", "workers_dev": True,
         "vars": {"PLAIN": var, "JSON": {"a": 1}},
         "assets": {"directory": "./public", "binding": "ASSETS"},
         "durable_objects": {"bindings": [{"name": "COUNTER", "class_name": "Counter"}]},
         "migrations": [{"tag": "v1", "new_sqlite_classes": ["Counter"]}]}
    if have.get("kv"):
        c["kv_namespaces"] = [{"binding": "KV", "id": have["kv"]}]
    if have.get("kv2") and "kv2" not in drop:
        c.setdefault("kv_namespaces", []).append({"binding": "KV2", "id": have["kv2"]})
    if have.get("d1"):
        c["d1_databases"] = [{"binding": "DB", "database_name": D1, "database_id": have["d1"]}]
    if have.get("r2"):
        c["r2_buckets"] = [{"binding": "BUCKET", "bucket_name": R2}]
    if have.get("queue"):
        c["queues"] = {"producers": [{"binding": "QUEUE", "queue": Q1}], "consumers": [{"queue": Q1}]}
    if have.get("other"):
        c["services"] = [{"binding": "OTHER", "service": OTHER}]
        c["durable_objects"]["bindings"].append(
            {"name": "REMOTE_COUNTER", "class_name": "Counter", "script_name": OTHER})
    return {**c, **extra}


# ---- the steps ----
def steps():
    have = {}
    main, other, pages = WORK / "main", WORK / "other", WORK / "pages"
    write_files(WORK, {
        "empty/.keep": "",
        "kv-put.json": [{"key": "b1", "value": "1"}, {"key": "b2", "value": "2"}],
        "kv-delete.json": ["b1", "b2"],
        "seed.sql": "CREATE TABLE seeded (id INTEGER);\nINSERT INTO seeded VALUES (1);\n",
        "secrets.json": {"FROM_FILE": SECRET},
        "bulk.json": {"BULK_A": SECRET, "BULK_B": SECRET},
        "object.txt": "capture object\n",
        "other/index.js": MAIN_JS,
        "other/wrangler.json": {
            "name": OTHER, "main": "index.js", "compatibility_date": "2026-01-01", "workers_dev": True,
            "durable_objects": {"bindings": [{"name": "COUNTER", "class_name": "Counter"}]},
            "migrations": [{"tag": "v1", "new_sqlite_classes": ["Counter"]}]},
        "main/index.js": MAIN_JS,
        "main/public/page.html": f"<p>{P}</p>\n",
        "main/public/more.txt": f"{P}\n" * 200,
        "pages/public/index.html": f"<p>{P} pages</p>\n",
        "pages/functions/api.js": 'export const onRequest = () => new Response("fn");\n',
    })

    def config(**kw):
        write_files(WORK, {"main/wrangler.json": main_config(have, **kw)})

    # 1. identity
    wrangler("account.read:whoami", "whoami")

    # 2. the resources the worker binds
    for key, name in (("kv", KV), ("kv2", KV2)):
        if wrangler("kv.create:" + key, "kv", "namespace", "create", name).ok:
            have[key] = id_of("kv", name)
    if wrangler("d1.create:create", "d1", "create", D1).ok:
        have["d1"] = id_of("d1", D1)
    have["r2"] = wrangler("r2.create:create", "r2", "bucket", "create", R2).ok
    for key, name in (("queue", Q1), ("queue2", Q2)):
        if wrangler("queue.create:" + key, "queues", "create", name).ok:
            have[key] = id_of("queue", name)
    for key, what in (("kv", "KV namespace"), ("d1", "D1 database"), ("r2", "R2 bucket"), ("queue", "queue")):
        if not have.get(key):
            note(f"no {what} could be made, so its steps and binding are skipped (see its create step)")

    # How an ID resolves to a name (the built-in's lookup), one GET per kind.
    for key, path in (("kv", "storage/kv/namespaces"), ("d1", "d1/database"), ("queue", "queues")):
        if have.get(key):
            rest(f"resolve:{key}", "GET", f"{A}/{path}/{have[key]}")
    if have["r2"]:
        rest("resolve:r2", "GET", f"{A}/r2/buckets/{R2}")

    # 3. KV, D1, R2
    if have.get("kv"):
        ns = ("--namespace-id", have["kv"], "--remote")
        wrangler("kv.write:put", "kv", "key", "put", "k1", "v1", *ns)
        wrangler("kv.read:get", "kv", "key", "get", "k1", *ns)
        wrangler("kv.read:list-keys", "kv", "key", "list", *ns)
        wrangler("kv.write:bulk-put", "kv", "bulk", "put", WORK / "kv-put.json", *ns)
        wrangler("kv.write:bulk-delete", "kv", "bulk", "delete", WORK / "kv-delete.json", "--force", *ns)
        wrangler("kv.write:delete-key", "kv", "key", "delete", "k1", *ns)
    wrangler("kv.list:list", "kv", "namespace", "list")
    if have.get("d1"):
        db = WORK / "db"
        write_files(WORK, {
            "db/wrangler.json": {"name": MAIN, "compatibility_date": "2026-01-01", "d1_databases": [
                {"binding": "DB", "database_name": D1, "database_id": have["d1"]}]},
            "db/migrations/0001_init.sql": "CREATE TABLE migrated (id INTEGER);\n"})
        wrangler("d1.write:execute-write", "d1", "execute", D1, "--remote", "--yes",
                 "--command", "CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1);")
        wrangler("d1.read:execute-read", "d1", "execute", D1, "--remote", "--yes", "--command", "SELECT * FROM t")
        wrangler("d1.write:execute-file", "d1", "execute", D1, "--remote", "--yes", "--file", WORK / "seed.sql")
        wrangler("d1.write:migrations-apply", "d1", "migrations", "apply", "DB", "--remote", cwd=db)
        wrangler("d1.read:info", "d1", "info", D1)
        wrangler("d1.read:export", "d1", "export", D1, "--remote", "-y", "--output", WORK / "empty" / "export.sql")
        wrangler("d1.read:time-travel-info", "d1", "time-travel", "info", D1)
    wrangler("d1.list:list", "d1", "list")
    if have["r2"]:
        wrangler("r2.write:put", "r2", "object", "put", f"{R2}/object.txt", "--file", WORK / "object.txt", "--remote")
        wrangler("r2.read:get", "r2", "object", "get", f"{R2}/object.txt", "--file", WORK / "empty" / "got.txt", "--remote")
        wrangler("r2.read:bucket-info", "r2", "bucket", "info", R2)
        wrangler("r2.write:delete-object", "r2", "object", "delete", f"{R2}/object.txt", "--remote")
    wrangler("r2.list:list", "r2", "bucket", "list")
    wrangler("queue.list:list", "queues", "list")

    # 4. workers
    have["other"] = wrangler("worker.deploy:second-worker", "deploy", cwd=other).ok
    config()
    first = wrangler("worker.deploy:first", "deploy", "--secrets-file", WORK / "secrets.json", cwd=main)
    if not first.ok:
        note("the main worker's first deploy failed, so its later steps will too (see worker.deploy:first)")
    config(var="two", drop=("kv2",))
    second = wrangler("worker.deploy:changed-binding", "deploy", cwd=main)
    wrangler("worker.read:deployments-list", "deployments", "list", cwd=main)
    wrangler("worker.read:versions-list", "versions", "list", cwd=main)
    config(var="three", drop=("kv2",))
    up = wrangler("worker.deploy:versions-upload", "versions", "upload", cwd=main)
    version = re.search(r"Version ID:\s*([0-9a-f-]{36})", up.out)
    if version:
        wrangler("worker.deploy:versions-deploy", "versions", "deploy", f"{version[1]}@100", "-y", cwd=main)
        wrangler("worker.read:versions-view", "versions", "view", version[1], cwd=main)
    else:
        note("versions upload printed no version ID, so versions deploy was skipped")
    previous = re.search(r"Version ID:\s*([0-9a-f-]{36})", second.out)
    if previous:
        wrangler("worker.deploy:rollback", "rollback", previous[1], "-y", "-m", "capture", cwd=main)
    else:
        note("the second deploy printed no version ID, so rollback was skipped")
    # `secret put` refuses while the newest version is not the deployed one, as after a rollback.
    wrangler("worker.deploy:redeploy", "deploy", cwd=main)
    rest("resolve:worker", "GET", f"{A}/workers/scripts/{MAIN}/settings")

    wrangler("worker.secret:put", "secret", "put", "PUT_ONE", cwd=main, stdin=SECRET)
    wrangler("worker.secret:list", "secret", "list", cwd=main)
    wrangler("worker.secret:bulk", "secret", "bulk", WORK / "bulk.json", cwd=main)
    wrangler("worker.secret:delete", "secret", "delete", "PUT_ONE", cwd=main)
    wrangler("worker.secret:versions-put", "versions", "secret", "put", "PUT_TWO", cwd=main, stdin=SECRET)

    tail(main)
    dev_remote("worker.dev-remote:plain", other)
    dev_remote("worker.dev-remote:bindings", main)

    # 5. queue consumers (the main queue's came with the deploy)
    if have.get("queue2"):
        wrangler("queue.consume:consumer-add", "queues", "consumer", "add", Q2, MAIN)
        wrangler("queue.read:info", "queues", "info", Q2)
        wrangler("queue.consume:consumer-remove", "queues", "consumer", "remove", Q2, MAIN)

    # 6. Pages
    if wrangler("pages.create:create", "pages", "project", "create", PAGES, "--production-branch", "main").ok:
        args = ("pages", "deploy", "public", "--project-name", PAGES, "--branch", "main", "--commit-dirty=true")
        wrangler("pages.deploy:functions", *args, cwd=pages)
        cfg = {"name": PAGES, "pages_build_output_dir": "./public", "compatibility_date": "2026-01-01",
               "vars": {"PLAIN": "one"}}
        cfg.update({k: v for k, v in main_config(have).items() if k in ("kv_namespaces", "d1_databases", "r2_buckets")})
        if have.get("queue"):
            cfg["queues"] = {"producers": [{"binding": "QUEUE", "queue": Q1}]}
        if have["other"]:
            cfg["services"] = [{"binding": "OTHER", "service": OTHER}]
        write_files(WORK, {"pages/wrangler.json": cfg})
        wrangler("pages.deploy:bindings-in-config", "pages", "deploy", "--branch", "main", "--commit-dirty=true", cwd=pages)
        wrangler("pages.secret:put", "pages", "secret", "put", "PUT_ONE", "--project-name", PAGES, stdin=SECRET)
        wrangler("pages.read:deployment-list", "pages", "deployment", "list", "--project-name", PAGES)
        rest("resolve:pages", "GET", f"{A}/pages/projects/{PAGES}")
    wrangler("pages.list:list", "pages", "project", "list")

    # 7. the zone
    if ZONE:
        zone_steps(main, config)
    else:
        note("no --zone: the route, custom domain and DNS steps were skipped")

    # 8. deletes
    if have.get("queue"):
        wrangler("queue.consume:consumer-remove-main", "queues", "consumer", "remove", Q1, MAIN)
    wrangler("worker.delete:main", "delete", "--name", MAIN, "--force")
    wrangler("worker.delete:other", "delete", "--name", OTHER, "--force")
    wrangler("pages.delete:delete", "pages", "project", "delete", PAGES, "--yes")
    for key, name in (("queue", Q1), ("queue2", Q2)):
        if have.get(key):
            wrangler("queue.delete:" + key, "queues", "delete", name)
    for key in ("kv", "kv2"):
        if have.get(key):
            wrangler("kv.delete:" + key, "kv", "namespace", "delete", "--namespace-id", have[key])
    if have.get("d1"):
        wrangler("d1.delete:delete", "d1", "delete", D1, "-y")
    if have["r2"]:
        wrangler("r2.delete:delete", "r2", "bucket", "delete", R2)


def tail(main):
    """`wrangler tail` while requests hit the worker, sent from outside the capture."""
    _, v = api("GET", f"{A}/workers/subdomain")
    sub = (v.get("result") or {}).get("subdomain")
    if not sub:
        note("the account has no readable workers.dev subdomain, so no request hit the worker during tail")
    set_state("worker.tail:tail")
    began = time.time()
    proc = start(["wrangler", "tail", MAIN, "--format", "json"], main)
    try:
        for _ in range(5):
            time.sleep(4)
            if sub:
                subprocess.run(["curl", "-s", "-o", "/dev/null", "-m", "5", f"https://{MAIN}.{sub}.workers.dev/"],
                               env={"PATH": PATH})
    finally:
        out = stop(proc)
    got = "capture tail line" in out
    note("wrangler tail received the worker's log line: " + ("yes" if got else "no"))
    record("worker.tail:tail", f"wrangler tail {MAIN} --format json  (stopped after 20s)", proc.returncode, out, began)


def dev_remote(name, cwd):
    """`wrangler dev --remote`, one request to it, then stop."""
    set_state(name)
    began = time.time()
    proc = start(["wrangler", "dev", "--remote", "--ip", "127.0.0.1", "--port", "8787"], cwd)
    answer, answers = "nothing", 0
    try:
        while time.time() - began < 40 and answers < 5 and proc.poll() is None:
            time.sleep(2)
            r = subprocess.run(["curl", "-s", "--noproxy", "*", "-m", "8", "-w", "\n%{http_code}",
                                "http://127.0.0.1:8787/"], capture_output=True, text=True)
            body, _, code = r.stdout.rpartition("\n")
            if code != "000":
                answers += 1
                answer = f"HTTP {code}" + (", the worker's own answer" if body.startswith("ok ") else "")
                if body.startswith("ok "):
                    break
    finally:
        out = stop(proc)
    note(f"{name}: a request to the local port got {answer}")
    record(name, "wrangler dev --remote", proc.returncode, out, began)


def zone_steps(main, config):
    zone = rest("zone.read:lookup", "GET", f"/zones?name={ZONE}")
    if not zone.result:
        note("the zone was not found with this token, so the zone steps were skipped")
        return
    zid = zone.result[0]["id"]
    rest("resolve:zone", "GET", f"/zones/{zid}")

    config(routes=[{"pattern": f"{ROUTE_HOST}/*", "zone_name": ZONE}])
    wrangler("route.edit:deploy", "deploy", cwd=main)
    routes = rest("route.read:list", "GET", f"/zones/{zid}/workers/routes")
    config(routes=[{"pattern": DOMAIN_HOST, "custom_domain": True}])
    wrangler("domain.edit:deploy", "deploy", cwd=main)
    domains = rest("domain.read:list", "GET", f"{A}/workers/domains?hostname={DOMAIN_HOST}")
    config()
    wrangler("route.edit:deploy-without", "deploy", cwd=main)
    for r in routes.result or []:
        if r.get("pattern", "").startswith(P + "-"):
            rest("route.edit:delete", "DELETE", f"/zones/{zid}/workers/routes/{r['id']}")
    for d in domains.result or []:
        if d.get("hostname") == DOMAIN_HOST:
            rest("domain.edit:delete", "DELETE", f"{A}/workers/domains/{d['id']}")

    rec = rest("dns.edit:create", "POST", f"/zones/{zid}/dns_records",
               {"type": "TXT", "name": DNS_NAME, "content": '"one"', "ttl": 60})
    rest("dns.read:list", "GET", f"/zones/{zid}/dns_records?name={DNS_NAME}")
    if rec.result:
        one = f"/zones/{zid}/dns_records/{rec.result['id']}"
        rest("dns.edit:edit", "PATCH", one, {"content": '"two"'})
        rest("dns.edit:delete", "DELETE", one)


# ---- clean-up, with the real token: only names starting with this run's prefix ----
def cleanup():
    """Delete whatever of this run is left. Returns what is still there, or could not be checked."""
    mine = P + "-"
    left = []

    def delete(what, path, body=None):
        status, v = api("DELETE", path, body)
        say(f"clean-up: deleted {what}" if status in (200, 202, 204, 404)
            else f"clean-up: could not delete {what}: {status} {errors(v)}")

    zone_items = lambda: []
    if ZONE:
        _, v = api("GET", f"/zones?name={ZONE}")
        zid = ((v.get("result") or [{}])[0] or {}).get("id")
        if not zid:
            say("clean-up: the zone is not readable, so nothing was made in it")
        else:
            def zone_items():
                found = []
                for what, path, field, target in (
                        ("route", f"/zones/{zid}/workers/routes", "pattern", None),
                        ("custom domain", f"{A}/workers/domains?zone_id={zid}", "hostname", f"{A}/workers/domains"),
                        ("DNS record", f"/zones/{zid}/dns_records?name.startswith={mine}", "name", f"/zones/{zid}/dns_records")):
                    items = listing(path)
                    if items is None:
                        left.append(f"{what}s in the zone: could not be listed, so not checked")
                    # A custom domain's own DNS record goes with the domain, and cannot be deleted by itself.
                    found += [(f"{what} {x[field]}", f"{target or path}/{x['id']}") for x in items or []
                              if str(x.get(field, "")).startswith(mine)]
                return found
    for what, path in zone_items():
        delete(what, path)
    for name, qid in named("queue", mine) or []:
        for c in listing(f"{A}/queues/{qid}/consumers") or []:
            delete(f"a consumer of {name}", f"{A}/queues/{qid}/consumers/{c.get('consumer_id')}")
    # MAIN first: it binds OTHER.
    for name, _ in sorted(named("worker", mine) or []):
        delete(f"worker {name}", f"{A}/workers/scripts/{name}?force=true")
    for name, _ in named("r2", mine) or []:
        for o in listing(f"{A}/r2/buckets/{name}/objects") or []:
            delete(f"object {o['key']} of {name}", f"{A}/r2/buckets/{name}/objects/{urllib.parse.quote(o['key'], safe='')}")
    paths = {"queue": "queues", "kv": "storage/kv/namespaces", "d1": "d1/database", "r2": "r2/buckets",
             "pages": "pages/projects"}
    for kind, path in paths.items():
        for name, ident in named(kind, mine) or []:
            delete(f"{kind} {name}", f"{A}/{path}/{ident}")

    left.clear()
    for kind in KINDS:
        found = named(kind, FAMILY)
        if found is None:
            left.append(f"{kind}: could not be listed (no permission, or not enabled), so not checked")
            continue
        for name, _ in found:
            old = "" if name.startswith(mine) else " (from an earlier run; not touched)"
            left.append(f"{kind} {name}{old}")
    left += [what for what, _ in zone_items()]
    return left


def finish_output():
    """The summary, then a last scan: no token anywhere, no account data in the shareable files."""
    (OUT / "notes.json").write_text(json.dumps({"notes": notes, "known": KNOWN}))
    r = subprocess.run([sys.executable, str(HERE / "summarize.py"), str(OUT)], capture_output=True, text=True)
    (OUT / "notes.json").unlink()
    if r.returncode:
        say("summarize.py failed:\n" + r.stderr)
    else:
        (OUT / "summary.md").write_text(r.stdout)
    for p in sorted(OUT.iterdir()):
        if not p.is_file():
            continue
        data = clean = p.read_bytes()
        clean = clean.replace(TOKEN.encode(), b"[REAL-TOKEN-REDACTED]")
        if clean != data:
            say(f"REAL TOKEN FOUND AND REDACTED IN {p.name}")
        if p.name in ("summary.md", "requests.jsonl"):
            for secret, label in ((ACCOUNT, b"<account>"), (ZONE, b"<zone>")):
                if secret and secret.encode() in clean:
                    say(f"{label.decode()} found and redacted in {p.name}")
                    clean = clean.replace(secret.encode(), label)
        if clean != data:
            p.write_bytes(clean)
    say("scan done: the token is in no output file")
    if E.get("CAP_UID"):
        for p in OUT.iterdir():
            os.chown(p, int(E["CAP_UID"]), int(E.get("CAP_GID") or E["CAP_UID"]))


def main():
    for f in ("requests.jsonl", "commands.jsonl", "transcript.txt"):
        (OUT / f).write_text("")
    STATE.parent.mkdir(parents=True, exist_ok=True)
    (WORK / "empty").mkdir(parents=True, exist_ok=True)

    def on_signal(*_):
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        raise Stopped()
    signal.signal(signal.SIGINT, on_signal)
    signal.signal(signal.SIGTERM, on_signal)

    code, proxy, touched = 0, None, False
    try:
        status, v = api("GET", f"{A}/workers/scripts")
        if status != 200:
            raise Fatal(f"the token cannot list this account's workers: {status or 'no answer'} {errors(v)}\n"
                        "   Check --account and the token's permissions (capture.sh --help). Nothing was made.")
        set_state("setup")
        proxy = start_proxy()
        version = run("setup:version", ["wrangler", "--version"]).out
        found = re.findall(r"^\D{0,20}(\d+\.\d+\.\d+)", version, re.M)
        note(f"wrangler {found[-1] if found else '(version unknown)'}")
        touched = True
        steps()
    except Fatal as e:
        say(str(e))
        code = 1
    except Stopped:
        note("stopped early: the capture is incomplete")
        code = 130
    except Exception as e:   # the clean-up must run whatever broke
        note(f"the capture broke off: {type(e).__name__}: {e}")
        code = 1
    if touched:
        set_state("cleanup")
        left = cleanup()
        for x in left:
            say("LEFT OVER, check by hand: " + x)
        note("clean-up: " + (f"{len(left)} thing(s) left over or unchecked (named in transcript.txt)" if left
                             else "nothing named devcsbx-capture-* remains"))
        if any("not checked" not in x for x in left):
            code = code or 1
    if proxy:
        proxy.terminate()
        proxy.wait(10)
        finish_output()
    return code


if __name__ == "__main__":
    sys.exit(main())
