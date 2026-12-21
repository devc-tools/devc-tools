package proxy

import (
	"context"
	"encoding/base64"
	"net/http"
	"strings"
)

type authKind int

const (
	authNone        authKind = iota // no Authorization, or one not mentioning the placeholder
	authPlaceholder                 // the placeholder, in a form the proxy injects for
	authMangled                     // mentions the placeholder some other way
	authForeign                     // a credentials entry's own header holds some other value
)

// reasonInjected is the log reason of a request forwarded with the real credential.
const reasonInjected = "credential injected"

// CredentialHeader is the response header the proxy sets on every response it forwards from a
// host it holds a credential for (GitHub's intercepted hosts, the credentials entries' hosts):
// "injected" when it put the real credential in, else "none". Capture modes leave it unset.
const CredentialHeader = "Devc-Sbx-Credential"

// credMarkKey carries, in a forwarded request's context, whether the proxy injected the real
// credential: the reverse proxies are shared by every request to a host, so their
// ModifyResponse reads it from there.
type credMarkKey struct{}

// markCredential returns r carrying the outcome for markResponse.
func markCredential(r *http.Request, injected bool) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), credMarkKey{}, injected))
}

// markResponse sets CredentialHeader on a response whose request markCredential marked
// (overwriting any value upstream sent); an unmarked request (capture modes) is left alone.
func markResponse(resp *http.Response) error {
	if resp.Request == nil {
		return nil
	}
	injected, ok := resp.Request.Context().Value(credMarkKey{}).(bool)
	if !ok {
		return nil
	}
	v := "none"
	if injected {
		v = "injected"
	}
	resp.Header.Set(CredentialHeader, v)
	return nil
}

// hasValue reports whether header name has a value that is not empty after trimming.
func hasValue(h http.Header, name string) bool {
	for _, v := range h.Values(name) {
		if strings.TrimSpace(v) != "" {
			return true
		}
	}
	return false
}

// githubForeign reports whether a request to one of GitHub's intercepted hosts carries an
// Authorization that is not exactly the placeholder in a form the proxy injects for: some other
// credential, or the placeholder some other way. Only the placeholder is accepted there.
func githubForeign(h http.Header, ph string) bool {
	return hasValue(h, "Authorization") && authState(h, ph) != authPlaceholder
}

// carriesPlaceholder reports whether one Authorization value carries the GitHub placeholder:
// Basic with the placeholder as password or username, "token <placeholder>", "Bearer
// <placeholder>".
func carriesPlaceholder(v, ph string) bool {
	scheme, cred, ok := strings.Cut(strings.TrimSpace(v), " ")
	if !ok {
		return false
	}
	cred = strings.TrimSpace(cred)
	switch strings.ToLower(scheme) {
	case "basic":
		user, pass, ok := decodeBasic(v)
		return ok && (user == ph || pass == ph)
	case "token", "bearer":
		return cred == ph
	}
	return false
}

// mentionsPlaceholder is wider than carriesPlaceholder: the placeholder anywhere in the value,
// raw or inside a Basic credential.
func mentionsPlaceholder(v, ph string) bool {
	if ph == "" {
		return false
	}
	if strings.Contains(v, ph) {
		return true
	}
	if user, pass, ok := decodeBasic(v); ok {
		return strings.Contains(user+":"+pass, ph)
	}
	return false
}

// decodeBasic decodes "Basic <base64(user:pass)>": the scheme case-insensitively, the credential
// with StdEncoding, else RawStdEncoding, split at the first ':' (none: all of it is the user).
// ok is false for anything else.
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
	user, pass, _ = strings.Cut(string(b), ":")
	return user, pass, true
}

// authState classifies a request's Authorization headers for the GitHub placeholder.
func authState(h http.Header, ph string) authKind {
	vals := h.Values("Authorization")
	kind := authNone
	for _, v := range vals {
		switch {
		case len(vals) == 1 && carriesPlaceholder(v, ph):
			return authPlaceholder
		case mentionsPlaceholder(v, ph):
			kind = authMangled
		}
	}
	return kind
}

// stripPlaceholder removes every Authorization value that mentions the placeholder, so it is
// never forwarded.
func stripPlaceholder(h http.Header, ph string) {
	stripFrom(h, "Authorization", ph)
}

// stripFrom removes every value of header name that mentions ph. An empty ph strips nothing.
func stripFrom(h http.Header, name, ph string) {
	vals := h.Values(name)
	if len(vals) == 0 || ph == "" {
		return
	}
	keep := vals[:0:0]
	for _, v := range vals {
		if !mentionsPlaceholder(v, ph) {
			keep = append(keep, v)
		}
	}
	h.Del(name)
	for _, v := range keep {
		h.Add(name, v)
	}
}

// stripAll removes, from every header, each value that mentions one of phs (raw or inside a
// Basic credential): placeholders that are never swapped on the request's host.
func stripAll(h http.Header, phs []string) {
	for name := range h {
		for _, ph := range phs {
			stripFrom(h, name, ph)
		}
		if len(h.Values(name)) == 0 {
			delete(h, name)
		}
	}
}
