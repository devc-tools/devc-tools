package proxy

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ca"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// The credentials entries of the tests: placeholders, real tokens, the Jira account and cloud id.
const (
	testJiraPH     = "DEVCSBX_JiraJiraJiraJiraJiraJiraJiraJiraJira0123"
	testSentryPH   = "DEVCSBX_SentrySentrySentrySentrySentrySentry0123"
	testRegistryPH = "DEVCSBX_RegistryRegistryRegistryRegistryRegi0123"
	testPrivPH     = "DEVCSBX_PrivPrivPrivPrivPrivPrivPrivPrivPriv0123"
	testWikiPH     = "DEVCSBX_WikiWikiWikiWikiWikiWikiWikiWikiWiki0123"
	realJira       = "ATATT3xFfGF0REALjiraREALjiraREALjira"
	realSentry     = "sntrys_REALsentryREALsentry"
	realRegistry   = "reg_REALregistryREALregistry"
	jiraEmail      = "you@example.com"
	jiraCloud      = "0a1b2c3d-4e5f-6789-abcd-ef0123456789"
	otherCloud     = "11111111-2222-3333-4444-555555555555"
)

// allTestPlaceholders: none may ever reach an upstream except as swapped.
var allTestPlaceholders = []string{testPH, testClaudePH, testJiraPH, testSentryPH, testRegistryPH, testPrivPH, testWikiPH}

func credEntry(service, ph, host, auth, rest string) string {
	if rest != "" {
		rest = "," + rest
	}
	return fmt.Sprintf(`{"service":%q,"placeholder":%q,"hosts":[%q],"auth":%s%s}`, service, ph, host, auth, rest)
}

var (
	jiraEntry = credEntry("jira", testJiraPH, "api.atlassian.com", `{"basic":"`+jiraEmail+`"}`,
		`"catalog":"jira","params":{"cloudId":"`+jiraCloud+`"},"groups":["issue.read"]`)
	sentryEntry   = credEntry("sentry", testSentryPH, "sentry.io", `"bearer"`, `"rules":[{"methods":["GET","HEAD"],"paths":["/api/0/**"]}]`)
	registryEntry = credEntry("registry", testRegistryPH, "registry.example.com", `{"header":"x-registry-token"}`,
		`"rules":[{"methods":["*"],"paths":["/v2/**"]}]`)
	privEntry   = credEntry("priv", testPrivPH, "private.example.com", `"bearer"`, `"rules":[{"methods":["*"],"paths":["/**"]}]`)
	wikiEntry   = credEntry("wiki", testWikiPH, "wiki.example.org", `"bearer"`, "")
	claudeEntry = credEntry("claude", testClaudePH, "api.anthropic.com", `"bearer"`, `"rules":[{"methods":["*"],"paths":["/**"]}]`)
)

// credPolicy is a policy with the given entries under an allowlist that lists nothing: the
// entries' hosts are reachable anyway.
func credPolicy(entries ...string) string {
	return fmt.Sprintf(`{"version":1,"placeholder":%q,"github":{"repos":{}},"egress":{"mode":"allowlist","public":[]},"credentials":[%s]}`,
		testPH, strings.Join(entries, ","))
}

// upstreamReq is what the fake upstream saw of one request.
type upstreamReq struct {
	host, method, path, query, auth, key string
	headers                              http.Header
	body                                 string
}

// credHarness is the proxy in front of a fake upstream standing in for every entry's host and
// github.com. It needs no git.
type credHarness struct {
	t      *testing.T
	srv    *Server
	logs   *syncBuffer
	client *http.Client
	creds  map[string]string
	addr   string // the proxy's

	mu   sync.Mutex
	seen []upstreamReq
}

// testNames: what each host resolves to (private.example.com to a private address).
var testNames = map[string]string{
	"api.atlassian.com": "203.0.113.1", "sentry.io": "203.0.113.2", "registry.example.com": "203.0.113.3",
	"private.example.com": "10.0.0.5", "wiki.example.org": "203.0.113.4", "api.anthropic.com": "203.0.113.5",
	"logging.googleapis.com": "203.0.113.6", "us-central1-maven.pkg.dev": "203.0.113.7", "europe-maven.pkg.dev": "203.0.113.8",
	"api.cloudflare.com": "203.0.113.9",
}

func newCredHarness(t *testing.T, pol string, creds map[string]string) *credHarness {
	t.Helper()
	return newCredHarnessWith(t, pol, creds, nil)
}

// newCredHarnessWith is newCredHarness with more options set by opts (the minter's, say).
func newCredHarnessWith(t *testing.T, pol string, creds map[string]string, opts func(*Options)) *credHarness {
	t.Helper()
	dir := t.TempDir()
	h := &credHarness{t: t, logs: &syncBuffer{}, creds: creds}

	upCA, err := ca.LoadOrCreate(filepath.Join(dir, "up-ca"))
	if err != nil {
		t.Fatal(err)
	}
	cert, err := upCA.Mint("api.atlassian.com", "github.com", "api.anthropic.com", "sentry.io", "registry.example.com",
		"private.example.com", "wiki.example.org", "logging.googleapis.com", "us-central1-maven.pkg.dev", "europe-maven.pkg.dev",
		"api.cloudflare.com")
	if err != nil {
		t.Fatal(err)
	}
	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{*cert}})
	if err != nil {
		t.Fatal(err)
	}
	upstream := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.Host)
		if err != nil {
			host = r.Host
		}
		b, _ := io.ReadAll(r.Body)
		h.mu.Lock()
		h.seen = append(h.seen, upstreamReq{host, r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Authorization"),
			r.Header.Get("X-Registry-Token"), r.Header.Clone(), string(b)})
		h.mu.Unlock()
		if v := r.Header.Get("X-Upstream-Cred"); v != "" {
			// Upstream claiming the proxy's own response header: the proxy must overwrite it.
			w.Header().Set(CredentialHeader, v)
		}
		if host == "api.cloudflare.com" {
			fakeCloudflare(w, r)
			return
		}
		io.WriteString(w, `{}`)
	})}
	go upstream.Serve(ln)
	t.Cleanup(func() { upstream.Close() })
	upAddr := ln.Addr().String()
	pool := x509.NewCertPool()
	pool.AddCert(upCA.Cert)

	p, err := policy.Parse([]byte(pol))
	if err != nil {
		t.Fatal(err)
	}
	state := filepath.Join(dir, "state")
	pca, err := ca.LoadOrCreate(state)
	if err != nil {
		t.Fatal(err)
	}
	var d net.Dialer
	o := Options{
		Policy: p, Token: realToken, Credentials: creds, CA: pca, StateDir: state, Log: h.logs,
		UpstreamDial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return d.DialContext(ctx, network, upAddr)
		},
		UpstreamRootCAs: pool,
		Resolve: func(_ context.Context, host string) ([]netip.Addr, error) {
			if a, ok := testNames[host]; ok {
				return []netip.Addr{netip.MustParseAddr(a)}, nil
			}
			return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		},
		InterfaceAddrs: func() ([]net.Addr, error) { return testAttached, nil },
	}
	if opts != nil {
		opts(&o)
	}
	h.srv, err = New(o)
	if err != nil {
		t.Fatal(err)
	}
	pl, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ps := &http.Server{Handler: h.srv}
	go ps.Serve(pl)
	h.addr = pl.Addr().String()

	cpool := x509.NewCertPool()
	cpool.AddCert(pca.Cert)
	pu, _ := url.Parse("http://" + pl.Addr().String())
	tr := &http.Transport{Proxy: http.ProxyURL(pu), TLSClientConfig: &tls.Config{RootCAs: cpool}}
	h.client = &http.Client{Transport: tr, Timeout: 30 * time.Second}
	t.Cleanup(func() {
		tr.CloseIdleConnections()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		ps.Shutdown(ctx)
		h.srv.Shutdown(ctx)
		h.checkLogs()
	})
	return h
}

func (h *credHarness) setPolicy(pol string) {
	h.t.Helper()
	p, err := policy.Parse([]byte(pol))
	if err != nil {
		h.t.Fatal(err)
	}
	h.srv.SetPolicy(p, realToken, h.creds)
}

// do sends one request through the proxy; hdr values are set as given ("Host" sets the Host
// header).
func (h *credHarness) do(method, u string, hdr map[string]string) (int, string) {
	h.t.Helper()
	var body io.Reader
	if method == http.MethodPost || method == http.MethodPut || method == http.MethodPatch {
		body = strings.NewReader(`{}`)
	}
	req, err := http.NewRequest(method, u, body)
	if err != nil {
		h.t.Fatal(err)
	}
	for k, v := range hdr {
		if k == "Host" {
			req.Host = v
			continue
		}
		req.Header.Set(k, v)
	}
	resp, err := h.client.Do(req)
	if err != nil {
		return 0, err.Error()
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

// last is the upstream's last request, or the zero value.
func (h *credHarness) last() upstreamReq {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.seen) == 0 {
		return upstreamReq{}
	}
	return h.seen[len(h.seen)-1]
}

func (h *credHarness) count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.seen)
}

// checkLogs: every line is JSON, and no real token or placeholder appears; no placeholder ever
// reached the upstream.
func (h *credHarness) checkLogs() {
	logs := h.logs.String()
	for _, s := range append([]string{realToken, realJira, realSentry, realRegistry}, allTestPlaceholders...) {
		if strings.Contains(logs, s) {
			h.t.Errorf("%s appears in the log", s)
		}
	}
	for _, line := range strings.Split(strings.TrimSpace(logs), "\n") {
		var e map[string]any
		if line != "" && json.Unmarshal([]byte(line), &e) != nil {
			h.t.Errorf("log line is not JSON: %s", line)
		}
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, r := range h.seen {
		for name, vals := range r.headers {
			for _, v := range vals {
				for _, ph := range allTestPlaceholders {
					if mentionsPlaceholder(v, ph) {
						h.t.Errorf("%s reached %s %s in %s", ph, r.host, r.path, name)
					}
				}
			}
		}
		for _, ph := range allTestPlaceholders {
			if strings.Contains(r.query, ph) || strings.Contains(r.path, ph) {
				h.t.Errorf("%s reached %s in the URL", ph, r.host)
			}
		}
	}
}

// serviceError is the message of a refusal ({"message":"devc-sbx: …"}), or "" when body is not
// one.
func serviceError(body string) string {
	var e struct {
		Message string `json:"message"`
	}
	if json.Unmarshal([]byte(body), &e) != nil {
		return ""
	}
	return e.Message
}

const (
	atl   = "https://api.atlassian.com"
	exJ   = atl + "/ex/jira/" + jiraCloud + "/"
	cliJ  = atl + "/cli/" + jiraCloud + "/api/v1/jira/"
	myURL = exJ + "rest/api/3/myself"
)

var jiraAuth = map[string]string{"Authorization": basic(jiraEmail + ":" + testJiraPH)}

func allCreds() map[string]string {
	return map[string]string{"jira": realJira, "sentry": realSentry, "registry": realRegistry, "priv": "x", "wiki": "y"}
}

// TestCredentialSwap: each auth form, on a request a group or rule allows: the placeholder
// swapped; no credential: sent untouched.
func TestCredentialSwap(t *testing.T) {
	h := newCredHarness(t, credPolicy(jiraEntry, sentryEntry, registryEntry), allCreds())
	for _, tc := range []struct {
		name, u     string
		hdr         map[string]string
		auth, key   string
		method      string
		wantSwapped bool
	}{
		{"basic, issue.read GET", myURL, jiraAuth, basic(jiraEmail + ":" + realJira), "", http.MethodGet, true},
		{"basic, issue.read search POST", cliJ + "issue/search/jql", jiraAuth, basic(jiraEmail + ":" + realJira), "", http.MethodPost, true},
		{"basic, raw base64", myURL, map[string]string{"Authorization": "basic " + rawBasic(jiraEmail+":"+testJiraPH)},
			basic(jiraEmail + ":" + realJira), "", http.MethodGet, true},
		{"jira as a bearer: forwarded as basic", myURL, map[string]string{"Authorization": "Bearer " + testJiraPH},
			basic(jiraEmail + ":" + realJira), "", http.MethodGet, true},
		{"bearer", "https://sentry.io/api/0/projects/", map[string]string{"Authorization": "Bearer " + testSentryPH},
			"Bearer " + realSentry, "", http.MethodGet, true},
		{"bearer, lower-case scheme", "https://sentry.io/api/0", map[string]string{"Authorization": "bearer " + testSentryPH},
			"Bearer " + realSentry, "", http.MethodHead, true},
		{"header", "https://registry.example.com/v2/x/manifests/1", map[string]string{"X-Registry-Token": testRegistryPH},
			"", realRegistry, http.MethodPut, true},
		{"no credential at all", myURL, nil, "", "", http.MethodGet, false},
	} {
		code, body := h.do(tc.method, tc.u, tc.hdr)
		got := h.last()
		if code != 200 || got.auth != tc.auth || got.key != tc.key {
			t.Errorf("%s: %d %q, upstream auth %q key %q", tc.name, code, body, got.auth, got.key)
		}
	}
	logs := h.logs.String()
	for _, op := range []string{`"op":"jira"`, `"op":"sentry"`, `"op":"registry"`} {
		if !strings.Contains(logs, op+`,"method"`) || !strings.Contains(logs, `"reason":"credential injected"`) {
			t.Errorf("no %s injection log line", op)
		}
	}
}

// TestCredentialBasicNoBearer: a Basic entry other than Jira's takes only its own form.
func TestCredentialBasicNoBearer(t *testing.T) {
	entry := credEntry("wiki", testWikiPH, "wiki.example.org", `{"basic":"bot"}`, `"rules":[{"methods":["GET"],"paths":["/**"]}]`)
	h := newCredHarness(t, credPolicy(entry), allCreds())
	n := h.count()
	code, body := h.do("GET", "https://wiki.example.org/x", map[string]string{"Authorization": "Bearer " + testWikiPH})
	want := `devc-sbx: services.wiki: its placeholder is swapped only as "Authorization: Basic base64(bot:<placeholder>)"`
	if code != 403 || !strings.HasPrefix(serviceError(body), want) || h.count() != n {
		t.Errorf("%d %q", code, body)
	}
}

func rawBasic(s string) string {
	return strings.TrimRight(basic(s)[len("Basic "):], "=")
}

// TestCredentialRefusals: one case per refusal row of "On a credential's hosts", for each auth
// form; nothing reaches the upstream.
func TestCredentialRefusals(t *testing.T) {
	h := newCredHarness(t, credPolicy(jiraEntry, sentryEntry, registryEntry, wikiEntry), allCreds())
	sentryAuth := map[string]string{"Authorization": "Bearer " + testSentryPH}
	regAuth := map[string]string{"X-Registry-Token": testRegistryPH}
	with := func(base map[string]string, k, v string) map[string]string {
		out := map[string]string{k: v}
		for a, b := range base {
			out[a] = b
		}
		return out
	}
	for _, tc := range []struct {
		name, method, u string
		hdr             map[string]string
		code            int
		msg             string
	}{
		{"Host header names another host", "GET", myURL, with(jiraAuth, "Host", "api.github.com"), 400, "the Host header does not match"},
		{"Host header, bearer", "GET", "https://sentry.io/api/0/x", with(sentryAuth, "Host", "evil.example"), 400, "the Host header does not match"},

		{"unsafe: ..", "GET", exJ + "x/%2E%2E/y", jiraAuth, 403, "services.jira: a path with a .. segment"},
		{"unsafe: //", "GET", "https://sentry.io/api/0//x", sentryAuth, 403, "services.sentry: a path with an empty segment"},
		{"unsafe: encoded slash", "GET", "https://registry.example.com/v2/a%2Fb", regAuth, 403, "services.registry: a path with an encoded slash"},
		{"unsafe without placeholder", "GET", "https://sentry.io/api/0/./x", nil, 403, "services.sentry: a path with a . segment"},

		{"basic: wrong user", "GET", myURL, map[string]string{"Authorization": basic("other@example.com:" + testJiraPH)}, 403, "services.jira: its placeholder is swapped only as"},
		{"basic: as the user part", "GET", myURL, map[string]string{"Authorization": basic(testJiraPH + ":x")}, 403, "services.jira: its placeholder"},
		{"jira bearer: suffix", "GET", myURL, map[string]string{"Authorization": "Bearer " + testJiraPH + "x"}, 403, "services.jira: its placeholder"},
		{"jira bearer: no group", "POST", exJ + "rest/api/3/issue", map[string]string{"Authorization": "Bearer " + testJiraPH}, 403, "services.jira: POST /ex/jira/" + jiraCloud + "/rest/api/3/issue is not allowed"},
		{"basic: in another header", "GET", myURL, with(jiraAuth, "X-Token", testJiraPH), 403, "services.jira: its placeholder"},
		{"basic: in the query", "GET", myURL + "?t=" + testJiraPH, nil, 403, "services.jira: its placeholder"},
		{"basic: two Authorization headers", "GET", myURL, nil, 0, ""},
		{"bearer: token scheme", "GET", "https://sentry.io/api/0/x", map[string]string{"Authorization": "token " + testSentryPH}, 403, "services.sentry: its placeholder"},
		{"bearer: suffix", "GET", "https://sentry.io/api/0/x", map[string]string{"Authorization": "Bearer " + testSentryPH + "x"}, 403, "services.sentry: its placeholder"},
		{"bearer: in the path", "GET", "https://sentry.io/api/0/" + testSentryPH, nil, 403, "services.sentry: its placeholder"},
		{"header: as a bearer", "GET", "https://registry.example.com/v2/x", map[string]string{"Authorization": "Bearer " + testRegistryPH}, 403, "services.registry: its placeholder"},
		{"header: with a prefix", "GET", "https://registry.example.com/v2/x", map[string]string{"X-Registry-Token": "t " + testRegistryPH}, 403, "services.registry: its placeholder"},

		{"no group: a write with the placeholder", "POST", exJ + "rest/api/3/issue", jiraAuth, 403, "services.jira: POST /ex/jira/" + jiraCloud + "/rest/api/3/issue is not allowed"},
		{"no group: a write without it", "DELETE", exJ + "rest/api/3/issue/X-1", nil, 403, "services.jira: DELETE"},
		{"no group: another cloud id", "GET", atl + "/ex/jira/" + otherCloud + "/rest/api/3/myself", jiraAuth, 403, "services.jira: GET /ex/jira/" + otherCloud + "/rest/api/3/myself is not allowed"},
		{"no group: off the Jira paths", "GET", atl + "/ex/confluence/" + jiraCloud + "/wiki", nil, 403, "services.jira: GET /ex/confluence/"},
		{"no rule: bearer", "POST", "https://sentry.io/api/0/x", sentryAuth, 403, "services.sentry: POST /api/0/x is not allowed"},
		{"no rule: header", "GET", "https://registry.example.com/other", regAuth, 403, "services.registry: GET /other is not allowed"},
		{"no rules at all", "GET", "https://wiki.example.org/", nil, 403, "services.wiki: GET / is not allowed"},

		{"public with the placeholder", "GET", atl + "/acli/api/v1/version", jiraAuth, 403, "services.jira: GET /acli/api/v1/version is passed only without the credential"},
	} {
		if tc.code == 0 {
			continue
		}
		n := h.count()
		code, body := h.do(tc.method, tc.u, tc.hdr)
		if code != tc.code || !strings.HasPrefix(serviceError(body), "devc-sbx: "+tc.msg) {
			t.Errorf("%s: %d %q", tc.name, code, body)
		}
		if h.count() != n {
			t.Errorf("%s: reached the upstream", tc.name)
		}
	}

	// Two Authorization headers, one with the placeholder: refused.
	req, _ := http.NewRequest(http.MethodGet, myURL, nil)
	req.Header.Add("Authorization", basic(jiraEmail+":"+testJiraPH))
	req.Header.Add("Authorization", "Bearer x")
	resp, err := h.client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 403 {
		t.Errorf("two Authorization headers: %d", resp.StatusCode)
	}

	// Public without the placeholder: passes, untouched.
	if code, _ := h.do("GET", atl+"/acli/api/v1/version", nil); code != 200 || h.last().path != "/acli/api/v1/version" || h.last().auth != "" {
		t.Errorf("public: %d %+v", code, h.last())
	}
	// Another port on an entry's host is refused.
	st, conn := connect(t, h.addr, "sentry.io:8443")
	conn.Close()
	if !strings.HasPrefix(st, "403") {
		t.Errorf("sentry.io:8443: %s", st)
	}
}

// TestCredentialNoSecret: an entry whose secret is missing refuses its injection (503), and only
// its own; a request without the placeholder still passes.
func TestCredentialNoSecret(t *testing.T) {
	h := newCredHarness(t, credPolicy(jiraEntry, sentryEntry), map[string]string{"sentry": realSentry})
	n := h.count()
	if code, body := h.do("GET", myURL, jiraAuth); code != 503 ||
		!strings.HasPrefix(serviceError(body), "devc-sbx: services.jira: the proxy has no credential for it") || h.count() != n {
		t.Errorf("no Jira secret: %d %q", code, body)
	}
	if code, _ := h.do("GET", myURL, nil); code != 200 || h.last().auth != "" {
		t.Errorf("no placeholder: %d", code)
	}
	if code, _ := h.do("GET", "https://sentry.io/api/0/x", map[string]string{"Authorization": "Bearer " + testSentryPH}); code != 200 ||
		h.last().auth != "Bearer "+realSentry {
		t.Errorf("sentry: %d %q", code, h.last().auth)
	}
}

// TestCredentialStrips: every other placeholder (GitHub's, the other entries') is stripped on an
// entry's host, from any header, never swapped; an entry's placeholder is stripped on GitHub's
// hosts.
func TestCredentialStrips(t *testing.T) {
	h := newCredHarness(t, credPolicy(jiraEntry, sentryEntry, registryEntry, claudeEntry), allCreds())
	hdr := map[string]string{
		"Authorization":    "Bearer " + testSentryPH,
		"X-Registry-Token": testRegistryPH,
		"X-Other":          testJiraPH,
		"X-Api-Key":        testClaudePH,
		"X-Github":         basic("x-access-token:" + testPH),
	}
	// On Sentry's host: its own swapped, the others gone.
	if code, _ := h.do("GET", "https://sentry.io/api/0/x", hdr); code != 200 {
		t.Fatalf("sentry: %d", code)
	}
	got := h.last()
	if got.auth != "Bearer "+realSentry || got.key != "" || got.headers.Get("X-Other") != "" ||
		got.headers.Get("X-Api-Key") != "" || got.headers.Get("X-Github") != "" {
		t.Errorf("sentry saw %v", got.headers)
	}
	// On Jira's host, Sentry's placeholder in Authorization is stripped (never swapped there):
	// the request goes on with no credential.
	delete(hdr, "X-Other")
	if code, _ := h.do("GET", myURL, hdr); code != 200 || h.last().auth != "" || h.last().key != "" {
		t.Errorf("jira: %d %+v", code, h.last())
	}
	// On github.com: every entry's placeholder is stripped.
	delete(hdr, "X-Github")
	hdr["Authorization"] = basic(jiraEmail + ":" + testJiraPH)
	if code, _ := h.do("GET", "https://github.com/settings", hdr); code != 200 {
		t.Fatalf("github.com: %d", code)
	}
	got = h.last()
	if got.host != "github.com" || got.auth != "" || got.key != "" || got.headers.Get("X-Api-Key") != "" {
		t.Errorf("github.com saw %v", got.headers)
	}
}

// TestCredentialPrivateAddress: an entry's host resolving to a private address is refused.
func TestCredentialPrivateAddress(t *testing.T) {
	h := newCredHarness(t, credPolicy(privEntry), allCreds())
	n := h.count()
	code, body := h.do("GET", "https://private.example.com/x", map[string]string{"Authorization": "Bearer " + testPrivPH})
	if code != 403 || !strings.Contains(serviceError(body), "devc-sbx: private.example.com resolves to 10.0.0.5, a private network address") || h.count() != n {
		t.Errorf("private: %d %q", code, body)
	}
}

// TestCredentialReload: an entry added on reload is intercepted on its next connection; one
// removed leaves its host an ordinary host, under the egress rules.
func TestCredentialReload(t *testing.T) {
	h := newCredHarness(t, credPolicy(jiraEntry), allCreds())
	// Not an entry: an ordinary host, refused by the empty allowlist.
	st, conn := connect(t, h.addr, "sentry.io:443")
	conn.Close()
	if !strings.HasPrefix(st, "403") {
		t.Errorf("before: %s", st)
	}
	h.setPolicy(credPolicy(jiraEntry, sentryEntry))
	if code, _ := h.do("GET", "https://sentry.io/api/0/x", map[string]string{"Authorization": "Bearer " + testSentryPH}); code != 200 ||
		h.last().auth != "Bearer "+realSentry {
		t.Errorf("added: %d %q", code, h.last().auth)
	}
	// Removed while the client's connection is open: the open connection's requests are judged
	// as an ordinary host's (refused by the allowlist), the placeholder stripped.
	h.setPolicy(credPolicy(jiraEntry))
	n := h.count()
	if code, _ := h.do("GET", "https://sentry.io/api/0/x", map[string]string{"Authorization": "Bearer " + testSentryPH}); code != 403 || h.count() != n {
		t.Errorf("removed: %d", code)
	}
	h.client.Transport.(*http.Transport).CloseIdleConnections()
	st, conn = connect(t, h.addr, "sentry.io:443")
	conn.Close()
	if !strings.HasPrefix(st, "403") {
		t.Errorf("after: %s", st)
	}
	// A secret rotated on reload: the next swap uses it.
	h.creds = map[string]string{"jira": "ATATT3xROTATED"}
	h.setPolicy(credPolicy(jiraEntry))
	if code, _ := h.do("GET", myURL, jiraAuth); code != 200 || h.last().auth != basic(jiraEmail+":ATATT3xROTATED") {
		t.Errorf("rotated: %d %q", code, h.last().auth)
	}
}

// TestCredentialJiraIssueEdit: issue.edit's REST edit passes its check with the body forwarded
// byte for byte and the placeholder swapped; a refused one never reaches the upstream and its
// reason is logged; without issue.edit it is refused before any check.
func TestCredentialJiraIssueEdit(t *testing.T) {
	edit := credEntry("jira", testJiraPH, "api.atlassian.com", `{"basic":"`+jiraEmail+`"}`,
		`"catalog":"jira","params":{"cloudId":"`+jiraCloud+`"},"groups":["issue.read","issue.edit"]`)
	h := newCredHarness(t, credPolicy(edit), allCreds())
	issue := exJ + "rest/api/3/issue/"
	send := func(u, body string, hdr map[string]string) (int, string) {
		t.Helper()
		req, err := http.NewRequest(http.MethodPut, u, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", basic(jiraEmail+":"+testJiraPH))
		req.Header.Set("Content-Type", "application/json")
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		resp, err := h.client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}

	body := `{ "fields": {"customfield_10042": "x", "labels": ["a"]},
  "update": {"labels": [{"add": "b"}]} }`
	if code, resp := send(issue+"ABC-12?notifyUsers=false&returnIssue=true", body, nil); code != 200 {
		t.Fatalf("allowed edit: %d %q", code, resp)
	}
	got := h.last()
	if got.body != body || got.auth != basic(jiraEmail+":"+realJira) || got.path != "/ex/jira/"+jiraCloud+"/rest/api/3/issue/ABC-12" {
		t.Errorf("allowed edit upstream: %+v", got)
	}

	for _, tc := range []struct {
		name, u, body string
		hdr           map[string]string
		code          int
		msg           string
	}{
		{"archive", issue + "archive", `{"issueIdsOrKeys":["ABC-1"]}`, nil, 403, "not an issue key or id"},
		{"comment through update", issue + "ABC-12", `{"update":{"comment":[{"remove":{"id":"1"}}]}}`, nil, 403, `"comment" is refused here`},
		{"properties", issue + "ABC-12", `{"properties":[]}`, nil, 403, `only "fields" and "update" are allowed, not "properties"`},
		{"override", issue + "ABC-12?overrideEditableFlag=true", `{}`, nil, 403, "overrideEditableFlag is refused"},
		{"gzip", issue + "ABC-12", `{}`, map[string]string{"Content-Encoding": "gzip"}, 403, "an encoded body is refused"},
		{"too large", issue + "ABC-12", `{"fields":{"x":"` + strings.Repeat("a", 1<<20) + `"}}`, nil, 413, "the body is over 1 MiB"},
	} {
		n := h.count()
		code, resp := send(tc.u, tc.body, tc.hdr)
		u, _ := url.Parse(tc.u)
		want := "devc-sbx: services.jira: PUT " + u.Path + ": " + tc.msg
		if code != tc.code || !strings.HasPrefix(serviceError(resp), want) {
			t.Errorf("%s: %d %q, want %d %q", tc.name, code, resp, tc.code, want)
		}
		if h.count() != n {
			t.Errorf("%s: reached the upstream", tc.name)
		}
	}
	if !strings.Contains(h.logs.String(), `\"comment\" is refused here: use its own group`) {
		t.Errorf("no refusal reason in the log:\n%s", h.logs.String())
	}

	// Without issue.edit: refused by path, as any other write.
	h.setPolicy(credPolicy(jiraEntry))
	n := h.count()
	if code, resp := send(issue+"ABC-12", `{"fields":{}}`, nil); code != 403 ||
		!strings.HasPrefix(serviceError(resp), "devc-sbx: services.jira: PUT /ex/jira/"+jiraCloud+"/rest/api/3/issue/ABC-12 is not allowed") || h.count() != n {
		t.Errorf("without issue.edit: %d %q", code, resp)
	}
	h.checkLogs()
}

// TestCredentialJiraREST: Jira's checked REST writes reach the upstream byte for byte with their
// groups (a DELETE without a body too), and a refused one does not.
func TestCredentialJiraREST(t *testing.T) {
	h := newCredHarness(t, credPolicy(credEntry("jira", testJiraPH, "api.atlassian.com", `{"basic":"`+jiraEmail+`"}`,
		`"catalog":"jira","params":{"cloudId":"`+jiraCloud+`"},"groups":["issue.create","issue.transition","comment.add","watcher.delete"]`)), allCreds())
	for _, tc := range []struct {
		method, path, body string
		code               int
	}{
		{"POST", "issue", `{ "fields": {"summary": "x"} }`, 200},
		{"POST", "issue/ABC-12/transitions", `{"transition":{"id":"31"}, "fields":{"resolution":{"name":"Done"}}}`, 200},
		{"POST", "issue/ABC-12/comment", `{"body":{"type":"doc","version":1,"content":[]}}`, 200},
		{"DELETE", "issue/ABC-12/watchers", "", 200},
		{"POST", "issue/ABC-12/transitions", `{"transition":{"id":"31"},"fields":{"summary":"x"}}`, 403},
		{"DELETE", "issue/properties/watchers", "", 403},
	} {
		n := h.count()
		var rd io.Reader
		if tc.body != "" {
			rd = strings.NewReader(tc.body)
		}
		req, err := http.NewRequest(tc.method, exJ+"rest/api/3/"+tc.path, rd)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+testJiraPH)
		resp, err := h.client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != tc.code {
			t.Errorf("%s %s %s: %d, want %d", tc.method, tc.path, tc.body, resp.StatusCode, tc.code)
			continue
		}
		if tc.code != 200 {
			if h.count() != n {
				t.Errorf("%s %s: reached the upstream", tc.method, tc.path)
			}
			continue
		}
		if got := h.last(); got.body != tc.body || got.method != tc.method || got.auth != basic(jiraEmail+":"+realJira) ||
			got.path != "/ex/jira/"+jiraCloud+"/rest/api/3/"+tc.path {
			t.Errorf("%s %s upstream: %+v", tc.method, tc.path, got)
		}
	}
	h.checkLogs()
}
