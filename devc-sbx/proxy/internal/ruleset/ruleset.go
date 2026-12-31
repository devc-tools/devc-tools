// Package ruleset expands a loaded policy into the rules the proxy enforces, written in each
// API's own terms, for devc-sbx-proxy rules (and through it, devc-sbx policy): every catalog
// group with its method and path rules and GraphQL fields, applied or not; each listed repo's
// git rules; the GitHub decisions that are not method and path (checks, their field lists read
// from the walker's own sets); egress. It reads only the policy and the embedded catalogs.
package ruleset

import (
	"sort"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ghapi"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/pathmatch"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// Pseudo-group names: rules that come with a service rather than from a group in its allow.
const (
	// Public is a catalog's public rules (always applied, never with the credential).
	Public = "(public)"
	// OwnRules is a custom service's own method and path rules.
	OwnRules = "(rules)"
	// All is a service whose every request passes (Claude).
	All = "(all)"
)

// Rule kinds.
const (
	KindREST    = "rest"
	KindGraphQL = "graphql"
	KindAny     = "any"
)

// Ruleset is everything the proxy would enforce for one policy.
type Ruleset struct {
	Services []*Service `json:"services"`
	Egress   Egress     `json:"egress"`
}

// Service is one service's rules. GitHub fills Unlisted, Account, Repos and Checks; the others
// Hosts, Auth, Params and Groups.
type Service struct {
	Name       string `json:"name"`
	Configured bool   `json:"configured"`
	// Hosts are the hosts the service's token is swapped on.
	Hosts []string     `json:"hosts,omitempty"`
	Auth  *policy.Auth `json:"auth,omitempty"`
	// Params are the catalog's params: each a value (string), a list of values (gcloud's
	// projects, when the entry lists more than one), or {"pattern": "^…$"} when the policy gives
	// none (not configured, or parsed with AllowMissingParams).
	Params map[string]any `json:"params,omitempty"`
	Groups []*Group       `json:"groups,omitempty"`
	// Kinds are Cloudflare's kinds of resources; its Groups are the account groups only.
	Kinds []*Kind `json:"kinds,omitempty"`

	Unlisted string   `json:"unlisted,omitempty"`
	Account  *Account `json:"account,omitempty"`
	Repos    []*Repo  `json:"repos,omitempty"`
	Checks   []*Check `json:"checks,omitempty"`
}

// Account is GitHub's account-level groups (requests that name no repo).
type Account struct {
	Groups []*Group `json:"groups"`
}

// Repo is one listed repo: its git rules and its groups.
type Repo struct {
	Repo   string   `json:"repo"`
	Git    Git      `json:"git"`
	Groups []*Group `json:"groups"`
}

// Kind is one kind of Cloudflare resource: the listed ones, and the kind's groups (applied: some
// listed resource has it). Paths keep their {param} for the resource.
type Kind struct {
	Kind      string      `json:"kind"`
	Resources []*Resource `json:"resources"`
	Groups    []*Group    `json:"groups"`
}

// Resource is a listed Cloudflare resource (or "<prefix>*") and its groups' names.
type Resource struct {
	Key   string   `json:"key"`
	Allow []string `json:"allow"`
}

// Git is a repo's git rules on github.com.
type Git struct {
	Fetch     bool             `json:"fetch"`
	Push      []policy.Rule    `json:"push"`
	Tags      []policy.TagRule `json:"tags"`
	Workflows bool             `json:"workflows"`
	// Web: the repo's github.com pages, without the token.
	Web bool `json:"web"`
}

// Group is one catalog group (or pseudo-group) and its rules.
type Group struct {
	Name        string `json:"name"`
	Applied     bool   `json:"applied"`
	Description string `json:"description,omitempty"`
	Note        string `json:"note,omitempty"`
	// Token is false for rules that never carry the credential ((public)); absent otherwise.
	Token *bool   `json:"token,omitempty"`
	Rules []*Rule `json:"rules"`
}

// Rule is one rule: REST (methods and one path), GraphQL (an operation's top-level fields) or
// any request.
type Rule struct {
	Kind     string   `json:"kind"`
	Methods  []string `json:"methods,omitempty"`
	Path     string   `json:"path,omitempty"`
	Wildcard bool     `json:"wildcard,omitempty"`

	Operation string   `json:"operation,omitempty"`
	Fields    []string `json:"fields,omitempty"`
	// Subject: for a mutation, the node types the object it names may be ([]: the repository).
	Subject   *[]string `json:"subject,omitempty"`
	Condition string    `json:"condition,omitempty"`
}

// Check is a decision that is not a method-and-path rule, with the field list it uses.
type Check struct {
	Name   string   `json:"name"`
	Rule   string   `json:"rule"`
	Fields []string `json:"fields,omitempty"`
}

// Egress is what the sandbox may reach besides the services, without a credential.
type Egress struct {
	// Any: every host (egress "*").
	Any     bool     `json:"any"`
	Public  []string `json:"public"`
	Private []string `json:"private"`
	Deny    []string `json:"deny"`
}

// Build expands p. A catalog-backed entry without params (policy.Options.AllowMissingParams)
// keeps its {param} segments and lists the params' patterns.
func Build(p *policy.Policy) *Ruleset {
	rs := &Ruleset{Services: []*Service{github(p)}}
	byCatalog := map[string]bool{}
	var claude *Service
	var others []*Service
	for _, c := range p.Credentials {
		s := credentialService(c)
		if c.Cloudflare != nil {
			byCatalog[catalog.CloudflareCatalog] = true
		}
		if c.Catalog != "" {
			byCatalog[c.Catalog] = true
		}
		if c.Service == "claude" && c.Catalog == "" {
			claude = s
			continue
		}
		others = append(others, s)
	}
	if claude == nil {
		claude = &Service{Name: "claude"}
	}
	rs.Services = append(rs.Services, claude)
	// Built-in catalogs no entry uses: listed, not configured, so what they could allow shows.
	for _, name := range catalog.Names() {
		if name == catalog.GitHubCatalog || byCatalog[name] {
			continue
		}
		cat := catalog.Get(name)
		if name == catalog.CloudflareCatalog {
			s := &Service{Name: name}
			cloudflare(s, nil)
			rs.Services = append(rs.Services, s)
			continue
		}
		rs.Services = append(rs.Services, &Service{
			Name: name, Params: paramPatterns(cat, nil), Groups: catalogGroups(cat, nil, nil, nil),
		})
	}
	rs.Services = append(rs.Services, others...)
	sortServices(rs.Services)

	eg := p.Egress
	rs.Egress = Egress{
		Any: eg.Mode == policy.EgressOpen, Public: nonNil(eg.Public), Private: nonNil(eg.Private),
		Deny: nonNil(eg.Deny),
	}
	return rs
}

// sortServices: github, claude, the built-in catalogs' services (gcloud, jira) by name, then the
// rest in policy order.
func sortServices(s []*Service) {
	rank := func(x *Service) int {
		switch {
		case x.Name == "github":
			return 0
		case x.Name == "claude":
			return 1
		case catalog.Get(x.Name) != nil:
			return 2
		}
		return 3
	}
	sort.SliceStable(s, func(i, j int) bool {
		ri, rj := rank(s[i]), rank(s[j])
		if ri == 2 && rj == 2 {
			return s[i].Name < s[j].Name
		}
		return ri < rj
	})
}

func nonNil(l []string) []string {
	if l == nil {
		return []string{}
	}
	return append([]string{}, l...)
}

// credentialService is one credentials entry's service.
func credentialService(c *policy.Credential) *Service {
	auth := c.Auth
	s := &Service{Name: c.Service, Configured: true, Hosts: append([]string{}, c.Hosts...), Auth: &auth}
	if c.Cloudflare != nil {
		cloudflare(s, c.Cloudflare)
		return s
	}
	if c.Catalog != "" {
		cat := catalog.Get(c.Catalog)
		s.Params = paramPatterns(cat, c.ParamLists())
		needed := map[string]bool{}
		for _, p := range cat.RequiredParams(c.Groups) {
			needed[p] = true
		}
		for p := range s.Params {
			// Left out because no group of the entry needs it, not because it is still to come.
			if _, given := c.Params[p]; !given && !needed[p] {
				delete(s.Params, p)
			}
		}
		applied := map[string]bool{}
		for _, g := range c.Groups {
			applied[g] = true
		}
		s.Groups = catalogGroups(cat, applied, c.ParamLists(), nil)
	}
	if len(c.Rules) > 0 {
		name := OwnRules
		if c.Service == "claude" && c.Catalog == "" {
			name = All
		}
		g := &Group{Name: name, Applied: true}
		for _, r := range c.Rules {
			if name == All && isAny(r) {
				g.Rules = append(g.Rules, &Rule{Kind: KindAny})
				continue
			}
			g.Rules = append(g.Rules, restRules(r, nil)...)
		}
		s.Groups = append(s.Groups, g)
	}
	return s
}

// cloudflare fills the Cloudflare service: the account groups, each kind with its listed
// resources, and the checks. cf is nil when it is not configured.
func cloudflare(s *Service, cf *policy.Cloudflare) {
	cat := catalog.Get(catalog.CloudflareCatalog)
	values := map[string][]string{}
	if cf == nil {
		cf = &policy.Cloudflare{}
	} else {
		s.Params = map[string]any{"account": cf.Account}
		values["account"] = []string{cf.Account}
	}
	applied := map[string]bool{}
	for _, g := range cf.Allow {
		applied[g] = true
	}
	s.Groups = catalogGroups(cat, applied, values, func(g string) bool { return cat.Kind[g] == "" })
	for _, kind := range catalog.CloudflareKinds {
		k := &Kind{Kind: kind, Resources: []*Resource{}}
		applied := map[string]bool{}
		for key, groups := range cf.Resources[kind] {
			k.Resources = append(k.Resources, &Resource{Key: key, Allow: nonNil(groups)})
			for _, g := range groups {
				applied[g] = true
			}
		}
		sort.Slice(k.Resources, func(i, j int) bool { return k.Resources[i].Key < k.Resources[j].Key })
		k.Groups = catalogGroups(cat, applied, values, func(g string) bool { return cat.Kind[g] == kind })
		s.Kinds = append(s.Kinds, k)
	}
	s.Checks = []*Check{
		{Name: "resources", Rule: "a request passes only when the resource it names is listed with the group; an ID (KV, D1, queues) is looked up with your token first"},
		{Name: "bindings", Rule: "a deploy may bind only listed resources (one listed with no groups too); a binding type the proxy cannot check is refused"},
		{Name: "listed lookups", Rule: "a listed bucket's, database's or queue's own details pass without a group: a deploy looks them up"},
		{Name: "data loss", Rule: "a deploy that deletes a Durable Object class needs worker.delete too; a forced worker delete is always refused"},
		{Name: "domains", Rule: "zones, DNS, routes and custom domains are always refused"},
	}
}

// isAny: every method on every path.
func isAny(r pathmatch.Rule) bool {
	return len(r.Methods) == 1 && r.Methods[0] == "*" && len(r.Paths) == 1 && r.Paths[0] == "/**"
}

// paramPatterns: each catalog param's value, or its pattern when the policy gives none.
func paramPatterns(cat *catalog.Catalog, values map[string][]string) map[string]any {
	if len(cat.Params) == 0 {
		return nil
	}
	out := map[string]any{}
	for name, re := range cat.Params {
		if v, ok := values[name]; ok && len(v) == 1 {
			out[name] = v[0]
		} else if ok {
			out[name] = append([]string{}, v...)
		} else {
			out[name] = map[string]string{"pattern": re.String()}
		}
	}
	return out
}

// catalogGroups: the catalog's public rules as (public), then its groups in the file's order
// (only those keep says yes to, when keep is non-nil), their params filled where values has them.
func catalogGroups(cat *catalog.Catalog, applied map[string]bool, values map[string][]string, keep func(string) bool) []*Group {
	var out []*Group
	if len(cat.Public) > 0 {
		no := false
		g := &Group{Name: Public, Applied: true, Token: &no}
		for _, r := range cat.Public {
			g.Rules = append(g.Rules, restRules(r, values)...)
		}
		out = append(out, g)
	}
	for _, name := range cat.Order {
		if keep != nil && !keep(name) {
			continue
		}
		g := &Group{Name: name, Applied: applied[name], Description: cat.Descriptions[name], Note: cat.Notes[name], Rules: []*Rule{}}
		for _, r := range cat.Groups[name] {
			g.Rules = append(g.Rules, restRules(r, values)...)
		}
		g.Rules = append(g.Rules, graphQLRules(cat.GraphQL[name], cat.Account[name])...)
		out = append(out, g)
	}
	return out
}

// restRules: one rule per path (and per value of a param with several), {param} segments
// filled where values has them; a rule with a check carries the check's line as its condition.
func restRules(r pathmatch.Rule, values map[string][]string) []*Rule {
	out := make([]*Rule, 0, len(r.Paths))
	for _, p := range r.Paths {
		for _, f := range fillSome(p, values) {
			out = append(out, &Rule{
				Kind: KindREST, Methods: append([]string{}, r.Methods...), Path: f,
				Wildcard: strings.Contains(f, "*"), Condition: catalog.Checks[r.Check],
			})
		}
	}
	return out
}

// fillSome fills the {param} segments values has values for (one path per combination) and
// keeps the others.
func fillSome(p string, values map[string][]string) []string {
	known := map[string][]string{}
	for _, s := range strings.Split(p, "/") {
		if strings.HasPrefix(s, "{") && strings.HasSuffix(s, "}") {
			name := s[1 : len(s)-1]
			if v := values[name]; len(v) > 0 {
				known[name] = v
			} else {
				known[name] = []string{s}
			}
		}
	}
	out, err := catalog.FillAll(p, known)
	if err != nil {
		return []string{p}
	}
	return out
}

// graphQLRules: a group's query fields (viewer and, in a repo group, search with their
// conditions) and its mutations, one rule per set of subject types.
func graphQLRules(q *catalog.GraphQL, account bool) []*Rule {
	if q == nil {
		return nil
	}
	var out []*Rule
	var plain []string
	for _, f := range q.Query {
		switch {
		case f == "viewer":
			out = append(out, &Rule{Kind: KindGraphQL, Operation: "query", Fields: []string{f}, Condition: "identity fields only"})
		case f == "search" && !account:
			out = append(out, &Rule{Kind: KindGraphQL, Operation: "query", Fields: []string{f}, Condition: "repo: qualifiers within listed repos"})
		default:
			plain = append(plain, f)
		}
	}
	if len(plain) > 0 {
		out = append([]*Rule{{Kind: KindGraphQL, Operation: "query", Fields: plain}}, out...)
	}
	bySubject := map[string][]string{}
	var keys []string
	for m, kinds := range q.Mutation {
		k := strings.Join(kinds, ",")
		if _, ok := bySubject[k]; !ok {
			keys = append(keys, k)
		}
		bySubject[k] = append(bySubject[k], m)
	}
	sort.Strings(keys)
	for _, k := range keys {
		fields := bySubject[k]
		sort.Strings(fields)
		subject := []string{}
		if k != "" {
			subject = strings.Split(k, ",")
		}
		out = append(out, &Rule{Kind: KindGraphQL, Operation: "mutation", Fields: fields, Subject: &subject})
	}
	return out
}

// github is GitHub's service: the account groups, each listed repo's git rules and groups, and
// the checks.
func github(p *policy.Policy) *Service {
	cat := catalog.Get(catalog.GitHubCatalog)
	s := &Service{
		Name: "github", Configured: true, Unlisted: p.GitHub.Unlisted,
		Hosts: []string{"api.github.com", "uploads.github.com", "github.com"},
	}
	accountApplied := map[string]bool{}
	for _, g := range p.GitHub.Allow {
		accountApplied[g] = true
	}
	s.Account = &Account{Groups: catalogGroups(cat, accountApplied, nil, func(g string) bool { return cat.Account[g] })}
	names := make([]string, 0, len(p.GitHub.Repos))
	for n := range p.GitHub.Repos {
		names = append(names, n)
	}
	sort.Slice(names, func(i, j int) bool { return strings.ToLower(names[i]) < strings.ToLower(names[j]) })
	for _, n := range names {
		r := p.GitHub.Repos[n]
		owner, repo, _ := strings.Cut(n, "/")
		applied := map[string]bool{}
		for _, g := range r.Allow {
			applied[g] = true
		}
		s.Repos = append(s.Repos, &Repo{
			Repo: n,
			Git: Git{
				Fetch: r.Read == nil || *r.Read, Push: nonNilRules(r.Push), Tags: nonNilTags(r.Tags),
				Workflows: r.Workflows, Web: true,
			},
			Groups: catalogGroups(cat, applied, map[string][]string{"owner": {owner}, "repo": {repo}}, func(g string) bool { return !cat.Account[g] }),
		})
	}
	f := ghapi.WalkerFields()
	s.Checks = []*Check{
		{Name: "always", Rule: "GraphQL query fields any request may ask for", Fields: f.Always},
		{Name: "viewer", Rule: "GraphQL viewer: with user.read or any group on a listed repo; only these fields", Fields: f.Viewer},
		{Name: "node ids", Rule: "node, nodes and mutations: every id is looked up with your token and must be an object of a listed repo with the group"},
		{Name: "in-repo reads", Rule: "below a top-level field, these object fields stay in the repo: any field below them passes", Fields: f.InRepoEdges},
		{Name: "nested reads", Rule: "below any other object field (it may leave the repo), only these fields", Fields: f.ForeignLeaves},
		{Name: "search scope", Rule: "a search passes with repo.read when its repo: qualifiers name only listed repos (no org:, user:, owner:, -repo:, OR, NOT or parentheses); otherwise it needs search.read"},
		{Name: "ref writes", Rule: "an API write that changes a ref passes only when the same push would: merges (to the base), ref deletes, a release creating its tag; other ref-changing REST writes are refused"},
	}
	return s
}

func nonNilRules(l []policy.Rule) []policy.Rule {
	if l == nil {
		return []policy.Rule{}
	}
	return l
}

func nonNilTags(l []policy.TagRule) []policy.TagRule {
	if l == nil {
		return []policy.TagRule{}
	}
	return l
}
