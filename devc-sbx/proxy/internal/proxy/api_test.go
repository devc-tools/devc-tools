package proxy

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestAPIThroughProxy: api.github.com and uploads.github.com through the proxy with GitHub
// groups: what a group allows goes with the real token, everything else is refused before
// GitHub sees it; node ids are resolved with the real token; a merge is checked as a push to
// its base with the workflow check run on the check clone.
func TestAPIThroughProxy(t *testing.T) {
	h := newHarness(t, fmt.Sprintf(`{"version":1,"placeholder":%q,"github":{"allow":["user.read"],"repos":{
		"o/r":{"push":[{"branch":"main","default":true},{"branch":"topic*","delete":true}],"tags":[{"tag":"v*"}],
			"allow":["repo.read","pr.comment","pr.merge","release.create"]},
		"o/fetch":{}},"unlisted":"refuse"},"egress":%s}`, testPH, openEgress))
	h.upstreamRepo("o/r")
	bare := filepath.Join(h.gh.root, "o/r.git")

	// Two pull requests: #1 adds a file, #2 adds a workflow file.
	work := filepath.Join(h.dir, "work")
	h.git("", "clone", "--quiet", bare, work)
	h.git(work, "checkout", "--quiet", "-b", "topic1")
	os.WriteFile(filepath.Join(work, "a.txt"), []byte("a\n"), 0o644)
	h.git(work, "add", ".")
	h.git(work, "commit", "--quiet", "-m", "a")
	head1 := h.git(work, "rev-parse", "HEAD")
	h.git(work, "checkout", "--quiet", "-b", "topic2", "main")
	os.MkdirAll(filepath.Join(work, ".github", "workflows"), 0o755)
	os.WriteFile(filepath.Join(work, ".github", "workflows", "x.yml"), []byte("on: push\n"), 0o644)
	h.git(work, "add", ".")
	h.git(work, "commit", "--quiet", "-m", "wf")
	head2 := h.git(work, "rev-parse", "HEAD")
	h.git(work, "push", "--quiet", bare, "topic1", "topic2", head1+":refs/pull/1/head", head2+":refs/pull/2/head")

	nodes := map[string]string{
		"PR_1": `{"__typename":"PullRequest","repository":{"nameWithOwner":"o/r"}}`,
		"PR_2": `{"__typename":"PullRequest","repository":{"nameWithOwner":"o/r"}}`,
		"I_x":  `{"__typename":"Issue","repository":{"nameWithOwner":"o/unlisted"}}`,
		"IC_1": `{"__typename":"IssueComment","repository":{"nameWithOwner":"o/r"},"pullRequest":{"id":"PR_1"}}`,
	}
	pulls := map[string]string{
		"PR_1": fmt.Sprintf(`{"number":1,"state":"OPEN","baseRefName":"main","headRefOid":%q,"repository":{"nameWithOwner":"o/r"}}`, head1),
		"PR_2": fmt.Sprintf(`{"number":2,"state":"OPEN","baseRefName":"main","headRefOid":%q,"repository":{"nameWithOwner":"o/r"}}`, head2),
	}
	resolved := 0
	h.gh.mu.Lock()
	h.gh.api = func(w http.ResponseWriter, r *http.Request, body string) bool {
		if r.URL.Path == "/graphql" {
			if r.Header.Get("Authorization") != "token "+realToken {
				return false
			}
			var req struct {
				Query     string         `json:"query"`
				Variables map[string]any `json:"variables"`
			}
			json.Unmarshal([]byte(body), &req)
			switch {
			case strings.HasPrefix(req.Query, "query($ids:[ID!]!){nodes(ids:$ids)"):
				resolved++
				var out []string
				for _, id := range req.Variables["ids"].([]any) {
					n, ok := nodes[id.(string)]
					if !ok {
						n = "null"
					}
					out = append(out, n)
				}
				io.WriteString(w, `{"data":{"nodes":[`+strings.Join(out, ",")+`]}}`)
				return true
			case strings.HasPrefix(req.Query, "query($id:ID!){node(id:$id){...on PullRequest"):
				io.WriteString(w, `{"data":{"node":`+pulls[req.Variables["id"].(string)]+`}}`)
				return true
			}
			io.WriteString(w, `{"data":{"ok":true}}`)
			return true
		}
		switch r.URL.Path {
		case "/repos/o/r/git/ref/tags/v1.0":
			io.WriteString(w, `{"ref":"refs/tags/v1.0"}`)
		case "/repos/o/r/git/ref/tags/v2.0", "/repos/o/r/git/ref/tags/nightly":
			http.NotFound(w, r)
		case "/repos/o/r":
			return false // the default branch lookup
		default:
			io.WriteString(w, `{"ok":true}`)
		}
		return true
	}
	h.gh.mu.Unlock()

	c := h.client()
	do := func(method, u, body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, u, strings.NewReader(body))
		req.Header.Set("Authorization", "token "+testPH)
		resp, err := c.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, u, err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	seen := func(want string) bool {
		h.gh.mu.Lock()
		defer h.gh.mu.Unlock()
		for _, s := range h.gh.seen {
			if s == want {
				return true
			}
		}
		return false
	}
	gql := func(q string, vars map[string]any) string {
		b, _ := json.Marshal(map[string]any{"query": q, "variables": vars})
		return string(b)
	}
	const api = "https://api.github.com"

	for _, tc := range []struct {
		method, url, body string
		ok                bool
		reason            string
	}{
		{"GET", api + "/user", "", true, ""},
		{"GET", api + "/repos/o/r/pulls/1", "", true, ""},
		{"GET", api + "/repos/o/unlisted/pulls/1", "", false, "o/unlisted is not in the sandbox's repo list"},
		{"GET", api + "/repos/o/fetch/pulls", "", false, "GET /repos/o/fetch/pulls is not allowed for o/fetch (groups: none)"},
		{"PUT", api + "/repos/o/r/contents/a.txt", `{"message":"m","content":"YQ=="}`, false, "PUT /repos/o/r/contents/a.txt is not allowed"},
		{"DELETE", api + "/repos/o/r/git/refs/heads/topic1", "", true, ""},
		{"DELETE", api + "/repos/o/r/git/refs/heads/other", "", false, "deleting branch other needs a push rule"},
		{"POST", api + "/graphql", gql(`mutation($id:ID!){addComment(input:{subjectId:$id,body:"x"}){clientMutationId}}`, map[string]any{"id": "PR_1"}), true, ""},
		{"POST", api + "/graphql", gql(`mutation($id:ID!){addComment(input:{subjectId:$id,body:"x"}){clientMutationId}}`, map[string]any{"id": "I_x"}), false, "o/unlisted is not in the sandbox's repo list"},
		{"POST", api + "/graphql", gql(`mutation($id:ID!){updateIssueComment(input:{id:$id,body:"x"}){clientMutationId}}`, map[string]any{"id": "IC_1"}), true, ""},
		{"POST", api + "/graphql", gql(`mutation($id:ID!){closePullRequest(input:{pullRequestId:$id}){clientMutationId}}`, map[string]any{"id": "PR_1"}), false, "closePullRequest on a pull request in o/r needs pr.close"},
		{"POST", api + "/graphql", gql(`mutation($id:ID!){mergePullRequest(input:{pullRequestId:$id}){clientMutationId}}`, map[string]any{"id": "PR_1"}), true, ""},
		{"POST", api + "/graphql", gql(`mutation($id:ID!){mergePullRequest(input:{pullRequestId:$id}){clientMutationId}}`, map[string]any{"id": "PR_2"}), false, "merging #2 into main changes .github/workflows/x.yml"},
		{"POST", api + "/graphql", gql(`query{repository(owner:"o",name:"r"){owner{...on User{repositories(first:5){nodes{name}}}}}}`, nil), false, "repository.owner.repositories"},
		{"POST", api + "/repos/o/r/releases", `{"tag_name":"v1.0"}`, true, ""},
		{"POST", api + "/repos/o/r/releases", `{"tag_name":"nightly"}`, false, "the release would create tag nightly"},
		{"POST", "https://uploads.github.com/repos/o/r/releases/7/assets?name=a.txt", "data", true, ""},
		{"GET", api + "/notifications", "", false, "GET /notifications is not allowed (account-level groups: user.read)"},
	} {
		code, body := do(tc.method, tc.url, tc.body)
		if tc.ok && code != 200 || !tc.ok && (code != 403 || !strings.Contains(body, "devc-sbx: "+tc.reason)) {
			t.Errorf("%s %s %s: %d %s", tc.method, tc.url, tc.body, code, body)
		}
	}
	if !seen("api.github.com /repos/o/r/pulls/1 real") || !seen("uploads.github.com /repos/o/r/releases/7/assets real") {
		t.Errorf("allowed requests did not reach GitHub with the real token: %v", h.gh.seen)
	}
	if seen("api.github.com /repos/o/unlisted/pulls/1 real") || seen("api.github.com /repos/o/r/contents/a.txt real") {
		t.Error("a refused request reached GitHub")
	}
	if resolved == 0 {
		t.Error("no node id was resolved")
	}
	// The check clone has no pull request ref.
	clone := h.srv.clones.path("o/r")
	if out, _ := h.gitTry("", "--git-dir="+clone, "for-each-ref", "refs/pull"); strings.TrimSpace(out) != "" {
		t.Errorf("pull refs in the check clone: %s", out)
	}
	h.checkLogs()
	if !strings.Contains(h.logs.String(), `"graphql":"mutation mergePullRequest"`) {
		t.Error("no graphql field in the log")
	}
}
