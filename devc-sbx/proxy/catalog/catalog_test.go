package catalog

import (
	"testing"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/pathmatch"
)

const cloud = "0a1b2c3d-4e5f-6789-abcd-ef0123456789"

func TestEmbeddedCatalogsLoad(t *testing.T) {
	if err := Err(); err != nil {
		t.Fatal(err)
	}
	if len(Names()) == 0 || Get("jira") == nil {
		t.Fatalf("catalogs: %v", Names())
	}
}

func TestJiraIssueRead(t *testing.T) {
	c := Get("jira")
	params := map[string]string{"cloudId": cloud}
	if err := c.CheckParams(params); err != nil {
		t.Fatal(err)
	}
	rules, err := c.Expand([]string{"issue.read"}, params)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		method, path string
		want         bool
	}{
		{"GET", "/ex/jira/" + cloud + "/rest/api/3/myself", true},
		{"HEAD", "/ex/jira/" + cloud, true},
		{"GET", "/cli/" + cloud + "/api/v1/jira/issue/X-1", true},
		{"POST", "/ex/jira/" + cloud + "/rest/api/3/jql/parse", true},
		{"POST", "/cli/" + cloud + "/api/v1/jira/issue/search/jql", true},
		{"POST", "/ex/jira/" + cloud + "/rest/api/3/issue", false},
		{"DELETE", "/ex/jira/" + cloud + "/rest/api/3/issue/X-1", false},
		{"GET", "/ex/jira/11111111-2222-3333-4444-555555555555/rest/api/3/myself", false},
		{"GET", "/acli/api/v1/version", false},
	} {
		if got := pathmatch.Match(rules, tc.method, tc.path); got != tc.want {
			t.Errorf("%s %s: %v, want %v", tc.method, tc.path, got, tc.want)
		}
	}
	pub, err := c.PublicRules(params)
	if err != nil || !pathmatch.Match(pub, "GET", "/acli/api/v1/version") {
		t.Errorf("public: %v %v", pub, err)
	}
	if _, err := c.Expand([]string{"issue.write"}, params); err == nil {
		t.Error("unknown group expanded")
	}
}

func TestCheckParams(t *testing.T) {
	c := Get("jira")
	for name, p := range map[string]map[string]string{
		"missing":    {},
		"extra":      {"cloudId": cloud, "other": "x"},
		"not a uuid": {"cloudId": "abc"},
		"upper case": {"cloudId": "0A1B2C3D-4E5F-6789-ABCD-EF0123456789"},
		"with slash": {"cloudId": cloud + "/x"},
	} {
		if err := c.CheckParams(p); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestParseRefuses(t *testing.T) {
	for name, doc := range map[string]string{
		"unknown key":      `{"groups":{"a.b":[{"methods":["GET"],"paths":["/"]}]},"x":1}`,
		"no groups":        `{"groups":{}}`,
		"bad group name":   `{"groups":{"issue":[{"methods":["GET"],"paths":["/"]}]}}`,
		"empty group":      `{"groups":{"a.b":[]}}`,
		"undeclared param": `{"groups":{"a.b":[{"methods":["GET"],"paths":["/{x}/a"]}]}}`,
		"param in segment": `{"params":{"x":"^a$"},"groups":{"a.b":[{"methods":["GET"],"paths":["/a{x}/a"]}]}}`,
		"unanchored":       `{"params":{"x":"a"},"groups":{"a.b":[{"methods":["GET"],"paths":["/{x}"]}]}}`,
		"bad method":       `{"groups":{"a.b":[{"methods":["get"],"paths":["/"]}]}}`,
		"bad public":       `{"public":[{"methods":["GET"],"paths":["a"]}],"groups":{"a.b":[{"methods":["GET"],"paths":["/"]}]}}`,
	} {
		if _, err := Parse("test", []byte(doc)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := Parse("test", []byte(`{"params":{"x":"^[a-z]+$"},"groups":{"a.b":[{"methods":["*"],"paths":["/{x}/**"]}]}}`)); err != nil {
		t.Error(err)
	}
}

func TestGitHubCatalog(t *testing.T) {
	c := Get(GitHubCatalog)
	if c == nil {
		t.Fatal("no github catalog")
	}
	if got := c.AccountGroupNames(); len(got) != 2 || got[0] != "search.read" || got[1] != "user.read" {
		t.Errorf("account groups: %v", got)
	}
	for _, g := range c.RepoGroupNames() {
		if c.Account[g] {
			t.Errorf("%s is both", g)
		}
	}
	params := map[string]string{"owner": "o", "repo": "r.js"}
	if err := c.CheckParams(params); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		groups       []string
		method, path string
		want         bool
	}{
		{[]string{"repo.read"}, "GET", "/repos/o/r.js", true},
		{[]string{"repo.read"}, "GET", "/repos/o/r.js/pulls/1", true},
		{[]string{"repo.read"}, "HEAD", "/repos/o/r.js/releases/tags/v1", true},
		{[]string{"repo.read"}, "POST", "/repos/o/r.js/pulls", false},
		{[]string{"repo.read"}, "GET", "/repos/o/other/pulls/1", false},
		{[]string{"pr.merge"}, "DELETE", "/repos/o/r.js/git/refs/heads/feature/x", true},
		{[]string{"pr.merge"}, "DELETE", "/repos/o/r.js/git/refs/tags/v1", false},
		{[]string{"release.delete"}, "DELETE", "/repos/o/r.js/git/refs/tags/v1", true},
		{[]string{"actions.rerun"}, "POST", "/repos/o/r.js/actions/runs/12/rerun", true},
		{[]string{"actions.dispatch"}, "POST", "/repos/o/r.js/actions/workflows/ci.yml/dispatches", true},
		{[]string{"user.read"}, "GET", "/user", true},
		{[]string{"user.read"}, "GET", "/notifications", false},
	} {
		rules, err := c.Expand(tc.groups, params)
		if err != nil {
			t.Fatal(err)
		}
		if got := pathmatch.Match(rules, tc.method, tc.path); got != tc.want {
			t.Errorf("%v %s %s: %v, want %v", tc.groups, tc.method, tc.path, got, tc.want)
		}
	}
	if q := c.GraphQL["pr.comment"]; q == nil || len(q.Mutation["addComment"]) != 1 {
		t.Errorf("pr.comment graphql: %+v", q)
	}
	if q := c.GraphQL["pr.create"]; q == nil || q.Mutation["createPullRequest"] == nil || len(q.Mutation["createPullRequest"]) != 0 {
		t.Errorf("pr.create graphql: %+v", q)
	}
}

func TestParseGitHubForms(t *testing.T) {
	const params = `"params":{"owner":"^[a-z]+$","repo":"^[a-z]+$"},`
	ok := map[string]string{
		"rule list":     `{` + params + `"groups":{"a.b":[{"methods":["GET"],"paths":["/repos/{owner}/{repo}/x/{n}"]}]}}`,
		"object":        `{` + params + `"groups":{"a.b":{"rest":[{"methods":["GET"],"paths":["/repos/{owner}/{repo}/{path}"]}]}}}`,
		"graphql only":  `{` + params + `"groups":{"a.b":{"graphql":{"mutation":{"addComment":["Issue"]}}}}}`,
		"account":       `{` + params + `"groups":{"a.b":{"account":true,"rest":[{"methods":["GET"],"paths":["/user"]}],"graphql":{"query":["viewer"]}}}}`,
		"checked merge": `{` + params + `"groups":{"a.b":{"graphql":{"mutation":{"mergePullRequest":["PullRequest"]}}}}}`,
	}
	for name, doc := range ok {
		if _, err := Parse(GitHubCatalog, []byte(doc)); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	bad := map[string]string{
		"repo path outside the repo": `{` + params + `"groups":{"a.b":{"rest":[{"methods":["GET"],"paths":["/user"]}]}}}`,
		"account path naming a repo": `{` + params + `"groups":{"a.b":{"account":true,"rest":[{"methods":["GET"],"paths":["/repos/{owner}/{repo}"]}]}}}`,
		"empty object":               `{` + params + `"groups":{"a.b":{}}}`,
		"empty graphql":              `{` + params + `"groups":{"a.b":{"graphql":{}}}}`,
		"unknown query field":        `{` + params + `"groups":{"a.b":{"graphql":{"query":["organization"]}}}}`,
		"viewer in a repo group":     `{` + params + `"groups":{"a.b":{"graphql":{"query":["viewer"]}}}}`,
		"repository in an account":   `{` + params + `"groups":{"a.b":{"account":true,"graphql":{"query":["repository"]}}}}`,
		"mutation in an account":     `{` + params + `"groups":{"a.b":{"account":true,"graphql":{"mutation":{"addComment":["Issue"]}}}}}`,
		"unchecked ref mutation":     `{` + params + `"groups":{"a.b":{"graphql":{"mutation":{"createRef":[]}}}}}`,
		"bad node type":              `{` + params + `"groups":{"a.b":{"graphql":{"mutation":{"addComment":["Pull Request"]}}}}}`,
		"unknown key":                `{` + params + `"groups":{"a.b":{"graphql":{"query":["node"]},"x":1}}}`,
		"{path} not last":            `{` + params + `"groups":{"a.b":[{"methods":["GET"],"paths":["/repos/{owner}/{repo}/{path}/x"]}]}}`,
		"builtin segment as a param": `{"params":{"n":"^[0-9]+$"},"groups":{"a.b":[{"methods":["GET"],"paths":["/repos/{owner}"]}]}}`,
	}
	for name, doc := range bad {
		if _, err := Parse(GitHubCatalog, []byte(doc)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := Parse("jira", []byte(`{"groups":{"a.b":{"rest":[{"methods":["GET"],"paths":["/"]}]}}}`)); err == nil {
		t.Error("an object group outside the github catalog: accepted")
	}
	c, err := Parse("jira", []byte(`{"groups":{"a.b":[{"methods":["GET"],"paths":["/a/{n}/{path}"]}]}}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := c.Groups["a.b"][0].Paths[0]; got != "/a/*/**" {
		t.Errorf("mapped path: %s", got)
	}
}
