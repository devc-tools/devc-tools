// Package catalog holds the built-in services' group catalogs: one JSON file per catalog
// (jira.json, github.json), embedded in the proxy and read by the CLI too (to refuse an unknown
// group name). A catalog names its params (each with the pattern a value must match), its groups
// (a name, noun.verb, and its method and path rules, with {param} segments) and its public rules
// (passing on the entry's hosts whatever the groups, never with the credential), a one-line
// description of every group and an optional scope note for broad ones (both shown by devc-sbx
// policy; never read by matching).
//
// GitHub's catalog (and only it) writes a group as an object: { "account"?: true, "rest"?:
// [rules], "graphql"?: { "query"?: [fields], "mutation"?: { field: [node types] } } }. An
// account group is for requests naming no repo (services.github.allow); the others are per repo,
// and their REST paths start /repos/{owner}/{repo}. In any catalog's paths, {n} and {name} stand
// for one segment and a final {path} for the rest (the matcher's * and /**).
//
// Cloudflare's catalog (and only it) writes a group as { "kind"?: one of CloudflareKinds,
// "rules": [rules] }: a group with a kind is for the listed resources of that kind, one without
// for requests naming none (services.cloudflare.allow). internal/cfapi judges by it.
//
// A rule in a rule-list group (not github's, not a public rule) may name a "check": one of
// Checks, a further judgement the proxy makes on a request the rule matches (its query, headers
// and body). Without its check passing, such a rule allows nothing.
//
// A param's value is one string or, for an entry that lists several (gcloud's projects), a list:
// a rule naming that param expands into one rule per value. An entry must give the params the
// rules of its groups (and the public rules) name, and may leave out the others.
//
// A path may start with a host instead of "/": it holds on that host only. The host is written
// out, or is the start of a leading {param}'s value (gcloud's {artifact}, a whole
// host/project/repo): only such a param's values may hold a "/".
//
// Not a JSON Schema file: Load checks every catalog, and a test loads them all.
package catalog

import (
	"bytes"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"path"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/pathmatch"
)

//go:embed *.json
var files embed.FS

// Catalog is one loaded and checked catalog.
type Catalog struct {
	Name   string
	Params map[string]*regexp.Regexp
	// HostParams are the params a path starts with: their values start with a host.
	HostParams map[string]bool
	Public     []pathmatch.Rule
	// Groups are each group's method and path rules ({n}, {name} and {path} mapped to the
	// matcher's patterns); a GitHub group with GraphQL only has none.
	Groups map[string][]pathmatch.Rule
	// Account: the GitHub groups for requests that name no repo (services.github.allow).
	Account map[string]bool
	// GraphQL: each GitHub group's GraphQL fields.
	GraphQL map[string]*GraphQL
	// Kind: each Cloudflare resource group's kind (an account group has none).
	Kind map[string]string
	// Order is the group names in the file's order (devc-sbx-proxy rules lists them so).
	Order []string
	// Descriptions and Notes are each group's lines for people (devc-sbx policy); matching never
	// reads them. A note, optional, says what a broad group reaches that its name does not.
	Descriptions map[string]string
	Notes        map[string]string
}

// GraphQL is a GitHub group's GraphQL part: the query fields it allows (their meaning is the
// proxy's, see QueryFields) and the mutations, each with the node types its subject must
// resolve to (none: the subject is the repository itself, as in createIssue).
type GraphQL struct {
	Query    []string            `json:"query"`
	Mutation map[string][]string `json:"mutation"`
}

// githubGroup is a GitHub group's object form.
type githubGroup struct {
	Account bool             `json:"account"`
	REST    []pathmatch.Rule `json:"rest"`
	GraphQL *GraphQL         `json:"graphql"`
}

// cloudflareGroup is a Cloudflare group's object form.
type cloudflareGroup struct {
	Kind  string           `json:"kind"`
	Rules []pathmatch.Rule `json:"rules"`
}

type raw struct {
	Params map[string]string          `json:"params"`
	Public []pathmatch.Rule           `json:"public"`
	Groups map[string]json.RawMessage `json:"groups"`
	// Descriptions are each group's one line for people (devc-sbx policy); matching never
	// reads them.
	Descriptions map[string]string `json:"descriptions"`
	// Notes, optional, are scope warnings for broad groups (devc-sbx policy's ⚠ lines).
	Notes map[string]string `json:"notes"`
}

// keyOrder records an object's keys in the document's order.
type keyOrder []string

func (k *keyOrder) UnmarshalJSON(b []byte) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	if _, err := dec.Token(); err != nil {
		return err
	}
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return err
		}
		*k = append(*k, t.(string))
		var skip json.RawMessage
		if err := dec.Decode(&skip); err != nil {
			return err
		}
	}
	return nil
}

// GitHubCatalog is the one catalog whose groups may be objects (REST and GraphQL).
const GitHubCatalog = "github"

// CloudflareCatalog is the one catalog whose groups are { "kind"?, "rules" } objects.
const CloudflareCatalog = "cloudflare"

// The kinds of Cloudflare resource a config lists.
const (
	KindWorkers = "workers"
	KindKV      = "kv"
	KindD1      = "d1"
	KindR2      = "r2"
	KindQueues  = "queues"
	KindPages   = "pages"
)

// CloudflareKinds are the kinds, in the order they are shown.
var CloudflareKinds = []string{KindWorkers, KindKV, KindD1, KindR2, KindQueues, KindPages}

// CloudflareParams: the path param that names a resource of each kind.
var CloudflareParams = map[string]string{
	KindWorkers: "script", KindKV: "namespace", KindD1: "database",
	KindR2: "bucket", KindQueues: "queue", KindPages: "project",
}

// QueryFields are the GraphQL query fields a GitHub group may list: account groups viewer and
// search, repo groups repository, node, nodes and search (search scoped by repo: qualifiers).
var QueryFields = map[string]bool{"viewer": true, "search": true, "repository": true, "node": true, "nodes": true}

// accountQueryFields are the query fields an account group may list.
var accountQueryFields = map[string]bool{"viewer": true, "search": true}

// RefMutations are the GraphQL mutations that change a git ref. Only the two whose ref change
// the proxy checks (as a push to the PR's base) may be in a group; the others never are.
var RefMutations = map[string]bool{
	"mergePullRequest": true, "enablePullRequestAutoMerge": true,
	"createRef": true, "updateRef": true, "updateRefs": true, "deleteRef": true,
	"createCommitOnBranch": true, "mergeBranch": true, "updatePullRequestBranch": true,
	"revertPullRequest": true, "enqueuePullRequest": true, "createLinkedBranch": true,
	"cloneTemplateRepository": true,
}

// CheckedRefMutations are the ref-changing mutations the proxy checks against the push rules.
var CheckedRefMutations = map[string]bool{"mergePullRequest": true, "enablePullRequestAutoMerge": true}

// Check names.
const (
	// CheckJiraIssueEdit: Jira's REST edit (PUT /rest/api/3/issue/<key>) on an issue key or id,
	// its body only "fields" and "update", neither naming comment, worklog, issuelinks or
	// attachment; no screen-security override. The proxy's policy package runs it.
	CheckJiraIssueEdit = "jira-issue-edit"
	// CheckJiraIssueCreate: Jira's REST create (POST /rest/api/3/issue), its body as
	// CheckJiraIssueEdit's (so no transition, properties or historyMetadata).
	CheckJiraIssueCreate = "jira-issue-create"
	// CheckJiraIssueTransition: Jira's REST transition (POST /rest/api/3/issue/<key>/transitions)
	// on an issue key or id, its body only a transition id and, optionally, fields.resolution
	// (which Jira's history records).
	CheckJiraIssueTransition = "jira-issue-transition"
	// CheckJiraIssueLink: Jira's REST link (POST /rest/api/3/issueLink), its body only the type
	// and the two issues: the comment it may carry is comment.add's.
	CheckJiraIssueLink = "jira-issue-link"
	// CheckJiraIssueKey: a path whose segment after /rest/api/3/issue/ is an issue key or id, so
	// /issue/*/assignee is not /issue/properties/assignee. The body is not judged.
	CheckJiraIssueKey = "jira-issue-key"
	// CheckGcloudLoggingEntriesList: Logging's entries:list with a body naming only the entry's
	// projects (or log views in them) in resourceNames; no organization, folder or billing
	// account, no other key. The proxy's policy package runs it.
	CheckGcloudLoggingEntriesList = "gcloud-logging-entries-list"
	// CheckGcloudArtifactsRead: a package read with no method override and no body, so nothing
	// upstream takes it for a publish.
	CheckGcloudArtifactsRead = "gcloud-artifacts-read"

	// The Cloudflare checks are run by internal/cfapi, never by the policy package.

	// CheckCloudflareWorkerUpload: a worker upload whose metadata names only listed resources, and
	// deletes a Durable Object class only with worker.delete.
	CheckCloudflareWorkerUpload = "cloudflare-worker-upload"
	// CheckCloudflareScriptSettings: a worker's script settings, naming only listed workers.
	CheckCloudflareScriptSettings = "cloudflare-script-settings"
	// CheckCloudflareSecret: a body that sets or removes secrets and nothing else.
	CheckCloudflareSecret = "cloudflare-secret"
	// CheckCloudflareWorkerDelete: a delete that does not force past Cloudflare's in-use check.
	CheckCloudflareWorkerDelete = "cloudflare-worker-delete"
	// CheckCloudflareCreate: a create whose new name is listed, with the kind's create group.
	CheckCloudflareCreate = "cloudflare-create"
	// CheckCloudflareConsumer: a queue consumer naming only a listed worker and queue.
	CheckCloudflareConsumer = "cloudflare-consumer"
	// CheckCloudflarePagesDeploy: a Pages deployment whose functions bind only listed resources.
	CheckCloudflarePagesDeploy = "cloudflare-pages-deploy"
	// CheckCloudflarePagesSecret: a project change that sets or removes secrets and nothing else.
	CheckCloudflarePagesSecret = "cloudflare-pages-secret"
	// CheckCloudflareUploadToken: an asset upload with a token Cloudflare gave this sandbox for it.
	CheckCloudflareUploadToken = "cloudflare-upload-token"
)

// Checks are the checks a catalog rule may name, each with its one line for people (devc-sbx
// policy prints it after the rule's path).
var Checks = map[string]string{
	CheckJiraIssueEdit:            "fields and update only; no comment, worklog, issuelinks or attachment; issue key or id",
	CheckJiraIssueCreate:          "fields and update only; no comment, worklog, issuelinks or attachment",
	CheckJiraIssueTransition:      "transition id and fields.resolution only; issue key or id",
	CheckJiraIssueLink:            "type, inwardIssue and outwardIssue only; no comment",
	CheckJiraIssueKey:             "issue key or id",
	CheckGcloudLoggingEntriesList: "only the listed projects; no organizations, folders or billing accounts",
	CheckGcloudArtifactsRead:      "the listed repositories only; no publishing",
	CheckCloudflareWorkerUpload:   "bindings to listed resources only; deleting a Durable Object class needs worker.delete",
	CheckCloudflareScriptSettings: "tail consumers: listed workers only",
	CheckCloudflareSecret:         "secrets only, no other binding",
	CheckCloudflareWorkerDelete:   "never with force",
	CheckCloudflareCreate:         "the new name must be listed",
	CheckCloudflareConsumer:       "a listed worker, and a listed dead letter queue",
	CheckCloudflarePagesDeploy:    "bindings to listed resources only",
	CheckCloudflarePagesSecret:    "secrets only, no other setting",
	CheckCloudflareUploadToken:    "only with the upload token Cloudflare issued for it",
}

// builtinSegments map a catalog path's readable segments to the matcher's patterns.
var builtinSegments = map[string]string{"{n}": "*", "{name}": "*", "{path}": "**"}

var (
	nameRe  = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)
	paramRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]*$`)
	groupRe = regexp.MustCompile(`^[a-z][a-z0-9]*\.[a-z]+$`)
	identRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

var (
	all     map[string]*Catalog
	loadErr error
)

func init() { all, loadErr = loadAll() }

func loadAll() (map[string]*Catalog, error) {
	entries, err := files.ReadDir(".")
	if err != nil {
		return nil, err
	}
	out := map[string]*Catalog{}
	for _, e := range entries {
		b, err := files.ReadFile(e.Name())
		if err != nil {
			return nil, err
		}
		c, err := Parse(strings.TrimSuffix(e.Name(), path.Ext(e.Name())), b)
		if err != nil {
			return nil, err
		}
		out[c.Name] = c
	}
	return out, nil
}

// Err is the error loading the embedded catalogs, if any (a test makes sure there is none).
func Err() error { return loadErr }

// Get returns the embedded catalog name, or nil.
func Get(name string) *Catalog { return all[name] }

// Names are the embedded catalogs' names, sorted.
func Names() []string {
	out := make([]string, 0, len(all))
	for n := range all {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

// Parse checks one catalog file: no unknown keys; param names and patterns that compile; group
// names noun.verb; every rule well formed, its {param} segments naming a declared param. Only
// the github catalog may write a group as an object (see the package doc).
func Parse(name string, b []byte) (*Catalog, error) {
	if !nameRe.MatchString(name) {
		return nil, fmt.Errorf("catalog %q: not a catalog name", name)
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	var r raw
	if err := dec.Decode(&r); err != nil {
		return nil, fmt.Errorf("catalog %s: %w", name, err)
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, fmt.Errorf("catalog %s: trailing data", name)
	}
	c := &Catalog{
		Name: name, Params: map[string]*regexp.Regexp{}, HostParams: map[string]bool{}, Groups: map[string][]pathmatch.Rule{},
		Account: map[string]bool{}, GraphQL: map[string]*GraphQL{}, Kind: map[string]string{},
		Descriptions: r.Descriptions, Notes: r.Notes,
	}
	var order struct {
		Groups keyOrder `json:"groups"`
	}
	if err := json.Unmarshal(b, &order); err != nil {
		return nil, fmt.Errorf("catalog %s: %w", name, err)
	}
	c.Order = order.Groups
	if c.Notes == nil {
		c.Notes = map[string]string{}
	}
	names := map[string]bool{}
	for p, pat := range r.Params {
		if !paramRe.MatchString(p) {
			return nil, fmt.Errorf("catalog %s: param %q: not a param name", name, p)
		}
		if _, builtin := builtinSegments["{"+p+"}"]; builtin {
			return nil, fmt.Errorf("catalog %s: param %q: {%s} is a built-in segment", name, p, p)
		}
		if !strings.HasPrefix(pat, "^") || !strings.HasSuffix(pat, "$") {
			return nil, fmt.Errorf("catalog %s: param %q: the pattern must be anchored (^…$)", name, p)
		}
		re, err := regexp.Compile(pat)
		if err != nil {
			return nil, fmt.Errorf("catalog %s: param %q: %w", name, p, err)
		}
		c.Params[p] = re
		names[p] = true
	}
	var err error
	if c.Public, err = mapRules(r.Public, names); err != nil {
		return nil, fmt.Errorf("catalog %s: public: %w", name, err)
	}
	for i, rule := range c.Public {
		if rule.Check != "" {
			return nil, fmt.Errorf("catalog %s: public: [%d]: a public rule has no check", name, i)
		}
	}
	for _, rule := range c.Public {
		c.noteHostParams(rule)
	}
	if len(r.Groups) == 0 {
		return nil, fmt.Errorf("catalog %s: no groups", name)
	}
	for g, rawGroup := range r.Groups {
		if !groupRe.MatchString(g) {
			return nil, fmt.Errorf("catalog %s: group %q is not noun.verb (lower-case letters)", name, g)
		}
		if err := c.parseGroup(g, rawGroup, names); err != nil {
			return nil, fmt.Errorf("catalog %s: group %s: %w", name, g, err)
		}
	}
	for _, rules := range c.Groups {
		for _, rule := range rules {
			c.noteHostParams(rule)
		}
	}
	if err := checkDescriptions(r.Groups, r.Descriptions); err != nil {
		return nil, fmt.Errorf("catalog %s: %w", name, err)
	}
	if err := checkNotes(r.Groups, r.Notes); err != nil {
		return nil, fmt.Errorf("catalog %s: %w", name, err)
	}
	return c, nil
}

// noteHostParams records the params rule's paths start with.
func (c *Catalog) noteHostParams(rule pathmatch.Rule) {
	for _, p := range rule.Paths {
		if lead, _, _ := strings.Cut(p, "/"); strings.HasPrefix(lead, "{") {
			c.HostParams[strings.Trim(lead, "{}")] = true
		}
	}
}

// maxNote is the longest a group's note may be, in characters.
const maxNote = 50

// checkNotes: every note names a group and is one line of at most maxNote characters, starting
// with a lower-case letter, with no final period. A group needs no note.
func checkNotes(groups map[string]json.RawMessage, notes map[string]string) error {
	for g, n := range notes {
		switch {
		case groups[g] == nil:
			return fmt.Errorf("note %q names no group", g)
		case n == "" || strings.ContainsAny(n, "\r\n"):
			return fmt.Errorf("note of %s: must be one non-empty line", g)
		case utf8.RuneCountInString(n) > maxNote:
			return fmt.Errorf("note of %s: longer than %d characters", g, maxNote)
		case !unicode.IsLower([]rune(n)[0]):
			return fmt.Errorf("note of %s: must start with a lower-case letter", g)
		case strings.HasSuffix(n, "."):
			return fmt.Errorf("note of %s: no final period", g)
		}
	}
	return nil
}

// maxDescription is the longest a group's description may be, in characters.
const maxDescription = 70

// checkDescriptions: exactly the catalog's groups have a description, each one line of at most
// maxDescription characters, starting with a lower-case letter, with no final period.
func checkDescriptions(groups map[string]json.RawMessage, desc map[string]string) error {
	for g := range groups {
		if _, ok := desc[g]; !ok {
			return fmt.Errorf("group %s has no description", g)
		}
	}
	for g, d := range desc {
		switch {
		case groups[g] == nil:
			return fmt.Errorf("description %q names no group", g)
		case d == "" || strings.ContainsAny(d, "\r\n"):
			return fmt.Errorf("description of %s: must be one non-empty line", g)
		case utf8.RuneCountInString(d) > maxDescription:
			return fmt.Errorf("description of %s: longer than %d characters", g, maxDescription)
		case !unicode.IsLower([]rune(d)[0]):
			return fmt.Errorf("description of %s: must start with a lower-case letter", g)
		case strings.HasSuffix(d, "."):
			return fmt.Errorf("description of %s: no final period", g)
		}
	}
	return nil
}

// parseGroup reads one group: a rule list, or (github only) the object form.
func (c *Catalog) parseGroup(g string, b json.RawMessage, names map[string]bool) error {
	if c.Name == CloudflareCatalog {
		return c.parseCloudflareGroup(g, b, names)
	}
	if t := bytes.TrimSpace(b); len(t) > 0 && t[0] == '[' {
		var rules []pathmatch.Rule
		if err := strictDecode(b, &rules); err != nil {
			return err
		}
		if len(rules) == 0 {
			return errors.New("no rules")
		}
		mapped, err := mapRules(rules, names)
		if err != nil {
			return err
		}
		for i, rule := range mapped {
			switch {
			case rule.Check == "":
			case c.Name == GitHubCatalog:
				return fmt.Errorf("[%d]: the github catalog's rules have no check", i)
			case Checks[rule.Check] == "":
				return fmt.Errorf("[%d]: the proxy has no check %q", i, rule.Check)
			}
		}
		if c.Name == GitHubCatalog {
			if err := c.checkGitHubRules(mapped, false); err != nil {
				return err
			}
		}
		c.Groups[g] = mapped
		return nil
	}
	if c.Name != GitHubCatalog {
		return errors.New("is not a rule list (only the github catalog has object groups)")
	}
	var o githubGroup
	if err := strictDecode(b, &o); err != nil {
		return err
	}
	mapped, err := mapRules(o.REST, names)
	if err != nil {
		return err
	}
	for i, rule := range mapped {
		if rule.Check != "" {
			return fmt.Errorf("rest[%d]: the github catalog's rules have no check", i)
		}
	}
	if len(mapped) == 0 && o.GraphQL == nil {
		return errors.New("has neither rest nor graphql")
	}
	if err := c.checkGitHubRules(mapped, o.Account); err != nil {
		return err
	}
	if o.GraphQL != nil {
		q := o.GraphQL
		if len(q.Query) == 0 && len(q.Mutation) == 0 {
			return errors.New("graphql is empty")
		}
		for _, f := range q.Query {
			switch {
			case !QueryFields[f]:
				return fmt.Errorf("graphql query field %q is not one the proxy judges (viewer, search, repository, node, nodes)", f)
			case o.Account != accountQueryFields[f] && f != "search":
				return fmt.Errorf("graphql query field %q is not for an %s group", f, map[bool]string{true: "account", false: "repo"}[o.Account])
			}
		}
		if o.Account && len(q.Mutation) > 0 {
			return errors.New("an account group has no mutations (a mutation names a repo's object)")
		}
		for m, kinds := range q.Mutation {
			if !identRe.MatchString(m) {
				return fmt.Errorf("graphql mutation %q is not a field name", m)
			}
			if RefMutations[m] && !CheckedRefMutations[m] {
				return fmt.Errorf("graphql mutation %s changes a ref the proxy does not check; it is in no group", m)
			}
			for _, k := range kinds {
				if !identRe.MatchString(k) {
					return fmt.Errorf("graphql mutation %s: %q is not a type name", m, k)
				}
			}
		}
		c.GraphQL[g] = q
	}
	c.Account[g] = o.Account
	c.Groups[g] = mapped
	return nil
}

// parseCloudflareGroup reads one { "kind"?, "rules" } group. A path under /client/v4/accounts/
// names {account}; a path of a kind group names that kind's param or none (a create, an upload),
// one of an account group none.
func (c *Catalog) parseCloudflareGroup(g string, b json.RawMessage, names map[string]bool) error {
	var o cloudflareGroup
	if err := strictDecode(b, &o); err != nil {
		return err
	}
	own, ok := CloudflareParams[o.Kind]
	if o.Kind != "" && !ok {
		return fmt.Errorf("kind %q is not one of %s", o.Kind, strings.Join(CloudflareKinds, ", "))
	}
	if len(o.Rules) == 0 {
		return errors.New("no rules")
	}
	mapped, err := mapRules(o.Rules, names)
	if err != nil {
		return err
	}
	for i, r := range mapped {
		if r.Check != "" && (Checks[r.Check] == "" || !strings.HasPrefix(r.Check, CloudflareCatalog+"-")) {
			return fmt.Errorf("[%d]: the proxy has no Cloudflare check %q", i, r.Check)
		}
		for _, p := range r.Paths {
			if !strings.HasPrefix(p, "/client/v4/") {
				return fmt.Errorf("path %q does not start /client/v4/", p)
			}
			if rest, ok := strings.CutPrefix(p, "/client/v4/accounts/"); ok && rest != "{account}" && !strings.HasPrefix(rest, "{account}/") {
				return fmt.Errorf("path %q does not name {account}", p)
			}
			for kind, param := range CloudflareParams {
				if strings.Contains(p, "{"+param+"}") && param != own {
					return fmt.Errorf("path %q names a %s resource, which is not the group's kind", p, kind)
				}
			}
		}
	}
	c.Kind[g] = o.Kind
	c.Groups[g] = mapped
	return nil
}

// CloudflareGroups are the Cloudflare groups of one kind ("" for the account groups), in the
// file's order.
func (c *Catalog) CloudflareGroups(kind string) []string {
	var out []string
	for _, g := range c.Order {
		if c.Kind[g] == kind {
			out = append(out, g)
		}
	}
	return out
}

// checkGitHubRules: an account group's paths name no repo; a repo group's start
// /repos/{owner}/{repo}, so a group never reaches past the repo it is listed for.
func (c *Catalog) checkGitHubRules(rules []pathmatch.Rule, account bool) error {
	for _, r := range rules {
		for _, p := range r.Paths {
			repoPath := strings.HasPrefix(p+"/", "/repos/{owner}/{repo}/")
			switch {
			case account && (strings.Contains(p, "{owner}") || strings.Contains(p, "{repo}") || strings.HasPrefix(p, "/repos/")):
				return fmt.Errorf("account group path %q names a repo", p)
			case !account && !repoPath:
				return fmt.Errorf("repo group path %q does not start /repos/{owner}/{repo}", p)
			}
		}
	}
	return nil
}

// mapRules checks rules and maps {n}, {name} and {path} to the matcher's patterns.
func mapRules(rules []pathmatch.Rule, names map[string]bool) ([]pathmatch.Rule, error) {
	out := make([]pathmatch.Rule, 0, len(rules))
	for i, rule := range rules {
		paths := make([]string, len(rule.Paths))
		for j, p := range rule.Paths {
			segs := strings.Split(p, "/")
			for k, s := range segs {
				if m, ok := builtinSegments[s]; ok {
					if s == "{path}" && k != len(segs)-1 {
						return nil, fmt.Errorf("[%d]: path %q: {path} is only allowed as the last segment", i, p)
					}
					segs[k] = m
				}
			}
			paths[j] = strings.Join(segs, "/")
		}
		mapped := pathmatch.Rule{Methods: rule.Methods, Paths: paths, Check: rule.Check}
		if err := pathmatch.CheckRule(mapped, names); err != nil {
			return nil, fmt.Errorf("[%d]: %w", i, err)
		}
		out = append(out, mapped)
	}
	return out, nil
}

func strictDecode(b []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	return dec.Decode(v)
}

// GroupNames are the catalog's group names, sorted.
func (c *Catalog) GroupNames() []string {
	out := make([]string, 0, len(c.Groups))
	for g := range c.Groups {
		out = append(out, g)
	}
	sort.Strings(out)
	return out
}

// AccountGroupNames are the account groups' names (GitHub), sorted.
func (c *Catalog) AccountGroupNames() []string {
	var out []string
	for _, g := range c.GroupNames() {
		if c.Account[g] {
			out = append(out, g)
		}
	}
	return out
}

// RepoGroupNames are the per-repo groups' names (GitHub: those not account groups), sorted.
func (c *Catalog) RepoGroupNames() []string {
	var out []string
	for _, g := range c.GroupNames() {
		if !c.Account[g] {
			out = append(out, g)
		}
	}
	return out
}

// CheckParams checks an entry's params against the catalog: every param given, no other, each
// value matching its pattern and holding none of / * { }.
func (c *Catalog) CheckParams(values map[string]string) error {
	return c.CheckParamLists(c.GroupNames(), Lists(values))
}

// CheckParamLists is CheckParams for an entry with these groups, whose params may have several
// values: only the params the entry needs (RequiredParams) must be given.
func (c *Catalog) CheckParamLists(groups []string, values map[string][]string) error {
	for _, p := range c.RequiredParams(groups) {
		if _, ok := values[p]; !ok {
			return fmt.Errorf("missing param %q (catalog %s)", p, c.Name)
		}
	}
	return c.CheckParamListValues(values)
}

// RequiredParams are the params the rules of groups and the public rules name, sorted. An
// unknown group names none.
func (c *Catalog) RequiredParams(groups []string) []string {
	seen := map[string]bool{}
	note := func(rules []pathmatch.Rule) {
		for _, r := range rules {
			for _, p := range r.Paths {
				for _, s := range strings.Split(p, "/") {
					if name := strings.Trim(s, "{}"); "{"+name+"}" == s && c.Params[name] != nil {
						seen[name] = true
					}
				}
			}
		}
	}
	note(c.Public)
	for _, g := range groups {
		note(c.Groups[g])
	}
	out := make([]string, 0, len(seen))
	for p := range seen {
		out = append(out, p)
	}
	sort.Strings(out)
	return out
}

// CheckParamValues checks the params given, each a param of the catalog with a value matching
// its pattern and holding none of / * { }; a param left out is not an error.
func (c *Catalog) CheckParamValues(values map[string]string) error {
	return c.CheckParamListValues(Lists(values))
}

// CheckParamListValues is CheckParamValues for params that may have several values: each param
// given has at least one value, every value checked, none twice. A "/" passes only in a value a
// path starts with (HostParams).
func (c *Catalog) CheckParamListValues(values map[string][]string) error {
	for p, vs := range values {
		re, ok := c.Params[p]
		if !ok {
			return fmt.Errorf("catalog %s has no param %q", c.Name, p)
		}
		if len(vs) == 0 {
			return fmt.Errorf("param %q: no value", p)
		}
		seen := map[string]bool{}
		bad := "/*{}"
		if c.HostParams[p] {
			bad = "*{}"
		}
		for _, v := range vs {
			if v == "" || strings.ContainsAny(v, bad) || !re.MatchString(v) {
				return fmt.Errorf("param %q: %q does not match %s", p, v, re)
			}
			if seen[v] {
				return fmt.Errorf("param %q: %q is listed twice", p, v)
			}
			seen[v] = true
		}
	}
	return nil
}

// Lists turns single-valued params into lists of one.
func Lists(values map[string]string) map[string][]string {
	out := make(map[string][]string, len(values))
	for k, v := range values {
		out[k] = []string{v}
	}
	return out
}

// Expand is the rules of groups, their {param} segments filled from values (CheckParams has
// passed). An unknown group is an error.
func (c *Catalog) Expand(groups []string, values map[string]string) ([]pathmatch.Rule, error) {
	return c.ExpandLists(groups, Lists(values))
}

// ExpandLists is Expand for params that may have several values: a path naming such a param
// becomes one path per value (CheckParamLists has passed).
func (c *Catalog) ExpandLists(groups []string, values map[string][]string) ([]pathmatch.Rule, error) {
	var out []pathmatch.Rule
	for _, g := range groups {
		rules, ok := c.Groups[g]
		if !ok {
			return nil, fmt.Errorf("catalog %s has no group %q (groups: %s)", c.Name, g, strings.Join(c.GroupNames(), ", "))
		}
		filled, err := fill(rules, values)
		if err != nil {
			return nil, err
		}
		out = append(out, filled...)
	}
	return out, nil
}

// PublicRules is the catalog's public rules, filled from values.
func (c *Catalog) PublicRules(values map[string]string) ([]pathmatch.Rule, error) {
	return fill(c.Public, Lists(values))
}

// PublicRulesLists is PublicRules for params that may have several values.
func (c *Catalog) PublicRulesLists(values map[string][]string) ([]pathmatch.Rule, error) {
	return fill(c.Public, values)
}

func fill(rules []pathmatch.Rule, values map[string][]string) ([]pathmatch.Rule, error) {
	out := make([]pathmatch.Rule, 0, len(rules))
	for _, r := range rules {
		var paths []string
		for _, p := range r.Paths {
			f, err := FillAll(p, values)
			if err != nil {
				return nil, err
			}
			paths = append(paths, f...)
		}
		out = append(out, pathmatch.Rule{Methods: r.Methods, Paths: paths, Check: r.Check})
	}
	return out, nil
}

// FillAll fills a path's {param} segments, one path per combination of the params' values (in
// the values' order). A param with no value is an error.
func FillAll(p string, values map[string][]string) ([]string, error) {
	out := []string{""}
	for i, s := range strings.Split(p, "/") {
		opts := []string{s}
		if strings.HasPrefix(s, "{") && strings.HasSuffix(s, "}") {
			if _, builtin := builtinSegments[s]; !builtin {
				vs := values[s[1:len(s)-1]]
				if len(vs) == 0 {
					return nil, fmt.Errorf("path %q: no value for %q", p, s[1:len(s)-1])
				}
				opts = vs
			}
		}
		next := make([]string, 0, len(out)*len(opts))
		for _, prefix := range out {
			for _, o := range opts {
				if i > 0 {
					next = append(next, prefix+"/"+o)
				} else {
					next = append(next, o)
				}
			}
		}
		out = next
	}
	return out, nil
}
