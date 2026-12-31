package cfapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

const (
	acct   = "0123456789abcdef0123456789abcdef"
	base   = "/client/v4/accounts/" + acct
	kvMine = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"
	kvProd = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2"
	dbMine = "aaaaaaaa-0000-4000-8000-000000000001"
	dbProd = "aaaaaaaa-0000-4000-8000-000000000002"
	quMine = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb1"
	quProd = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb2"
)

type fakeLookup struct {
	names map[string]string
	calls int
}

func (f *fakeLookup) Name(_ context.Context, kind, id string) (string, error) {
	f.calls++
	if n, ok := f.names[kind+" "+id]; ok {
		return n, nil
	}
	return "", errors.New("none")
}

func lookup() *fakeLookup {
	return &fakeLookup{names: map[string]string{
		"kv " + kvMine: "dash-cache", "kv " + kvProd: "prod-cache",
		"d1 " + dbMine: "dash", "d1 dash": "dash", "d1 " + dbProd: "prod", "d1 prod": "prod",
		"queues " + quMine: "dash-jobs", "queues " + quProd: "prod-jobs",
	}}
}

// all is a block with every group on the dash resources.
func all(t *testing.T) *policy.Cloudflare {
	t.Helper()
	cat := catalog.Get(catalog.CloudflareCatalog)
	return &policy.Cloudflare{Account: acct, Allow: cat.CloudflareGroups(""), Resources: map[string]map[string][]string{
		"workers": {"dash": cat.CloudflareGroups("workers"), "dash-other": {}},
		"kv":      {"dash-*": cat.CloudflareGroups("kv")},
		"d1":      {"dash": cat.CloudflareGroups("d1")},
		"r2":      {"dash-assets": cat.CloudflareGroups("r2")},
		"queues":  {"dash-jobs": cat.CloudflareGroups("queues")},
		"pages":   {"dash-site": cat.CloudflareGroups("pages")},
	}}
}

func without(cf *policy.Cloudflare, group string) *policy.Cloudflare {
	drop := func(l []string) []string {
		return slices.DeleteFunc(slices.Clone(l), func(g string) bool { return g == group })
	}
	out := &policy.Cloudflare{Account: cf.Account, Allow: drop(cf.Allow), Resources: map[string]map[string][]string{}}
	for k, m := range cf.Resources {
		out.Resources[k] = map[string][]string{}
		for n, g := range m {
			out.Resources[k][n] = drop(g)
		}
	}
	return out
}

func request(t *testing.T, method, target, ctype, body string) *http.Request {
	t.Helper()
	u, err := url.Parse("https://api.cloudflare.com" + target)
	if err != nil {
		t.Fatal(err)
	}
	r := &http.Request{Method: method, URL: u, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body)), ContentLength: int64(len(body))}
	if ctype != "" {
		r.Header.Set("Content-Type", ctype)
	}
	return r
}

type field struct{ name, ctype, data string }

// forms numbers the forms: a form inside another has a boundary of its own.
var forms int

func form(fields ...field) (string, string) {
	forms++
	b := fmt.Sprintf("----formdata-undici-%012d", forms)
	var s strings.Builder
	for _, f := range fields {
		fmt.Fprintf(&s, "--%s\r\nContent-Disposition: form-data; name=\"%s\"", b, f.name)
		if f.ctype != "" {
			fmt.Fprintf(&s, "; filename=\"%s\"\r\nContent-Type: %s", f.name, f.ctype)
		}
		s.WriteString("\r\n\r\n" + f.data + "\r\n")
	}
	s.WriteString("--" + b + "--\r\n")
	return s.String(), "multipart/form-data; boundary=" + b
}

func upload(meta string) (string, string) {
	return form(field{"metadata", "", meta}, field{"index.js", "application/javascript+module", "export default {}"})
}

// The metadata wrangler sent for the capture's worker, with this test's resources.
const goodMeta = `{"main_module":"index.js","bindings":[
 {"name":"V","type":"plain_text","text":"v"},{"name":"J","type":"json","json":{"a":1}},{"name":"S","type":"secret_text","text":"s"},
 {"name":"KV","type":"kv_namespace","namespace_id":"` + kvMine + `"},
 {"name":"DO","type":"durable_object_namespace","class_name":"C"},
 {"name":"DO2","type":"durable_object_namespace","class_name":"C","script_name":"dash-other"},
 {"type":"queue","name":"Q","queue_name":"dash-jobs"},{"name":"B","type":"r2_bucket","bucket_name":"dash-assets"},
 {"name":"DB","type":"d1","database_id":"` + dbMine + `"},{"name":"O","type":"service","service":"dash-other"},
 {"name":"A","type":"assets"},{"name":"I","type":"inherit"}],
 "compatibility_date":"2026-01-01","compatibility_flags":[],
 "migrations":{"new_tag":"v1","steps":[{"new_sqlite_classes":["C"]}]},
 "code_update_strategy":{"mode":"x","max_delay":1},"keep_bindings":["secret_text"],"assets":{"jwt":"j","config":{}}}`

// Each captured request passes with its group and fails without it.
func TestCapturedRequests(t *testing.T) {
	deploy, deployType := upload(goodMeta)
	bundle, _ := form(field{"metadata", "", `{"main_module":"f.js","bindings":[{"name":"DB","type":"d1","id":"` + dbMine + `"},{"name":"KV","type":"kv_namespace","namespace_id":"` + kvMine + `"}]}`},
		field{"f.js", "application/javascript+module", "x"})
	pages, pagesType := form(field{"manifest", "", `{"/index.html":"x"}`}, field{"branch", "", "main"}, field{"commit_dirty", "", "true"},
		field{"functions-filepath-routing-config.json", "application/octet-stream", "{}"}, field{"_worker.bundle", "application/octet-stream", bundle},
		field{"_routes.json", "application/octet-stream", "{}"})
	const js = "application/json"
	w, kv, d1, q := base+"/workers/scripts/dash", base+"/storage/kv/namespaces", base+"/d1/database", base+"/queues"
	cases := []struct{ group, method, target, ctype, body string }{
		{"account.read", "GET", "/client/v4/user", "", ""},
		{"account.read", "GET", "/client/v4/user/tokens/verify", "", ""},
		{"account.read", "GET", "/client/v4/memberships?page=1", "", ""},
		{"account.read", "GET", "/client/v4/accounts?page=1", "", ""},
		{"kv.list", "GET", kv + "?page=1&per_page=100", "", ""},
		{"d1.list", "GET", d1 + "?page=1", "", ""},
		{"r2.list", "GET", base + "/r2/buckets", "", ""},
		{"queue.list", "GET", q + "?page=1", "", ""},
		{"pages.list", "GET", base + "/pages/projects?page=1", "", ""},
		{"kv.create", "POST", kv, js, `{"title":"dash-new"}`},
		{"d1.create", "POST", d1, js, `{"name":"dash"}`},
		{"r2.create", "POST", base + "/r2/buckets", js, `{"name":"dash-assets"}`},
		{"queue.create", "POST", q, js, `{"queue_name":"dash-jobs"}`},
		{"pages.create", "POST", base + "/pages/projects", js, `{"name":"dash-site","production_branch":"main","deployment_configs":{"production":{},"preview":{}}}`},
		{"kv.write", "PUT", kv + "/" + kvMine + "/values/k1", "", "v"},
		{"kv.write", "PUT", kv + "/" + kvMine + "/values/a%2Fb%3Ac", "", "v"},
		{"kv.write", "PUT", kv + "/" + kvMine + "/bulk", js, "[]"},
		{"kv.write", "DELETE", kv + "/" + kvMine + "/bulk", js, "[]"},
		{"kv.read", "GET", kv + "/" + kvMine + "/values/k1", "", ""},
		{"kv.read", "GET", kv + "/" + kvMine + "/keys?prefix=x", "", ""},
		{"kv.delete", "DELETE", kv + "/" + kvMine, "", ""},
		{"d1.query", "POST", d1 + "/" + dbMine + "/query", js, `{"sql":"select 1"}`},
		{"d1.query", "POST", d1 + "/" + dbMine + "/import", js, `{}`},
		{"d1.query", "GET", d1 + "/" + dbMine + "/time_travel/bookmark", "", ""},
		{"d1.export", "POST", d1 + "/" + dbMine + "/export", js, `{}`},
		{"d1.delete", "DELETE", d1 + "/" + dbMine, "", ""},
		{"r2.write", "PUT", base + "/r2/buckets/dash-assets/objects/a/b.txt", "", "x"},
		{"r2.read", "GET", base + "/r2/buckets/dash-assets/objects/object.txt", "", ""},
		{"r2.delete", "DELETE", base + "/r2/buckets/dash-assets", "", ""},
		{"worker.deploy", "GET", base + "/workers/subdomain", "", ""},
		{"worker.deploy", "PUT", w + "?bindings_inherit=strict&excludeScript=true", deployType, deploy},
		{"worker.deploy", "POST", w + "/versions?bindings_inherit=strict", deployType, deploy},
		{"worker.deploy", "POST", w + "/deployments", js, `{}`},
		{"worker.deploy", "POST", w + "/subdomain", js, `{"enabled":true}`},
		{"worker.deploy", "POST", w + "/assets-upload-session", js, `{}`},
		{"worker.deploy", "POST", base + "/workers/assets/upload?base64=true", "", ""},
		{"worker.deploy", "PATCH", w + "/script-settings", js, `{"observability":{"enabled":false},"tags":[]}`},
		{"worker.secret", "PUT", w + "/secrets", js, `{"name":"X","text":"y","type":"secret_text"}`},
		{"worker.secret", "PATCH", w + "/secrets-bulk", js, `{"secrets":{"A":{"name":"A","text":"y","type":"secret_text"},"B":null}}`},
		{"worker.secret", "DELETE", w + "/secrets/X?url_encoded=true", "", ""},
		{"worker.secret", "PATCH", base + "/workers/workers/dash/versions/latest", js, `{"env":{"X":{"type":"secret_text","text":"y"}},"annotations":{"workers/message":"m"}}`},
		{"worker.tail", "POST", w + "/tails", js, `{"filters":[]}`},
		{"worker.tail", "DELETE", w + "/tails/" + kvMine, "", ""},
		{"worker.delete", "DELETE", base + "/workers/workers/dash?force=false", "", ""},
		{"queue.consume", "POST", q + "/" + quMine + "/consumers", js, `{"type":"worker","script_name":"dash","settings":{}}`},
		{"queue.consume", "PUT", q + "/" + quMine + "/consumers/" + kvMine, js, `{"type":"worker","script_name":"dash","settings":{}}`},
		{"queue.consume", "DELETE", q + "/" + quMine + "/consumers/" + kvMine, "", ""},
		{"queue.delete", "DELETE", q + "/" + quMine, "", ""},
		{"pages.deploy", "GET", base + "/pages/projects/dash-site/upload-token", "", ""},
		{"pages.deploy", "POST", base + "/pages/projects/dash-site/deployments", pagesType, pages},
		{"pages.deploy", "POST", "/client/v4/pages/assets/check-missing", js, `{}`},
		{"pages.read", "GET", base + "/pages/projects/dash-site/deployments", "", ""},
		{"pages.secret", "PATCH", base + "/pages/projects/dash-site", js, `{"deployment_configs":{"production":{"env_vars":{"P":{"value":"x","type":"secret_text"}},"wrangler_config_hash":"h"}}}`},
		{"pages.delete", "DELETE", base + "/pages/projects/dash-site", "", ""},
	}
	for _, c := range cases {
		cf := all(t)
		if v := Decide(context.Background(), cf, request(t, c.method, c.target, c.ctype, c.body), lookup()); !v.Allow {
			t.Errorf("%s %s with %s: %s", c.method, c.target, c.group, v.Reason)
		}
		v := Decide(context.Background(), without(cf, c.group), request(t, c.method, c.target, c.ctype, c.body), lookup())
		if v.Allow {
			t.Errorf("%s %s passes without %s", c.method, c.target, c.group)
		} else if !strings.Contains(v.Reason, c.group) {
			t.Errorf("%s %s without %s: the refusal does not name it: %s", c.method, c.target, c.group, v.Reason)
		}
	}
}

// Nothing passes these, whatever the groups.
func TestRefusedPaths(t *testing.T) {
	kv := base + "/storage/kv/namespaces/"
	for _, c := range []struct{ method, target, want string }{
		{"GET", "/client/v4/accounts/ffffffffffffffffffffffffffffffff/workers/scripts", "is not the sandbox's Cloudflare account"},
		{"GET", "/client/v4/zones", "cannot manage domains"},
		{"POST", "/client/v4/zones/" + kvMine + "/dns_records", "cannot manage domains"},
		{"PUT", base + "/workers/scripts/dash/domains/records", "cannot manage domains"},
		{"PUT", base + "/workers/scripts/dash/routes", "cannot manage domains"},
		{"GET", base + "/workers/domains/records", "cannot manage domains"},
		{"POST", base + "/pages/projects/dash-site/domains", "cannot manage domains"},
		{"POST", "/client/v4/graphql", "not allowed"},
		{"GET", base + "/tokens", "not allowed"},
		{"POST", base + "/workers/scripts/dash/edge-preview", "not allowed"},
		{"GET", base + "/workers/scripts/dash/references", "not allowed"},
		{"PATCH", base + "/workers/scripts/dash/settings", "not allowed"},
		{"GET", base + "/workers/durable_objects/namespaces", "not allowed"},
		{"GET", base + "/workers/scripts/prod/settings", `the worker "prod" is not listed`},
		{"GET", base + "/workers/workers/" + kvMine, "is not listed"},
		{"GET", base + "/workers/scripts/Dash", "is not listed"},
		{"GET", kv + kvProd + "/values/x", `the KV namespace "prod-cache" is not listed`},
		{"GET", kv + strings.Repeat("c", 32) + "/values/x", "could not look up"},
		{"POST", base + "/d1/database/" + dbProd + "/query", `the D1 database "prod" is not listed`},
		{"GET", base + "/d1/database/prod", `the D1 database "prod" is not listed`},
		{"GET", base + "/queues/" + quProd, `the queue "prod-jobs" is not listed`},
		{"GET", base + "/r2/buckets/prod/objects/x", `the R2 bucket "prod" is not listed`},
		{"DELETE", base + "/workers/workers/dash?force=true", "forced delete"},
		{"DELETE", base + "/workers/workers/dash?force=false&force=true", "forced delete"},
		{"DELETE", base + "/workers/workers/dash?force", "forced delete"},
		{"DELETE", base + "/workers/scripts/dash?Force=true", "forced delete"},
		{"GET", base + "/workers/scripts/dash%2F..%2Fprod/settings", "encoded slash"},
		{"GET", base + "/workers/scripts/dash/../prod/settings", ".. segment"},
		{"GET", kv + kvMine + "/values/..%2F..%2F" + kvProd + "%2Fvalues%2Fx", `".." segment`},
		{"GET", kv + kvMine + "/values/%252e%252e%252fx", "doubly encoded"},
		{"GET", base + "/r2/buckets/dash-assets/objects/../../prod/objects/x", `".." segment`},
		{"GET", base + "/r2/buckets/dash-assets%2Fx/objects/x", "encoded slash"},
	} {
		v := Decide(context.Background(), all(t), request(t, c.method, c.target, "", ""), lookup())
		if v.Allow || !strings.Contains(v.Reason, c.want) {
			t.Errorf("%s %s: allow %v, reason %q, want %q", c.method, c.target, v.Allow, v.Reason, c.want)
		}
	}
	r := request(t, "GET", base+"/r2/buckets", "", "")
	r.Header.Set("X-HTTP-Method-Override", "DELETE")
	if v := Decide(context.Background(), all(t), r, lookup()); v.Allow {
		t.Error("a method override passes")
	}
}

// A listed resource with no groups may be looked up by a deploy, and no more.
func TestListedLookups(t *testing.T) {
	cf := &policy.Cloudflare{Account: acct, Resources: map[string]map[string][]string{
		"r2": {"dash-assets": {}}, "d1": {"dash": {}}, "queues": {"dash-jobs": {}}}}
	for target, want := range map[string]bool{
		base + "/r2/buckets/dash-assets":               true,
		base + "/r2/buckets/prod":                      false,
		base + "/r2/buckets/dash-assets/objects/x":     false,
		base + "/d1/database/dash?fields=uuid":         true,
		base + "/d1/database/" + dbMine:                true,
		base + "/d1/database/" + dbProd:                false,
		base + "/queues?name=dash-jobs&page=1":         true,
		base + "/queues?name=prod-jobs":                false,
		base + "/queues?name=dash-jobs&name=prod-jobs": false,
		base + "/queues?page=1":                        false,
		base + "/queues":                               false,
		base + "/workers/subdomain":                    false,
	} {
		if v := Decide(context.Background(), cf, request(t, "GET", target, "", ""), lookup()); v.Allow != want {
			t.Errorf("GET %s: allow %v (%s), want %v", target, v.Allow, v.Reason, want)
		}
	}
}

// The longest prefix wins and its entry is used whole.
func TestPatterns(t *testing.T) {
	cf := &policy.Cloudflare{Account: acct, Resources: map[string]map[string][]string{
		"workers": {"dash-*": {"worker.read"}, "dash-prod-*": {}, "dash-prod-ok": {"worker.read"}, "aaa*": {"worker.read"}}}}
	for name, want := range map[string]bool{"dash-api": true, "dash-prod-x": false, "dash-prod-ok": true, "dash": false, "other": false, kvMine: false} {
		if v := Decide(context.Background(), cf, request(t, "GET", base+"/workers/scripts/"+name, "", ""), lookup()); v.Allow != want {
			t.Errorf("%s: allow %v (%s), want %v", name, v.Allow, v.Reason, want)
		}
	}
}

func TestUploads(t *testing.T) {
	target := base + "/workers/scripts/dash"
	bind := func(b string) string { return `{"main_module":"index.js","bindings":[` + b + `]}` }
	for _, c := range []struct{ name, meta, want string }{
		{"unlisted kv", bind(`{"name":"K","type":"kv_namespace","namespace_id":"` + kvProd + `"}`), `"prod-cache" is not listed`},
		{"unlisted d1", bind(`{"name":"K","type":"d1","id":"` + dbProd + `"}`), `"prod" is not listed`},
		{"two d1 ids", bind(`{"name":"K","type":"d1","database_id":"` + dbMine + `","id":"` + dbProd + `"}`), `"prod" is not listed`},
		{"d1 without id", bind(`{"name":"K","type":"d1"}`), "names no database"},
		{"unlisted r2", bind(`{"name":"K","type":"r2_bucket","bucket_name":"prod"}`), "is not listed"},
		{"unlisted queue", bind(`{"name":"K","type":"queue","queue_name":"prod-jobs"}`), "is not listed"},
		{"unlisted service", bind(`{"name":"K","type":"service","service":"prod"}`), "is not listed"},
		{"service grant", bind(`{"name":"K","type":"service","service":"dash","cross_account_grant":"g"}`), "cross_account_grant"},
		{"unlisted object", bind(`{"name":"K","type":"durable_object_namespace","class_name":"C","script_name":"prod"}`), "is not listed"},
		{"object by id", bind(`{"name":"K","type":"durable_object_namespace","class_name":"C","namespace_id":"` + kvProd + `"}`), "namespace_id"},
		{"unknown type", bind(`{"name":"K","type":"hyperdrive","id":"x"}`), `"hyperdrive"`},
		{"id not a string", bind(`{"name":"K","type":"kv_namespace","namespace_id":["` + kvMine + `"]}`), "is not an ID"},
		{"bindings not a list", `{"bindings":{"0":{}}}`, "not a list"},
		{"unknown key", `{"main_module":"index.js","containers":[]}`, "containers"},
		{"key case", `{"main_module":"index.js","Bindings":[]}`, "Bindings"},
		{"key twice", `{"bindings":[],"bindings":[{"name":"K","type":"r2_bucket","bucket_name":"prod"}]}`, "twice"},
		{"trailing", `{"bindings":[]} {}`, "follows"},
		{"tail consumer", `{"tail_consumers":[{"service":"prod"}]}`, "is not listed"},
		{"streaming tail consumer", `{"streaming_tail_consumers":[{"service":"prod"}]}`, "is not listed"},
		{"destination", `{"observability":{"enabled":true,"logs":{"destinations":["x"]}}}`, "destinations"},
		{"transfer", `{"migrations":{"new_tag":"v","steps":[{"transferred_classes":[{"from":"C","from_script":"prod","to":"C"}]}]}}`, "is not listed"},
		{"transfer flat", `{"migrations":{"new_tag":"v","transferred_classes":[{"from":"C","from_script":"prod","to":"C"}]}}`, "is not listed"},
		{"export from", `{"exports":{"C":{"type":"durable-object","state":"expecting-transfer","storage":"sqlite","transfer_from":"prod"}}}`, "is not listed"},
		{"export to", `{"exports":{"C":{"type":"durable-object","state":"transferred","transferred_to":"prod"}}}`, "is not listed"},
		{"export state", `{"exports":{"C":{"type":"durable-object","state":"purged"}}}`, `"purged"`},
		{"not json", `nope`, "not JSON"},
	} {
		body, ct := upload(c.meta)
		v := Decide(context.Background(), all(t), request(t, "PUT", target, ct, body), lookup())
		if v.Allow || !strings.Contains(v.Reason, c.want) {
			t.Errorf("%s: allow %v, reason %q, want %q", c.name, v.Allow, v.Reason, c.want)
		}
	}

	good := field{"metadata", "", bind("")}
	evil := field{"metadata", "", bind(`{"name":"K","type":"r2_bucket","bucket_name":"prod"}`)}
	for name, fs := range map[string][]field{
		"second metadata": {good, evil},
		"metadata's case": {good, {"Metadata", "", evil.data}},
		"no metadata":     {{"index.js", "text/plain", "x"}},
	} {
		body, ct := form(fs...)
		if v := Decide(context.Background(), all(t), request(t, "PUT", target, ct, body), lookup()); v.Allow {
			t.Errorf("%s passes", name)
		}
	}
	body, ct := upload(goodMeta)
	for name, r := range map[string]*http.Request{
		"plain script": request(t, "PUT", target, "application/javascript", "x"),
		"cut short":    request(t, "PUT", target, ct, body[:len(body)-60]),
	} {
		if v := Decide(context.Background(), all(t), r, lookup()); v.Allow {
			t.Errorf("%s passes", name)
		}
	}
	r := request(t, "PUT", target, ct, body)
	r.Header.Set("Content-Encoding", "gzip")
	if v := Decide(context.Background(), all(t), r, lookup()); v.Allow {
		t.Error("a compressed body passes")
	}
	r = request(t, "PUT", target, ct, body)
	r.ContentLength = MaxUpload + 1
	if v := Decide(context.Background(), all(t), r, lookup()); v.Allow || v.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("an upload over the cap: %+v", v)
	}
}

// What is forwarded is what was judged: hidden text around and between the parts is gone.
func TestUploadRewritten(t *testing.T) {
	body, ct := form(field{"metadata", "", goodMeta}, field{"index.js", "application/javascript+module", "a\r\n--BOUNDARYx\r\nstill the module\x00\xff"})
	b, _ := formBoundary(ct)
	// The module holds a line that only starts like the boundary.
	body = strings.ReplaceAll(body, "BOUNDARY", b)
	module := "a\r\n--" + b + "x\r\nstill the module\x00\xff"
	r := request(t, "PUT", base+"/workers/scripts/dash", ct, "PREAMBLE\r\n"+body+"EPILOGUE")
	if v := Decide(context.Background(), all(t), r, lookup()); !v.Allow {
		t.Fatal(v.Reason)
	}
	out, _ := io.ReadAll(r.Body)
	if int64(len(out)) != r.ContentLength || bytes.Contains(out, []byte("PREAMBLE")) || bytes.Contains(out, []byte("EPILOGUE")) {
		t.Errorf("rewritten body: %q", out)
	}
	nb, err := formBoundary(r.Header.Get("Content-Type"))
	if err != nil || nb == b {
		t.Fatalf("boundary %q, %v", nb, err)
	}
	parts, err := parseForm(out, nb)
	if err != nil || len(parts) != 2 || parts[1].name != "index.js" || parts[1].ctype != "application/javascript+module" || string(parts[1].data) != module {
		t.Errorf("parts %+v, %v", parts, err)
	}
	if o, err := parseObject(parts[0].data); err != nil || len(o["bindings"].([]any)) != 12 {
		t.Errorf("metadata %s, %v", parts[0].data, err)
	}
}

// Deleting a class, in either form, needs worker.delete; creating and renaming do not.
func TestDurableObjectClasses(t *testing.T) {
	for meta, deletes := range map[string]bool{
		`{"migrations":{"new_tag":"v2","steps":[{"deleted_classes":["C"]}]}}`:                   true,
		`{"migrations":{"new_tag":"v2","deleted_classes":["C"]}}`:                               true,
		`{"exports":{"C":{"type":"durable-object","state":"deleted"}}}`:                         true,
		`{"migrations":{"new_tag":"v2","steps":[{"renamed_classes":[{"from":"A","to":"B"}]}]}}`: false,
		`{"migrations":{"new_tag":"v2","steps":[{"new_classes":["C"]}]}}`:                       false,
		`{"exports":{"C":{"type":"durable-object","storage":"sqlite"},"D":{"type":"worker"}}}`:  false,
		`{"exports":{"C":{"type":"durable-object","state":"renamed","renamed_to":"D"}}}`:        false,
	} {
		body, ct := upload(meta)
		send := func(cf *policy.Cloudflare) Verdict {
			return Decide(context.Background(), cf, request(t, "PUT", base+"/workers/scripts/dash", ct, body), lookup())
		}
		if v := send(all(t)); !v.Allow {
			t.Errorf("%s with worker.delete: %s", meta, v.Reason)
		}
		if v := send(without(all(t), "worker.delete")); v.Allow == deletes {
			t.Errorf("%s without worker.delete: allow %v (%s)", meta, v.Allow, v.Reason)
		}
	}
}

func TestBodies(t *testing.T) {
	w, p := base+"/workers/scripts/dash", base+"/pages/projects/dash-site"
	for _, c := range []struct{ name, method, target, body, want string }{
		{"create unlisted", "POST", base + "/storage/kv/namespaces", `{"title":"prod-x"}`, "is not listed"},
		{"create twice named", "POST", base + "/d1/database", `{"name":"dash","name":"prod"}`, "twice"},
		{"create no name", "POST", base + "/queues", `{}`, "no queue_name"},
		{"create pages bound", "POST", base + "/pages/projects", `{"name":"dash-site","deployment_configs":{"production":{"kv_namespaces":{"K":{"namespace_id":"x"}}}}}`, "kv_namespaces"},
		{"secret kind", "PUT", w + "/secrets", `{"name":"X","type":"kv_namespace","namespace_id":"x"}`, "only secrets"},
		{"bulk kind", "PATCH", w + "/secrets-bulk", `{"secrets":{"X":{"type":"plain_text","text":"x"}}}`, "only secrets"},
		{"version kind", "PATCH", base + "/workers/workers/dash/versions/latest", `{"env":{"X":{"type":"d1","id":"x"}}}`, "only secrets"},
		{"version other key", "PATCH", base + "/workers/workers/dash/versions/latest", `{"env":{},"migrations":{}}`, "migrations"},
		{"pages binding", "PATCH", p, `{"deployment_configs":{"production":{"d1_databases":{}}}}`, "d1_databases"},
		{"pages plain var", "PATCH", p, `{"deployment_configs":{"preview":{"env_vars":{"X":{"type":"plain_text","value":"x"}}}}}`, "only secrets"},
		{"pages build", "PATCH", p, `{"build_config":{}}`, "build_config"},
		{"consumer worker", "POST", base + "/queues/" + quMine + "/consumers", `{"type":"worker","script_name":"prod"}`, "is not listed"},
		{"consumer dlq", "POST", base + "/queues/" + quMine + "/consumers", `{"type":"worker","script_name":"dash","dead_letter_queue":"prod-jobs"}`, "is not listed"},
		{"consumer settings", "POST", base + "/queues/" + quMine + "/consumers", `{"type":"worker","script_name":"dash","settings":{"dead_letter_queue":"prod-jobs"}}`, "dead_letter_queue"},
		{"settings tail", "PATCH", w + "/script-settings", `{"tail_consumers":[{"service":"prod"}]}`, "is not listed"},
	} {
		v := Decide(context.Background(), all(t), request(t, c.method, c.target, "application/json", c.body), lookup())
		if v.Allow || !strings.Contains(v.Reason, c.want) {
			t.Errorf("%s: allow %v, reason %q, want %q", c.name, v.Allow, v.Reason, c.want)
		}
	}
	r := request(t, "PUT", w+"/secrets", "application/x-www-form-urlencoded", `{"name":"X","text":"y","type":"secret_text"}`)
	if v := Decide(context.Background(), all(t), r, lookup()); v.Allow {
		t.Error("JSON sent as a form passes")
	}
}

func TestPagesDeploy(t *testing.T) {
	bundleWith := func(meta string) string {
		s, _ := form(field{"metadata", "", meta}, field{"f.js", "application/javascript+module", "x"})
		return s
	}
	for _, c := range []struct {
		name, want string
		parts      []field
	}{
		{"unlisted binding", "is not listed", []field{{"branch", "", "main"}, {"_worker.bundle", "application/octet-stream", bundleWith(`{"bindings":[{"name":"D","type":"d1","id":"` + dbProd + `"}]}`)}}},
		{"bundle not a form", "not a multipart form", []field{{"_worker.bundle", "application/octet-stream", "x"}}},
		{"unknown part", `"extra"`, []field{{"extra", "", "x"}}},
		{"a form as the script", "form of its own", []field{{"_worker.js", "multipart/form-data; boundary=x", "x"}}},
		{"migrations", "no migrations", []field{{"_worker.bundle", "application/octet-stream", bundleWith(`{"migrations":{"deleted_classes":["C"]}}`)}}},
	} {
		body, ct := form(c.parts...)
		v := Decide(context.Background(), all(t), request(t, "POST", base+"/pages/projects/dash-site/deployments", ct, body), lookup())
		if v.Allow || !strings.Contains(v.Reason, c.want) {
			t.Errorf("%s: allow %v, reason %q, want %q", c.name, v.Allow, v.Reason, c.want)
		}
	}
}

// An ID is looked up once per request.
func TestLookupOnce(t *testing.T) {
	lk := lookup()
	Decide(context.Background(), without(all(t), "kv.read"), request(t, "GET", base+"/storage/kv/namespaces/"+kvMine+"/values/x", "", ""), lk)
	if lk.calls != 1 {
		t.Errorf("%d lookups, want 1", lk.calls)
	}
}
