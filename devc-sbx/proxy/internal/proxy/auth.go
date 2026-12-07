package proxy

import (
	"encoding/base64"
	"net/http"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

type authKind int

const (
	authNone        authKind = iota // no Authorization, or one not mentioning the placeholder
	authPlaceholder                 // the placeholder, in a form the proxy injects for
	authMangled                     // mentions the placeholder some other way
)

// carriesPlaceholder reports whether one Authorization value carries the placeholder: Basic
// with the placeholder as password or username, "token <placeholder>", "Bearer <placeholder>".
func carriesPlaceholder(v, ph string) bool {
	scheme, cred, ok := strings.Cut(strings.TrimSpace(v), " ")
	if !ok {
		return false
	}
	cred = strings.TrimSpace(cred)
	switch strings.ToLower(scheme) {
	case "basic":
		b, err := base64.StdEncoding.DecodeString(cred)
		if err != nil {
			return false
		}
		user, pass, _ := strings.Cut(string(b), ":")
		return user == ph || pass == ph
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
	if scheme, cred, ok := strings.Cut(strings.TrimSpace(v), " "); ok && strings.EqualFold(scheme, "basic") {
		if b, err := base64.StdEncoding.DecodeString(strings.TrimSpace(cred)); err == nil {
			return strings.Contains(string(b), ph)
		}
	}
	return false
}

// authState classifies a request's Authorization headers.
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

// credentialHeaders are the headers a placeholder is looked for (and stripped from) when it is
// not swapped: Authorization (GitHub's forms, Bearer) and x-api-key.
var credentialHeaders = []string{"Authorization", "X-Api-Key"}

// stripAnthropicPlaceholder removes the Claude placeholder from the credential headers, on a host
// where it is never swapped. Nothing when the policy has no Claude credential.
func stripAnthropicPlaceholder(h http.Header, p *policy.Policy) {
	if p.Anthropic == nil {
		return
	}
	for _, name := range credentialHeaders {
		stripFrom(h, name, p.Anthropic.Placeholder)
	}
}
