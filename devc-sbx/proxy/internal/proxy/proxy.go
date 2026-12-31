// Package proxy is devc-sbx's HTTP proxy: it intercepts GitHub's hosts, recognizes the
// sandbox's placeholder token, applies the policy's per-repo rules, and swaps the placeholder
// for the real credential on what they allow. It also intercepts the hosts of each of the
// policy's credentials entries (Claude, Jira, custom services), judges every request there by
// the entry's groups and rules, and swaps the entry's placeholder there only, in the entry's
// auth form. The host decides first which credential may be injected; each placeholder is
// swapped only on its own credential's hosts. Other hosts are tunnelled without interception.
package proxy

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ca"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// The hosts the proxy intercepts.
const (
	hostGitHub  = "github.com"
	hostAPI     = "api.github.com"
	hostUploads = "uploads.github.com"
)

// Options configure a Server.
type Options struct {
	Policy *policy.Policy
	Token  string // the real GitHub token; may be empty (injection is then refused)
	// Credentials are the credentials entries' real tokens by service; a missing or empty one
	// refuses that entry's injection.
	Credentials map[string]string
	CA          *ca.CA
	StateDir    string
	Log         io.Writer // decision lines; stderr when nil
	// CaptureGitHubAPI turns on the GitHub API capture (capture.go): api.github.com and
	// uploads.github.com forwarded with the real token, no rule applied, every request logged.
	// Only --capture-github-api sets it.
	CaptureGitHubAPI bool

	// Test-only overrides; no flag sets them.

	// UpstreamDial replaces the dialer for connections to GitHub's hosts, and the dial of a
	// checked address of a credentials entry's host (whose resolution is Resolve's).
	UpstreamDial func(ctx context.Context, network, addr string) (net.Conn, error)
	// UpstreamRootCAs replaces the system roots for GitHub's hosts.
	UpstreamRootCAs *x509.CertPool
	// GitRemoteBase replaces "https://github.com" as the check clones' remote.
	GitRemoteBase string
	// GitEnv is added to the environment of git commands run in check clones.
	GitEnv []string
	// TunnelDial replaces the network dial for tunnels and plain-HTTP forwarding. It is called
	// with an "ip:port" the egress check already passed: it replaces the dial, not the check.
	TunnelDial func(ctx context.Context, network, addr string) (net.Conn, error)
	// Resolve replaces DNS for tunnels and plain-HTTP forwarding.
	Resolve func(ctx context.Context, host string) ([]netip.Addr, error)
	// InterfaceAddrs replaces net.InterfaceAddrs: the source of the proxy's own subnets.
	InterfaceAddrs func() ([]net.Addr, error)
	// MintTokenURL replaces Google's token endpoint (an entry with "mint").
	MintTokenURL string
	// MintClient replaces the client that calls the token endpoint.
	MintClient *http.Client
}

type state struct {
	policy *policy.Policy
	token  string
	creds  map[string]string
}

// Server is the proxy. It is an http.Handler for the listening server.
type Server struct {
	st       atomic.Pointer[state]
	ca       *ca.CA
	stateDir string
	logw     io.Writer
	logMu    sync.Mutex
	// captureAPI: the GitHub API capture is on.
	captureAPI bool

	upstream  *http.Transport
	netDial   func(ctx context.Context, network, addr string) (net.Conn, error)
	resolve   func(ctx context.Context, host string) ([]netip.Addr, error)
	attached  *attachedSubnets
	plainTr   *http.Transport
	plain     *httputil.ReverseProxy
	ghProxies map[string]*httputil.ReverseProxy
	credProxy *httputil.ReverseProxy
	credTr    *http.Transport
	// credDial dials a checked address of a credentials entry's host.
	credDial func(ctx context.Context, network, addr string) (net.Conn, error)
	clones   *clones
	defaults *defaultBranches
	// nodes caches resolved GraphQL node ids (api.go).
	nodes *nodeCache
	// minter mints the access tokens of entries with "mint" (mint.go).
	minter *minter
	// cfNames caches Cloudflare IDs' names; cfTokens are the upload tokens Cloudflare issued to the
	// sandbox (cloudflare.go).
	cfNames  *cloudflareNames
	cfTokens *cloudflareTokens

	mu      sync.Mutex
	inner   map[*http.Server]struct{}
	tunnels map[net.Conn]struct{}
	wg      sync.WaitGroup
	closing bool
}

// New makes a Server.
func New(o Options) (*Server, error) {
	if o.Policy == nil || o.CA == nil || o.StateDir == "" {
		return nil, errors.New("proxy: Policy, CA and StateDir are required")
	}
	s := &Server{
		ca:         o.CA,
		stateDir:   o.StateDir,
		logw:       o.Log,
		captureAPI: o.CaptureGitHubAPI,
		inner:      map[*http.Server]struct{}{},
		tunnels:    map[net.Conn]struct{}{},
	}
	if s.logw == nil {
		s.logw = os.Stderr
	}
	s.st.Store(&state{policy: o.Policy, token: o.Token, creds: o.Credentials})

	dial := o.UpstreamDial
	if dial == nil {
		dial = (&net.Dialer{Timeout: 15 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	}
	s.upstream = &http.Transport{
		Proxy:                 nil,
		DialContext:           dial,
		TLSClientConfig:       &tls.Config{RootCAs: o.UpstreamRootCAs, MinVersion: tls.VersionTLS12},
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          50,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ExpectContinueTimeout: time.Second,
	}
	ifAddrs := o.InterfaceAddrs
	if ifAddrs == nil {
		ifAddrs = net.InterfaceAddrs
	}
	var err error
	if s.attached, err = newAttachedSubnets(ifAddrs); err != nil {
		return nil, err
	}
	s.resolve = o.Resolve
	if s.resolve == nil {
		s.resolve = defaultResolve
	}
	s.netDial = o.TunnelDial
	if s.netDial == nil {
		s.netDial = s.checkedDialer().DialContext
	}
	s.plainTr = &http.Transport{Proxy: nil, DialContext: s.guardedDial, ForceAttemptHTTP2: false}
	s.plain = &httputil.ReverseProxy{
		Rewrite:        func(*httputil.ProxyRequest) {},
		Transport:      s.plainTr,
		FlushInterval:  -1,
		ModifyResponse: s.plainResponse,
		ErrorHandler:   s.plainError,
		ErrorLog:       log.New(io.Discard, "", 0),
	}
	s.ghProxies = map[string]*httputil.ReverseProxy{}
	for _, h := range []string{hostGitHub, hostAPI, hostUploads} {
		s.ghProxies[h] = &httputil.ReverseProxy{
			Rewrite: func(pr *httputil.ProxyRequest) {
				pr.Out.URL.Scheme = "https"
				pr.Out.URL.Host = h
				pr.Out.Host = h
			},
			Transport:      s.upstream,
			FlushInterval:  -1,
			ModifyResponse: markResponse,
			ErrorHandler:   s.upstreamError,
			ErrorLog:       log.New(io.Discard, "", 0),
		}
	}
	// The credentials entries' hosts: the handler puts the CONNECT host in the request's URL;
	// the dial classes the addresses the host resolves to, as for a tunnel.
	s.credDial = o.UpstreamDial
	if s.credDial == nil {
		s.credDial = s.netDial
	}
	s.credTr = &http.Transport{
		Proxy:                 nil,
		DialContext:           s.credentialDial,
		TLSClientConfig:       &tls.Config{RootCAs: o.UpstreamRootCAs, MinVersion: tls.VersionTLS12},
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          50,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ExpectContinueTimeout: time.Second,
	}
	s.credProxy = &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = "https"
			pr.Out.URL.Host = pr.In.URL.Host
			pr.Out.Host = pr.In.URL.Host
		},
		Transport:      s.credTr,
		FlushInterval:  -1,
		ModifyResponse: s.credResponse,
		ErrorHandler:   s.credError,
		ErrorLog:       log.New(io.Discard, "", 0),
	}
	base := o.GitRemoteBase
	if base == "" {
		base = "https://github.com"
	}
	s.clones = &clones{
		dir:    filepath.Join(o.StateDir, "clones"),
		tmp:    filepath.Join(o.StateDir, "tmp"),
		home:   o.StateDir,
		remote: strings.TrimSuffix(base, "/"),
		env:    o.GitEnv,
		locks:  map[string]*sync.Mutex{},
	}
	s.nodes = &nodeCache{m: map[string]nodeEntry{}}
	s.cfNames = &cloudflareNames{m: map[string]cloudflareName{}}
	s.cfTokens = &cloudflareTokens{m: map[[32]byte]time.Time{}}
	s.minter = newMinter(o.MintTokenURL, o.MintClient)
	s.defaults = &defaultBranches{client: &http.Client{Transport: s.upstream, Timeout: 15 * time.Second}, cache: map[string]defaultEntry{}}
	if err := os.MkdirAll(s.clones.tmp, 0o700); err != nil {
		return nil, err
	}
	return s, nil
}

// SetPolicy swaps in a reloaded policy and credentials (GitHub's token, the credentials
// entries' tokens by service). Idle plain-HTTP and credentials-host connections are closed, so
// none dialed under the old rules is reused.
func (s *Server) SetPolicy(p *policy.Policy, token string, creds map[string]string) {
	s.st.Store(&state{policy: p, token: token, creds: creds})
	s.plainTr.CloseIdleConnections()
	s.credTr.CloseIdleConnections()
}

func (s *Server) state() *state { return s.st.Load() }

// ServeHTTP handles the proxy's own requests: CONNECT, and absolute-URI plain HTTP.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodConnect {
		s.handleConnect(w, r)
		return
	}
	if r.URL.IsAbs() && r.URL.Scheme == "http" {
		s.handlePlain(w, r)
		return
	}
	refuse(w, http.StatusBadRequest, "this is a proxy; send CONNECT or an absolute http:// URL")
}

// normHost lower-cases a host name and drops a trailing dot.
func normHost(h string) string {
	return strings.TrimSuffix(strings.ToLower(h), ".")
}

func (s *Server) handleConnect(w http.ResponseWriter, r *http.Request) {
	host, port, err := net.SplitHostPort(r.Host)
	if err != nil {
		refuse(w, http.StatusBadRequest, "CONNECT wants host:port")
		return
	}
	host = normHost(host)
	// Host first: the host picks the one credential that may be injected there.
	switch kind, _ := s.state().policy.CredentialFor(host); kind {
	case policy.CredentialGitHub:
		if s.refusePort(w, host, port) {
			return
		}
		s.mitm(w, host, &ghHandler{s: s, host: host})
		return
	case policy.CredentialService:
		if s.refusePort(w, host, port) {
			return
		}
		s.mitm(w, host, &credHandler{s: s, host: host})
		return
	}
	pn, err := strconv.Atoi(port)
	if err != nil || pn < 1 || pn > 65535 {
		refuse(w, http.StatusBadRequest, "CONNECT wants host:port")
		return
	}
	v := s.state().policy.DecideEgress(host, pn)
	if !v.Allowed {
		s.logLine(entry{Host: host, Op: "tunnel", Verdict: policy.Refuse, Reason: v.Reason})
		refuse(w, http.StatusForbidden, v.Reason)
		return
	}
	s.tunnel(w, r, net.JoinHostPort(host, port), host, v)
}

// refusePort refuses a CONNECT to an intercepted host on a port other than 443.
func (s *Server) refusePort(w http.ResponseWriter, host, port string) bool {
	if port == "443" {
		return false
	}
	s.logLine(entry{Host: host, Op: "tunnel", Verdict: policy.Refuse, Reason: "port " + port})
	refuse(w, http.StatusForbidden, host+" is reached on port 443 only")
	return true
}

func (s *Server) tunnel(w http.ResponseWriter, r *http.Request, addr, host string, v policy.EgressVerdict) {
	ctx, cancel := context.WithTimeout(withVerdict(r.Context(), v), 20*time.Second)
	up, err := s.guardedDial(ctx, "tcp", addr)
	cancel()
	if err != nil {
		if ref, ok := errors.AsType[*egressRefusal](err); ok {
			s.logLine(entry{Host: host, Op: "tunnel", Verdict: policy.Refuse, Reason: ref.reason, IP: ipString(ref.ip)})
			refuse(w, http.StatusForbidden, ref.reason)
			return
		}
		s.logLine(entry{Host: host, Op: "tunnel", Verdict: policy.Refuse, Reason: "dial failed"})
		refuse(w, http.StatusBadGateway, "could not connect to "+addr)
		return
	}
	conn, brw, err := hijack(w)
	if err != nil {
		up.Close()
		return
	}
	if !s.track(conn) {
		conn.Close()
		up.Close()
		return
	}
	defer s.untrack(conn)
	s.logLine(entry{Host: host, Op: "tunnel", Verdict: policy.Allow})
	if _, err := conn.Write([]byte("HTTP/1.1 200 Connection established\r\n\r\n")); err != nil {
		conn.Close()
		up.Close()
		return
	}
	var once sync.Once
	closeBoth := func() { once.Do(func() { conn.Close(); up.Close() }) }
	done := make(chan struct{}, 2)
	go func() { io.Copy(up, brw.Reader); closeBoth(); done <- struct{}{} }() //nolint:errcheck // either side closing ends the tunnel
	go func() { io.Copy(conn, up); closeBoth(); done <- struct{}{} }()       //nolint:errcheck // as above
	<-done
	<-done
}

// hijack takes over the client connection.
func hijack(w http.ResponseWriter) (net.Conn, *bufio.ReadWriter, error) {
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "devc-sbx: cannot take over this connection", http.StatusInternalServerError)
		return nil, nil, errors.New("not hijackable")
	}
	return hj.Hijack()
}

// bufConn reads through the hijacked connection's buffered reader, so nothing the client sent
// after the CONNECT header is lost.
type bufConn struct {
	net.Conn
	r *bufio.Reader
}

func (c *bufConn) Read(p []byte) (int, error) { return c.r.Read(p) }

// mitm terminates TLS for an intercepted host and serves its requests with handler.
func (s *Server) mitm(w http.ResponseWriter, host string, handler http.Handler) {
	conn, brw, err := hijack(w)
	if err != nil {
		return
	}
	if _, err := conn.Write([]byte("HTTP/1.1 200 Connection established\r\n\r\n")); err != nil {
		conn.Close()
		return
	}
	leaf, err := s.ca.Leaf(host)
	if err != nil {
		conn.Close()
		return
	}
	tlsConn := tls.Server(&bufConn{Conn: conn, r: brw.Reader}, &tls.Config{
		Certificates: []tls.Certificate{*leaf},
		NextProtos:   []string{"http/1.1"},
		MinVersion:   tls.VersionTLS12,
	})
	conn.SetDeadline(time.Now().Add(20 * time.Second)) //nolint:errcheck // best effort
	if err := tlsConn.Handshake(); err != nil {
		conn.Close()
		return
	}
	conn.SetDeadline(time.Time{}) //nolint:errcheck // best effort

	l := newOneConnListener(tlsConn)
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 60 * time.Second,
		IdleTimeout:       120 * time.Second,
		ErrorLog:          log.New(io.Discard, "", 0),
		ConnState: func(_ net.Conn, cs http.ConnState) {
			if cs == http.StateClosed || cs == http.StateHijacked {
				l.Close()
			}
		},
	}
	s.mu.Lock()
	if s.closing {
		s.mu.Unlock()
		tlsConn.Close()
		return
	}
	s.inner[srv] = struct{}{}
	s.wg.Add(1)
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.inner, srv)
		s.mu.Unlock()
		s.wg.Done()
	}()
	srv.Serve(l) //nolint:errcheck // ends when the one connection closes
}

// oneConnListener hands out one connection, then blocks until closed.
type oneConnListener struct {
	conn   net.Conn
	once   sync.Once
	closed chan struct{}
	used   atomic.Bool
}

func newOneConnListener(c net.Conn) *oneConnListener {
	return &oneConnListener{conn: c, closed: make(chan struct{})}
}

func (l *oneConnListener) Accept() (net.Conn, error) {
	if l.used.CompareAndSwap(false, true) {
		return l.conn, nil
	}
	<-l.closed
	return nil, net.ErrClosed
}

func (l *oneConnListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return nil
}

func (l *oneConnListener) Addr() net.Addr { return l.conn.LocalAddr() }

func (s *Server) track(c net.Conn) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closing {
		return false
	}
	s.tunnels[c] = struct{}{}
	s.wg.Add(1)
	return true
}

func (s *Server) untrack(c net.Conn) {
	s.mu.Lock()
	delete(s.tunnels, c)
	s.mu.Unlock()
	s.wg.Done()
}

// Shutdown waits for in-flight intercepted requests and tunnels until ctx ends, then closes
// what is left. Call it after the listening http.Server's own Shutdown.
func (s *Server) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	s.closing = true
	inner := make([]*http.Server, 0, len(s.inner))
	for srv := range s.inner {
		inner = append(inner, srv)
	}
	s.mu.Unlock()
	var wg sync.WaitGroup
	for _, srv := range inner {
		wg.Add(1)
		go func() { defer wg.Done(); srv.Shutdown(ctx) }() //nolint:errcheck // ctx bounds it
	}
	wg.Wait()
	done := make(chan struct{})
	go func() { s.wg.Wait(); close(done) }()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		s.mu.Lock()
		for srv := range s.inner {
			srv.Close()
		}
		for c := range s.tunnels {
			c.Close()
		}
		s.mu.Unlock()
		return ctx.Err()
	}
}

// handlePlain forwards a plain-HTTP request under the egress rules, never with a credential
// (every placeholder is stripped). Plain HTTP to an intercepted host is judged by the egress
// rules too (it is not intercepted).
func (s *Server) handlePlain(w http.ResponseWriter, r *http.Request) {
	host := normHost(r.URL.Hostname())
	port := 80
	if p := r.URL.Port(); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || n > 65535 {
			refuse(w, http.StatusBadRequest, "bad port in the URL")
			return
		}
		port = n
	}
	st := s.state()
	v := st.policy.DecideEgress(host, port)
	if !v.Allowed {
		s.logLine(entry{Host: host, Op: "http", Verdict: policy.Refuse, Reason: v.Reason})
		refuse(w, http.StatusForbidden, v.Reason)
		return
	}
	stripAll(r.Header, st.policy.Placeholders())
	s.plain.ServeHTTP(w, r.WithContext(withVerdict(r.Context(), v)))
}

// plainResponse logs an allowed plain-HTTP request once its upstream answered.
func (s *Server) plainResponse(resp *http.Response) error {
	s.logLine(entry{Host: normHost(resp.Request.URL.Hostname()), Op: "http", Verdict: policy.Allow})
	return nil
}

// plainError answers a plain-HTTP request that got no upstream response: 403 for a dial the
// egress check refused, else 502.
func (s *Server) plainError(w http.ResponseWriter, r *http.Request, err error) {
	host := normHost(r.URL.Hostname())
	if ref, ok := errors.AsType[*egressRefusal](err); ok {
		s.logLine(entry{Host: host, Op: "http", Verdict: policy.Refuse, Reason: ref.reason, IP: ipString(ref.ip)})
		refuse(w, http.StatusForbidden, ref.reason)
		return
	}
	if errors.Is(err, context.Canceled) {
		return
	}
	s.logLine(entry{Host: host, Op: "http", Verdict: policy.Refuse, Reason: "upstream request failed"})
	refuse(w, http.StatusBadGateway, "upstream request to "+host+" failed")
}

func ipString(ip netip.Addr) string {
	if !ip.IsValid() {
		return ""
	}
	return ip.String()
}

func (s *Server) upstreamError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, context.Canceled) {
		return
	}
	refuse(w, http.StatusBadGateway, "upstream request to "+normHost(r.URL.Hostname())+" failed")
}

// refuseAPI writes a refusal on api.github.com or uploads.github.com: 403 with GitHub's own
// error shape, {"message":"devc-sbx: <reason>"}, which gh prints (it shows nothing of a
// text/plain body).
func refuseAPI(w http.ResponseWriter, reason string) {
	body, _ := json.Marshal(struct {
		Message string `json:"message"`
	}{policy.ReasonPrefix + reason})
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Del("Content-Length")
	w.WriteHeader(http.StatusForbidden)
	w.Write(append(body, '\n')) //nolint:errcheck // client gone
}

// refuse writes a plain-text refusal: "devc-sbx: <reason>\n".
func refuse(w http.ResponseWriter, code int, reason string) {
	h := w.Header()
	h.Set("Content-Type", "text/plain; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Del("Content-Length")
	w.WriteHeader(code)
	io.WriteString(w, policy.ReasonPrefix+reason+"\n") //nolint:errcheck // client gone
}
