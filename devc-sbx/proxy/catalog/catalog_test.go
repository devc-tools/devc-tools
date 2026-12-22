package catalog

import (
	"strings"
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
		{"POST", "/ex/jira/" + cloud + "/rest/api/3/search/jql", true},
		{"POST", "/ex/jira/" + cloud + "/rest/api/3/search/approximate-count", true},
		{"POST", "/ex/jira/" + cloud + "/rest/api/3/issue/bulkfetch", true},
		{"POST", "/ex/jira/" + cloud + "/rest/api/3/search", false},
		{"POST", "/ex/jira/" + cloud + "/rest/api/3/expression/eval", false},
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

// jiraWrites are the requests acli 1.3.42 (and REST, where acli has none) made for each write
// group in devc-sbx-jira-groups' capture pass, and Jira's REST calls for the same operations that
// need no check (the checked ones: jiraChecked), ids made up. Each passes with its group and with
// no other: /cli/…/issue and /cli/…/issue/comment are shared paths, told apart by method.
var jiraWrites = map[string][][2]string{
	"issue.create": {
		{"POST", "/cli/{cloud}/api/v1/jira/issue"},
		{"POST", "/cli/{cloud}/api/v1/jira/issue/bulk-create"},
		{"POST", "/cli/{cloud}/api/v1/jira/issue/clone"},
	},
	"issue.edit": {
		{"PUT", "/cli/{cloud}/api/v1/jira/issue"},
		{"PUT", "/cli/{cloud}/api/v1/jira/issue/assign"},
	},
	"issue.transition": {{"POST", "/cli/{cloud}/api/v1/jira/issue/transition"}},
	"issue.delete":     {{"DELETE", "/cli/{cloud}/api/v1/jira/issue"}, {"DELETE", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12"}},
	"issue.archive": {
		{"PUT", "/cli/{cloud}/api/v1/jira/issue/archive"},
		{"PUT", "/cli/{cloud}/api/v1/jira/issue/unarchive"},
		{"PUT", "/ex/jira/{cloud}/rest/api/3/issue/archive"},
		{"PUT", "/ex/jira/{cloud}/rest/api/3/issue/unarchive"},
	},
	"comment.add": {{"POST", "/cli/{cloud}/api/v1/jira/issue/comment"}, {"POST", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12/comment"}},
	"comment.edit": {
		{"PUT", "/cli/{cloud}/api/v1/jira/issue/DEV-12/comment/10042"},
		{"PUT", "/cli/{cloud}/api/v1/jira/issue/comment"},
		{"PUT", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12/comment/10042"},
	},
	"comment.delete":    {{"DELETE", "/cli/{cloud}/api/v1/jira/issue/DEV-12/comment/10042"}, {"DELETE", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12/comment/10042"}},
	"worklog.add":       {{"POST", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12/worklog"}},
	"worklog.edit":      {{"PUT", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12/worklog/10107"}},
	"worklog.delete":    {{"DELETE", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12/worklog/10107"}},
	"attachment.add":    {{"POST", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12/attachments"}},
	"attachment.delete": {{"DELETE", "/cli/{cloud}/api/v1/jira/issue/attachment/delete/10230"}, {"DELETE", "/ex/jira/{cloud}/rest/api/3/attachment/10230"}},
	"watcher.delete":    {{"DELETE", "/cli/{cloud}/api/v1/jira/issue/DEV-12/watcher"}},
	"link.add":          {{"POST", "/cli/{cloud}/api/v1/jira/issue/link"}},
	"link.delete":       {{"DELETE", "/cli/{cloud}/api/v1/jira/issue/link/delete/10311"}, {"DELETE", "/ex/jira/{cloud}/rest/api/3/issueLink/10311"}},
}

// jiraReads are the reads the capture pass met on the way (issue.read's, in no write group):
// --jql writes' search first, then lookups of comments, links, attachments and watchers.
var jiraReads = [][2]string{
	{"POST", "/ex/jira/{cloud}/rest/api/3/jql/parse"},
	{"POST", "/cli/{cloud}/api/v1/jira/issue/search/jql"},
	{"GET", "/cli/{cloud}/api/v1/jira/issue/DEV-12/comment"},
	{"GET", "/cli/{cloud}/api/v1/jira/groups/picker"},
	{"GET", "/cli/{cloud}/api/v1/jira/project/DEV/role"},
	{"GET", "/cli/{cloud}/api/v1/jira/issue/link-types"},
	{"GET", "/cli/{cloud}/api/v1/jira/issue/DEV-12/link/list"},
	{"GET", "/cli/{cloud}/api/v1/jira/issue/attachment/list/DEV-12"},
	{"GET", "/cli/{cloud}/api/v1/jira/issue/DEV-12/watcher"},
	{"POST", "/ex/jira/{cloud}/rest/api/3/comment/list"},
	{"POST", "/ex/jira/{cloud}/rest/api/3/worklog/list"},
	{"POST", "/ex/jira/{cloud}/rest/api/3/changelog/bulkfetch"},
	{"POST", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12/changelog/list"},
	{"POST", "/ex/jira/{cloud}/rest/api/3/issue/watching"},
	{"POST", "/ex/jira/{cloud}/rest/api/3/jql/match"},
}

func TestJiraGroups(t *testing.T) {
	c := Get("jira")
	params := map[string]string{"cloudId": cloud}
	expand := func(groups []string) []pathmatch.Rule {
		t.Helper()
		rules, err := c.Expand(groups, params)
		if err != nil {
			t.Fatal(err)
		}
		return rules
	}
	req := func(r [2]string) (string, string) { return r[0], strings.ReplaceAll(r[1], "{cloud}", cloud) }
	for _, g := range c.GroupNames() {
		if _, ok := jiraWrites[g]; !ok && g != "issue.read" {
			t.Errorf("group %s has no captured requests in the test", g)
		}
	}
	for g, reqs := range jiraWrites {
		with := expand([]string{g})
		var others []string
		for _, o := range c.GroupNames() {
			if o != g {
				others = append(others, o)
			}
		}
		without := expand(others)
		for _, r := range reqs {
			m, p := req(r)
			if !pathmatch.Match(with, m, p) {
				t.Errorf("%s: %s %s refused", g, m, p)
			}
			if pathmatch.Match(without, m, p) {
				t.Errorf("every group but %s: %s %s passes", g, m, p)
			}
			if other := "11111111-2222-3333-4444-555555555555"; pathmatch.Match(with, m, strings.ReplaceAll(p, cloud, other)) {
				t.Errorf("%s: %s %s passes on another site", g, m, p)
			}
		}
	}
	read := expand([]string{"issue.read"})
	for _, r := range jiraReads {
		m, p := req(r)
		if !pathmatch.Match(read, m, p) {
			t.Errorf("issue.read: %s %s refused", m, p)
		}
		for g := range jiraWrites {
			if pathmatch.Match(expand([]string{g}), m, p) {
				t.Errorf("%s: read %s %s passes", g, m, p)
			}
		}
	}
	// Methods a group does not have, on its own paths.
	for _, tc := range []struct{ group, method, path string }{
		{"issue.create", "DELETE", "/cli/{cloud}/api/v1/jira/issue"},
		{"issue.delete", "PUT", "/cli/{cloud}/api/v1/jira/issue"},
		{"comment.add", "PUT", "/cli/{cloud}/api/v1/jira/issue/comment"},
		{"comment.edit", "POST", "/cli/{cloud}/api/v1/jira/issue/comment"},
		{"comment.edit", "DELETE", "/cli/{cloud}/api/v1/jira/issue/DEV-12/comment/10042"},
		{"worklog.add", "DELETE", "/ex/jira/{cloud}/rest/api/3/issue/DEV-12/worklog/10107"},
		{"watcher.delete", "POST", "/cli/{cloud}/api/v1/jira/issue/DEV-12/watcher"},
		{"issue.create", "POST", "/ex/jira/{cloud}/rest/api/3/issue"},
	} {
		m, p := req([2]string{tc.method, tc.path})
		if pathmatch.Match(expand([]string{tc.group}), m, p) {
			t.Errorf("%s: %s %s passes", tc.group, m, p)
		}
	}
}

// jiraChecked are the REST writes that pass only through a check.
var jiraChecked = []struct{ group, method, path, check string }{
	{"issue.create", "POST", "/issue", CheckJiraIssueCreate},
	{"issue.edit", "PUT", "/issue/DEV-12", CheckJiraIssueEdit},
	{"issue.edit", "PUT", "/issue/DEV-12/assignee", CheckJiraIssueKey},
	{"issue.transition", "POST", "/issue/DEV-12/transitions", CheckJiraIssueTransition},
	{"watcher.delete", "DELETE", "/issue/DEV-12/watchers", CheckJiraIssueKey},
	{"link.add", "POST", "/issueLink", CheckJiraIssueLink},
}

// TestJiraChecked: no group lets a checked REST write through by path alone, and only its own
// group has it checked.
func TestJiraChecked(t *testing.T) {
	c := Get("jira")
	for _, tc := range jiraChecked {
		p := "/ex/jira/" + cloud + "/rest/api/3" + tc.path
		for _, g := range c.GroupNames() {
			rules, err := c.Expand([]string{g}, map[string]string{"cloudId": cloud})
			if err != nil {
				t.Fatal(err)
			}
			if pathmatch.Match(rules, tc.method, p) {
				t.Errorf("%s: %s %s passes without a check", g, tc.method, p)
			}
			want := ""
			if g == tc.group {
				want = tc.check
			}
			if got := strings.Join(pathmatch.MatchedChecks(rules, tc.method, p), " "); got != want {
				t.Errorf("%s: %s %s: checks %q, want %q", g, tc.method, p, got, want)
			}
		}
	}
}

// TestJiraNoGroup: REST writes no group covers, with every group listed.
func TestJiraNoGroup(t *testing.T) {
	c := Get("jira")
	rules, err := c.Expand(c.GroupNames(), map[string]string{"cloudId": cloud})
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range [][2]string{
		{"POST", "3/issue/bulk"},
		{"POST", "3/issue/archive"},
		{"POST", "3/bulk/issues/delete"},
		{"POST", "3/issue/DEV-12/watchers"},
		{"POST", "3/issue/DEV-12/remotelink"},
		{"POST", "3/issue/DEV-12/notify"},
		{"POST", "3/issue/DEV-12/votes"},
		{"PUT", "3/issue/DEV-12/properties/x"},
		{"PUT", "3/issue/properties/x"},
		{"DELETE", "3/issue/properties/x"},
		{"PUT", "3/comment/10042/properties/x"},
		{"POST", "2/issue"},
		{"POST", "2/issue/DEV-12/comment"},
	} {
		p := "/ex/jira/" + cloud + "/rest/api/" + r[1]
		if pathmatch.Match(rules, r[0], p) {
			t.Errorf("%s %s passes", r[0], p)
		}
		// properties/x reaches a check only as assignee or watchers, which refuses it (policy).
		if got := pathmatch.MatchedChecks(rules, r[0], p); len(got) != 0 {
			t.Errorf("%s %s: checks %v", r[0], p, got)
		}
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
		"unknown check":    `{"groups":{"a.b":[{"methods":["PUT"],"paths":["/"],"check":"nope"}]}}`,
		"public check":     `{"public":[{"methods":["GET"],"paths":["/"],"check":"jira-issue-edit"}],"groups":{"a.b":[{"methods":["GET"],"paths":["/"]}]}}`,
	} {
		if _, err := Parse("test", []byte(described(doc))); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := Parse("test", []byte(described(`{"params":{"x":"^[a-z]+$"},"groups":{"a.b":[{"methods":["*"],"paths":["/{x}/**"]}]}}`))); err != nil {
		t.Error(err)
	}
	c, err := Parse("test", []byte(described(`{"groups":{"a.b":[{"methods":["PUT"],"paths":["/x/{n}"],"check":"jira-issue-edit"}]}}`)))
	if err != nil || c.Groups["a.b"][0].Check != CheckJiraIssueEdit {
		t.Errorf("a checked rule: %v", err)
	}
	for name, doc := range map[string]string{
		"github list group":   `{"params":{"owner":"^a$","repo":"^b$"},"groups":{"a.b":[{"methods":["PUT"],"paths":["/repos/{owner}/{repo}"],"check":"jira-issue-edit"}]}}`,
		"github object group": `{"params":{"owner":"^a$","repo":"^b$"},"groups":{"a.b":{"rest":[{"methods":["PUT"],"paths":["/repos/{owner}/{repo}"],"check":"jira-issue-edit"}]}}}`,
	} {
		if _, err := Parse(GitHubCatalog, []byte(described(doc))); err == nil || !strings.Contains(err.Error(), "no check") {
			t.Errorf("%s: %v", name, err)
		}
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
		if _, err := Parse(GitHubCatalog, []byte(described(doc))); err != nil {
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
		if _, err := Parse(GitHubCatalog, []byte(described(doc))); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := Parse("jira", []byte(described(`{"groups":{"a.b":{"rest":[{"methods":["GET"],"paths":["/"]}]}}}`))); err == nil {
		t.Error("an object group outside the github catalog: accepted")
	}
	c, err := Parse("jira", []byte(described(`{"groups":{"a.b":[{"methods":["GET"],"paths":["/a/{n}/{path}"]}]}}`)))
	if err != nil {
		t.Fatal(err)
	}
	if got := c.Groups["a.b"][0].Paths[0]; got != "/a/*/**" {
		t.Errorf("mapped path: %s", got)
	}
}

// described adds a description of the group a.b, which every test catalog here names.
func described(doc string) string {
	return `{"descriptions":{"a.b":"do a thing"},` + doc[1:]
}

// TestDescriptions: a catalog loads only with exactly its groups described, each one line of at
// most 70 characters, lower-case first, no final period (the embedded ones: TestEmbeddedCatalogsLoad).
func TestDescriptions(t *testing.T) {
	const groups = `"groups":{"a.b":[{"methods":["GET"],"paths":["/"]}],"c.d":[{"methods":["GET"],"paths":["/"]}]}`
	if _, err := Parse("test", []byte(`{`+groups+`,"descriptions":{"a.b":"read things","c.d":"do (also --that)"}}`)); err != nil {
		t.Errorf("both described: %v", err)
	}
	for name, desc := range map[string]string{
		"no descriptions":           ``,
		"a group with none":         `,"descriptions":{"a.b":"read things"}`,
		"one for a missing group":   `,"descriptions":{"a.b":"read things","c.d":"do","e.f":"other"}`,
		"empty":                     `,"descriptions":{"a.b":"read things","c.d":""}`,
		"two lines":                 `,"descriptions":{"a.b":"read things","c.d":"do\nmore"}`,
		"upper-case first letter":   `,"descriptions":{"a.b":"read things","c.d":"Do"}`,
		"final period":              `,"descriptions":{"a.b":"read things","c.d":"do."}`,
		"longer than 70 characters": `,"descriptions":{"a.b":"read things","c.d":"` + strings.Repeat("x", 71) + `"}`,
		"not a string":              `,"descriptions":{"a.b":"read things","c.d":1}`,
	} {
		if _, err := Parse("test", []byte(`{`+groups+desc+`}`)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := Parse("test", []byte(`{`+groups+`,"descriptions":{"a.b":"read things","c.d":"`+strings.Repeat("é", 70)+`"}}`)); err != nil {
		t.Errorf("70 characters: %v", err)
	}
}

// TestNotes: notes are optional; each names a group and is one line of at most 50 characters,
// lower-case first, no final period. Group order is the file's.
func TestNotes(t *testing.T) {
	const base = `"groups":{"c.d":[{"methods":["GET"],"paths":["/"]}],"a.b":[{"methods":["GET"],"paths":["/"]}]},"descriptions":{"a.b":"read things","c.d":"do"}`
	c, err := Parse("test", []byte(`{`+base+`}`))
	if err != nil {
		t.Fatalf("no notes: %v", err)
	}
	if strings.Join(c.Order, " ") != "c.d a.b" {
		t.Errorf("order %v, want the file's (c.d a.b)", c.Order)
	}
	if c, err := Parse("test", []byte(`{`+base+`,"notes":{"a.b":"`+strings.Repeat("é", 50)+`"}}`)); err != nil || c.Notes["a.b"] == "" {
		t.Errorf("50 characters: %v", err)
	}
	for name, notes := range map[string]string{
		"a missing group":           `{"e.f":"other"}`,
		"empty":                     `{"a.b":""}`,
		"two lines":                 `{"a.b":"all\nof it"}`,
		"upper-case first letter":   `{"a.b":"All"}`,
		"final period":              `{"a.b":"all."}`,
		"longer than 50 characters": `{"a.b":"` + strings.Repeat("x", 51) + `"}`,
	} {
		if _, err := Parse("test", []byte(`{`+base+`,"notes":`+notes+`}`)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// Every Jira group has Jira's REST API as well as acli's own paths, and no note says otherwise.
func TestJiraGroupsHaveREST(t *testing.T) {
	c := Get("jira")
	if c == nil {
		t.Fatal("no jira catalog")
	}
	for _, g := range c.GroupNames() {
		if strings.HasPrefix(c.Notes[g], "acli only") {
			t.Errorf("%s: note %q", g, c.Notes[g])
		}
		rest := false
		for _, r := range c.Groups[g] {
			for _, p := range r.Paths {
				rest = rest || strings.HasPrefix(p, "/ex/jira/")
			}
		}
		if !rest {
			t.Errorf("%s has no REST rule", g)
		}
	}
}

// The gcloud catalog: a list param expands into one path per value, in order; a value failing
// the pattern, a value twice or an empty list is refused.
func TestGcloudListParam(t *testing.T) {
	c := Get("gcloud")
	if c == nil {
		t.Fatal("no gcloud catalog")
	}
	vals := map[string][]string{"project": {"acme-web", "acme-web-prod"}}
	if err := c.CheckParamLists([]string{"logging.read"}, vals); err != nil {
		t.Fatal(err)
	}
	rules, err := c.ExpandLists([]string{"logging.read"}, vals)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, r := range rules {
		for _, p := range r.Paths {
			got = append(got, strings.Join(r.Methods, ",")+" "+p+" "+r.Check)
		}
	}
	want := []string{
		"GET logging.googleapis.com/v2/projects/acme-web/logs ",
		"GET logging.googleapis.com/v2/projects/acme-web-prod/logs ",
		"POST logging.googleapis.com/v2/entries:list " + CheckGcloudLoggingEntriesList,
	}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("logging.read %q, want %q", got, want)
	}
	for name, bad := range map[string][]string{
		"number": {"123456789"}, "upper case": {"Acme-web"}, "too short": {"acme"},
		"twice": {"acme-web", "acme-web"}, "empty list": {}, "slash": {"acme-web/x"},
	} {
		if err := c.CheckParamLists([]string{"logging.read"}, map[string][]string{"project": bad}); err == nil {
			t.Errorf("%s: %q accepted", name, bad)
		}
	}
	if err := c.CheckParamLists([]string{"logging.read"}, map[string][]string{}); err == nil {
		t.Error("missing project accepted")
	}
}

// gcloud's artifact values hold a host, project and repo, so only they may hold a "/"; each
// param is required only by a group whose rules name it.
func TestGcloudArtifactParam(t *testing.T) {
	c := Get("gcloud")
	const repo = "us-central1-maven.pkg.dev/acme-web/libs-release"
	for _, tc := range []struct {
		groups []string
		values map[string][]string
		ok     bool
	}{
		{[]string{"artifacts.read"}, map[string][]string{"artifact": {repo}}, true},
		{[]string{"artifacts.read"}, map[string][]string{"project": {"acme-web"}}, false},
		{[]string{"logging.read"}, map[string][]string{"artifact": {repo}}, false},
		{nil, map[string][]string{}, true},
		{nil, map[string][]string{"artifact": {"us-maven.pkg.dev/acme-web/libs"}}, true},
		{nil, map[string][]string{"artifact": {"https://" + repo}}, false},
		{nil, map[string][]string{"artifact": {repo + "/"}}, false},
		{nil, map[string][]string{"artifact": {repo + "/com"}}, false},
		{nil, map[string][]string{"artifact": {"us-central1-maven.pkg.dev/acme-web/*"}}, false},
		{nil, map[string][]string{"artifact": {"us-central1-maven.pkg.dev/acme-web/.."}}, false},
		{nil, map[string][]string{"artifact": {"us-central1-npm.pkg.dev/acme-web/libs"}}, false},
		{nil, map[string][]string{"artifact": {"us-central1-maven.pkg.dev.evil.example/acme-web/libs"}}, false},
	} {
		if err := c.CheckParamLists(tc.groups, tc.values); (err == nil) != tc.ok {
			t.Errorf("%v %v: %v, want ok %v", tc.groups, tc.values, err, tc.ok)
		}
	}
	rules, err := c.ExpandLists([]string{"artifacts.read"}, map[string][]string{"artifact": {repo}})
	if err != nil || len(rules) != 1 || strings.Join(rules[0].Paths, " ") != repo+"/**" {
		t.Errorf("artifacts.read %v %v", rules, err)
	}
	if err := Get("jira").CheckParamLists([]string{"issue.read"}, map[string][]string{"cloudId": {"a/b"}}); err == nil {
		t.Error("a slash in cloudId accepted")
	}
}

// FillAll: one path per combination of the params' values; a built-in segment is kept.
func TestFillAll(t *testing.T) {
	got, err := FillAll("/a/{x}/b/{y}/{name}", map[string][]string{"x": {"1", "2"}, "y": {"p", "q"}})
	if err != nil {
		t.Fatal(err)
	}
	want := "/a/1/b/p/{name}|/a/1/b/q/{name}|/a/2/b/p/{name}|/a/2/b/q/{name}"
	if strings.Join(got, "|") != want {
		t.Errorf("%q", got)
	}
	if _, err := FillAll("/a/{x}", map[string][]string{}); err == nil {
		t.Error("no value for x: no error")
	}
}
