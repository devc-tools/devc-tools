package ghapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

const fixturesDir = "../../../schema/fixtures"

const testPH = "DEVCSBX_0123456789abcdefghijABCDEFGHIJ0123456789"

// world is what the fake Lookup knows of GitHub.
type world struct {
	Nodes map[string]struct {
		Type string `json:"type"`
		Repo string `json:"repo"`
		Kind string `json:"kind"`
	} `json:"nodes"`
	Pulls map[string]struct {
		Number int    `json:"number"`
		Repo   string `json:"repo"`
		State  string `json:"state"`
		Base   string `json:"base"`
		Head   string `json:"head"`
	} `json:"pulls"`
	DefaultBranches map[string]string `json:"default_branches"`
	// Tags are each repo's existing tags.
	Tags map[string][]string `json:"tags"`
	// Releases by "<repo> <id>".
	Releases map[string]struct {
		Tag    string `json:"tag"`
		Target string `json:"target"`
	} `json:"releases"`
	// MergeWorkflows by PR node id: the guarded paths a merge would bring.
	MergeWorkflows map[string][]string `json:"merge_workflows"`
	// TargetWorkflows by "<repo> <target>": the guarded paths a tag there would bring.
	TargetWorkflows map[string][]string `json:"target_workflows"`
}

type fakeLookup struct {
	w     *world
	calls []string
}

var errNotFound = errors.New("HTTP 404")

func (f *fakeLookup) Nodes(_ context.Context, ids []string) (map[string]Node, error) {
	f.calls = append(f.calls, "nodes")
	out := map[string]Node{}
	for _, id := range ids {
		if n, ok := f.w.Nodes[id]; ok {
			out[id] = Node{Type: n.Type, Repo: n.Repo, Kind: n.Kind}
		}
	}
	return out, nil
}

func (f *fakeLookup) PullRequest(_ context.Context, id string) (*PullRequest, error) {
	f.calls = append(f.calls, "pull")
	p, ok := f.w.Pulls[id]
	if !ok {
		return nil, errNotFound
	}
	return &PullRequest{Number: p.Number, Repo: p.Repo, State: p.State, Base: p.Base, HeadOID: p.Head}, nil
}

func (f *fakeLookup) DefaultBranch(_ context.Context, repo string) (string, error) {
	f.calls = append(f.calls, "default")
	d, ok := f.w.DefaultBranches[repo]
	if !ok {
		return "", errNotFound
	}
	return d, nil
}

func (f *fakeLookup) TagExists(_ context.Context, repo, tag string) (bool, error) {
	f.calls = append(f.calls, "tag")
	return slices.Contains(f.w.Tags[repo], tag), nil
}

func (f *fakeLookup) Release(_ context.Context, repo, id string) (*Release, error) {
	f.calls = append(f.calls, "release")
	r, ok := f.w.Releases[repo+" "+id]
	if !ok {
		return nil, errNotFound
	}
	return &Release{Tag: r.Tag, Target: r.Target}, nil
}

func (f *fakeLookup) MergeWorkflowPaths(_ context.Context, _ string, pr *PullRequest, _ string) ([]string, error) {
	f.calls = append(f.calls, "merge-workflows")
	for id, p := range f.w.Pulls {
		if p.Number == pr.Number {
			return f.w.MergeWorkflows[id], nil
		}
	}
	return nil, errNotFound
}

func (f *fakeLookup) TargetWorkflowPaths(_ context.Context, repo, target, def string) ([]string, error) {
	f.calls = append(f.calls, "target-workflows")
	if target == "" {
		target = def
	}
	return f.w.TargetWorkflows[repo+" "+target], nil
}

// request is a fixture request.
type request struct {
	Name      string         `json:"name"`
	Method    string         `json:"method"`
	Host      string         `json:"host"`
	Path      string         `json:"path"`
	Query     string         `json:"query"`
	Variables map[string]any `json:"variables"`
	Body      any            `json:"body"`
	// RawBody is sent as is (instead of Body, or of the GraphQL body built from Query).
	RawBody *string `json:"raw_body"`
	Header  map[string]string
	// Groups (capture.json): the groups that each alone allow the request; "always" (no group
	// needed), "repo:*" (any repo group).
	Groups []string `json:"groups"`
	// Want and ReasonPrefix (cases.json).
	Want         string `json:"want"`
	ReasonPrefix string `json:"reason_prefix"`
}

func (r request) build(t *testing.T) Request {
	t.Helper()
	host := r.Host
	if host == "" {
		host = HostAPI
	}
	u, err := url.Parse(r.Path)
	if err != nil {
		t.Fatalf("%s: %v", r.Name, err)
	}
	req := Request{Host: host, Method: r.Method, URL: u, Header: http.Header{}}
	for k, v := range r.Header {
		req.Header.Set(k, v)
	}
	var body []byte
	switch {
	case r.RawBody != nil:
		body = []byte(*r.RawBody)
	case r.Query != "":
		m := map[string]any{"query": r.Query}
		if r.Variables != nil {
			m["variables"] = r.Variables
		}
		body, _ = json.Marshal(m)
	case r.Body != nil:
		body, _ = json.Marshal(r.Body)
	}
	if NeedsBody(host, r.Method, u) {
		req.Body = body
	}
	return req
}

func readJSON(t *testing.T, path string, v any) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	dec := json.NewDecoder(strings.NewReader(string(b)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
}

// TestCapturedRequests: every request of the step 0 capture (repo names and ids replaced by
// fixture values; GraphQL documents as gh writes them), against each group alone. A request
// passes with exactly the groups the fixture names.
func TestCapturedRequests(t *testing.T) {
	var fx struct {
		World    world     `json:"world"`
		Requests []request `json:"requests"`
	}
	readJSON(t, filepath.Join(fixturesDir, "github-api", "capture.json"), &fx)
	gh := catalog.Get(catalog.GitHubCatalog)
	groups := append([]string{""}, gh.GroupNames()...)
	for _, g := range groups {
		var acct, repo []string
		switch {
		case g == "":
		case gh.Account[g]:
			acct = []string{g}
		default:
			repo = []string{g}
		}
		p := mustPolicy(t, map[string]any{
			"allow": acct,
			"repos": map[string]any{
				"o/r": map[string]any{
					"push":      []any{map[string]any{"branch": "*", "delete": true}, map[string]any{"branch": "main", "default": true}},
					"tags":      []any{map[string]any{"tag": "*", "delete": true}},
					"workflows": true,
					"allow":     repo,
				},
				"o/other": map[string]any{},
			},
		})
		for _, r := range fx.Requests {
			want := slices.Contains(r.Groups, "always") || g != "" && slices.Contains(r.Groups, g) ||
				g != "" && !gh.Account[g] && slices.Contains(r.Groups, "repo:*")
			v := Decide(context.Background(), p, r.build(t), &fakeLookup{w: &fx.World})
			if v.Allow != want {
				t.Errorf("%s with group %q: allow %v (%s), want %v", r.Name, g, v.Allow, v.Reason, want)
			}
		}
	}
	// Every group is exercised by some request.
	for _, g := range gh.GroupNames() {
		used := false
		for _, r := range fx.Requests {
			used = used || slices.Contains(r.Groups, g)
		}
		if !used {
			t.Errorf("no captured request uses %s", g)
		}
	}
}

func mustPolicy(t *testing.T, github map[string]any) *policy.Policy {
	t.Helper()
	b, _ := json.Marshal(map[string]any{"version": 1, "placeholder": testPH, "github": github})
	p, err := policy.Parse(b)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// TestFixtures runs the github-api* fixture directories: a policy, a world and requests with
// their verdicts.
func TestFixtures(t *testing.T) {
	dirs, _ := filepath.Glob(filepath.Join(fixturesDir, "github-api*"))
	if len(dirs) == 0 {
		t.Fatal("no github-api fixtures")
	}
	for _, dir := range dirs {
		t.Run(filepath.Base(dir), func(t *testing.T) {
			p, err := policy.Load(filepath.Join(dir, "policy.json"))
			if err != nil {
				t.Fatal(err)
			}
			var fx struct {
				World world     `json:"world"`
				Cases []request `json:"cases"`
			}
			readJSON(t, filepath.Join(dir, "cases.json"), &fx)
			if len(fx.Cases) == 0 {
				t.Fatal("no cases")
			}
			for _, c := range fx.Cases {
				v := Decide(context.Background(), p, c.build(t), &fakeLookup{w: &fx.World})
				got := map[bool]string{true: "allow", false: "refuse"}[v.Allow]
				if got != c.Want || !strings.HasPrefix(v.Reason, c.ReasonPrefix) {
					t.Errorf("%s: %s %q, want %s %q…", c.Name, got, v.Reason, c.Want, c.ReasonPrefix)
				}
			}
		})
	}
}

func TestSearchRepos(t *testing.T) {
	for _, tc := range []struct {
		q      string
		repos  string
		scoped bool
	}{
		{"repo:o/r is:pr", "o/r", true},
		{"is:pr repo:o/r repo:o/s", "o/r o/s", true},
		{`repo:"o/r" "OR not a keyword"`, "o/r", true},
		{"repo:o/r fix and test", "o/r", true},
		{"is:pr author:me", "", false},
		{"repo:o/r OR is:open", "", false},
		{"repo:o/r NOT x", "", false},
		{"(repo:o/r) x", "", false},
		{"repo:o/r -repo:o/s", "", false},
		{"repo:o/r org:o", "", false},
		{"repo:o/r user:o", "", false},
		{"repo:o/r owner:o", "", false},
		{"repo:o/r -org:x", "o/r", true},
		{`repo:o/r "unterminated`, "", false},
		{"REPO:o/r", "o/r", true},
		{"repo:o/r,o/s", "", false},
		{"repo:", "", false},
	} {
		repos, scoped := searchRepos(tc.q)
		if scoped != tc.scoped || scoped && strings.Join(repos, " ") != tc.repos {
			t.Errorf("%q: %v %v, want %q %v", tc.q, repos, scoped, tc.repos, tc.scoped)
		}
	}
}

func TestValidRefName(t *testing.T) {
	for s, ok := range map[string]bool{
		"main": true, "feature/a": true, "v1.2": true, "a..b": false, "a/": false, "/a": false,
		"a//b": false, "a.lock": false, ".a": false, "a/.b": false, "a b": false, "a~1": false,
		"a^": false, "a:b": false, "a?": false, "a*": false, "a[": false, `a\b`: false, "@": false,
		"a@{1}": false, "-a": false, "a.": false, "": false,
	} {
		if validRefName(s) != ok {
			t.Errorf("%q: %v", s, !ok)
		}
	}
}

func TestNoDuplicateKeys(t *testing.T) {
	for doc, ok := range map[string]bool{
		`{"a":1,"b":{"a":2}}`:        true,
		`{"a":1,"a":2}`:              false,
		`{"a":{"b":1,"b":2}}`:        false,
		`{"a":[{"b":1},{"b":2}]}`:    true,
		`{"a":[{"b":1,"b":2}]}`:      false,
		`{"a":1} {"b":2}`:            false,
		`{"a":`:                      false,
		`[1,2]`:                      true,
		fmt.Sprintf(`{"q":%q}`, "x"): true,
	} {
		if err := noDuplicateKeys([]byte(doc)); (err == nil) != ok {
			t.Errorf("%s: %v", doc, err)
		}
	}
}
