package proxy

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cgi"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ca"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/gitproto"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

const realToken = "ghs_REALtokenREALtokenREALtoken0123"

// The Claude credential's placeholders and real values, for both kinds.
const (
	testClaudePH    = "sk-ant-oat01-DEVCSBX_ClaudeClaudeClaudeClaudeClaudeClaude0123"
	testClaudeKeyPH = "sk-ant-api03-DEVCSBX_KeyKeyKeyKeyKeyKeyKeyKeyKeyKeyKeyKey0123"
	realClaude      = "sk-ant-oat01-REALclaudeREALclaudeREALclaude"
	realClaude2     = "sk-ant-oat01-SECONDclaudeSECONDclaude"
	realClaudeKey   = "sk-ant-api03-REALkeyREALkeyREALkey"
)

// mentionsClaude reports whether v carries any Claude placeholder.
func mentionsClaude(v string) bool {
	return strings.Contains(v, testClaudePH) || strings.Contains(v, testClaudeKeyPH) ||
		mentionsPlaceholder(v, testClaudePH) || mentionsPlaceholder(v, testClaudeKeyPH)
}

// syncBuffer collects the proxy's log lines.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// fakeGitHub stands in for github.com and api.github.com: git http-backend over a project root,
// and /repos/<o>/<r> answering default_branch. It requires the real credential, except for
// repos marked public, and fails the test if the placeholder ever reaches it.
type fakeGitHub struct {
	t        *testing.T
	root     string
	public   map[string]bool
	defaults map[string]string
	backend  string

	mu   sync.Mutex
	seen []string // "<host> <path> <auth kind>"
	// anthropic: requests to api.anthropic.com, "<path> authorization=<v> x-api-key=<v>".
	anthropic []string
	// graphql: the bodies of POST api.github.com/graphql.
	graphql []string
	// api, when set, answers an api.github.com request first (false: not handled).
	api func(w http.ResponseWriter, r *http.Request, body string) bool
}

func (f *fakeGitHub) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	auth := r.Header.Get("Authorization")
	if strings.Contains(auth, testPH) || mentionsPlaceholder(auth, testPH) {
		f.t.Errorf("the placeholder reached GitHub: %s %s", r.Host, r.URL.Path)
	}
	host, _, _ := net.SplitHostPort(r.Host)
	if host == "" {
		host = r.Host
	}
	if mentionsClaude(auth) || mentionsClaude(r.Header.Get("X-Api-Key")) {
		f.t.Errorf("a Claude placeholder reached %s: %s", host, r.URL.Path)
	}
	if host == "api.anthropic.com" {
		f.mu.Lock()
		f.anthropic = append(f.anthropic, r.URL.Path+" authorization="+auth+" x-api-key="+r.Header.Get("X-Api-Key"))
		f.mu.Unlock()
		io.WriteString(w, `{"type":"message"}`)
		return
	}
	kind := "none"
	switch auth {
	case "":
	case "token " + realToken, basic("x-access-token:" + realToken):
		kind = "real"
	default:
		kind = "other"
	}
	f.mu.Lock()
	f.seen = append(f.seen, host+" "+r.URL.Path+" "+kind)
	f.mu.Unlock()

	if host == hostAPI && r.Method == http.MethodPost && r.URL.Path == "/graphql" {
		b, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.graphql = append(f.graphql, string(b))
		api := f.api
		f.mu.Unlock()
		if api != nil && api(w, r, string(b)) {
			return
		}
		io.WriteString(w, `{"data":{}}`)
		return
	}
	if host == hostAPI || host == hostUploads {
		f.mu.Lock()
		api := f.api
		f.mu.Unlock()
		if api != nil && api(w, r, "") {
			return
		}
	}
	if host == hostAPI {
		repo, ok := strings.CutPrefix(r.URL.Path, "/repos/")
		if !ok || auth != "token "+realToken {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		d, ok := f.defaults[repo]
		if !ok {
			http.NotFound(w, r)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"default_branch": d})
		return
	}
	segs := strings.SplitN(strings.TrimPrefix(r.URL.Path, "/"), "/", 3)
	if len(segs) < 3 || !isGitEndpoint(segs[2]) {
		io.WriteString(w, "a page\n")
		return
	}
	repo := segs[0] + "/" + strings.TrimSuffix(segs[1], ".git")
	if !f.public[repo] && kind != "real" {
		w.Header().Set("WWW-Authenticate", `Basic realm="GitHub"`)
		http.Error(w, "auth needed", http.StatusUnauthorized)
		return
	}
	r.URL.Path = "/" + repo + ".git/" + segs[2]
	h := &cgi.Handler{
		Path: f.backend,
		Env: []string{
			"GIT_PROJECT_ROOT=" + f.root, "GIT_HTTP_EXPORT_ALL=1",
			"GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL=/dev/null", "HOME=" + f.root,
		},
	}
	h.ServeHTTP(w, r)
}

type harness struct {
	t          *testing.T
	dir        string
	gh         *fakeGitHub
	srv        *Server
	proxyAddr  string
	proxyCA    string // PEM file the client trusts
	policyPath string
	logs       *syncBuffer
	creds      map[string]string // the credentials entries' real tokens setPolicy passes
	pool       *x509.CertPool
	net        *fakeNet
}

// fakeNet stands in for DNS and the network below the egress check: names resolve to the
// addresses listed, and a dial of a checked "ip:port" goes to the local listener routed for it.
// The check itself (policy, classes, attached subnets) is the real one.
type fakeNet struct {
	mu     sync.Mutex
	names  map[string][]netip.Addr
	routes map[string]string
}

func (f *fakeNet) name(host string, addrs ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.names[host] = nil
	for _, a := range addrs {
		f.names[host] = append(f.names[host], netip.MustParseAddr(a))
	}
}

func (f *fakeNet) route(ipPort, listener string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.routes[ipPort] = listener
}

func (f *fakeNet) resolve(_ context.Context, host string) ([]netip.Addr, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if a, ok := f.names[host]; ok {
		return a, nil
	}
	return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
}

func (f *fakeNet) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	f.mu.Lock()
	to, ok := f.routes[addr]
	f.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("no route to %s", addr)
	}
	var d net.Dialer
	return d.DialContext(ctx, network, to)
}

// testAttached is the proxy's own subnet in the tests: a Docker network.
var testAttached = []net.Addr{
	&net.IPNet{IP: net.ParseIP("127.0.0.1"), Mask: net.CIDRMask(8, 32)},
	&net.IPNet{IP: net.ParseIP("172.30.0.2").To4(), Mask: net.CIDRMask(16, 32)},
}

func requireGit(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	out, err := exec.Command("git", "--exec-path").Output()
	if err != nil {
		t.Skip("git --exec-path failed")
	}
	backend := filepath.Join(strings.TrimSpace(string(out)), "git-http-backend")
	if _, err := os.Stat(backend); err != nil {
		t.Skip("git-http-backend not installed")
	}
	return backend
}

func newHarness(t *testing.T, policyJSON string) *harness {
	return newHarnessWith(t, policyJSON, nil)
}

// newHarnessWith is newHarness with the proxy's options changed by opts (when not nil).
func newHarnessWith(t *testing.T, policyJSON string, opts func(*Options)) *harness {
	backend := requireGit(t)
	dir := t.TempDir()
	h := &harness{t: t, dir: dir, logs: &syncBuffer{}, net: &fakeNet{names: map[string][]netip.Addr{}, routes: map[string]string{}}}
	h.gh = &fakeGitHub{
		t: t, root: filepath.Join(dir, "github"), backend: backend,
		public:   map[string]bool{"o/public": true},
		defaults: map[string]string{"o/r": "main", "o/public": "main"},
	}

	// The fake GitHub's own CA and server.
	fakeCA, err := ca.LoadOrCreate(filepath.Join(dir, "fake-ca"))
	if err != nil {
		t.Fatal(err)
	}
	cert, err := fakeCA.Mint("github.com", "api.github.com", "uploads.github.com", "api.anthropic.com", "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	ln, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{*cert}})
	if err != nil {
		t.Fatal(err)
	}
	upstream := &http.Server{Handler: h.gh}
	go upstream.Serve(ln)
	t.Cleanup(func() { upstream.Close() })
	upAddr := ln.Addr().String()
	fakeCAFile := filepath.Join(dir, "fake-ca.pem")
	os.WriteFile(fakeCAFile, fakeCA.CertPEM, 0o644)
	h.pool = x509.NewCertPool()
	h.pool.AddCert(fakeCA.Cert)

	// The proxy.
	h.policyPath = filepath.Join(dir, "policy.json")
	pol := h.writePolicy(policyJSON)
	state := filepath.Join(dir, "state")
	pca, err := ca.LoadOrCreate(state)
	if err != nil {
		t.Fatal(err)
	}
	h.proxyCA = filepath.Join(dir, "proxy-ca.pem")
	os.WriteFile(h.proxyCA, pca.CertPEM, 0o644)
	var d net.Dialer
	o := Options{
		Policy: pol, Token: realToken, CA: pca, StateDir: state, Log: h.logs,
		UpstreamDial: func(ctx context.Context, network, _ string) (net.Conn, error) {
			return d.DialContext(ctx, network, upAddr)
		},
		UpstreamRootCAs: h.pool,
		GitRemoteBase:   "https://" + upAddr,
		GitEnv:          []string{"GIT_SSL_CAINFO=" + fakeCAFile},
		TunnelDial:      h.net.dial,
		Resolve:         h.net.resolve,
		InterfaceAddrs:  func() ([]net.Addr, error) { return testAttached, nil },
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
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		ps.Shutdown(ctx)
		h.srv.Shutdown(ctx)
	})
	h.proxyAddr = pl.Addr().String()
	return h
}

func (h *harness) writePolicy(s string) *policy.Policy {
	h.t.Helper()
	if err := os.WriteFile(h.policyPath, []byte(s), 0o600); err != nil {
		h.t.Fatal(err)
	}
	p, err := policy.Load(h.policyPath)
	if err != nil {
		h.t.Fatal(err)
	}
	return p
}

func (h *harness) setPolicy(s string) {
	h.srv.SetPolicy(h.writePolicy(s), realToken, h.creds)
}

// upstreamRepo makes a bare repo on the fake GitHub with one commit on main.
func (h *harness) upstreamRepo(name string) {
	h.t.Helper()
	bare := filepath.Join(h.gh.root, name+".git")
	h.git("", "init", "--quiet", "--bare", "--initial-branch=main", bare)
	h.git("", "-C", bare, "config", "http.receivepack", "true")
	seed := filepath.Join(h.dir, "seed-"+strings.ReplaceAll(name, "/", "-"))
	h.git("", "init", "--quiet", "--initial-branch=main", seed)
	os.WriteFile(filepath.Join(seed, "README"), []byte("hello "+name+"\n"), 0o644)
	h.git(seed, "add", "README")
	h.git(seed, "commit", "--quiet", "-m", "first")
	h.git(seed, "push", "--quiet", bare, "main")
}

// gitEnv is a clean client environment: HTTPS through the proxy, trusting the proxy's CA, with
// the placeholder as the only credential.
func (h *harness) gitEnv() []string {
	return []string{
		"PATH=" + os.Getenv("PATH"),
		"HOME=" + h.dir,
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_TERMINAL_PROMPT=0",
		"LC_ALL=C",
		"GIT_CONFIG_COUNT=6",
		"GIT_CONFIG_KEY_0=http.proxy", "GIT_CONFIG_VALUE_0=http://" + h.proxyAddr,
		"GIT_CONFIG_KEY_1=http.sslCAInfo", "GIT_CONFIG_VALUE_1=" + h.proxyCA,
		"GIT_CONFIG_KEY_2=http.extraHeader", "GIT_CONFIG_VALUE_2=Authorization: " + basic("x-access-token:"+testPH),
		"GIT_CONFIG_KEY_3=user.name", "GIT_CONFIG_VALUE_3=Test",
		"GIT_CONFIG_KEY_4=user.email", "GIT_CONFIG_VALUE_4=test@example.com",
		"GIT_CONFIG_KEY_5=init.defaultBranch", "GIT_CONFIG_VALUE_5=main",
	}
}

func (h *harness) gitTry(dir string, args ...string) (string, error) {
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if dir == "" {
		cmd.Dir = h.dir
	}
	cmd.Env = h.gitEnv()
	out, err := cmd.CombinedOutput()
	return string(out), err
}

func (h *harness) git(dir string, args ...string) string {
	h.t.Helper()
	out, err := h.gitTry(dir, args...)
	if err != nil {
		h.t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(out)
}

func (h *harness) upstreamRef(repo, ref string) string {
	h.t.Helper()
	out, _ := h.gitTry("", "--git-dir="+filepath.Join(h.gh.root, repo+".git"), "rev-parse", "--verify", "--quiet", ref)
	return strings.TrimSpace(out)
}

// client is an HTTP client through the proxy, trusting its CA.
func (h *harness) client() *http.Client {
	pool := x509.NewCertPool()
	pem, _ := os.ReadFile(h.proxyCA)
	pool.AppendCertsFromPEM(pem)
	pu, _ := url.Parse("http://" + h.proxyAddr)
	return &http.Client{Transport: &http.Transport{
		Proxy:           http.ProxyURL(pu),
		TLSClientConfig: &tls.Config{RootCAs: pool},
	}, Timeout: 30 * time.Second}
}

func policyJSON(repos, unlisted, egress string) string {
	return fmt.Sprintf(`{"version":1,"placeholder":%q,"github":{"repos":%s,"unlisted":%q},"egress":%s}`,
		testPH, repos, unlisted, egress)
}

const openEgress = `{"mode":"open","public":[]}`

func TestGitThroughProxy(t *testing.T) {
	repos := func(featForce bool) string {
		return fmt.Sprintf(`{"o/r":{"push":[{"branch":"feat","force":%v},{"branch":"main"}]}}`, featForce)
	}
	h := newHarness(t, policyJSON(repos(false), "refuse", openEgress))
	h.upstreamRepo("o/r")
	h.upstreamRepo("o/public")
	h.upstreamRepo("o/private")

	work := filepath.Join(h.dir, "work")
	h.git("", "clone", "--quiet", "https://github.com/o/r.git", work)

	commit := func(msg string) string {
		os.WriteFile(filepath.Join(work, "f"), []byte(msg+"\n"), 0o644)
		h.git(work, "add", "f")
		h.git(work, "commit", "--quiet", "-m", msg)
		return h.git(work, "rev-parse", "HEAD")
	}
	pushFails := func(want string, args ...string) {
		t.Helper()
		out, err := h.gitTry(work, append([]string{"push"}, args...)...)
		if err == nil {
			t.Fatalf("git push %v succeeded, want refused\n%s", args, out)
		}
		if !strings.Contains(out, want) {
			t.Fatalf("git push %v: output lacks %q:\n%s", args, want, out)
		}
	}

	// Create, then fast-forward.
	h.git(work, "checkout", "--quiet", "-b", "feat")
	c2 := commit("two")
	h.git(work, "push", "--quiet", "origin", "feat")
	if got := h.upstreamRef("o/r", "refs/heads/feat"); got != c2 {
		t.Fatalf("feat on GitHub = %q, want %s", got, c2)
	}
	c3 := commit("three")
	h.git(work, "push", "--quiet", "origin", "feat")
	if got := h.upstreamRef("o/r", "refs/heads/feat"); got != c3 {
		t.Fatalf("feat after ff = %q, want %s", got, c3)
	}

	// Not a fast-forward: refused, then allowed under a force rule.
	h.git(work, "commit", "--quiet", "--amend", "-m", "three, again")
	c3b := h.git(work, "rev-parse", "HEAD")
	pushFails("devc-sbx: not a fast-forward and the rule for feat does not allow force", "--force", "origin", "feat")
	if !strings.Contains(func() string { o, _ := h.gitTry(work, "push", "--force", "origin", "feat"); return o }(), "[remote rejected] feat") {
		t.Error("git did not report the ref as remote rejected")
	}
	if got := h.upstreamRef("o/r", "refs/heads/feat"); got != c3 {
		t.Fatalf("refused push moved feat to %s", got)
	}
	// The refused commit was checked in a quarantine and never entered the check clone.
	clone := filepath.Join(h.dir, "state", "clones", "o", "r.git")
	if _, err := os.Stat(clone); err != nil {
		t.Fatalf("no check clone: %v", err)
	}
	cmd := exec.Command("git", "--git-dir="+clone, "cat-file", "-e", c3b+"^{commit}")
	cmd.Env = append(h.gitEnv(), "GIT_NO_LAZY_FETCH=1")
	if cmd.Run() == nil {
		t.Error("the refused commit is in the check clone")
	}
	h.setPolicy(policyJSON(repos(true), "refuse", openEgress))
	h.git(work, "push", "--quiet", "--force", "origin", "feat")
	if got := h.upstreamRef("o/r", "refs/heads/feat"); got != c3b {
		t.Fatalf("forced feat = %q, want %s", got, c3b)
	}

	// Delete refused; default branch refused without "default": true; tags without rules.
	pushFails("devc-sbx: the rule for feat does not allow delete", "origin", ":feat")
	h.git(work, "checkout", "--quiet", "main")
	commit("on main")
	pushFails(`devc-sbx: main is the default branch of o/r; allowing it needs "pushDefaultBranch": {"branch": "main"}`, "origin", "main")
	h.git(work, "tag", "v1")
	pushFails("devc-sbx: no tag rule for v1 in o/r", "origin", "v1")
	// All or nothing: the allowed ref is not pushed either.
	h.git(work, "checkout", "--quiet", "-b", "feat2", "feat")
	commit("four")
	pushFails("devc-sbx: push refused (another ref was refused)", "origin", "feat2:feat", "main:main")
	if got := h.upstreamRef("o/r", "refs/heads/feat"); got != c3b {
		t.Fatalf("an all-or-nothing refusal moved feat to %s", got)
	}

	// Unlisted repos: refused, then anonymous.
	out, err := h.gitTry("", "clone", "--quiet", "https://github.com/o/public.git", filepath.Join(h.dir, "pub1"))
	if err == nil || !strings.Contains(out, "403") {
		t.Fatalf("unlisted clone under refuse: err %v\n%s", err, out)
	}
	h.setPolicy(policyJSON(repos(true), "anonymous", openEgress))
	h.git("", "clone", "--quiet", "https://github.com/o/public.git", filepath.Join(h.dir, "pub2"))
	if _, err := h.gitTry("", "clone", "--quiet", "https://github.com/o/private.git", filepath.Join(h.dir, "priv")); err == nil {
		t.Fatal("a private unlisted repo cloned without a credential")
	}
	pub := filepath.Join(h.dir, "pub2")
	os.WriteFile(filepath.Join(pub, "x"), []byte("x"), 0o644)
	h.git(pub, "add", "x")
	h.git(pub, "commit", "--quiet", "-m", "x")
	if out, err := h.gitTry(pub, "push", "origin", "main"); err == nil || !strings.Contains(out, "403") {
		t.Fatalf("push to an unlisted repo under anonymous: err %v\n%s", err, out)
	}

	// The check clone holds no credential, and no quarantine or spool is left.
	cfg, err := os.ReadFile(filepath.Join(clone, "config"))
	if err != nil {
		t.Fatalf("no check clone: %v", err)
	}
	if strings.Contains(string(cfg), realToken) || !strings.Contains(string(cfg), "partialclonefilter = blob:none") {
		t.Errorf("check clone config:\n%s", cfg)
	}
	if left, _ := os.ReadDir(filepath.Join(h.dir, "state", "tmp")); len(left) != 0 {
		t.Errorf("left in tmp: %v", left)
	}

	h.gh.mu.Lock()
	seen := append([]string(nil), h.gh.seen...)
	h.gh.mu.Unlock()
	for _, s := range seen {
		if strings.Contains(s, "/o/public") && !strings.HasSuffix(s, " none") {
			t.Errorf("unlisted repo got a credential: %s", s)
		}
		if strings.HasPrefix(s, "github.com /o/r") && !strings.HasSuffix(s, " real") {
			t.Errorf("listed repo did not get the credential: %s", s)
		}
	}

	h.checkLogs()
}

// checkLogs: every line is JSON, and neither the token nor the placeholder appears.
func (h *harness) checkLogs() {
	h.t.Helper()
	logs := h.logs.String()
	if strings.Contains(logs, realToken) || strings.Contains(logs, testPH) || mentionsClaude(logs) ||
		strings.Contains(logs, "REALclaude") || strings.Contains(logs, "SECONDclaude") || strings.Contains(logs, "REALkey") {
		h.t.Error("a credential appears in the log")
	}
	sc := bufio.NewScanner(strings.NewReader(logs))
	n := 0
	for sc.Scan() {
		var e map[string]any
		if err := json.Unmarshal(sc.Bytes(), &e); err != nil {
			h.t.Errorf("log line is not JSON: %s", sc.Text())
		}
		n++
	}
	if n == 0 {
		h.t.Error("no log lines")
	}
}

func TestHTTPThroughProxy(t *testing.T) {
	h := newHarness(t, policyJSON(`{"o/r":{"push":[{"branch":"*"}]},"o/noread":{"read":false}}`, "refuse", openEgress))
	h.upstreamRepo("o/r")
	c := h.client()

	getFull := func(u, auth, hostHeader string) (int, string, string) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, u, nil)
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		if hostHeader != "" {
			req.Host = hostHeader
		}
		resp, err := c.Do(req)
		if err != nil {
			t.Fatalf("GET %s: %v", u, err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, resp.Header.Get("Content-Type"), string(b)
	}
	get := func(u string, auth string) (int, string) {
		t.Helper()
		code, _, body := getFull(u, auth, "")
		return code, body
	}

	// api.github.com and uploads.github.com refuse what no group allows, in GitHub's JSON error
	// shape, which gh prints.
	for _, u := range []string{"https://api.github.com/repos/o/r", "https://uploads.github.com/repos/o/r/releases/1/assets"} {
		code, ctype, body := getFull(u, "token "+testPH, "")
		var msg struct {
			Message string `json:"message"`
		}
		if err := json.Unmarshal([]byte(body), &msg); code != 403 || !strings.HasPrefix(ctype, "application/json") ||
			err != nil || !strings.HasPrefix(msg.Message, "devc-sbx: GET "+strings.TrimPrefix(u, "https://"+strings.Split(u, "/")[2])+" is not allowed for o/r (groups: none)") {
			t.Errorf("%s: %d %q %q", u, code, ctype, body)
		}
	}
	if code, ctype, body := getFull("https://api.github.com/user", "", "github.com"); code != 403 || !strings.HasPrefix(ctype, "application/json") ||
		!strings.Contains(body, `"message":"devc-sbx: the Host header does not match`) {
		t.Errorf("api.github.com, other Host: %d %q %q", code, ctype, body)
	}
	// Refusals on github.com stay plain text.
	if code, ctype, _ := getFull("https://github.com/o/other/info/refs?service=git-upload-pack", "token "+testPH, ""); code != 403 || !strings.HasPrefix(ctype, "text/plain") {
		t.Errorf("github.com refusal: %d %q", code, ctype)
	}
	if code, body := get("https://github.com/o/other/info/refs?service=git-upload-pack", "token "+testPH); code != 403 || !strings.Contains(body, "not in the sandbox's repo list") {
		t.Errorf("unlisted fetch: %d %q", code, body)
	}
	if code, _ := get("https://github.com/o/noread/info/refs?service=git-upload-pack", "token "+testPH); code != 403 {
		t.Errorf("read: false fetch: %d", code)
	}
	if code, _ := get("https://github.com/o/r/info/refs?service=git-upload-pack", "token "+testPH); code != 200 {
		t.Errorf("listed fetch: %d", code)
	}
	if code, _ := get("https://github.com/o/r/../other/info/refs?service=git-upload-pack", "token "+testPH); code != 400 {
		t.Errorf("dot segments: %d", code)
	}
	if code, _ := get("https://github.com/o%2Fother/x/info/refs", "token "+testPH); code != 400 {
		t.Errorf("encoded slash: %d", code)
	}
	if code, body := get("https://github.com/settings", "token "+testPH); code != 200 || body != "a page\n" {
		t.Errorf("no-repo path: %d %q", code, body)
	}
	if code, _ := get("https://github.com/o/r/releases", "token "+testPH); code != 200 {
		t.Errorf("listed web path: %d", code)
	}

	// The placeholder never reached GitHub on the web paths; the git path got the real token.
	h.gh.mu.Lock()
	for _, s := range h.gh.seen {
		real := strings.HasSuffix(s, " real")
		if real != strings.Contains(s, "info/refs") {
			t.Errorf("unexpected credential state: %s", s)
		}
	}
	h.gh.mu.Unlock()

	// A gzip'd receive-pack POST with side-band: refused with a report, decoded.
	zero := strings.Repeat("0", 40)
	var raw bytes.Buffer
	raw.Write(gitproto.Pkt([]byte(zero + " " + strings.Repeat("1", 40) + " refs/notes/x\x00report-status side-band-64k\n")))
	raw.Write(gitproto.Flush)
	raw.WriteString("PACK")
	var gz bytes.Buffer
	zw := gzip.NewWriter(&gz)
	zw.Write(raw.Bytes())
	zw.Close()
	req, _ := http.NewRequest(http.MethodPost, "https://github.com/o/r.git/git-receive-pack", &gz)
	req.Header.Set("Content-Encoding", "gzip")
	req.Header.Set("Authorization", "token "+testPH)
	req.Header.Set("Content-Type", "application/x-git-receive-pack-request")
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "application/x-git-receive-pack-result" ||
		!bytes.Contains(body, []byte("ng refs/notes/x devc-sbx: ref refs/notes/x is not a branch or tag")) ||
		!bytes.Contains(body, []byte("\x02devc-sbx: ref refs/notes/x")) {
		t.Errorf("gzip push report: %d %q", resp.StatusCode, body)
	}

	// Plain HTTP is forwarded without the placeholder.
	echo := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "auth="+r.Header.Get("Authorization"))
	})}
	el, _ := net.Listen("tcp", "127.0.0.1:0")
	go echo.Serve(el)
	defer echo.Close()
	_, eport, _ := net.SplitHostPort(el.Addr().String())
	h.net.name("echo.test", "93.184.216.34")
	h.net.route("93.184.216.34:"+eport, el.Addr().String())
	if code, body := get("http://echo.test:"+eport+"/", "token "+testPH); code != 200 || body != "auth=" {
		t.Errorf("plain HTTP: %d %q", code, body)
	}

	h.checkLogs()
}

// connect sends a raw CONNECT and returns the status line.
func connect(t *testing.T, proxyAddr, target string) (string, net.Conn) {
	t.Helper()
	conn, err := net.Dial("tcp", proxyAddr)
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", target, target)
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
	if err != nil {
		t.Fatal(err)
	}
	return resp.Status, &bufConn{Conn: conn, r: br}
}

func TestEgress(t *testing.T) {
	h := newHarness(t, policyJSON(`{}`, "refuse", `{"mode":"allowlist","public":["*.example.com"]}`))

	// A TCP echo server stands in for every reachable host; fakeNet routes checked addresses to it.
	el, _ := net.Listen("tcp", "127.0.0.1:0")
	defer el.Close()
	go func() {
		for {
			c, err := el.Accept()
			if err != nil {
				return
			}
			go func() { io.Copy(c, c); c.Close() }()
		}
	}()
	_, port, _ := net.SplitHostPort(el.Addr().String())
	for _, ip := range []string{"93.184.216.34", "10.1.2.3", "192.168.65.254"} {
		h.net.route(ip+":"+port, el.Addr().String())
	}
	h.net.name("public.test", "93.184.216.34")
	h.net.name("x.example.com", "93.184.216.34")
	h.net.name("db.test", "10.1.2.3")
	h.net.name("near.test", "10.1.2.3")
	h.net.name("a.wild.test", "10.1.2.3")
	h.net.name("rebind-loop.test", "127.0.0.1")
	h.net.name("docker-net.test", "172.30.0.9")
	h.net.name("mixed.test", "93.184.216.34", "10.1.2.3")
	h.net.name("host.docker.internal", "192.168.65.254")

	refused := func(target, want string) {
		t.Helper()
		st, c := connect(t, h.proxyAddr, target)
		defer c.Close()
		c.SetDeadline(time.Now().Add(2 * time.Second))
		body, _ := io.ReadAll(io.LimitReader(c, 4096))
		if !strings.HasPrefix(st, "403") || string(body) != "devc-sbx: "+want+"\n" {
			t.Errorf("CONNECT %s: %s %q, want 403 %q", target, st, body, want)
		}
	}
	opened := func(target string) {
		t.Helper()
		st, c := connect(t, h.proxyAddr, target)
		defer c.Close()
		if !strings.HasPrefix(st, "200") {
			t.Errorf("CONNECT %s: %s", target, st)
			return
		}
		io.WriteString(c, "ping")
		buf := make([]byte, 4)
		io.ReadFull(c, buf)
		if string(buf) != "ping" {
			t.Errorf("CONNECT %s: tunnel echoed %q", target, buf)
		}
	}
	plain := func(u string) (int, string) {
		t.Helper()
		resp, err := h.client().Get(u)
		if err != nil {
			t.Fatalf("GET %s: %v", u, err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}

	// Allowlist mode.
	refused("evil.com:443", "evil.com is not in the sandbox's egress allowlist")
	refused("github.com:22", "github.com is reached on port 443 only")
	refused("localhost:"+port, "localhost is not in the sandbox's egress allowlist")
	opened("x.example.com:" + port)

	// Open, no egress.private entry.
	h.setPolicy(policyJSON(`{}`, "refuse", openEgress))
	opened("public.test:" + port)
	refused("rebind-loop.test:"+port, "rebind-loop.test resolves to 127.0.0.1, a loopback address, which is never allowed")
	hint := func(host string) string {
		return `add "` + host + ":" + port + `" to egress.private to open it`
	}
	refused("db.test:"+port, "db.test resolves to 10.1.2.3, a private network address; "+hint("db.test"))
	refused("docker-net.test:"+port, "docker-net.test resolves to 172.30.0.9, a Docker network address; "+hint("docker-net.test"))
	refused("mixed.test:"+port, "mixed.test resolves to 10.1.2.3, a private network address; "+hint("mixed.test"))
	refused("10.1.2.3:"+port, "10.1.2.3 is a private network address; "+hint("10.1.2.3"))
	refused("127.0.0.1:"+port, "127.0.0.1 is a loopback address, which is never allowed")
	refused("[::ffff:10.1.2.3]:"+port, "::ffff:10.1.2.3 is a private network address; add \"[::ffff:10.1.2.3]:"+port+`" to egress.private to open it`)
	refused("host.docker.internal:"+port, `host.docker.internal is the Docker host or this machine; add "host.docker.internal:`+port+`" to egress.private to open it`)
	refused("localhost:"+port, "localhost is this machine (a loopback name), which is never allowed")
	// The rebinding-style refusal holds for plain HTTP too, with a 403 and the reason.
	if code, body := plain("http://rebind-loop.test:" + port + "/"); code != 403 ||
		body != "devc-sbx: rebind-loop.test resolves to 127.0.0.1, a loopback address, which is never allowed\n" {
		t.Errorf("plain HTTP to a loopback name: %d %q", code, body)
	}
	if code, body := plain("http://db.test:" + port + "/"); code != 403 ||
		body != "devc-sbx: db.test resolves to 10.1.2.3, a private network address; "+hint("db.test")+"\n" {
		t.Errorf("plain HTTP to a private name: %d %q", code, body)
	}
	// GitHub's hosts are not affected.
	if st, c := connect(t, h.proxyAddr, "github.com:443"); !strings.HasPrefix(st, "200") {
		t.Errorf("CONNECT github.com under private deny: %s", st)
	} else {
		c.Close()
	}

	// egress.private: exact, port-less and wildcard entries open private addresses; public ones never do.
	h.setPolicy(policyJSON(`{}`, "refuse", `{"mode":"open","public":["pub-only.test"],"private":["db.test:`+port+`","rebind-loop.test:`+port+`","near.test","*.wild.test","host.docker.internal"],"deny":["public.test"]}`))
	h.net.name("pub-only.test", "10.1.2.3")
	opened("db.test:" + port)
	if code, _ := plain("http://db.test:" + port + "/"); code == 403 {
		t.Error("plain HTTP to a private entry refused")
	}
	other := "1"
	if port == "1" {
		other = "2"
	}
	refused("db.test:"+other, `db.test resolves to 10.1.2.3, a private network address; add "db.test:`+other+`" to egress.private to open it`)
	refused("rebind-loop.test:"+port, "rebind-loop.test resolves to 127.0.0.1, a loopback address, which is never allowed")
	opened("near.test:" + port)
	opened("a.wild.test:" + port)
	opened("host.docker.internal:" + port)
	opened("x.example.com:" + port) // public, open mode
	refused("pub-only.test:"+port, "pub-only.test resolves to 10.1.2.3, a private network address; "+hint("pub-only.test"))
	refused("public.test:"+port, "public.test is in egress.deny")
	refused("localhost:"+port, "localhost is this machine (a loopback name), which is never allowed")

	// Allowlist mode: a private entry opens only private addresses, a public entry only public ones.
	h.setPolicy(policyJSON(`{}`, "refuse", `{"mode":"allowlist","public":["x.example.com"],"private":["db.test:`+port+`","x.example.com","mixed.test"]}`))
	opened("db.test:" + port)
	opened("x.example.com:" + port) // public address, public entry
	refused("public.test:"+port, "public.test is not in the sandbox's egress allowlist")
	h.setPolicy(policyJSON(`{}`, "refuse", `{"mode":"allowlist","private":["public.test","mixed.test"]}`))
	refused("public.test:"+port, `public.test resolves to 93.184.216.34, a public address; add "public.test" to egress.public to open it`)
	refused("mixed.test:"+port, `mixed.test resolves to 93.184.216.34, a public address; add "mixed.test" to egress.public to open it`)

	// Refusal lines carry the address refused.
	var sawTunnel, sawHTTP bool
	for _, line := range strings.Split(strings.TrimSpace(h.logs.String()), "\n") {
		var e map[string]any
		json.Unmarshal([]byte(line), &e)
		if e["verdict"] == policy.Refuse && e["host"] == "rebind-loop.test" && e["ip"] == "127.0.0.1" {
			sawTunnel = sawTunnel || e["op"] == "tunnel"
		}
		if e["verdict"] == policy.Refuse && e["host"] == "db.test" && e["ip"] == "10.1.2.3" && e["op"] == "http" &&
			strings.HasPrefix(e["reason"].(string), "db.test resolves to 10.1.2.3") {
			sawHTTP = true
		}
	}
	if !sawTunnel || !sawHTTP {
		t.Errorf("refusal log lines without ip (tunnel %v, http %v):\n%s", sawTunnel, sawHTTP, h.logs.String())
	}
	h.checkLogs()
}

func TestWorkflowsThroughProxy(t *testing.T) {
	repos := func(workflows bool) string {
		return fmt.Sprintf(`{"o/r":{"push":[{"branch":"*","force":true,"delete":true},{"branch":"main","default":true}],"tags":[{"tag":"v*"},{"tag":"n*","force":true}],"workflows":%v}}`, workflows)
	}
	h := newHarness(t, policyJSON(repos(false), "refuse", openEgress))
	h.upstreamRepo("o/r")
	work := filepath.Join(h.dir, "work")
	h.git("", "clone", "--quiet", "https://github.com/o/r.git", work)

	write := func(path, content, msg string) string {
		t.Helper()
		full := filepath.Join(work, filepath.FromSlash(path))
		os.MkdirAll(filepath.Dir(full), 0o755)
		os.WriteFile(full, []byte(content), 0o644)
		h.git(work, "add", "--", path)
		h.git(work, "commit", "--quiet", "-m", msg)
		return h.git(work, "rev-parse", "HEAD")
	}
	pushFails := func(want string, args ...string) {
		t.Helper()
		out, err := h.gitTry(work, append([]string{"push"}, args...)...)
		if err == nil {
			t.Fatalf("git push %v succeeded, want refused\n%s", args, out)
		}
		if !strings.Contains(out, want) {
			t.Fatalf("git push %v: output lacks %q:\n%s", args, want, out)
		}
	}
	const ci = ".github/workflows/ci.yml"

	// A branch without workflow changes goes through the check.
	h.git(work, "checkout", "--quiet", "-b", "clean")
	write("src/a.txt", "a\n", "clean")
	h.git(work, "push", "--quiet", "origin", "clean")

	// A new workflow file on a new branch is refused, with the reason in git's stderr.
	h.git(work, "checkout", "--quiet", "-b", "feat", "main")
	c1 := write(ci, "on: push\n", "add ci")
	pushFails("devc-sbx: refs/heads/feat changes "+ci+" (workflow files are not allowed in o/r)", "origin", "feat")
	if got := h.upstreamRef("o/r", "refs/heads/feat"); got != "" {
		t.Fatalf("a refused push created feat at %s", got)
	}
	if !strings.Contains(h.logs.String(), `"workflows":["`+ci+`"]`) {
		t.Errorf("no workflows field in the log:\n%s", h.logs.String())
	}

	// The same push after "workflows": true and a reload.
	h.setPolicy(policyJSON(repos(true), "refuse", openEgress))
	h.git(work, "push", "--quiet", "origin", "feat")
	if got := h.upstreamRef("o/r", "refs/heads/feat"); got != c1 {
		t.Fatalf("feat on GitHub = %q, want %s", got, c1)
	}
	h.setPolicy(policyJSON(repos(false), "refuse", openEgress))

	// The branch keeps the change it already carries on GitHub.
	c2 := write("src/b.txt", "b\n", "more")
	h.git(work, "push", "--quiet", "origin", "feat")
	if got := h.upstreamRef("o/r", "refs/heads/feat"); got != c2 {
		t.Fatalf("feat after ff = %q, want %s", got, c2)
	}

	// A force push under a force: true rule is still checked (its pack is indexed).
	os.WriteFile(filepath.Join(work, ci), []byte("on: [push, pull_request]\n"), 0o644)
	h.git(work, "commit", "--quiet", "--amend", "-a", "-m", "edit ci")
	pushFails("devc-sbx: refs/heads/feat changes "+ci, "--force", "origin", "feat")
	if got := h.upstreamRef("o/r", "refs/heads/feat"); got != c2 {
		t.Fatalf("a refused force push moved feat to %s", got)
	}
	h.git(work, "reset", "--quiet", "--hard", c2)

	// A local action is guarded too.
	h.git(work, "checkout", "--quiet", "-b", "act", "main")
	write(".github/actions/x/action.yml", "runs: {using: node20}\n", "action")
	pushFails("devc-sbx: refs/heads/act changes .github/actions/x/action.yml", "origin", "act")

	// The default branch's own change (pushed while allowed) is picked up by a new branch.
	h.setPolicy(policyJSON(repos(true), "refuse", openEgress))
	h.git(work, "checkout", "--quiet", "main")
	write(".github/workflows/main.yml", "on: push\n", "main workflow")
	h.git(work, "push", "--quiet", "origin", "main")
	h.setPolicy(policyJSON(repos(false), "refuse", openEgress))
	h.git(work, "checkout", "--quiet", "-b", "rebased", "main")
	write("src/c.txt", "c\n", "on new main")
	h.git(work, "push", "--quiet", "origin", "rebased")

	// Tags: an annotated tag at a commit with a workflow change unknown to main is refused;
	// one at main is allowed.
	h.git(work, "tag", "-a", "-m", "v1", "v1", c2)
	pushFails("devc-sbx: refs/tags/v1 changes "+ci, "origin", "v1")
	h.git(work, "tag", "-a", "-m", "v2", "v2", "main")
	h.git(work, "push", "--quiet", "origin", "v2")

	// A tag move: the old value is an annotated tag only on GitHub (the check clone has no
	// tags), peeled to compare.
	h.git(work, "tag", "-a", "-m", "n", "nightly", "main")
	h.git(work, "push", "--quiet", "origin", "nightly")
	h.git(work, "tag", "-f", "-a", "-m", "n2", "nightly", "rebased")
	h.git(work, "push", "--quiet", "--force", "origin", "nightly")
	h.git(work, "tag", "-f", "-a", "-m", "n3", "nightly", c2)
	pushFails("devc-sbx: refs/tags/nightly changes "+ci, "--force", "origin", "nightly")

	// A delete is never checked.
	h.git(work, "push", "--quiet", "origin", ":clean")

	if left, _ := os.ReadDir(filepath.Join(h.dir, "state", "tmp")); len(left) != 0 {
		t.Errorf("left in tmp: %v", left)
	}
	h.checkLogs()
}

// anthropicPolicy is a policy with the Claude credentials entry (auth: "bearer" or
// {"header":"x-api-key"}, every request allowed) and an allowlist that lists nothing: the
// entry's hosts are reachable anyway.
func anthropicPolicy(ph, auth string) string {
	return fmt.Sprintf(`{"version":1,"placeholder":%q,"github":{"repos":{"o/r":{}}},`+
		`"egress":{"mode":"allowlist","public":[]},`+
		`"credentials":[{"service":"claude","placeholder":%q,"hosts":["api.anthropic.com"],"auth":%s,`+
		`"rules":[{"methods":["*"],"paths":["/**"]}]}]}`, testPH, ph, auth)
}

const (
	authBearer = `"bearer"`
	authAPIKey = `{"header":"x-api-key"}`
)

func TestAnthropicThroughProxy(t *testing.T) {
	h := newHarness(t, policyJSON(`{"o/r":{}}`, "refuse", `{"mode":"allowlist","public":[]}`))
	h.upstreamRepo("o/r")
	c := h.client()
	do := func(u string, hdr map[string]string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodPost, u, strings.NewReader(`{}`))
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		resp, err := c.Do(req)
		if err != nil {
			return 0, err.Error()
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	last := func() string {
		h.gh.mu.Lock()
		defer h.gh.mu.Unlock()
		if len(h.gh.anthropic) == 0 {
			return ""
		}
		return h.gh.anthropic[len(h.gh.anthropic)-1]
	}
	const msgs = "https://api.anthropic.com/v1/messages"

	// Without the block, api.anthropic.com is an ordinary host: refused by the empty allowlist.
	if st, conn := connect(t, h.proxyAddr, "api.anthropic.com:443"); !strings.HasPrefix(st, "403") {
		t.Errorf("no anthropic block, allowlist: %s", st)
		conn.Close()
	} else {
		conn.Close()
	}

	// With it (setup token kind): intercepted, and the allowlist admits it. Its address is
	// classed like any host's: a public one.
	h.net.name("api.anthropic.com", "203.0.113.20")
	h.creds = map[string]string{"claude": realClaude}
	h.setPolicy(anthropicPolicy(testClaudePH, authBearer))
	if code, _ := do(msgs, map[string]string{"Authorization": "Bearer " + testClaudePH}); code != 200 ||
		last() != "/v1/messages authorization=Bearer "+realClaude+" x-api-key=" {
		t.Errorf("bearer swap: %d %q", code, last())
	}
	// Only the placeholder is accepted: the agent's own credential is refused, never forwarded.
	before := len(h.gh.anthropic)
	if code, body := do(msgs, map[string]string{"Authorization": "Bearer sk-ant-oat01-own"}); code != 403 ||
		!strings.Contains(body, "only the sandbox's placeholder is accepted here") ||
		strings.Contains(body, "sk-ant-oat01-own") || len(h.gh.anthropic) != before {
		t.Errorf("own credential: %d %q, upstream reached %d", code, body, len(h.gh.anthropic)-before)
	}
	// The GitHub placeholder is stripped on Anthropic's host, never swapped.
	if code, _ := do(msgs, map[string]string{"Authorization": "Bearer " + testPH, "X-Api-Key": testPH}); code != 200 ||
		last() != "/v1/messages authorization= x-api-key=" {
		t.Errorf("GitHub placeholder on Anthropic: %d %q", code, last())
	}
	// The Claude placeholder in any other form is refused, as {"message":"devc-sbx: …"}.
	for name, hdr := range map[string]map[string]string{
		"x-api-key in bearer mode": {"X-Api-Key": testClaudePH},
		"token scheme":             {"Authorization": "token " + testClaudePH},
		"basic":                    {"Authorization": basic("x:" + testClaudePH)},
		"suffix":                   {"Authorization": "Bearer " + testClaudePH + "x"},
	} {
		code, body := do(msgs, hdr)
		var e struct {
			Message string `json:"message"`
		}
		if err := json.Unmarshal([]byte(body), &e); code != 403 || err != nil ||
			!strings.HasPrefix(e.Message, "devc-sbx: services.claude: its placeholder is swapped only as") {
			t.Errorf("%s: %d %q", name, code, body)
		}
	}
	// Another port on the credential's host is refused.
	if st, conn := connect(t, h.proxyAddr, "api.anthropic.com:8443"); !strings.HasPrefix(st, "403") {
		t.Errorf("api.anthropic.com:8443: %s", st)
		conn.Close()
	} else {
		conn.Close()
	}

	// Host first: the Claude placeholder on GitHub's hosts is stripped, never swapped.
	h.gh.mu.Lock()
	n := len(h.gh.seen)
	h.gh.mu.Unlock()
	for _, u := range []string{"https://github.com/settings", "https://github.com/o/r/info/refs?service=git-upload-pack"} {
		req, _ := http.NewRequest(http.MethodGet, u, nil)
		req.Header.Set("Authorization", "Bearer "+testClaudePH)
		req.Header.Set("X-Api-Key", testClaudePH)
		if resp, err := c.Do(req); err == nil {
			resp.Body.Close()
		}
	}
	h.gh.mu.Lock()
	for _, s := range h.gh.seen[n:] {
		if !strings.HasSuffix(s, " none") {
			t.Errorf("Claude placeholder on GitHub: %s", s)
		}
	}
	h.gh.mu.Unlock()

	// Plain HTTP strips it too.
	echo := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "auth="+r.Header.Get("Authorization")+" key="+r.Header.Get("X-Api-Key"))
	})}
	el, _ := net.Listen("tcp", "127.0.0.1:0")
	go echo.Serve(el)
	defer echo.Close()
	_, eport, _ := net.SplitHostPort(el.Addr().String())
	h.setPolicy(strings.Replace(anthropicPolicy(testClaudePH, authBearer), `"public":[]`, `"public":["echo.test"]`, 1))
	h.net.name("echo.test", "93.184.216.34")
	h.net.route("93.184.216.34:"+eport, el.Addr().String())
	req, _ := http.NewRequest(http.MethodGet, "http://echo.test:"+eport+"/", nil)
	req.Header.Set("Authorization", "Bearer "+testClaudePH)
	req.Header.Set("X-Api-Key", testClaudePH)
	if resp, err := c.Do(req); err != nil {
		t.Error(err)
	} else {
		b, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if string(b) != "auth= key=" {
			t.Errorf("plain HTTP: %q", b)
		}
	}

	// Reload with a new credential: the next swap uses it.
	h.creds = map[string]string{"claude": realClaude2}
	h.setPolicy(anthropicPolicy(testClaudePH, authBearer))
	if code, _ := do(msgs, map[string]string{"Authorization": "Bearer " + testClaudePH}); code != 200 ||
		last() != "/v1/messages authorization=Bearer "+realClaude2+" x-api-key=" {
		t.Errorf("after reload: %d %q", code, last())
	}
	// No credential: refused, never forwarded with the placeholder.
	h.creds = nil
	h.setPolicy(anthropicPolicy(testClaudePH, authBearer))
	if code, body := do(msgs, map[string]string{"Authorization": "Bearer " + testClaudePH}); code != 503 ||
		!strings.Contains(body, "services.claude: the proxy has no credential") {
		t.Errorf("no credential: %d %q", code, body)
	}

	// The API-key kind: x-api-key swapped; the placeholder as a bearer is refused.
	h.creds = map[string]string{"claude": realClaudeKey}
	h.setPolicy(anthropicPolicy(testClaudeKeyPH, authAPIKey))
	if code, _ := do(msgs, map[string]string{"X-Api-Key": testClaudeKeyPH}); code != 200 ||
		last() != "/v1/messages authorization= x-api-key="+realClaudeKey {
		t.Errorf("x-api-key swap: %d %q", code, last())
	}
	if code, _ := do(msgs, map[string]string{"Authorization": "Bearer " + testClaudeKeyPH}); code != 403 {
		t.Errorf("api key as bearer: %d", code)
	}

	h.checkLogs()
	if !strings.Contains(h.logs.String(), `"op":"claude","method":"POST","path":"/v1/messages","verdict":"allow","reason":"credential injected"`) {
		t.Error("no claude injection log line")
	}
}

// TestGitPatternThroughProxy: a repo only an "owner/<prefix>*" key covers is fetched with the
// credential and pushed to under the pattern's rules, its refusals and log lines naming the
// pattern; its check clone is its own; a repo no key matches follows unlisted.
func TestGitPatternThroughProxy(t *testing.T) {
	h := newHarness(t, policyJSON(`{"acme/*":{"push":[{"branch":"agent/*"}]},"acme/locked":{}}`, "refuse", openEgress))
	h.gh.defaults["acme/web"] = "main"
	h.upstreamRepo("acme/web")
	h.upstreamRepo("acme/locked")
	h.upstreamRepo("other/x")

	work := filepath.Join(h.dir, "web")
	h.git("", "clone", "--quiet", "https://github.com/acme/web.git", work)
	os.WriteFile(filepath.Join(work, "f"), []byte("x\n"), 0o644)
	h.git(work, "add", "f")
	h.git(work, "commit", "--quiet", "-m", "x")
	c := h.git(work, "rev-parse", "HEAD")
	h.git(work, "push", "--quiet", "origin", "HEAD:refs/heads/agent/a")
	if got := h.upstreamRef("acme/web", "refs/heads/agent/a"); got != c {
		t.Fatalf("agent/a on GitHub = %q, want %s", got, c)
	}
	out, err := h.gitTry(work, "push", "origin", "HEAD:refs/heads/feat")
	if err == nil || !strings.Contains(out, "devc-sbx: no push rule for feat in acme/web (via acme/*)") {
		t.Fatalf("push feat: err %v\n%s", err, out)
	}
	if _, err := os.Stat(filepath.Join(h.dir, "state", "clones", "acme", "web.git")); err != nil {
		t.Errorf("no check clone under the repo's own name: %v", err)
	}

	// The exact key wins over the pattern: no push rules.
	locked := filepath.Join(h.dir, "locked")
	h.git("", "clone", "--quiet", "https://github.com/acme/locked.git", locked)
	if out, err := h.gitTry(locked, "push", "origin", "main:refs/heads/agent/b"); err == nil || !strings.Contains(out, "acme/locked has no push rules") {
		t.Fatalf("push to acme/locked: err %v\n%s", err, out)
	}
	// No key matches: unlisted (refuse).
	if out, err := h.gitTry("", "clone", "--quiet", "https://github.com/other/x.git", filepath.Join(h.dir, "x")); err == nil || !strings.Contains(out, "403") {
		t.Fatalf("clone other/x under refuse: err %v\n%s", err, out)
	}

	logs := h.logs.String()
	if !strings.Contains(logs, `"repo":"acme/web","via":"acme/*"`) {
		t.Errorf("no log line with the repo and the pattern:\n%s", logs)
	}
	if strings.Contains(logs, `"repo":"acme/locked","via"`) {
		t.Error("an exact key's log line has via")
	}
	h.checkLogs()
}
