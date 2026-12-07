// Package policy loads the resolved policy file (policy.json) that devc-sbx's CLI writes and
// the proxy only reads, and holds the push rule logic built on it.
//
// The file's shape is devc-sbx/schema/policy.schema.json. The loader enforces the same
// constraints by hand (the module has no dependencies): unknown keys, wrong types and bad values
// are errors, never ignored.
package policy

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"
)

// Unlisted values.
const (
	UnlistedRefuse    = "refuse"
	UnlistedAnonymous = "anonymous"
)

// Egress modes.
const (
	EgressOpen      = "open"
	EgressAllowlist = "allowlist"
)

// The policy file versions the loader knows. Version 2 added "anthropic".
const (
	VersionMin = 1
	VersionMax = 2
)

// Anthropic credential headers: where the placeholder, and the real credential, go.
const (
	HeaderBearer = "authorization-bearer" // Authorization: Bearer <token> (a claude setup-token)
	HeaderAPIKey = "x-api-key"            // x-api-key: <key> (a Console API key)
)

// Policy is a loaded, validated and defaulted policy file.
type Policy struct {
	Version     int    `json:"version"`
	Placeholder string `json:"placeholder"`
	GitHub      GitHub `json:"github"`
	Egress      Egress `json:"egress"`
	// Anthropic is the Claude credential's block; nil when the proxy holds no Claude credential.
	Anthropic *Anthropic `json:"anthropic"`

	// repos keyed by lower-cased "owner/repo".
	repos map[string]*Repo
}

// GitHub is the "github" object.
type GitHub struct {
	Repos    map[string]*Repo `json:"repos"`
	Unlisted string           `json:"unlisted"`
}

// Repo is one listed repo's rules.
type Repo struct {
	Read *bool     `json:"read"`
	Push []Rule    `json:"push"`
	Tags []TagRule `json:"tags"`
	// Workflows allows pushes that bring new versions of files under WorkflowPaths.
	Workflows bool `json:"workflows"`

	// Name is the key as written in the file ("owner/repo").
	Name string `json:"-"`
}

// Rule is a branch push rule.
type Rule struct {
	Branch  string `json:"branch"`
	Default bool   `json:"default"`
	Force   bool   `json:"force"`
	Delete  bool   `json:"delete"`
}

// TagRule is a tag push rule.
type TagRule struct {
	Tag    string `json:"tag"`
	Force  bool   `json:"force"`
	Delete bool   `json:"delete"`
}

// Anthropic is the "anthropic" object: the Claude credential's own placeholder, the header it
// travels in, and the only hosts it is swapped on.
type Anthropic struct {
	Placeholder string   `json:"placeholder"`
	Header      string   `json:"header"`
	Hosts       []string `json:"hosts"`
}

// HasHost reports whether h (lower-case, no trailing dot) is one of the credential's hosts.
func (a *Anthropic) HasHost(h string) bool {
	if a == nil {
		return false
	}
	for _, x := range a.Hosts {
		if x == h {
			return true
		}
	}
	return false
}

// CredentialPrefix is the prefix the real credential, and the placeholder, carry for the header.
func (a *Anthropic) CredentialPrefix() string {
	if a.Header == HeaderAPIKey {
		return "sk-ant-api03-"
	}
	return "sk-ant-oat01-"
}

// The credentials CredentialFor names.
const (
	CredentialGitHub    = "github"
	CredentialAnthropic = "anthropic"
	CredentialNone      = "none"
)

// CredentialFor is the host-first decision: the one credential that may be injected on host h
// (lower-case, no trailing dot), whatever placeholder a request carries. GitHub's token only on
// GitHub's intercepted hosts, the Claude credential only on its own hosts, nothing elsewhere.
func (p *Policy) CredentialFor(h string) string {
	switch {
	case interceptedHosts[h]:
		return CredentialGitHub
	case p.IsAnthropicHost(h):
		return CredentialAnthropic
	}
	return CredentialNone
}

// IsAnthropicHost reports whether the proxy swaps the Claude credential on host h.
func (p *Policy) IsAnthropicHost(h string) bool { return p.Anthropic.HasHost(h) }

// Egress is the "egress" object.
type Egress struct {
	Mode    string   `json:"mode"`
	Private string   `json:"private"`
	Allow   []string `json:"allow"`
	Deny    []string `json:"deny"`

	allow, deny []hostEntry
}

var (
	// placeholderRe: DEVCSBX_ (devcsbx_ before 2026-12-07) and 40 base62 characters.
	placeholderRe = regexp.MustCompile(`^(?:DEVCSBX|devcsbx)_[0-9A-Za-z]{40}$`)
	// anthropicPlaceholderRe: the real credential's prefix (Claude Code and pi branch on it), then
	// DEVCSBX_ (or devcsbx_) and 40 base62 characters.
	anthropicPlaceholderRe = regexp.MustCompile(`^sk-ant-(?:oat01|api03)-(?:DEVCSBX|devcsbx)_[0-9A-Za-z]{40}$`)
	// anthropicHostRe: the Claude credential only ever goes to Anthropic's own names.
	anthropicHostRe = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*anthropic\.com$`)
	repoKeyRe       = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/[A-Za-z0-9._-]+$`)
)

// Load reads and validates a policy file.
func Load(path string) (*Policy, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(b)
}

// Parse validates a policy document.
func Parse(b []byte) (*Policy, error) {
	// Required keys are checked on a generic decode first, since a typed decode cannot tell a
	// missing key from a zero value.
	var raw map[string]json.RawMessage
	if err := json.Unmarshal(b, &raw); err != nil {
		return nil, fmt.Errorf("policy: %w", err)
	}
	for _, k := range []string{"version", "placeholder", "github"} {
		if _, ok := raw[k]; !ok {
			return nil, fmt.Errorf("policy: missing %q", k)
		}
	}
	var gh map[string]json.RawMessage
	if err := json.Unmarshal(raw["github"], &gh); err != nil {
		return nil, fmt.Errorf("policy: github: %w", err)
	}
	if _, ok := gh["repos"]; !ok {
		return nil, errors.New(`policy: missing "github.repos"`)
	}
	if e, ok := raw["egress"]; ok {
		var eg map[string]json.RawMessage
		if err := json.Unmarshal(e, &eg); err != nil {
			return nil, fmt.Errorf("policy: egress: %w", err)
		}
		if _, ok := eg["mode"]; !ok {
			return nil, errors.New(`policy: missing "egress.mode"`)
		}
	}
	if a, ok := raw["anthropic"]; ok {
		var an map[string]json.RawMessage
		if err := json.Unmarshal(a, &an); err != nil {
			return nil, fmt.Errorf("policy: anthropic: %w", err)
		}
		if an == nil {
			return nil, errors.New("policy: anthropic: must be an object")
		}
		for _, k := range []string{"placeholder", "header", "hosts"} {
			if _, ok := an[k]; !ok {
				return nil, fmt.Errorf("policy: missing %q", "anthropic."+k)
			}
		}
	}
	if err := checkRules(gh["repos"]); err != nil {
		return nil, err
	}

	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	var p Policy
	if err := dec.Decode(&p); err != nil {
		return nil, fmt.Errorf("policy: %w", err)
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errors.New("policy: trailing data after the JSON object")
	}
	if err := p.validate(); err != nil {
		return nil, fmt.Errorf("policy: %w", err)
	}
	return &p, nil
}

// checkRules checks that each rule object names its "branch" or "tag".
func checkRules(repos json.RawMessage) error {
	var rs map[string]struct {
		Push []map[string]json.RawMessage `json:"push"`
		Tags []map[string]json.RawMessage `json:"tags"`
	}
	if err := json.Unmarshal(repos, &rs); err != nil {
		return fmt.Errorf("policy: github.repos: %w", err)
	}
	for name, r := range rs {
		for i, rule := range r.Push {
			if _, ok := rule["branch"]; !ok {
				return fmt.Errorf("policy: %s: push[%d]: missing \"branch\"", name, i)
			}
		}
		for i, rule := range r.Tags {
			if _, ok := rule["tag"]; !ok {
				return fmt.Errorf("policy: %s: tags[%d]: missing \"tag\"", name, i)
			}
		}
	}
	return nil
}

func (p *Policy) validate() error {
	if p.Version < VersionMin || p.Version > VersionMax {
		return fmt.Errorf("version %d is not supported (want %d to %d)", p.Version, VersionMin, VersionMax)
	}
	if !placeholderRe.MatchString(p.Placeholder) {
		return errors.New("placeholder must be DEVCSBX_ followed by 40 letters and digits")
	}
	switch p.GitHub.Unlisted {
	case "":
		p.GitHub.Unlisted = UnlistedRefuse
	case UnlistedRefuse, UnlistedAnonymous:
	default:
		return fmt.Errorf("github.unlisted %q: want %q or %q", p.GitHub.Unlisted, UnlistedRefuse, UnlistedAnonymous)
	}
	p.repos = map[string]*Repo{}
	for name, r := range p.GitHub.Repos {
		if r == nil {
			return fmt.Errorf("github.repos[%q] is null", name)
		}
		if !repoKeyRe.MatchString(name) {
			return fmt.Errorf("github.repos: %q is not owner/repo", name)
		}
		key := strings.ToLower(name)
		if _, dup := p.repos[key]; dup {
			return fmt.Errorf("github.repos: %q is listed twice (repo names ignore case)", name)
		}
		r.Name = name
		if r.Read == nil {
			t := true
			r.Read = &t
		}
		if r.Push == nil {
			r.Push = []Rule{}
		}
		if r.Tags == nil {
			r.Tags = []TagRule{}
		}
		for i, rule := range r.Push {
			if err := checkPattern(rule.Branch); err != nil {
				return fmt.Errorf("github.repos[%q].push[%d].branch: %w", name, i, err)
			}
			if rule.Default && strings.Contains(rule.Branch, "*") {
				return fmt.Errorf("github.repos[%q].push[%d]: a \"default\": true rule names the branch exactly", name, i)
			}
		}
		for i, rule := range r.Tags {
			if err := checkPattern(rule.Tag); err != nil {
				return fmt.Errorf("github.repos[%q].tags[%d].tag: %w", name, i, err)
			}
		}
		p.repos[key] = r
	}
	if err := p.validateEgress(); err != nil {
		return err
	}
	return p.validateAnthropic()
}

// validateAnthropic checks the "anthropic" block: version 2, its own placeholder whose prefix
// matches the header, and hosts that are Anthropic's, listed once, and not in egress.deny.
func (p *Policy) validateAnthropic() error {
	a := p.Anthropic
	if a == nil {
		return nil
	}
	if p.Version < 2 {
		return errors.New(`"anthropic" needs version 2`)
	}
	if !anthropicPlaceholderRe.MatchString(a.Placeholder) {
		return errors.New("anthropic.placeholder must be sk-ant-oat01- or sk-ant-api03-, then DEVCSBX_ and 40 letters and digits")
	}
	switch a.Header {
	case HeaderBearer, HeaderAPIKey:
	default:
		return fmt.Errorf("anthropic.header %q: want %q or %q", a.Header, HeaderBearer, HeaderAPIKey)
	}
	if !strings.HasPrefix(a.Placeholder, a.CredentialPrefix()) {
		return fmt.Errorf("anthropic.placeholder does not start %s, which header %q needs", a.CredentialPrefix(), a.Header)
	}
	if len(a.Hosts) == 0 {
		return errors.New("anthropic.hosts is empty")
	}
	seen := map[string]bool{}
	for _, h := range a.Hosts {
		if !anthropicHostRe.MatchString(h) {
			return fmt.Errorf("anthropic.hosts: %q is not an anthropic.com host name (lower case)", h)
		}
		if seen[h] {
			return fmt.Errorf("anthropic.hosts: %q is listed twice", h)
		}
		seen[h] = true
		for _, e := range p.Egress.deny {
			if e.matches(h, 443) {
				return fmt.Errorf("anthropic.hosts: %q is also in egress.deny (%q)", h, e.raw)
			}
		}
	}
	return nil
}

// checkPattern rejects an empty pattern and characters git refuses in a ref name.
func checkPattern(s string) error {
	if s == "" {
		return errors.New("empty")
	}
	for _, c := range s {
		if c <= ' ' || c == 0x7f || strings.ContainsRune(`~^:?[\`, c) {
			return fmt.Errorf("%q has a character git does not allow in a ref", s)
		}
	}
	return nil
}

// Repo returns the listed entry for owner/repo (case-insensitive), or nil.
func (p *Policy) Repo(ownerRepo string) *Repo {
	return p.repos[strings.ToLower(ownerRepo)]
}

// CanRead reports whether a listed repo may be fetched with the credential.
func (r *Repo) CanRead() bool { return r.Read == nil || *r.Read }

// CanPush reports whether a listed repo has any push or tag rule.
func (r *Repo) CanPush() bool { return r.CanRead() && (len(r.Push) > 0 || len(r.Tags) > 0) }

// NeedsAncestry reports whether some branch rule could need a fast-forward check, that is,
// whether any branch rule is not force.
func (r *Repo) NeedsAncestry() bool {
	for _, rule := range r.Push {
		if !rule.Force {
			return true
		}
	}
	return false
}
