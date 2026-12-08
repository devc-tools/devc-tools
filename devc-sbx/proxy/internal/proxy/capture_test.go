package proxy

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"reflect"
	"strings"
	"testing"
)

// captureLines are the log's capture lines.
func captureLines(t *testing.T, logs string) []captureEntry {
	t.Helper()
	var out []captureEntry
	sc := bufio.NewScanner(strings.NewReader(logs))
	for sc.Scan() {
		var e captureEntry
		if err := json.Unmarshal(sc.Bytes(), &e); err != nil {
			t.Fatalf("log line is not JSON: %s", sc.Text())
		}
		if e.Op == CaptureOp {
			out = append(out, e)
		}
	}
	return out
}

func TestAPICaptureOffByDefault(t *testing.T) {
	h := newHarness(t, policyJSON(`{"o/r":{}}`, "refuse", openEgress))
	c := h.client()
	req, _ := http.NewRequest(http.MethodGet, "https://api.github.com/repos/o/r", nil)
	req.Header.Set("Authorization", "token "+testPH)
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 403 || !strings.Contains(string(body), "is not allowed for o/r (groups: none)") {
		t.Errorf("capture off: %d %s", resp.StatusCode, body)
	}
	if n := len(captureLines(t, h.logs.String())); n != 0 {
		t.Errorf("capture off: %d capture lines", n)
	}
	h.gh.mu.Lock()
	defer h.gh.mu.Unlock()
	if len(h.gh.seen) != 0 {
		t.Errorf("capture off: GitHub saw %v", h.gh.seen)
	}
}

func TestAPICaptureThroughProxy(t *testing.T) {
	// No repo listed: the capture applies no rule, so an unlisted repo is forwarded too.
	h := newHarnessWith(t, policyJSON(`{}`, "refuse", openEgress), func(o *Options) { o.CaptureGitHubAPI = true })
	c := h.client()
	do := func(method, u, auth, body string) (int, string) {
		t.Helper()
		var rd io.Reader
		if body != "" {
			rd = strings.NewReader(body)
		}
		req, _ := http.NewRequest(method, u, rd)
		if auth != "" {
			req.Header.Set("Authorization", auth)
		}
		resp, err := c.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, u, err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}

	if code, body := do("GET", "https://api.github.com/repos/o/r?per_page=5&page=SECRETPAGE", "token "+testPH, ""); code != 200 || !strings.Contains(body, `"default_branch":"main"`) {
		t.Errorf("REST GET: %d %s", code, body)
	}
	gql := `{"query":"query PullRequestByNumber($owner: String!, $repo: String!, $pr_number: Int!) { repository(owner: $owner, name: $repo) { pullRequest(number: $pr_number) { title body } } }","variables":{"owner":"o","repo":"r","pr_number":7}}`
	if code, body := do("POST", "https://api.github.com/graphql", "bearer "+testPH, gql); code != 200 || body != `{"data":{}}` {
		t.Errorf("GraphQL: %d %s", code, body)
	}
	mut := `{"query":"mutation CommentCreate($input: AddCommentInput!) { addComment(input: $input) { commentEdge { node { url } } } }","variables":{"input":{"subjectId":"PR_kwDOabc","body":"SECRET BODY TEXT"}}}`
	if code, _ := do("POST", "https://api.github.com/graphql", "token "+testPH, mut); code != 200 {
		t.Errorf("GraphQL mutation: %d", code)
	}
	if code, _ := do("POST", "https://uploads.github.com/repos/o/r/releases/1/assets?name=SECRETNAME.txt", "token "+testPH, "file contents"); code != 200 {
		t.Errorf("uploads: %d", code)
	}
	if code, _ := do("GET", "https://api.github.com/user", "", ""); code != 401 {
		t.Errorf("no credential: %d", code)
	}
	if code, _ := do("GET", "https://api.github.com/repos/o/r", basic(testPH+"x:"+testPH+"y"), ""); code != 401 {
		t.Errorf("mangled: %d", code)
	}

	// Upstream: the real token where the placeholder was, the GraphQL bodies intact.
	h.gh.mu.Lock()
	seen := append([]string(nil), h.gh.seen...)
	bodies := append([]string(nil), h.gh.graphql...)
	h.gh.mu.Unlock()
	want := []string{
		"api.github.com /repos/o/r real",
		"api.github.com /graphql real",
		"api.github.com /graphql real",
		"uploads.github.com /repos/o/r/releases/1/assets real",
		"api.github.com /user none",
		"api.github.com /repos/o/r none",
	}
	if !reflect.DeepEqual(seen, want) {
		t.Errorf("GitHub saw %q, want %q", seen, want)
	}
	if !reflect.DeepEqual(bodies, []string{gql, mut}) {
		t.Errorf("GraphQL bodies forwarded: %q", bodies)
	}

	logs := h.logs.String()
	for _, secret := range []string{"SECRETPAGE", "SECRET BODY TEXT", "SECRETNAME", "file contents", "pr_number\":7"} {
		if strings.Contains(logs, secret) {
			t.Errorf("the log holds %q", secret)
		}
	}
	h.checkLogs()
	lines := captureLines(t, logs)
	if len(lines) != 6 {
		t.Fatalf("%d capture lines, want 6:\n%s", len(lines), logs)
	}
	type short struct {
		Host, Method, Path, Auth string
		Query                    []string
		Token                    bool
		Status                   int
	}
	var got []short
	for _, e := range lines {
		got = append(got, short{e.Host, e.Method, e.Path, e.Auth, e.Query, e.Token, e.Status})
		if !strings.Contains(e.T, ".") {
			t.Errorf("capture time %q is not to the sub-second", e.T)
		}
	}
	wantLines := []short{
		{"api.github.com", "GET", "/repos/o/r", "placeholder", []string{"page", "per_page"}, true, 200},
		{"api.github.com", "POST", "/graphql", "placeholder", nil, true, 200},
		{"api.github.com", "POST", "/graphql", "placeholder", nil, true, 200},
		{"uploads.github.com", "POST", "/repos/o/r/releases/1/assets", "placeholder", []string{"name"}, true, 200},
		{"api.github.com", "GET", "/user", "none", nil, false, 401},
		{"api.github.com", "GET", "/repos/o/r", "mangled", nil, false, 401},
	}
	if !reflect.DeepEqual(got, wantLines) {
		t.Errorf("capture lines:\n got %+v\nwant %+v", got, wantLines)
	}
	q := lines[1].GraphQL
	if q == nil || !reflect.DeepEqual(q.Operations, []graphQLOperation{{Type: "query", Name: "PullRequestByNumber", Fields: []string{"repository"}}}) ||
		!reflect.DeepEqual(q.Variables, []string{"owner", "pr_number", "repo"}) ||
		!reflect.DeepEqual(q.Args, []string{"repository.name=r", "repository.owner=o"}) {
		t.Errorf("GraphQL query summary: %+v", q)
	}
	m := lines[2].GraphQL
	if m == nil || !reflect.DeepEqual(m.Operations, []graphQLOperation{{Type: "mutation", Name: "CommentCreate", Fields: []string{"addComment"}}}) ||
		!reflect.DeepEqual(m.Variables, []string{"input", "input.body", "input.subjectId"}) ||
		!reflect.DeepEqual(m.Args, []string{"addComment.input.subjectId=PR_kwDOabc"}) {
		t.Errorf("GraphQL mutation summary: %+v", m)
	}
	if lines[0].GraphQL != nil || lines[3].GraphQL != nil {
		t.Error("a GraphQL summary on a REST request")
	}
}

func TestSummarizeGraphQL(t *testing.T) {
	cases := []struct {
		name string
		body string
		want graphQLSummary
	}{{
		name: "shorthand",
		body: `{"query":"{ viewer { login } }"}`,
		want: graphQLSummary{Operations: []graphQLOperation{{Type: "query", Fields: []string{"viewer"}}}},
	}, {
		name: "literal arguments, aliases, fragments",
		body: `{"query":"query { a: repository(owner: \"o\", name: \"r\") { id } ...F ... on Query { node(id: \"PR_1\") { id } } } fragment F on Query { b: repository(owner: \"o\", name: \"r2\") { id } rateLimit { remaining } }"}`,
		want: graphQLSummary{
			Operations: []graphQLOperation{{Type: "query", Fields: []string{"repository", "rateLimit", "node"}}},
			Args:       []string{"node.id=PR_1", "repository.name=r", "repository.name=r2", "repository.owner=o"},
		},
	}, {
		name: "node ids from a list variable",
		body: `{"query":"query($ids: [ID!]!) { nodes(ids: $ids) { id } }","variables":{"ids":["I_1","I_2"]}}`,
		want: graphQLSummary{
			Operations: []graphQLOperation{{Type: "query", Fields: []string{"nodes"}}},
			Variables:  []string{"ids"},
			Args:       []string{"nodes.ids=I_1", "nodes.ids=I_2"},
		},
	}, {
		name: "an inline input object: ids kept, text dropped",
		body: `{"query":"mutation { createIssue(input: {repositoryId: \"R_1\", title: \"secret title\"}) { issue { number } } }"}`,
		want: graphQLSummary{
			Operations: []graphQLOperation{{Type: "mutation", Fields: []string{"createIssue"}}},
			Args:       []string{"createIssue.input.repositoryId=R_1"},
		},
	}, {
		name: "two operations",
		body: `{"query":"query A { viewer { login } } mutation B { closeIssue(input: {issueId: $x}) { clientMutationId } }"}`,
		want: graphQLSummary{
			Operations: []graphQLOperation{{Type: "query", Name: "A", Fields: []string{"viewer"}}, {Type: "mutation", Name: "B", Fields: []string{"closeIssue"}}},
			Args:       []string{"closeIssue.input.issueId=$x (unset)"},
		},
	}, {
		name: "does not parse",
		body: `{"query":"query { repository(owner: \"secret\" ","variables":{"owner":"o"}}`,
		want: graphQLSummary{Variables: []string{"owner"}, Error: "the document does not parse"},
	}, {
		name: "not JSON",
		body: `query { viewer { login } }`,
		want: graphQLSummary{Error: "the body is not a JSON object"},
	}, {
		name: "no query",
		body: `{"variables":{}}`,
		want: graphQLSummary{Error: "the body has no query"},
	}}
	for _, c := range cases {
		got := summarizeGraphQL([]byte(c.body))
		if !reflect.DeepEqual(*got, c.want) {
			t.Errorf("%s:\n got %+v\nwant %+v", c.name, *got, c.want)
		}
		b, _ := json.Marshal(got)
		if strings.Contains(string(b), "secret") {
			t.Errorf("%s: the summary holds document text: %s", c.name, b)
		}
	}
}
