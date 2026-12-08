package proxy

import (
	"encoding/base64"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// opJira is the log op for requests on the Jira credential's host.
const opJira = "jira"

// jiraHandler serves requests inside an intercepted connection to api.atlassian.com when the
// policy has a Jira credential. acli sends an Atlassian API token as HTTP Basic auth,
// base64(<email>:<token>); the handler swaps the placeholder inside it for the real token, and
// only under the site's Jira paths (/ex/jira/<cloudId>/ and /cli/<cloudId>/api/v1/jira/). The
// placeholder anywhere else (another path, another user part, another header, the query) is
// refused. With "write": false only reads pass on the Jira paths. The GitHub and Claude
// placeholders are stripped. A request with no Jira placeholder is forwarded untouched.
type jiraHandler struct {
	s    *Server
	host string
}

func (h *jiraHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s, host := h.s, h.host
	if rh := r.Host; rh != "" {
		if hh, _, err := net.SplitHostPort(rh); err == nil {
			rh = hh
		}
		if normHost(rh) != host {
			s.logLine(entry{Host: host, Op: opJira, Method: r.Method, Path: r.URL.Path, Verdict: policy.Refuse, Reason: "Host header names another host"})
			refuseJira(w, http.StatusBadRequest, "the Host header does not match the CONNECT host")
			return
		}
	}
	st := s.state()
	for _, name := range credentialHeaders {
		stripFrom(r.Header, name, st.policy.Placeholder)
	}
	stripAnthropicPlaceholder(r.Header, st.policy)
	r.URL.Scheme, r.URL.Host = "https", host
	j := st.policy.Jira
	e := entry{Host: host, Op: opJira, Method: r.Method, Path: r.URL.Path, Verdict: policy.Allow}
	refuseWith := func(code int, reason, msg string) {
		e.Verdict, e.Reason = policy.Refuse, reason
		s.logLine(e)
		refuseJira(w, code, msg)
	}
	if !j.HasHost(host) {
		// A reload took the Jira credential away while this connection was open: an ordinary
		// host now, under the egress rules, with nothing swapped.
		if v := st.policy.DecideEgress(host, 443); !v.Allowed {
			refuseWith(http.StatusForbidden, v.Reason, v.Reason)
			return
		}
		s.logLine(e)
		s.anProxy.ServeHTTP(w, r)
		return
	}

	auth := jiraAuthState(r, j)
	if auth != authNone {
		if bad := unsafeJiraPath(r); bad != "" {
			refuseWith(http.StatusForbidden, bad, "the Jira placeholder is not sent on a path with "+bad)
			return
		}
	}
	rest, onPrefix := jiraRest(r.URL.Path, j)
	switch {
	case auth == authMangled:
		refuseWith(http.StatusForbidden, "the Jira placeholder in another form",
			"the Jira placeholder is swapped only as \"Authorization: Basic base64(<email>:<placeholder>)\" with services.jira.email; this request carries it some other way")
		return
	case auth == authPlaceholder && !onPrefix:
		refuseWith(http.StatusForbidden, "the Jira placeholder outside the site's Jira paths",
			"the Jira placeholder is swapped only under /ex/jira/"+j.CloudID+"/ and /cli/"+j.CloudID+"/api/v1/jira/")
		return
	}
	if onPrefix && !j.Write && !jiraRead(r.Method, rest) {
		why := "services.jira.write is false; " + r.Method + " " + r.URL.Path + " is a write"
		refuseWith(http.StatusForbidden, why, why)
		return
	}
	if auth == authPlaceholder {
		if st.jira == "" {
			refuseWith(http.StatusServiceUnavailable, "no Jira credential", "the proxy has no Jira credential (see the proxy's log)")
			return
		}
		r.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte(j.Email+":"+st.jira)))
		e.Reason = "credential injected"
	}
	s.logLine(e)
	s.anProxy.ServeHTTP(w, r)
}

// jiraReadPOSTs are the POSTs acli's read commands send (the capture pass, acli 1.3.42), as
// "<prefix index>:<path after the prefix>" (0: /ex/jira/<cloudId>/, 1: /cli/<cloudId>/api/v1/jira/):
// jql/parse on every workitem search, search/jql for workitem search, approximate-count for
// workitem search --count.
var jiraReadPOSTs = []string{
	"0:rest/api/3/jql/parse",
	"1:issue/search/jql",
	"1:issue/search/approximate-count",
}

// jiraRest splits a path under one of the Jira prefixes: "<prefix index>:<rest of the path>",
// and whether it is under one at all. Prefixes and the cloud id compare case-sensitively.
func jiraRest(path string, j *policy.Jira) (string, bool) {
	for i, p := range j.Prefixes() {
		if rest, ok := strings.CutPrefix(path, p); ok {
			return string(rune('0'+i)) + ":" + rest, true
		}
	}
	return "", false
}

// jiraRead reports whether a request on the Jira paths is a read: GET, HEAD, OPTIONS, or a POST
// to one of acli's search endpoints. The query is ignored.
func jiraRead(method, rest string) bool {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	case http.MethodPost:
		return slices.Contains(jiraReadPOSTs, rest)
	}
	return false
}

// unsafeJiraPath names what makes a path unfit to carry the placeholder: an encoded slash, or a
// ".", ".." or empty segment (so no prefix check can be fooled by what the upstream normalises).
// Empty when the path is plain.
func unsafeJiraPath(r *http.Request) string {
	if ep := r.URL.EscapedPath(); strings.Contains(ep, "%2F") || strings.Contains(ep, "%2f") {
		return "an encoded slash"
	}
	segs := strings.Split(strings.TrimPrefix(r.URL.Path, "/"), "/")
	for i, seg := range segs {
		switch {
		case seg == "." || seg == "..":
			return "a " + seg + " segment"
		case seg == "" && i < len(segs)-1:
			return "an empty segment"
		}
	}
	return ""
}

// jiraAuthState classifies a request for the Jira placeholder: authPlaceholder when it has one
// Authorization header, Basic base64(<email>:<placeholder>) with the policy's email exactly, and
// the placeholder appears nowhere else (no other header, not in the query); authMangled when the
// placeholder appears in any other way; else authNone. Bodies are not looked at.
func jiraAuthState(r *http.Request, j *policy.Jira) authKind {
	ph := j.Placeholder
	if strings.Contains(r.URL.RawQuery, ph) {
		return authMangled
	}
	if q, err := url.QueryUnescape(r.URL.RawQuery); err == nil && strings.Contains(q, ph) {
		return authMangled
	}
	for name, vals := range r.Header {
		if name == "Authorization" {
			continue
		}
		for _, v := range vals {
			if jiraMentions(v, ph) {
				return authMangled
			}
		}
	}
	vals := r.Header.Values("Authorization")
	mentioned := false
	for _, v := range vals {
		if jiraMentions(v, ph) {
			mentioned = true
		}
	}
	if !mentioned {
		return authNone
	}
	if len(vals) != 1 {
		return authMangled
	}
	if user, pass, ok := decodeBasic(vals[0]); ok && user == j.Email && pass == ph {
		return authPlaceholder
	}
	return authMangled
}

// jiraMentions reports whether a header value carries ph: raw, or inside a Basic credential.
func jiraMentions(v, ph string) bool {
	if strings.Contains(v, ph) {
		return true
	}
	if user, pass, ok := decodeBasic(v); ok {
		return strings.Contains(user+":"+pass, ph)
	}
	return false
}

// decodeBasic decodes "Basic <base64(user:pass)>": the scheme case-insensitively, the credential
// with StdEncoding, else RawStdEncoding, split at the first ':'. ok is false for anything else.
func decodeBasic(v string) (user, pass string, ok bool) {
	scheme, cred, found := strings.Cut(strings.TrimSpace(v), " ")
	if !found || !strings.EqualFold(scheme, "basic") {
		return "", "", false
	}
	cred = strings.TrimSpace(cred)
	b, err := base64.StdEncoding.DecodeString(cred)
	if err != nil {
		if b, err = base64.RawStdEncoding.DecodeString(cred); err != nil {
			return "", "", false
		}
	}
	user, pass, found = strings.Cut(string(b), ":")
	if !found {
		return "", "", false
	}
	return user, pass, true
}

// stripJiraPlaceholder removes the Jira placeholder from the credential headers (raw or inside
// Basic), on a host where it is never swapped. Nothing when the policy has no Jira credential.
func stripJiraPlaceholder(h http.Header, p *policy.Policy) {
	if p.Jira == nil {
		return
	}
	for _, name := range credentialHeaders {
		vals := h.Values(name)
		if len(vals) == 0 {
			continue
		}
		keep := vals[:0:0]
		for _, v := range vals {
			if !jiraMentions(v, p.Jira.Placeholder) {
				keep = append(keep, v)
			}
		}
		h.Del(name)
		for _, v := range keep {
			h.Add(name, v)
		}
	}
}

// refuseJira writes a refusal in Jira's REST error shape: {"errorMessages":["devc-sbx: <reason>"]}.
// acli prints only its own generic error; the proxy's log line carries the reason.
func refuseJira(w http.ResponseWriter, code int, reason string) {
	body, _ := json.Marshal(struct {
		ErrorMessages []string `json:"errorMessages"`
	}{[]string{policy.ReasonPrefix + reason}})
	h := w.Header()
	h.Set("Content-Type", "application/json;charset=UTF-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Del("Content-Length")
	w.WriteHeader(code)
	w.Write(append(body, '\n')) //nolint:errcheck // client gone
}
