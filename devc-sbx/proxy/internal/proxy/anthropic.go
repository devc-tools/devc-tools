package proxy

import (
	"encoding/json"
	"net"
	"net/http"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// opAnthropic is the log op for requests on the Claude credential's hosts.
const opAnthropic = "anthropic"

// anthropicHandler serves requests inside an intercepted connection to one of the Claude
// credential's hosts (policy "anthropic.hosts"). The only change it makes is the swap: the Claude
// placeholder, exactly, in the credential's own header becomes the real credential. Any other
// mention of it in a credential header is refused; the GitHub placeholder is stripped. Nothing
// else is filtered: the sandbox may use Claude through the proxy.
type anthropicHandler struct {
	s    *Server
	host string
}

func (h *anthropicHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s, host := h.s, h.host
	if rh := r.Host; rh != "" {
		if hh, _, err := net.SplitHostPort(rh); err == nil {
			rh = hh
		}
		if normHost(rh) != host {
			s.logLine(entry{Host: host, Op: opAnthropic, Verdict: policy.Refuse, Reason: "Host header names another host"})
			refuseAnthropic(w, http.StatusBadRequest, "invalid_request_error", "the Host header does not match the CONNECT host")
			return
		}
	}
	st := s.state()
	stripPlaceholder(r.Header, st.policy.Placeholder)
	stripFrom(r.Header, "X-Api-Key", st.policy.Placeholder)
	stripJiraPlaceholder(r.Header, st.policy)
	r.URL.Scheme, r.URL.Host = "https", host
	a := st.policy.Anthropic
	e := entry{Host: host, Op: opAnthropic, Verdict: policy.Allow}
	if !a.HasHost(host) {
		// A reload took the host out of the credential's hosts while this connection was open:
		// it is an ordinary host now, under the egress rules, with nothing swapped.
		if v := st.policy.DecideEgress(host, 443); !v.Allowed {
			e.Verdict, e.Reason = policy.Refuse, v.Reason
			s.logLine(e)
			refuseAnthropic(w, http.StatusForbidden, "permission_error", v.Reason)
			return
		}
		s.logLine(e)
		s.anProxy.ServeHTTP(w, r)
		return
	}
	switch anthropicAuthState(r.Header, a) {
	case authPlaceholder:
		if st.anthropic == "" {
			e.Verdict, e.Reason = policy.Refuse, "no Claude credential"
			s.logLine(e)
			refuseAnthropic(w, http.StatusServiceUnavailable, "api_error", "the proxy has no Claude credential (see the proxy's log)")
			return
		}
		if a.Header == policy.HeaderAPIKey {
			r.Header.Set("X-Api-Key", st.anthropic)
		} else {
			r.Header.Set("Authorization", "Bearer "+st.anthropic)
		}
		e.Reason = "credential injected"
	case authMangled:
		e.Verdict, e.Reason = policy.Refuse, "the Claude placeholder in another form"
		s.logLine(e)
		refuseAnthropic(w, http.StatusForbidden, "permission_error",
			"the Claude placeholder is swapped only as "+anthropicForm(a)+"; this request carries it some other way")
		return
	}
	s.logLine(e)
	s.anProxy.ServeHTTP(w, r)
}

// anthropicForm is the one form the placeholder is swapped in, for messages.
func anthropicForm(a *policy.Anthropic) string {
	if a.Header == policy.HeaderAPIKey {
		return "the x-api-key header"
	}
	return `"Authorization: Bearer <placeholder>"`
}

// anthropicAuthState classifies a request's credential headers for the Claude placeholder:
// authPlaceholder when the credential's own header has one value, exactly the placeholder in its
// form, and no other credential header mentions it; authMangled when any credential header
// mentions it otherwise; else authNone.
func anthropicAuthState(h http.Header, a *policy.Anthropic) authKind {
	ph := a.Placeholder
	own, other := "Authorization", "X-Api-Key"
	if a.Header == policy.HeaderAPIKey {
		own, other = other, own
	}
	for _, v := range h.Values(other) {
		if mentionsPlaceholder(v, ph) {
			return authMangled
		}
	}
	vals := h.Values(own)
	mentioned := false
	for _, v := range vals {
		if mentionsPlaceholder(v, ph) {
			mentioned = true
		}
	}
	if !mentioned {
		return authNone
	}
	if len(vals) != 1 {
		return authMangled
	}
	v := strings.TrimSpace(vals[0])
	if a.Header == policy.HeaderAPIKey {
		if v == ph {
			return authPlaceholder
		}
		return authMangled
	}
	scheme, cred, ok := strings.Cut(v, " ")
	if ok && strings.EqualFold(scheme, "bearer") && strings.TrimSpace(cred) == ph {
		return authPlaceholder
	}
	return authMangled
}

// refuseAnthropic writes a refusal in the Anthropic API's error shape, which Claude Code prints:
// {"type":"error","error":{"type":"<kind>","message":"devc-sbx: <reason>"}}.
func refuseAnthropic(w http.ResponseWriter, code int, kind, reason string) {
	type apiErr struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	}
	body, _ := json.Marshal(struct {
		Type  string `json:"type"`
		Error apiErr `json:"error"`
	}{"error", apiErr{kind, policy.ReasonPrefix + reason}})
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Del("Content-Length")
	w.WriteHeader(code)
	w.Write(append(body, '\n')) //nolint:errcheck // client gone
}
