package proxy

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/pathmatch"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// opService is the log op of a request on a host that was a credentials entry's when its
// connection was opened and no longer is (a reload took it away); an entry's own requests log
// the entry's service as their op.
const opService = "service"

// credHandler serves requests inside an intercepted connection to one of a credentials entry's
// hosts (Claude, Jira, gcloud, a custom service). Every request is judged by the entry's groups
// and rules, with or without its placeholder; the placeholder is swapped for the real token only
// in the entry's auth form, on a request a group or rule allows. For an entry with "mint" the
// real token is an access token minted from the entry's credential (mint.go), only then. Every
// other placeholder (GitHub's, the other entries') is stripped first.
type credHandler struct {
	s    *Server
	host string
}

func (h *credHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s, host := h.s, h.host
	st := s.state()
	_, c := st.policy.CredentialFor(host)
	phs := st.policy.Placeholders()
	e := entry{Host: host, Op: opService, Method: r.Method, Path: redact(r.URL.Path, phs), Verdict: policy.Allow}
	if c != nil {
		e.Op = c.Service
	}
	refuseWith := func(code int, reason string) {
		e.Verdict, e.Reason = policy.Refuse, reason
		s.logLine(e)
		if c != nil && c.Cloudflare != nil {
			refuseCloudflare(w, code, reason)
			return
		}
		refuseService(w, code, reason)
	}
	if rh := r.Host; rh != "" {
		if hh, _, err := net.SplitHostPort(rh); err == nil {
			rh = hh
		}
		if normHost(rh) != host {
			refuseWith(http.StatusBadRequest, "the Host header does not match the CONNECT host")
			return
		}
	}
	var others []string
	for _, ph := range phs {
		if c == nil || ph != c.Placeholder {
			others = append(others, ph)
		}
	}
	stripAll(r.Header, others)
	r.URL.Scheme, r.URL.Host = "https", host
	if c == nil {
		// A reload took the host out of the credentials while this connection was open: it is an
		// ordinary host now, under the egress rules, with nothing swapped.
		if v := st.policy.DecideEgress(host, 443); !v.Allowed {
			refuseWith(http.StatusForbidden, v.Reason)
			return
		}
		s.logLine(e)
		s.credProxy.ServeHTTP(w, r)
		return
	}
	if c.Cloudflare != nil {
		s.serveCloudflare(w, r, st, c, &e, refuseWith)
		return
	}
	form := c.AuthFor(host)
	auth := credAuthState(r, c, form)
	if auth == authForeign {
		// Only the placeholder is accepted on an entry's hosts, before anything else is judged.
		refuseWith(http.StatusForbidden, "services."+c.Service+": only the sandbox's placeholder is accepted here, as "+
			c.AuthForms(host)+"; it is in /run/devc-sbx/services/"+c.Service)
		return
	}
	if bad := pathmatch.UnsafePath(r.URL); bad != "" {
		refuseWith(http.StatusForbidden, "services."+c.Service+": a path with "+bad+" is refused")
		return
	}
	if auth == authMangled {
		refuseWith(http.StatusForbidden, "services."+c.Service+": its placeholder is swapped only as "+c.AuthForms(host)+
			"; this request carries it some other way")
		return
	}
	access, why := c.Decide(r.Method, r.URL)
	why = redact(why, phs)
	if access == policy.AccessCheck {
		code, reason := checkRequest(r, c)
		if reason != "" {
			refuseWith(code, redact(reason, phs))
			return
		}
		access = policy.AccessAllow
	}
	switch {
	case access == policy.AccessRefuse:
		refuseWith(http.StatusForbidden, why)
		return
	case access == policy.AccessPublic && auth == authPlaceholder:
		refuseWith(http.StatusForbidden, "services."+c.Service+": "+r.Method+" "+e.Path+" is passed only without the credential")
		return
	case auth == authPlaceholder:
		tok := st.creds[c.Service]
		if tok == "" {
			refuseWith(http.StatusServiceUnavailable, "services."+c.Service+": the proxy has no credential for it (see the proxy's log)")
			return
		}
		if c.Mint != "" {
			minted, err := s.minter.token(r.Context(), c, tok)
			if me, ok := errors.AsType[*mintError](err); ok {
				refuseWith(me.code, me.reason)
				return
			} else if err != nil {
				refuseWith(http.StatusBadGateway, "services."+c.Service+": could not get an access token")
				return
			}
			tok = minted
		}
		switch form.Kind {
		case policy.AuthHeader:
			r.Header.Set(form.Header, tok)
		case policy.AuthBasic:
			r.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(form.User+":"+tok)))
		default:
			r.Header.Set("Authorization", "Bearer "+tok)
		}
		e.Reason = reasonInjected
	}
	s.logLine(e)
	s.credProxy.ServeHTTP(w, markCredential(r, e.Reason == reasonInjected))
}

// checkRequest runs the checks of the rules a request matched (policy.AccessCheck): it reads the
// body (up to policy.MaxCheckBody+1 bytes) and, when the checks pass, puts the same bytes back to
// be forwarded. The status and reason of a refusal, or "".
func checkRequest(r *http.Request, c *policy.Credential) (int, string) {
	var body []byte
	if r.Body != nil {
		var err error
		body, err = io.ReadAll(io.LimitReader(r.Body, policy.MaxCheckBody+1))
		r.Body.Close()
		if err != nil {
			return http.StatusBadRequest, "services." + c.Service + ": " + r.Method + " " + r.URL.Path + ": the body could not be read"
		}
	}
	code, why := c.RunChecks(&policy.CheckRequest{Method: r.Method, URL: r.URL, Header: r.Header, Body: body})
	if why != "" {
		return code, why
	}
	r.Body = http.NoBody
	if len(body) > 0 {
		r.Body = io.NopCloser(bytes.NewReader(body))
	}
	r.ContentLength = int64(len(body))
	r.TransferEncoding = nil
	return 0, ""
}

// redact replaces each placeholder in s (a path for the log) with "<placeholder>".
func redact(s string, phs []string) string {
	for _, ph := range phs {
		s = strings.ReplaceAll(s, ph, "<placeholder>")
	}
	return s
}

// credAuthState classifies a request for an entry's placeholder, form being the entry's auth form
// on the request's host (AuthFor): authPlaceholder when that form's
// auth header has one value, exactly the placeholder in its form (the Basic user part
// compared exactly; for Jira also as a bearer, see AcceptsBearer), and the placeholder appears nowhere else; authMangled when it appears in
// any other way (another header, another form, the query or the path); authForeign when the
// entry's auth header holds a value that does not mention it (some other credential); else
// authNone. Bodies are not looked at.
func credAuthState(r *http.Request, c *policy.Credential, form policy.Auth) authKind {
	ph := c.Placeholder
	if strings.Contains(r.URL.RawQuery, ph) || strings.Contains(r.URL.Path, ph) || strings.Contains(r.URL.RawPath, ph) {
		return authMangled
	}
	if q, err := url.QueryUnescape(r.URL.RawQuery); err == nil && strings.Contains(q, ph) {
		return authMangled
	}
	own := "Authorization"
	if form.Kind == policy.AuthHeader {
		own = form.Header
	}
	for name, vals := range r.Header {
		if name == own {
			continue
		}
		for _, v := range vals {
			if mentionsPlaceholder(v, ph) {
				return authMangled
			}
		}
	}
	vals := r.Header.Values(own)
	mentioned := false
	for _, v := range vals {
		if mentionsPlaceholder(v, ph) {
			mentioned = true
		}
	}
	if !mentioned {
		if hasValue(r.Header, own) {
			return authForeign
		}
		return authNone
	}
	if len(vals) != 1 {
		return authMangled
	}
	v := strings.TrimSpace(vals[0])
	switch form.Kind {
	case policy.AuthHeader:
		if v == ph {
			return authPlaceholder
		}
	case policy.AuthBasic:
		if user, pass, ok := decodeBasic(v); ok && user == form.User && pass == ph {
			return authPlaceholder
		}
		if c.AcceptsBearer() && isBearer(v, ph) {
			return authPlaceholder
		}
	default:
		if isBearer(v, ph) {
			return authPlaceholder
		}
	}
	return authMangled
}

// isBearer reports whether an Authorization value is exactly "Bearer <ph>" (the scheme
// case-insensitively).
func isBearer(v, ph string) bool {
	scheme, cred, ok := strings.Cut(v, " ")
	return ok && strings.EqualFold(scheme, "bearer") && strings.TrimSpace(cred) == ph
}

// credentialDial dials a credentials entry's host for the upstream request: the host's egress
// verdict (an entry's host passes an allowlist), then every address it resolves to classed as for
// a tunnel (a name resolving to a private address is refused, unless an egress.private entry
// opens it), then the addresses dialed by IP.
func (s *Server) credentialDial(ctx context.Context, network, addr string) (net.Conn, error) {
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	port, _ := strconv.Atoi(portStr)
	v := s.state().policy.DecideEgress(normHost(host), port)
	if !v.Allowed {
		return nil, &egressRefusal{reason: v.Reason}
	}
	return s.checkedDial(withVerdict(ctx, v), network, addr, s.credDial)
}

// credError answers a request on a credentials entry's host that got no upstream response:
// 403 for a dial the address check refused, else 502.
func (s *Server) credError(w http.ResponseWriter, r *http.Request, err error) {
	host := normHost(r.URL.Hostname())
	if ref, ok := errors.AsType[*egressRefusal](err); ok {
		st := s.state()
		op := opService
		write := refuseService
		if _, c := st.policy.CredentialFor(host); c != nil {
			op = c.Service
			if c.Cloudflare != nil {
				write = refuseCloudflare
			}
		}
		s.logLine(entry{Host: host, Op: op, Method: r.Method, Path: redact(r.URL.Path, st.policy.Placeholders()), Verdict: policy.Refuse, Reason: ref.reason, IP: ipString(ref.ip)})
		write(w, http.StatusForbidden, ref.reason)
		return
	}
	if errors.Is(err, context.Canceled) {
		return
	}
	refuseService(w, http.StatusBadGateway, "upstream request to "+host+" failed")
}

// refuseService writes a refusal on a credentials entry's host: {"message":"devc-sbx: <reason>"},
// the shape gh and most API clients print.
func refuseService(w http.ResponseWriter, code int, reason string) {
	body, _ := json.Marshal(struct {
		Message string `json:"message"`
	}{policy.ReasonPrefix + reason})
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Del("Content-Length")
	w.WriteHeader(code)
	w.Write(append(body, '\n')) //nolint:errcheck // client gone
}
