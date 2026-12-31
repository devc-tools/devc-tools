package proxy

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

const (
	testCloudflarePH = "DEVCSBX_CloudCloudCloudCloudCloudCloudCloudC0123"
	realCloudflare   = "cfREALcloudflareREALcloudflareREAL"
	cfAccount        = "0123456789abcdef0123456789abcdef"
	cfMine           = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1"
	cfProd           = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2"
	cfAPI            = "https://api.cloudflare.com/client/v4/accounts/" + cfAccount
	cfUploadToken    = "eyJ.upload.token"
)

// fakeCloudflare answers the lookups and issues an upload token, as the API does.
func fakeCloudflare(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/namespaces/"+cfMine):
		fmt.Fprintf(w, `{"success":true,"result":{"id":%q,"title":"dash-cache"}}`, cfMine)
	case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/namespaces/"+cfProd):
		fmt.Fprintf(w, `{"success":true,"result":{"id":%q,"title":"prod-cache"}}`, cfProd)
	case strings.HasSuffix(r.URL.Path, "/assets-upload-session"):
		fmt.Fprintf(w, `{"success":true,"result":{"jwt":%q}}`, cfUploadToken)
	case strings.Contains(r.URL.Path, "/namespaces/ffff"):
		w.WriteHeader(http.StatusNotFound)
	default:
		io.WriteString(w, `{"success":true,"result":{}}`)
	}
}

func cloudflareEntry(resources string) string {
	return credEntry("cloudflare", testCloudflarePH, "api.cloudflare.com", `"bearer"`,
		`"cloudflare":{"account":"`+cfAccount+`","allow":[],"resources":`+resources+`}`)
}

var cfResources = `{"workers":{"dash":["worker.deploy"]},"kv":{"dash-*":["kv.read","kv.write"]}}`

func newCloudflare(t *testing.T) *credHarness {
	return newCredHarness(t, credPolicy(cloudflareEntry(cfResources)), map[string]string{"cloudflare": realCloudflare})
}

func (h *credHarness) requests() []upstreamReq {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]upstreamReq{}, h.seen...)
}

func TestCloudflareSwapAndLookup(t *testing.T) {
	h := newCloudflare(t)
	bearer := map[string]string{"Authorization": "Bearer " + testCloudflarePH}
	for i := range 2 {
		code, body := h.do("GET", cfAPI+"/storage/kv/namespaces/"+cfMine+"/values/a%2Fb", bearer)
		if code != 200 {
			t.Fatalf("read %d: %d %s", i, code, body)
		}
	}
	seen := h.requests()
	// One lookup (cached for the second read), then the two reads, all with the real token.
	if len(seen) != 3 || !strings.HasSuffix(seen[0].path, "/namespaces/"+cfMine) {
		t.Fatalf("upstream saw %+v", seen)
	}
	for _, s := range seen {
		if s.auth != "Bearer "+realCloudflare {
			t.Errorf("%s %s with %q", s.method, s.path, s.auth)
		}
	}
	if !strings.Contains(h.logs.String(), `"op":"cloudflare","resource":"kv dash-cache"`) {
		t.Errorf("log: %s", h.logs.String())
	}

	code, body := h.do("GET", cfAPI+"/storage/kv/namespaces/"+cfProd+"/values/x", bearer)
	var refusal struct {
		Success bool
		Errors  []struct {
			Code    int
			Message string
		}
	}
	if err := json.Unmarshal([]byte(body), &refusal); err != nil || code != 403 || refusal.Success || len(refusal.Errors) != 1 ||
		!strings.HasPrefix(refusal.Errors[0].Message, "devc-sbx: ") || !strings.Contains(refusal.Errors[0].Message, "prod-cache") {
		t.Errorf("unlisted namespace: %d %s", code, body)
	}
	if code, body = h.do("GET", cfAPI+"/storage/kv/namespaces/"+strings.Repeat("f", 32)+"/values/x", bearer); code != 403 {
		t.Errorf("unknown namespace: %d %s", code, body)
	}
	if code, body = h.do("POST", "https://api.cloudflare.com/client/v4/zones/x/dns_records", bearer); code != 403 || !strings.Contains(body, "cannot manage domains") {
		t.Errorf("DNS: %d %s", code, body)
	}
}

func TestCloudflareOnlyPlaceholder(t *testing.T) {
	h := newCloudflare(t)
	u := cfAPI + "/storage/kv/namespaces/" + cfMine + "/values/x"
	for name, hdr := range map[string]map[string]string{
		"other token":  {"Authorization": "Bearer other"},
		"global key":   {"X-Auth-Key": "k", "X-Auth-Email": "a@b.c"},
		"cookie":       {"Cookie": "s=1", "Authorization": "Bearer " + testCloudflarePH},
		"basic":        {"Authorization": "Basic " + testCloudflarePH},
		"other header": {"X-Token": testCloudflarePH},
	} {
		if code, body := h.do("GET", u, hdr); code != 403 {
			t.Errorf("%s: %d %s", name, code, body)
		}
	}
	if seen := h.requests(); len(seen) != 0 {
		t.Errorf("upstream saw %+v", seen)
	}
	if code, _ := h.do("GET", u, nil); code != 200 {
		t.Errorf("no credential: %d", code)
	}
	if seen := h.requests(); seen[len(seen)-1].auth != "" {
		t.Errorf("no credential, forwarded with %q", seen[len(seen)-1].auth)
	}
}

func TestCloudflareUploadToken(t *testing.T) {
	h := newCloudflare(t)
	up := cfAPI + "/workers/assets/upload?base64=true"
	token := map[string]string{"Authorization": "Bearer " + cfUploadToken}
	bearer := map[string]string{"Authorization": "Bearer " + testCloudflarePH}
	if code, _ := h.do("POST", up, token); code != 403 {
		t.Errorf("a token the proxy never saw issued: %d", code)
	}
	if code, body := h.do("POST", up, bearer); code != 403 || !strings.Contains(body, "upload token") {
		t.Errorf("the stand-in on an upload: %d %s", code, body)
	}
	if code, body := h.do("POST", cfAPI+"/workers/scripts/dash/assets-upload-session", bearer); code != 200 || !strings.Contains(body, cfUploadToken) {
		t.Fatalf("session: %d %s", code, body)
	}
	if code, body := h.do("POST", up, token); code != 200 {
		t.Errorf("the issued token: %d %s", code, body)
	}
	seen := h.requests()
	if last := seen[len(seen)-1]; last.auth != "Bearer "+cfUploadToken {
		t.Errorf("upload forwarded with %q", last.auth)
	}
	if code, _ := h.do("GET", cfAPI+"/storage/kv/namespaces/"+cfMine+"/values/x", token); code != 403 {
		t.Errorf("the issued token elsewhere: %d", code)
	}
	if strings.Contains(h.logs.String(), cfUploadToken) {
		t.Error("the upload token is in the log")
	}
}

func TestCloudflareNoCredential(t *testing.T) {
	h := newCredHarness(t, credPolicy(cloudflareEntry(cfResources)), nil)
	code, body := h.do("GET", cfAPI+"/workers/subdomain", map[string]string{"Authorization": "Bearer " + testCloudflarePH})
	if code != 503 || !strings.Contains(body, `"success":false`) {
		t.Errorf("%d %s", code, body)
	}
}

func TestCloudflarePolicyErrors(t *testing.T) {
	ok := `"account":"` + cfAccount + `"`
	for name, entry := range map[string]string{
		"no block":       credEntry("cloudflare", testCloudflarePH, "api.cloudflare.com", `"bearer"`, ""),
		"other service":  credEntry("cf", testCloudflarePH, "api.cloudflare.com", `"bearer"`, `"rules":[]`),
		"other's block":  credEntry("cf", testCloudflarePH, "x.example.com", `"bearer"`, `"cloudflare":{`+ok+`}`),
		"other host":     credEntry("cloudflare", testCloudflarePH, "x.example.com", `"bearer"`, `"cloudflare":{`+ok+`}`),
		"basic":          credEntry("cloudflare", testCloudflarePH, "api.cloudflare.com", `{"basic":"u"}`, `"cloudflare":{`+ok+`}`),
		"with rules":     credEntry("cloudflare", testCloudflarePH, "api.cloudflare.com", `"bearer"`, `"rules":[],"cloudflare":{`+ok+`}`),
		"catalog":        credEntry("x", testCloudflarePH, "x.example.com", `"bearer"`, `"catalog":"cloudflare","groups":[]`),
		"bad account":    credEntry("cloudflare", testCloudflarePH, "api.cloudflare.com", `"bearer"`, `"cloudflare":{"account":"x"}`),
		"zones":          cloudflareEntry(`{"zones":{"example.com":[]}}`),
		"kind's group":   cloudflareEntry(`{"workers":{"dash":["kv.read"]}}`),
		"account group":  cloudflareEntry(`{"workers":{"dash":["worker.list"]}}`),
		"group twice":    cloudflareEntry(`{"workers":{"dash":["worker.read","worker.read"]}}`),
		"star inside":    cloudflareEntry(`{"kv":{"a*b":[]}}`),
		"upper worker":   cloudflareEntry(`{"workers":{"Dash":[]}}`),
		"id as a worker": cloudflareEntry(`{"workers":{"` + cfMine + `":[]}}`),
	} {
		if _, err := policy.Parse([]byte(credPolicy(entry))); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// A name is kept for nodeTTL, and an upload token for cloudflareTokenTTL.
func TestCloudflareExpiry(t *testing.T) {
	names := &cloudflareNames{m: map[string]cloudflareName{}}
	names.put("k", "n")
	if n, ok := names.get("k"); !ok || n != "n" {
		t.Errorf("fresh: %q %v", n, ok)
	}
	names.m["k"] = cloudflareName{"n", time.Now().Add(-nodeTTL - time.Second)}
	if _, ok := names.get("k"); ok {
		t.Error("an old name is still used")
	}
	tokens := &cloudflareTokens{m: map[[32]byte]time.Time{}}
	tokens.add("tok")
	h := http.Header{"Authorization": {"Bearer tok"}}
	if !tokens.has(h) {
		t.Error("a fresh token is refused")
	}
	for k := range tokens.m {
		tokens.m[k] = time.Now().Add(-cloudflareTokenTTL - time.Second)
	}
	if tokens.has(h) {
		t.Error("an old token is still accepted")
	}
}
