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
	"slices"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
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

// Version is the one policy version: 1 until devc-sbx's first release.
const Version = 1

// Policy is a loaded, validated and defaulted policy file.
type Policy struct {
	Version     int    `json:"version"`
	Placeholder string `json:"placeholder"`
	GitHub      GitHub `json:"github"`
	Egress      Egress `json:"egress"`
	// Credentials are the service credentials besides GitHub's (credentials.go).
	Credentials []*Credential `json:"credentials"`

	// opts are the options the policy was parsed with.
	opts Options
	// repos keyed by lower-cased "owner/repo": the exact keys.
	repos map[string]*Repo
	// patterns: the "owner/<prefix>*" keys, by their lower-cased prefix ("acme/svc-").
	patterns map[string]*Repo
	// byHost: each credentials host's entry.
	byHost map[string]*Credential
}

// GitHub is the "github" object.
type GitHub struct {
	// Allow are the account-level API groups (catalog/github.json): for requests that name no
	// repo.
	Allow    []string         `json:"allow"`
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
	// Allow are the repo's API groups (catalog/github.json); none: no API access.
	Allow []string `json:"allow"`

	// Name is the repo's name: the key as written in the file ("owner/repo"), or, for an entry
	// Policy.Repo returns through a pattern key, the name as requested.
	Name string `json:"-"`
	// Pattern is the "owner/<prefix>*" key an entry was matched through; "" for an exact key.
	Pattern string `json:"-"`
}

// Label names the repo in refusal and reason text: Name, with the pattern it was matched
// through ("acme/foo (via acme/*)").
func (r *Repo) Label() string {
	if r.Pattern == "" {
		return r.Name
	}
	return r.Name + " (via " + r.Pattern + ")"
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

// The kinds CredentialFor returns.
const (
	CredentialGitHub  = "github"
	CredentialService = "service"
	CredentialNone    = "none"
)

// CredentialFor is the host-first decision: the one credential that may be injected on host h
// (lower-case, no trailing dot), whatever placeholder a request carries. GitHub's token only on
// GitHub's intercepted hosts, a credentials entry's token only on that entry's hosts, nothing
// elsewhere. The entry is returned for CredentialService.
func (p *Policy) CredentialFor(h string) (string, *Credential) {
	if interceptedHosts[h] {
		return CredentialGitHub, nil
	}
	if c := p.byHost[h]; c != nil {
		return CredentialService, c
	}
	return CredentialNone, nil
}

// isCredentialHost reports whether h is one of the credentials entries' hosts.
func (p *Policy) isCredentialHost(h string) bool { return p.byHost[h] != nil }

// Egress is the "egress" object.
type Egress struct {
	Mode    string   `json:"mode"`
	Public  []string `json:"public"`
	Private []string `json:"private"`
	Deny    []string `json:"deny"`

	public, private, deny []hostEntry
}

var (
	// placeholderRe: DEVCSBX_ (devcsbx_ before 2026-12-07) and 40 base62 characters.
	placeholderRe = regexp.MustCompile(`^(?:DEVCSBX|devcsbx)_[0-9A-Za-z]{40}$`)
	// repoNameRe: "owner/repo".
	repoNameRe = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/[A-Za-z0-9._-]+$`)
	// repoKeyRe: a github.repos key, "owner/repo" or "owner/<prefix>*" (one * and only at the
	// end; the prefix may be empty).
	repoKeyRe = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?/(?:[A-Za-z0-9._-]+|[A-Za-z0-9._-]*\*)$`)
)

// Load reads and validates a policy file.
func Load(path string) (*Policy, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(b)
}

// Options change what Parse accepts.
type Options struct {
	// AllowMissingParams lets a catalog-backed credentials entry leave out params (devc-sbx
	// policy --config, before the Jira cloud id is known). Such an entry's rules are not
	// expanded, so the policy is for listing rules (devc-sbx-proxy rules), never for serving.
	AllowMissingParams bool
}

// Parse validates a policy document.
func Parse(b []byte) (*Policy, error) { return ParseWith(b, Options{}) }

// ParseWith validates a policy document with options.
func ParseWith(b []byte, o Options) (*Policy, error) {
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
	if err := checkCredentialKeys(raw["credentials"]); err != nil {
		return nil, err
	}
	if err := checkRules(gh["repos"]); err != nil {
		return nil, err
	}

	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	p := Policy{opts: o}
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
	if p.Version != Version {
		return fmt.Errorf("version %d is not supported (want %d)", p.Version, Version)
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
	gh := catalog.Get(catalog.GitHubCatalog)
	if gh == nil {
		return errors.New("the proxy has no github catalog")
	}
	if p.GitHub.Allow == nil {
		p.GitHub.Allow = []string{}
	}
	if err := checkGroups(p.GitHub.Allow, gh.AccountGroupNames(), "github.allow", "account"); err != nil {
		return err
	}
	p.repos = map[string]*Repo{}
	p.patterns = map[string]*Repo{}
	for name, r := range p.GitHub.Repos {
		if r == nil {
			return fmt.Errorf("github.repos[%q] is null", name)
		}
		if !repoKeyRe.MatchString(name) {
			return fmt.Errorf("github.repos: %q is not owner/repo or owner/<prefix>*", name)
		}
		key := strings.ToLower(name)
		into := p.repos
		if prefix, ok := strings.CutSuffix(key, "*"); ok {
			key, into = prefix, p.patterns
		}
		if _, dup := into[key]; dup {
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
		if r.Allow == nil {
			r.Allow = []string{}
		}
		if err := checkGroups(r.Allow, gh.RepoGroupNames(), fmt.Sprintf("github.repos[%q].allow", name), "repo"); err != nil {
			return err
		}
		into[key] = r
	}
	if err := p.validateEgress(); err != nil {
		return err
	}
	return p.validateCredentials()
}

// checkGroups checks a list of GitHub group names: each one of known, listed once.
func checkGroups(groups, known []string, at, kind string) error {
	seen := map[string]bool{}
	for _, g := range groups {
		if !slices.Contains(known, g) {
			return fmt.Errorf("%s: %q is not a GitHub %s group (%s)", at, g, kind, strings.Join(known, ", "))
		}
		if seen[g] {
			return fmt.Errorf("%s: %q is listed twice", at, g)
		}
		seen[g] = true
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

// Repo returns the listed entry for owner/repo (case-insensitive), or nil: the exact key's, else
// the entry of the pattern key ("owner/<prefix>*") with the longest prefix that starts the name.
// A pattern's entry is returned as a copy with Name set to ownerRepo and Pattern to the key; the
// shared entry is never changed. Entries are never merged: the one chosen is used whole.
func (p *Policy) Repo(ownerRepo string) *Repo {
	lower := strings.ToLower(ownerRepo)
	if r := p.repos[lower]; r != nil {
		return r
	}
	if len(p.patterns) == 0 || !repoNameRe.MatchString(ownerRepo) {
		return nil
	}
	var best *Repo
	bestLen := -1
	for prefix, r := range p.patterns {
		if len(prefix) > bestLen && strings.HasPrefix(lower, prefix) {
			best, bestLen = r, len(prefix)
		}
	}
	if best == nil {
		return nil
	}
	c := *best
	c.Name, c.Pattern = ownerRepo, best.Name
	return &c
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
