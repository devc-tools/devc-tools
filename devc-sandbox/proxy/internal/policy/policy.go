// Package policy loads the resolved policy file (policy.json) that devc-sandbox's CLI writes and
// the proxy only reads, and holds the push rule logic built on it.
//
// The file's shape is devc-sandbox/schema/policy.schema.json. The loader enforces the same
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

// Policy is a loaded, validated and defaulted policy file.
type Policy struct {
	Version     int    `json:"version"`
	Placeholder string `json:"placeholder"`
	GitHub      GitHub `json:"github"`
	Egress      Egress `json:"egress"`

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

// Egress is the "egress" object.
type Egress struct {
	Mode  string   `json:"mode"`
	Allow []string `json:"allow"`
}

var (
	placeholderRe = regexp.MustCompile(`^devcsbx_[0-9A-Za-z]{40}$`)
	repoKeyRe     = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/[A-Za-z0-9._-]+$`)
	hostRe        = regexp.MustCompile(`^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$`)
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
	if p.Version != 1 {
		return fmt.Errorf("version %d is not supported (want 1)", p.Version)
	}
	if !placeholderRe.MatchString(p.Placeholder) {
		return errors.New("placeholder must be devcsbx_ followed by 40 letters and digits")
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
	switch p.Egress.Mode {
	case "":
		p.Egress.Mode = EgressOpen
	case EgressOpen, EgressAllowlist:
	default:
		return fmt.Errorf("egress.mode %q: want %q or %q", p.Egress.Mode, EgressOpen, EgressAllowlist)
	}
	if p.Egress.Allow == nil {
		p.Egress.Allow = []string{}
	}
	for i, h := range p.Egress.Allow {
		if !hostRe.MatchString(h) {
			return fmt.Errorf("egress.allow[%d] %q: want a lower-case host name or *.suffix", i, h)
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

// HostAllowed reports whether egress to host (lower-case, no port) is allowed by the egress
// settings. The GitHub hosts are handled by the caller.
func (p *Policy) HostAllowed(host string) bool {
	if p.Egress.Mode == EgressOpen {
		return true
	}
	switch host {
	case "objects.githubusercontent.com", "codeload.github.com", "raw.githubusercontent.com":
		return true
	}
	for _, a := range p.Egress.Allow {
		if suffix, ok := strings.CutPrefix(a, "*"); ok {
			if strings.HasSuffix(host, suffix) && len(host) > len(suffix) {
				return true
			}
		} else if host == a {
			return true
		}
	}
	return false
}
