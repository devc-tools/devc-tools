package policy

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/pathmatch"
)

// Auth forms: where the client sends a credentials entry's placeholder, and the only place the
// proxy swaps it.
const (
	AuthBearer = "bearer" // Authorization: Bearer <placeholder>
	AuthHeader = "header" // <Header>: <placeholder>
	AuthBasic  = "basic"  // Authorization: Basic base64(<user>:<placeholder>)
)

// Auth is an entry's "auth": "bearer", {"header": "<Name>"} or {"basic": "<user>"}.
type Auth struct {
	Kind   string
	Header string // AuthHeader: the header's canonical name
	User   string // AuthBasic: the Basic user part, compared exactly
}

// UnmarshalJSON reads the three forms; anything else is an error.
func (a *Auth) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		if s != AuthBearer {
			return fmt.Errorf("auth %q: want \"bearer\", {\"header\": …} or {\"basic\": …}", s)
		}
		*a = Auth{Kind: AuthBearer}
		return nil
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(b, &m); err != nil || m == nil || len(m) != 1 {
		return errors.New(`auth: want "bearer", {"header": …} or {"basic": …}`)
	}
	for k, v := range m {
		var val string
		if err := json.Unmarshal(v, &val); err != nil {
			return fmt.Errorf("auth.%s: must be a string", k)
		}
		switch k {
		case AuthHeader:
			*a = Auth{Kind: AuthHeader, Header: val}
		case AuthBasic:
			*a = Auth{Kind: AuthBasic, User: val}
		default:
			return fmt.Errorf("auth: unknown key %q", k)
		}
	}
	return nil
}

// MarshalJSON writes the form back.
func (a Auth) MarshalJSON() ([]byte, error) {
	switch a.Kind {
	case AuthHeader:
		return json.Marshal(map[string]string{AuthHeader: a.Header})
	case AuthBasic:
		return json.Marshal(map[string]string{AuthBasic: a.User})
	}
	return json.Marshal(AuthBearer)
}

// String is the form for messages: `"Authorization: Bearer <placeholder>"`, ….
func (a Auth) String() string {
	switch a.Kind {
	case AuthHeader:
		return `"` + a.Header + `: <placeholder>"`
	case AuthBasic:
		return `"Authorization: Basic base64(` + a.User + `:<placeholder>)"`
	}
	return `"Authorization: Bearer <placeholder>"`
}

// ParamValue is a catalog param's value in an entry: one string, or a non-empty list of strings
// (gcloud's projects). A rule naming the param expands into one rule per value.
type ParamValue []string

// UnmarshalJSON reads a string or a non-empty array of strings.
func (v *ParamValue) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		*v = ParamValue{s}
		return nil
	}
	var l []string
	if err := json.Unmarshal(b, &l); err != nil || l == nil {
		return errors.New("a param is a string or a list of strings")
	}
	if len(l) == 0 {
		return errors.New("a param's list is empty")
	}
	*v = ParamValue(l)
	return nil
}

// MintGoogle is the one "mint" value: the entry's credential is a Google user login (an
// authorized_user Application Default Credentials object) the proxy mints access tokens from.
const MintGoogle = "google-authorized-user"

// MintService is the only service an entry with "mint" may be.
const MintService = "gcloud"

// Credential is one "credentials" entry: a service's own placeholder, the only hosts its token is
// swapped on, the form it travels in, and what it may do (catalog groups and/or rules).
type Credential struct {
	Service     string                `json:"service"`
	Placeholder string                `json:"placeholder"`
	Hosts       []string              `json:"hosts"`
	Auth        Auth                  `json:"auth"`
	Mint        string                `json:"mint"`
	Catalog     string                `json:"catalog"`
	Params      map[string]ParamValue `json:"params"`
	Groups      []string              `json:"groups"`
	Rules       []pathmatch.Rule      `json:"rules"`
	// Cloudflare is the Cloudflare entry's own block (cloudflare.go): what it may do is judged by
	// internal/cfapi, not by groups and rules here.
	Cloudflare *Cloudflare `json:"cloudflare"`

	// allowed: the expanded groups and the rules; public: the catalog's public rules, filled.
	allowed, public []pathmatch.Rule
}

// AcceptsBearer reports whether the placeholder is also accepted as "Authorization: Bearer
// <placeholder>" though the entry's own form is Basic: for Jira, so that a client in the sandbox
// need not send (or know) the account's email. The proxy forwards the entry's own form.
func (c *Credential) AcceptsBearer() bool {
	return c.Catalog == "jira" && c.Auth.Kind == AuthBasic
}

// mavenHostSuffix ends every Artifact Registry Maven host (<location>-maven.pkg.dev).
const mavenHostSuffix = "-maven.pkg.dev"

// googleTokenUser is the Basic user Google's package hosts take an access token under.
const googleTokenUser = "oauth2accesstoken"

// AuthFor is the form the credential travels in on host: the entry's own, but on gcloud's Maven
// hosts Basic, which is what build tools' Artifact Registry plugins send.
func (c *Credential) AuthFor(host string) Auth {
	if c.Catalog == "gcloud" && strings.HasSuffix(host, mavenHostSuffix) {
		return Auth{Kind: AuthBasic, User: googleTokenUser}
	}
	return c.Auth
}

// AuthForms is the forms the placeholder is accepted in on host, for messages.
func (c *Credential) AuthForms(host string) string {
	if c.AcceptsBearer() {
		return Auth{Kind: AuthBearer}.String() + " (or Basic, with the account's email as the user)"
	}
	return c.AuthFor(host).String()
}

// Access is a credentials entry's verdict on one request.
type Access int

// Accesses.
const (
	// AccessRefuse: the request is refused.
	AccessRefuse Access = iota
	// AccessAllow: a group or rule allows it; the placeholder is swapped.
	AccessAllow
	// AccessPublic: only the catalog's public rules allow it; never with the credential.
	AccessPublic
	// AccessCheck: only rules with a check match it; it is allowed (as AccessAllow) when
	// RunChecks passes it, which needs its body.
	AccessCheck
)

// Decide judges a request on one of the entry's hosts (u names it: some catalog rules hold on
// one host only): the unsafe-path refusal first, then the
// groups and rules (those without a check, then those with one), then the catalog's public
// rules. The reason (without ReasonPrefix) is set for AccessRefuse.
func (c *Credential) Decide(method string, u *url.URL) (Access, string) {
	if bad := pathmatch.UnsafePath(u); bad != "" {
		return AccessRefuse, "services." + c.Service + ": a path with " + bad + " is refused"
	}
	allowed := pathmatch.ForHost(c.allowed, u.Hostname())
	switch {
	case pathmatch.Match(allowed, method, u.Path):
		return AccessAllow, ""
	case len(pathmatch.MatchedChecks(allowed, method, u.Path)) > 0:
		return AccessCheck, ""
	case pathmatch.Match(pathmatch.ForHost(c.public, u.Hostname()), method, u.Path):
		return AccessPublic, ""
	}
	return AccessRefuse, "services." + c.Service + ": " + method + " " + u.Path + " is not allowed"
}

// ParamLists is the entry's params as lists (nil when it has none).
func (c *Credential) ParamLists() map[string][]string {
	if c.Params == nil {
		return nil
	}
	out := make(map[string][]string, len(c.Params))
	for k, v := range c.Params {
		out[k] = []string(v)
	}
	return out
}

// HasHost reports whether h (lower-case, no trailing dot) is one of the entry's hosts.
func (c *Credential) HasHost(h string) bool {
	if c == nil {
		return false
	}
	for _, x := range c.Hosts {
		if x == h {
			return true
		}
	}
	return false
}

var (
	serviceRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,31}$`)
	// credPlaceholderRe: an optional prefix (Claude's sk-ant-oat01-), DEVCSBX_ and 40 base62.
	credPlaceholderRe = regexp.MustCompile(`^(?:[a-z0-9][a-z0-9-]{0,30}-)?DEVCSBX_[0-9A-Za-z]{40}$`)
	// serviceHostRe: an exact lower-case name with a dot, the last label starting with a letter
	// (no IP literal, port or wildcard).
	serviceHostRe = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$`)
	headerNameRe  = regexp.MustCompile("^[A-Za-z0-9!#$%&'*+.^_`|~-]+$")
	groupNameRe   = regexp.MustCompile(`^[a-z]+\.[a-z]+$`)
)

// forbiddenAuthHeaders cannot carry a credential in {"header": …}: Authorization (bearer and
// basic cover it), the proxy's own, cookies, Host, and the hop-by-hop headers.
var forbiddenAuthHeaders = map[string]bool{
	"Authorization": true, "Proxy-Authorization": true, "Proxy-Authenticate": true, "Cookie": true,
	"Host": true, "Connection": true, "Keep-Alive": true, "Proxy-Connection": true, "Te": true,
	"Trailer": true, "Transfer-Encoding": true, "Upgrade": true,
}

// ForbiddenAuthHeader reports whether a header name may not carry a credential.
func ForbiddenAuthHeader(name string) bool {
	return forbiddenAuthHeaders[http.CanonicalHeaderKey(name)]
}

// checkCredentialKeys checks each entry names its required keys, and that catalog, params and
// groups come together, on a generic decode (a typed one cannot tell a missing key from a zero
// value).
func checkCredentialKeys(rawList json.RawMessage) error {
	if rawList == nil {
		return nil
	}
	var list []map[string]json.RawMessage
	if err := json.Unmarshal(rawList, &list); err != nil {
		return fmt.Errorf("policy: credentials: %w", err)
	}
	for i, e := range list {
		if e == nil {
			return fmt.Errorf("policy: credentials[%d]: must be an object", i)
		}
		for _, k := range []string{"service", "placeholder", "hosts", "auth"} {
			if _, ok := e[k]; !ok {
				return fmt.Errorf("policy: credentials[%d]: missing %q", i, k)
			}
		}
		for k, needs := range map[string]string{"catalog": "groups", "groups": "catalog", "params": "catalog"} {
			_, has := e[k]
			_, other := e[needs]
			if has && !other {
				return fmt.Errorf("policy: credentials[%d]: %q needs %q", i, k, needs)
			}
		}
		for _, k := range []string{"auth", "groups", "rules", "hosts", "params", "mint", "cloudflare"} {
			if v, ok := e[k]; ok && bytes.Equal(bytes.TrimSpace(v), []byte("null")) {
				return fmt.Errorf("policy: credentials[%d].%s: null", i, k)
			}
		}
	}
	return nil
}

// validateCredentials checks the entries and the rules the schema cannot state: service names,
// placeholders and hosts unique; no placeholder the GitHub one or inside another; no GitHub host;
// no host in egress.deny; the auth header allowed; the catalog, its params and groups known;
// rules well formed. Then it expands each entry's groups and indexes the hosts.
func (p *Policy) validateCredentials() error {
	if p.Credentials == nil {
		p.Credentials = []*Credential{}
	}
	p.byHost = map[string]*Credential{}
	services := map[string]bool{}
	phs := []string{p.Placeholder}
	for i, c := range p.Credentials {
		at := fmt.Sprintf("credentials[%d]", i)
		if c == nil {
			return fmt.Errorf("%s is null", at)
		}
		if !serviceRe.MatchString(c.Service) || c.Service == CredentialGitHub {
			return fmt.Errorf("%s.service %q: lower-case letters, digits and -, not github", at, c.Service)
		}
		if services[c.Service] {
			return fmt.Errorf("%s.service %q is listed twice", at, c.Service)
		}
		services[c.Service] = true
		if !credPlaceholderRe.MatchString(c.Placeholder) {
			return fmt.Errorf("%s.placeholder must be an optional prefix, then DEVCSBX_ and 40 letters and digits", at)
		}
		for _, o := range phs {
			if strings.Contains(c.Placeholder, o) || strings.Contains(o, c.Placeholder) {
				return fmt.Errorf("%s.placeholder must differ from the other placeholders", at)
			}
		}
		phs = append(phs, c.Placeholder)
		if len(c.Hosts) == 0 {
			return fmt.Errorf("%s.hosts is empty", at)
		}
		for _, h := range c.Hosts {
			if !serviceHostRe.MatchString(h) {
				return fmt.Errorf("%s.hosts: %q is not an exact lower-case host name", at, h)
			}
			if interceptedHosts[h] {
				return fmt.Errorf("%s.hosts: %q is GitHub's", at, h)
			}
			if o := p.byHost[h]; o != nil {
				return fmt.Errorf("%s.hosts: %q is also %s's", at, h, o.Service)
			}
			for _, e := range p.Egress.deny {
				if e.matches(h, 443) {
					return fmt.Errorf("%s.hosts: %q is also in egress.deny (%q)", at, h, e.raw)
				}
			}
			p.byHost[h] = c
		}
		switch c.Auth.Kind {
		case AuthBearer:
		case AuthHeader:
			if !headerNameRe.MatchString(c.Auth.Header) {
				return fmt.Errorf("%s.auth.header %q is not a header name", at, c.Auth.Header)
			}
			if ForbiddenAuthHeader(c.Auth.Header) {
				return fmt.Errorf("%s.auth.header: %s cannot carry a credential here", at, c.Auth.Header)
			}
			c.Auth.Header = http.CanonicalHeaderKey(c.Auth.Header)
		case AuthBasic:
			if c.Auth.User == "" || strings.ContainsAny(c.Auth.User, ": \t\r\n") {
				return fmt.Errorf("%s.auth.basic must be non-empty, with no colon or whitespace", at)
			}
		default:
			return fmt.Errorf("%s.auth is missing", at)
		}
		switch {
		case c.Mint == "":
		case c.Mint != MintGoogle:
			return fmt.Errorf("%s.mint %q: the only value is %q", at, c.Mint, MintGoogle)
		case c.Service != MintService:
			return fmt.Errorf("%s.mint: only the %s entry mints its tokens", at, MintService)
		case c.Auth.Kind != AuthBearer:
			return fmt.Errorf("%s.mint: a minted token travels as \"bearer\" only", at)
		}
		c.allowed = nil
		c.public = nil
		if err := c.validateCloudflare(); err != nil {
			return fmt.Errorf("%s.%w", at, err)
		}
		if c.Catalog == catalog.CloudflareCatalog {
			return fmt.Errorf("%s.catalog: Cloudflare's groups are in the entry's cloudflare block", at)
		}
		if c.Catalog == catalog.GitHubCatalog {
			return fmt.Errorf("%s.catalog: GitHub's groups are github.allow and each repo's allow, not a credentials entry", at)
		}
		if c.Catalog != "" {
			cat := catalog.Get(c.Catalog)
			if cat == nil {
				return fmt.Errorf("%s.catalog %q: the proxy has no such catalog (%s)", at, c.Catalog, strings.Join(catalog.Names(), ", "))
			}
			if c.Params == nil {
				c.Params = map[string]ParamValue{}
			}
			missing := false
			for _, name := range cat.RequiredParams(c.Groups) {
				if _, ok := c.Params[name]; !ok {
					missing = true
				}
			}
			if missing && p.opts.AllowMissingParams {
				if err := cat.CheckParamListValues(c.ParamLists()); err != nil {
					return fmt.Errorf("%s.params: %w", at, err)
				}
			} else if err := cat.CheckParamLists(c.Groups, c.ParamLists()); err != nil {
				return fmt.Errorf("%s.params: %w", at, err)
			}
			for name, vs := range c.Params {
				for _, v := range vs {
					if h, _, _ := strings.Cut(v, "/"); cat.HostParams[name] && !c.HasHost(h) {
						return fmt.Errorf("%s.params: param %q: %q is not on one of the entry's hosts", at, name, v)
					}
				}
			}
			seen := map[string]bool{}
			for _, g := range c.Groups {
				if !groupNameRe.MatchString(g) || seen[g] {
					return fmt.Errorf("%s.groups: %q is not a group name, or is listed twice", at, g)
				}
				seen[g] = true
			}
			if missing {
				for _, g := range c.Groups {
					if cat.Groups[g] == nil {
						return fmt.Errorf("%s.groups: catalog %s has no group %q (groups: %s)", at, cat.Name, g, strings.Join(cat.GroupNames(), ", "))
					}
				}
			} else {
				rules, err := cat.ExpandLists(c.Groups, c.ParamLists())
				if err != nil {
					return fmt.Errorf("%s.groups: %w", at, err)
				}
				if c.public, err = cat.PublicRulesLists(c.ParamLists()); err != nil {
					return fmt.Errorf("%s: %w", at, err)
				}
				c.allowed = rules
			}
		} else if c.Groups != nil || c.Params != nil {
			return fmt.Errorf("%s: groups and params need a catalog", at)
		}
		for j, r := range c.Rules {
			if err := pathmatch.CheckRule(r, nil); err != nil {
				return fmt.Errorf("%s.rules[%d]: %w", at, j, err)
			}
		}
		c.allowed = append(c.allowed, c.Rules...)
	}
	return nil
}

// Placeholders are every placeholder of the policy: GitHub's and each entry's.
func (p *Policy) Placeholders() []string {
	out := []string{p.Placeholder}
	for _, c := range p.Credentials {
		out = append(out, c.Placeholder)
	}
	return out
}
