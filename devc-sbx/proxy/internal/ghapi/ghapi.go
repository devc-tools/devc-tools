// Package ghapi decides requests to the GitHub API (api.github.com, and uploads.github.com for
// release assets) under the policy's GitHub groups: the account-level github.allow for requests
// that name no repo, and each listed repo's allow. Nothing passes that no listed group allows;
// a repo not listed gets no API access at all.
//
// REST is matched by the catalog's method and path rules ({owner}/{repo} bound to the request's
// own repo, which must be listed). GraphQL (POST /graphql) is parsed: one operation per
// document; every top-level field judged (graphql.go); node ids resolved by the proxy with the
// real token (Lookup), so a mutation is judged by the repo and type of the object it names.
// Search passes when scoped by repo: qualifiers to listed repos with repo.read, else it needs
// search.read (search.go). An API write that changes a ref is checked as the push it amounts to
// (refs.go). Responses pass through untouched.
package ghapi

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/pathmatch"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// The hosts this package judges.
const (
	HostAPI     = "api.github.com"
	HostUploads = "uploads.github.com"
)

// MaxBody bounds a body the decision reads (GraphQL documents, release writes).
const MaxBody = 1 << 20

// Request is one API request, as the decision sees it.
type Request struct {
	Host   string
	Method string
	URL    *url.URL
	Header http.Header
	// Body is the request body when NeedsBody says the decision reads it; nil otherwise.
	Body []byte
}

// Verdict is the decision on one request.
type Verdict struct {
	Allow bool
	// Reason says why a request was refused (without the "devc-sbx: " prefix).
	Reason string
	// Repo is the listed repo the request was judged for ("owner/repo" as listed, or as
	// requested when a pattern key matched it), if any.
	Repo string
	// Via is the "owner/<prefix>*" key Repo was matched through, if any.
	Via string
	// GraphQL is "<type> <fields>" for a GraphQL request ("mutation addComment").
	GraphQL string
}

// Node is a resolved node id: its GraphQL type, the repo it belongs to ("" for none: a user, an
// organization, a project…) and its kind (the type a mutation's node types name: the owning
// PullRequest or Issue for a comment, review or thread; else the type itself).
type Node struct {
	Type string
	Repo string
	Kind string
}

// PullRequest is a fresh lookup of a pull request, for a merge.
type PullRequest struct {
	Number  int
	Repo    string
	State   string
	Base    string
	HeadOID string
}

// Release is a release's tag and target, for a release edit that names no tag.
type Release struct {
	Tag    string
	Target string
}

// Lookup answers what the decision needs from GitHub, with the real credential. Every method
// is called only when a rule needs it.
type Lookup interface {
	// Nodes resolves node ids. An id GitHub does not resolve (no such node, or not visible to
	// the token) is absent from the map.
	Nodes(ctx context.Context, ids []string) (map[string]Node, error)
	// PullRequest looks a pull request up by node id, uncached.
	PullRequest(ctx context.Context, id string) (*PullRequest, error)
	// DefaultBranch is repo's default branch.
	DefaultBranch(ctx context.Context, repo string) (string, error)
	// TagExists reports whether refs/tags/<tag> exists in repo.
	TagExists(ctx context.Context, repo, tag string) (bool, error)
	// Release looks a release up by its id (the REST {n}).
	Release(ctx context.Context, repo, id string) (*Release, error)
	// MergeWorkflowPaths lists the files under policy.WorkflowPaths that merging pr into its
	// base would bring as new versions (see Checker in refs.go).
	MergeWorkflowPaths(ctx context.Context, repo string, pr *PullRequest, def string) ([]string, error)
	// TargetWorkflowPaths lists the files under policy.WorkflowPaths that differ between the
	// default branch def and target (a branch name or a commit id; "" is def itself).
	TargetWorkflowPaths(ctx context.Context, repo, target, def string) ([]string, error)
}

// NeedsBody reports whether Decide reads the request's body: a GraphQL document, or a release
// create or edit (its tag).
func NeedsBody(host, method string, u *url.URL) bool {
	if host == HostAPI && method == http.MethodPost && u.Path == "/graphql" {
		return true
	}
	_, rest, ok := splitRepo(u.Path)
	if !ok || host != HostAPI {
		return false
	}
	return releaseWrite(method, rest) != ""
}

// decider holds one decision's inputs.
type decider struct {
	ctx context.Context
	p   *policy.Policy
	gh  *catalog.Catalog
	lk  Lookup
}

func refuse(format string, a ...any) Verdict {
	return Verdict{Reason: fmt.Sprintf(format, a...)}
}

// Decide judges one request to api.github.com or uploads.github.com.
func Decide(ctx context.Context, p *policy.Policy, r Request, lk Lookup) Verdict {
	d := &decider{ctx: ctx, p: p, gh: catalog.Get(catalog.GitHubCatalog), lk: lk}
	if d.gh == nil {
		return refuse("the proxy has no github catalog")
	}
	if r.Header.Get("X-HTTP-Method-Override") != "" || r.Header.Get("X-HTTP-Method") != "" || r.URL.Query().Has("_method") {
		return refuse("a method override is refused")
	}
	if r.Host == HostAPI && r.URL.Path == "/graphql" {
		if r.Method != http.MethodPost {
			return refuse("GraphQL is POST /graphql only")
		}
		return d.graphQL(r.Body)
	}
	return d.rest(r)
}

// rest judges a REST request.
func (d *decider) rest(r Request) Verdict {
	path := r.URL.Path
	if bad := unsafePath(r.URL); bad != "" {
		return refuse("a path with %s is refused", bad)
	}
	repoName, rest, ok := splitRepo(path)
	if !ok {
		if s, ok := strings.CutPrefix(path, "/search/"); ok && !strings.Contains(s, "/") {
			return d.restSearch(r, s)
		}
		if pathmatch.Match(d.accountRules(), r.Method, path) {
			return Verdict{Allow: true}
		}
		return refuse("%s %s is not allowed (account-level groups: %s)", r.Method, path, listOrNone(d.p.GitHub.Allow))
	}
	repo := d.p.Repo(repoName)
	if repo == nil {
		return refuse("%s is not in the sandbox's repo list (no API access)", repoName)
	}
	v := Verdict{Repo: repo.Name, Via: repo.Pattern}
	owner, name, _ := strings.Cut(repoName, "/")
	params := map[string]string{"owner": owner, "repo": name}
	if err := d.gh.CheckParams(params); err != nil {
		v.Reason = "not a repo name: " + repoName
		return v
	}
	rules, err := d.gh.Expand(repo.Allow, params)
	if err != nil {
		v.Reason = err.Error()
		return v
	}
	if !pathmatch.Match(rules, r.Method, path) {
		v.Reason = fmt.Sprintf("%s %s is not allowed for %s (groups: %s)", r.Method, path, repo.Label(), listOrNone(repo.Allow))
		return v
	}
	if why := d.restRefChange(repo, r, rest); why != "" {
		v.Reason = why
		return v
	}
	v.Allow = true
	return v
}

// accountRules are the REST rules of the account-level groups.
func (d *decider) accountRules() []pathmatch.Rule {
	rules, err := d.gh.Expand(d.p.GitHub.Allow, map[string]string{})
	if err != nil {
		return nil
	}
	return rules
}

// splitRepo reads /repos/<owner>/<repo>[/<rest>]. rest has no leading slash.
func splitRepo(path string) (repo, rest string, ok bool) {
	s, found := strings.CutPrefix(path, "/repos/")
	if !found {
		return "", "", false
	}
	segs := strings.SplitN(s, "/", 3)
	if len(segs) < 2 || segs[0] == "" || segs[1] == "" {
		return "", "", false
	}
	if len(segs) == 3 {
		rest = segs[2]
	}
	return segs[0] + "/" + segs[1], rest, true
}

// unsafePath is pathmatch.UnsafePath, except that an encoded slash is accepted inside the ref
// name of the ref routes (git/refs/{heads,tags}/…, git/ref/…, releases/tags/…; gh escapes a
// branch's slashes there), when the decoded name is a valid ref name.
func unsafePath(u *url.URL) string {
	bad := pathmatch.UnsafePath(u)
	if bad == "" || bad != "an encoded slash or a backslash" || strings.Contains(u.Path, `\`) {
		return bad
	}
	repo, rest, ok := splitRepo(u.Path)
	if !ok {
		return bad
	}
	ref, ok := refTail(rest)
	if !ok || !validRefName(ref) {
		return bad
	}
	// The part before the ref must be plain.
	esc := u.EscapedPath()
	head := "/repos/" + repo + "/" + strings.TrimSuffix(rest, ref)
	if !strings.HasPrefix(esc, head) || strings.ContainsAny(head, "%\\") {
		return bad
	}
	if strings.Contains(strings.ToLower(esc[len(head):]), "%5c") {
		return bad
	}
	return ""
}

// refTail is the ref name at the end of a ref route.
func refTail(rest string) (string, bool) {
	for _, p := range []string{"git/refs/heads/", "git/refs/tags/", "git/ref/heads/", "git/ref/tags/", "releases/tags/"} {
		if t, ok := strings.CutPrefix(rest, p); ok && t != "" {
			return t, true
		}
	}
	return "", false
}

// validRefName is git's check-ref-format for one branch or tag name (without refs/heads/).
func validRefName(s string) bool {
	if s == "" || s == "@" || strings.HasPrefix(s, "/") || strings.HasSuffix(s, "/") || strings.HasSuffix(s, ".") ||
		strings.HasPrefix(s, "-") || strings.Contains(s, "..") || strings.Contains(s, "//") || strings.Contains(s, "@{") {
		return false
	}
	for _, c := range s {
		if c < 0x20 || c == 0x7f || strings.ContainsRune(" ~^:?*[\\", c) {
			return false
		}
	}
	for _, seg := range strings.Split(s, "/") {
		if seg == "" || strings.HasPrefix(seg, ".") || strings.HasSuffix(seg, ".lock") {
			return false
		}
	}
	return true
}

func listOrNone(l []string) string {
	if len(l) == 0 {
		return "none"
	}
	return strings.Join(l, ", ")
}

// groupsWith are the groups of names that list a GraphQL query field.
func (d *decider) hasQuery(groups []string, field string) bool {
	for _, g := range groups {
		if q := d.gh.GraphQL[g]; q != nil {
			for _, f := range q.Query {
				if f == field {
					return true
				}
			}
		}
	}
	return false
}

// sortedKeys returns a map's keys, sorted.
func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
