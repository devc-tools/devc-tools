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
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ca"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// The Jira credential's placeholder, real token, account and site.
const (
	testJiraPH = "DEVCSBX_JiraJiraJiraJiraJiraJiraJiraJiraJira0123"
	realJira   = "ATATT3xFfGF0REALjiraREALjiraREALjira"
	jiraEmail  = "you@example.com"
	jiraSite   = "yourcompany.atlassian.net"
	jiraCloud  = "0a1b2c3d-4e5f-6789-abcd-ef0123456789"
	otherCloud = "11111111-2222-3333-4444-555555555555"
)

// jiraPolicyJSON is a version 3 policy with the Jira block (and the Claude block when anthropic
// is set) under an allowlist that lists nothing: the credential's host is reachable anyway.
func jiraPolicyJSON(write, anthropic bool) string {
	an := ""
	if anthropic {
		an = fmt.Sprintf(`"anthropic":{"placeholder":%q,"header":"authorization-bearer","hosts":["api.anthropic.com"]},`, testClaudePH)
	}
	return fmt.Sprintf(`{"version":3,"placeholder":%q,"github":{"repos":{}},`+
		`"egress":{"mode":"allowlist","allow":[]},%s`+
		`"jira":{"placeholder":%q,"email":%q,"site":%q,"cloudId":%q,"hosts":["api.atlassian.com"],"write":%v}}`,
		testPH, an, testJiraPH, jiraEmail, jiraSite, jiraCloud, write)
}

// upstreamReq is what the fake upstream saw of one request.
type upstreamReq struct {
	host, method, path, query, auth, key string
}

// jiraHarness is the proxy in front of a fake upstream standing in for api.atlassian.com,
// github.com and api.anthropic.com. It needs no git.
type jiraHarness struct {
	t      *testing.T
	srv    *Server
	logs   *syncBuffer
	client *http.Client

	mu   sync.Mutex
	seen []upstreamReq
}

func newJiraHarness(t *testing.T, pol, jiraToken string) *jiraHarness {
	t.Helper()
	dir := t.TempDir()
	h := &jiraHarness{t: t, logs: &syncBuffer{}}

	upCA, err := ca.LoadOrCreate(filepath.Join(dir, "up-ca"))
	if err != nil {
		t.Fatal(err)
	}
	cert, err := upCA.Mint("api.atlassian.com", "github.com", "api.anthropic.com")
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
		h.mu.Lock()
		h.seen = append(h.seen, upstreamReq{host, r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Authorization"), r.Header.Get("X-Api-Key")})
		h.mu.Unlock()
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
	h.srv, err = New(Options{
		Policy: p, Token: realToken, Anthropic: realClaude, Jira: jiraToken, CA: pca, StateDir: state, Log: h.logs,
		UpstreamDial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return d.DialContext(ctx, network, upAddr)
		},
		UpstreamRootCAs: pool,
		InterfaceAddrs:  func() ([]net.Addr, error) { return testAttached, nil },
	})
	if err != nil {
		t.Fatal(err)
	}
	pl, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ps := &http.Server{Handler: h.srv}
	go ps.Serve(pl)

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
	})
	return h
}

// do sends one request through the proxy; hdr values are set as given.
func (h *jiraHarness) do(method, u string, hdr map[string]string) (int, string) {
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
func (h *jiraHarness) last() upstreamReq {
	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.seen) == 0 {
		return upstreamReq{}
	}
	return h.seen[len(h.seen)-1]
}

func (h *jiraHarness) count() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.seen)
}

// jiraError is the one message of a refusal in Jira's error shape, or "" when body is not one.
func jiraError(body string) string {
	var e struct {
		ErrorMessages []string `json:"errorMessages"`
	}
	if json.Unmarshal([]byte(body), &e) != nil || len(e.ErrorMessages) != 1 {
		return ""
	}
	return e.ErrorMessages[0]
}

const (
	atl   = "https://api.atlassian.com"
	exJ   = atl + "/ex/jira/" + jiraCloud + "/"
	cliJ  = atl + "/cli/" + jiraCloud + "/api/v1/jira/"
	myURL = exJ + "rest/api/3/myself"
)

var phAuth = map[string]string{"Authorization": basic(jiraEmail + ":" + testJiraPH)}

func TestJiraSwap(t *testing.T) {
	h := newJiraHarness(t, jiraPolicyJSON(false, false), realJira)
	want := basic(jiraEmail + ":" + realJira)

	for _, u := range []string{myURL, cliJ + "project/search?maxResults=50"} {
		if code, body := h.do(http.MethodGet, u, phAuth); code != 200 || h.last().auth != want {
			t.Errorf("GET %s: %d %q, upstream auth %q", u, code, body, h.last().auth)
		}
	}
	// The scheme case-insensitively; base64 without padding.
	if code, _ := h.do(http.MethodGet, myURL, map[string]string{"Authorization": "basic " + rawBasic(jiraEmail+":"+testJiraPH)}); code != 200 || h.last().auth != want {
		t.Errorf("lower-case scheme, unpadded: %d %q", code, h.last().auth)
	}

	// No credential: untouched.
	if code, _ := h.do(http.MethodGet, myURL, nil); code != 200 || h.last().auth != "" {
		t.Errorf("no credential: %d %q", code, h.last().auth)
	}
	// The agent's own credential: untouched.
	own := basic(jiraEmail + ":ATATT3xOWN")
	if code, _ := h.do(http.MethodGet, myURL, map[string]string{"Authorization": own}); code != 200 || h.last().auth != own {
		t.Errorf("own credential: %d %q", code, h.last().auth)
	}

	logs := h.logs.String()
	if !strings.Contains(logs, `"op":"jira","method":"GET","path":"/ex/jira/`+jiraCloud+`/rest/api/3/myself","verdict":"allow","reason":"credential injected"`) {
		t.Errorf("no jira injection log line:\n%s", logs)
	}
}

func rawBasic(s string) string {
	return strings.TrimRight(strings.TrimPrefix(basic(s), "Basic "), "=")
}

func TestJiraRefusals(t *testing.T) {
	h := newJiraHarness(t, jiraPolicyJSON(false, false), realJira)
	n := h.count()
	refused := func(name string, method, u string, hdr map[string]string, code int, prefix string) {
		t.Helper()
		got, body := h.do(method, u, hdr)
		if msg := jiraError(body); got != code || !strings.HasPrefix(msg, prefix) {
			t.Errorf("%s: %d %q, want %d %q…", name, got, body, code, prefix)
		}
	}
	const mangled = "devc-sbx: the Jira placeholder is swapped only as"
	const outside = "devc-sbx: the Jira placeholder is swapped only under /ex/jira/" + jiraCloud + "/"
	refused("another cloud id", http.MethodGet, atl+"/ex/jira/"+otherCloud+"/rest/api/3/myself", phAuth, 403, outside)
	refused("another cloud id (cli)", http.MethodGet, atl+"/cli/"+otherCloud+"/api/v1/jira/project/search", phAuth, 403, outside)
	refused("Confluence", http.MethodGet, atl+"/ex/confluence/"+jiraCloud+"/wiki/rest/api/space", phAuth, 403, outside)
	refused("/wiki", http.MethodGet, atl+"/wiki/rest/api/space", phAuth, 403, outside)
	refused("/acli", http.MethodGet, atl+"/acli/api/v1/version", phAuth, 403, outside)
	refused("another user part", http.MethodGet, myURL, map[string]string{"Authorization": basic("other@example.com:" + testJiraPH)}, 403, mangled)
	refused("placeholder as the user", http.MethodGet, myURL, map[string]string{"Authorization": basic(testJiraPH + ":x")}, 403, mangled)
	refused("bearer", http.MethodGet, myURL, map[string]string{"Authorization": "Bearer " + testJiraPH}, 403, mangled)
	refused("another header", http.MethodGet, myURL, map[string]string{"X-Atlassian-Token": testJiraPH}, 403, mangled)
	refused("another header, Basic", http.MethodGet, myURL, map[string]string{"X-Auth": basic(jiraEmail + ":" + testJiraPH)}, 403, mangled)
	refused("swappable, and another header too", http.MethodGet, myURL, map[string]string{
		"Authorization": phAuth["Authorization"], "Cookie": "t=" + testJiraPH,
	}, 403, mangled)
	refused("the query", http.MethodGet, myURL+"?token="+testJiraPH, nil, 403, mangled)
	refused("the query, swappable header", http.MethodGet, myURL+"?token="+testJiraPH, phAuth, 403, mangled)
	refused("the query, encoded", http.MethodGet, myURL+"?token=%44EVCSBX_"+testJiraPH[8:], nil, 403, mangled)

	// Paths a prefix check could be fooled by.
	for name, u := range map[string]string{
		"..":         exJ + "rest/api/3/../../../../wiki/rest/api/space",
		".":          exJ + "./rest/api/3/myself",
		"//":         exJ + "rest//api/3/myself",
		"%2F":        exJ + "rest%2Fapi/3/myself",
		"%2f":        exJ + "rest%2fapi/3/myself",
		"leading //": atl + "//ex/jira/" + jiraCloud + "/rest/api/3/myself",
	} {
		refused("path "+name, http.MethodGet, u, phAuth, 403, "devc-sbx: the Jira placeholder is not sent on a path with")
	}
	if got := h.count(); got != n {
		t.Errorf("%d refused requests reached the upstream", got-n)
	}
	// None of them is a refusal for a request without the placeholder.
	if code, _ := h.do(http.MethodGet, exJ+"rest//api/3/myself", nil); code != 200 {
		t.Errorf("no placeholder, odd path: %d", code)
	}
	if strings.Contains(h.logs.String(), realJira) || strings.Contains(h.logs.String(), "Basic") {
		t.Error("the log holds the token or a Basic header")
	}
}

func TestJiraReadOnly(t *testing.T) {
	h := newJiraHarness(t, jiraPolicyJSON(false, false), realJira)
	for _, c := range []struct{ method, u string }{
		{http.MethodGet, myURL},
		{http.MethodHead, myURL},
		{http.MethodOptions, myURL},
		{http.MethodPost, exJ + "rest/api/3/jql/parse?validation=strict"},
		{http.MethodPost, cliJ + "issue/search/jql"},
		{http.MethodPost, cliJ + "issue/search/approximate-count"},
	} {
		if code, body := h.do(c.method, c.u, phAuth); code != 200 {
			t.Errorf("%s %s: %d %q", c.method, c.u, code, body)
		}
	}
	for _, c := range []struct{ method, path string }{
		{http.MethodPost, "/ex/jira/" + jiraCloud + "/rest/api/3/issue"},
		{http.MethodPut, "/ex/jira/" + jiraCloud + "/rest/api/3/issue/AB-1"},
		{http.MethodDelete, "/ex/jira/" + jiraCloud + "/rest/api/3/issue/AB-1"},
		{http.MethodPatch, "/cli/" + jiraCloud + "/api/v1/jira/issue/AB-1"},
		{http.MethodPost, "/cli/" + jiraCloud + "/api/v1/jira/issue/search/jql/x"},
	} {
		n := h.count()
		code, body := h.do(c.method, atl+c.path, phAuth)
		want := "devc-sbx: services.jira.write is false; " + c.method + " " + c.path + " is a write"
		if code != 403 || jiraError(body) != want || h.count() != n {
			t.Errorf("%s %s: %d %q, want 403 %q", c.method, c.path, code, body, want)
		}
	}
	if !strings.Contains(h.logs.String(), `"op":"jira","method":"POST","path":"/ex/jira/`+jiraCloud+`/rest/api/3/issue","verdict":"refuse","reason":"services.jira.write is false; POST`) {
		t.Errorf("no write refusal log line:\n%s", h.logs.String())
	}

	// write: true lets it through, swapped.
	w := newJiraHarness(t, jiraPolicyJSON(true, false), realJira)
	if code, _ := w.do(http.MethodPost, exJ+"rest/api/3/issue", phAuth); code != 200 || w.last().auth != basic(jiraEmail+":"+realJira) {
		t.Errorf("write: true: %d %q", code, w.last().auth)
	}
}

func TestJiraNoToken(t *testing.T) {
	h := newJiraHarness(t, jiraPolicyJSON(false, false), "")
	n := h.count()
	code, body := h.do(http.MethodGet, myURL, phAuth)
	if code != 503 || jiraError(body) != "devc-sbx: the proxy has no Jira credential (see the proxy's log)" || h.count() != n {
		t.Errorf("no token: %d %q", code, body)
	}
	// A reload with the token: swapped.
	h.srv.SetPolicy(h.srv.state().policy, realToken, realClaude, realJira)
	if code, _ := h.do(http.MethodGet, myURL, phAuth); code != 200 || h.last().auth != basic(jiraEmail+":"+realJira) {
		t.Errorf("after reload: %d %q", code, h.last().auth)
	}
}

// Host first: the Jira placeholder is stripped on GitHub's and Anthropic's hosts, and theirs on
// api.atlassian.com.
func TestJiraStrips(t *testing.T) {
	h := newJiraHarness(t, jiraPolicyJSON(false, true), realJira)
	jb := basic(jiraEmail + ":" + testJiraPH)

	if code, _ := h.do(http.MethodGet, "https://github.com/settings", map[string]string{"Authorization": jb, "X-Api-Key": testJiraPH}); code != 200 ||
		h.last().host != "github.com" || h.last().auth != "" || h.last().key != "" {
		t.Errorf("Jira placeholder on github.com: %d %+v", code, h.last())
	}
	if code, _ := h.do(http.MethodPost, "https://api.anthropic.com/v1/messages", map[string]string{"Authorization": jb}); code != 200 ||
		h.last().host != "api.anthropic.com" || h.last().auth != "" {
		t.Errorf("Jira placeholder on api.anthropic.com: %d %+v", code, h.last())
	}
	for name, hdr := range map[string]map[string]string{
		"GitHub token":  {"Authorization": "token " + testPH},
		"GitHub Basic":  {"Authorization": basic("x-access-token:" + testPH)},
		"Claude bearer": {"Authorization": "Bearer " + testClaudePH},
		"Claude key":    {"X-Api-Key": testClaudePH},
	} {
		if code, _ := h.do(http.MethodGet, myURL, hdr); code != 200 || h.last().host != "api.atlassian.com" ||
			h.last().auth != "" || h.last().key != "" {
			t.Errorf("%s on api.atlassian.com: %d %+v", name, code, h.last())
		}
	}
	// The site is not intercepted: a CONNECT to it is judged by egress (the allowlist admits it).
	if p := h.srv.state().policy; p.CredentialFor(jiraSite) != policy.CredentialNone || !p.DecideEgress(jiraSite, 443).Allowed {
		t.Error("the site is intercepted or refused")
	}
}
