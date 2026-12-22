package policy

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

const checkCloud = "11111111-2222-3333-4444-555555555555"

func jiraPolicy(t *testing.T, groups string) *Credential {
	t.Helper()
	p, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{}},"credentials":[` +
		`{"service":"jira","placeholder":"DEVCSBX_Se6Se6Se6Se6Se6Se6Se6Se6Se6Se6Se6Se6Se6x","hosts":["api.atlassian.com"],` +
		`"auth":{"basic":"me@example.com"},"catalog":"jira","params":{"cloudId":"` + checkCloud + `"},"groups":` + groups + `}]}`))
	if err != nil {
		t.Fatal(err)
	}
	_, c := p.CredentialFor("api.atlassian.com")
	return c
}

// TestJiraIssueEditCheck: the jira-issue-edit check's contract, case by case.
func TestJiraIssueEditCheck(t *testing.T) {
	c := jiraPolicy(t, `["issue.read","issue.edit"]`)
	issue := "/ex/jira/" + checkCloud + "/rest/api/3/issue/"
	for _, tc := range []struct {
		name, path, body string
		hdr              map[string]string
		code             int    // 0: allowed
		why              string // the reason after "services.jira: PUT <path>: "
	}{
		{"custom field", issue + "ABC-12", `{"fields":{"customfield_10042":"x"}}`, nil, 0, ""},
		{"issue id", issue + "10042", `{"fields":{"summary":"s"}}`, nil, 0, ""},
		{"underscore key", issue + "A_B2-7", `{}`, nil, 0, ""},
		{"empty object", issue + "ABC-12", `{}`, nil, 0, ""},
		{"whitespace around", issue + "ABC-12", " \n{}\n ", nil, 0, ""},
		{"update labels", issue + "ABC-12", `{"update":{"labels":[{"add":"a"}]}}`, nil, 0, ""},
		{"harmless query", issue + "ABC-12?notifyUsers=false&returnIssue=true&expand=names", `{}`, nil, 0, ""},
		{"identity encoding", issue + "ABC-12", `{}`, map[string]string{"Content-Encoding": "identity"}, 0, ""},

		{"archive", issue + "archive", `{}`, nil, 403, "not an issue key or id"},
		{"unarchive", issue + "unarchive", `{}`, nil, 403, "not an issue key or id"},
		{"key number 0", issue + "ABC-0", `{}`, nil, 403, "not an issue key or id"},
		{"key without number", issue + "ABC-", `{}`, nil, 403, "not an issue key or id"},
		{"overrideEditableFlag", issue + "ABC-12?overrideEditableFlag=true", `{}`, nil, 403, "overrideEditableFlag is refused"},
		{"overrideScreenSecurity, any case", issue + "ABC-12?OVERRIDESCREENSECURITY=false", `{}`, nil, 403, "overrideScreenSecurity is refused"},
		{"override, encoded name", issue + "ABC-12?override%45ditableFlag=1", `{}`, nil, 403, "overrideEditableFlag is refused"},
		{"query that does not parse", issue + "ABC-12?a=1;overrideEditableFlag=true", `{}`, nil, 403, "the query does not parse"},
		{"gzip", issue + "ABC-12", `{}`, map[string]string{"Content-Encoding": "gzip"}, 403, "an encoded body is refused"},
		{"identity, gzip", issue + "ABC-12", `{}`, map[string]string{"Content-Encoding": "identity, gzip"}, 403, "an encoded body is refused"},
		{"over 1 MiB", issue + "ABC-12", `{"fields":{"x":"` + strings.Repeat("a", MaxCheckBody) + `"}}`, nil, 413, "the body is over 1 MiB"},
		{"array", issue + "ABC-12", `[]`, nil, 403, "the body is not a JSON object"},
		{"string", issue + "ABC-12", `"x"`, nil, 403, "the body is not a JSON object"},
		{"two objects", issue + "ABC-12", `{} {}`, nil, 403, "the body is not a JSON object"},
		{"invalid JSON", issue + "ABC-12", `{"fields":`, nil, 403, "the body is not a JSON object"},
		{"empty body", issue + "ABC-12", ``, nil, 403, "the body is not a JSON object"},
		{"fields twice", issue + "ABC-12", `{"fields":{},"fields":{}}`, nil, 403, `"fields" appears twice`},
		{"key twice, case folded", issue + "ABC-12", `{"fields":{"a":1,"A":2}}`, nil, 403, `"A" appears twice`},
		{"key twice, long s", issue + "ABC-12", `{"update":{"s":1,"ſ":2}}`, nil, 403, `"ſ" appears twice`},
		{"properties", issue + "ABC-12", `{"properties":[]}`, nil, 403, `only "fields" and "update" are allowed, not "properties"`},
		{"historyMetadata", issue + "ABC-12", `{"fields":{},"historyMetadata":{}}`, nil, 403, `only "fields" and "update" are allowed, not "historyMetadata"`},
		{"transition", issue + "ABC-12", `{"transition":{"id":"5"}}`, nil, 403, `only "fields" and "update" are allowed, not "transition"`},
		{"Fields", issue + "ABC-12", `{"Fields":{}}`, nil, 403, `only "fields" and "update" are allowed, not "Fields"`},
		{"fields not an object", issue + "ABC-12", `{"fields":[]}`, nil, 403, `"fields" must be an object`},
		{"update null", issue + "ABC-12", `{"update":null}`, nil, 403, `"update" must be an object`},
		{"remove a comment", issue + "ABC-12", `{"update":{"comment":[{"remove":{"id":"1"}}]}}`, nil, 403, `"comment" is refused here: use its own group`},
		{"Worklog in fields", issue + "ABC-12", `{"fields":{"Worklog":{}}}`, nil, 403, `"Worklog" is refused here`},
		{"issuelinks", issue + "ABC-12", `{"update":{"issuelinks":[]}}`, nil, 403, `"issuelinks" is refused here`},
		{"attachment", issue + "ABC-12", `{"fields":{"attachment":[]}}`, nil, 403, `"attachment" is refused here`},
		{"escaped comment", issue + "ABC-12", `{"update":{"comm\u0065nt":[]}}`, nil, 403, `"comment" is refused here`},
	} {
		u, err := url.Parse("https://api.atlassian.com" + tc.path)
		if err != nil {
			t.Fatal(err)
		}
		if a, why := c.Decide(http.MethodPut, u); a != AccessCheck {
			t.Errorf("%s: Decide %v %q, want AccessCheck", tc.name, a, why)
			continue
		}
		h := http.Header{}
		for k, v := range tc.hdr {
			h.Set(k, v)
		}
		code, why := c.RunChecks(&CheckRequest{Method: http.MethodPut, URL: u, Header: h, Body: []byte(tc.body)})
		want := ""
		if tc.code != 0 {
			want = "services.jira: PUT " + u.Path + ": " + tc.why
		}
		if code != tc.code || !strings.HasPrefix(why, want) || (want == "" && why != "") {
			t.Errorf("%s: %d %q, want %d %q", tc.name, code, why, tc.code, want)
		}
	}
}

// TestJiraRESTChecks: the other Jira checks' contracts, case by case.
func TestJiraRESTChecks(t *testing.T) {
	c := jiraPolicy(t, `["issue.read","issue.create","issue.edit","issue.transition","watcher.delete","link.add"]`)
	const (
		create = "POST /issue"
		trans  = "POST /issue/ABC-12/transitions"
		link   = "POST /issueLink"
		assign = "PUT /issue/ABC-12/assignee"
		watch  = "DELETE /issue/ABC-12/watchers"
	)
	onlyEdit := `only "fields" and "update" are allowed, not `
	onlyTrans := `only "transition" and "fields" are allowed, not `
	needsID := `"transition" needs a numeric "id"`
	big := `{"fields":{"x":"` + strings.Repeat("a", MaxCheckBody) + `"}}`
	type tcase struct {
		req, body, enc string
		code           int // 0: allowed
		why            string
	}
	cases := []tcase{
		{create, `{"fields":{"summary":"x","customfield_10042":"y"}}`, "", 0, ""},
		{create + "?updateHistory=true", `{"fields":{},"update":{"labels":[{"add":"a"}]}}`, "", 0, ""},
		{create, `{"fields":{},"transition":{"id":"31"}}`, "", 403, onlyEdit + `"transition"`},
		{create, `{"fields":{},"properties":[]}`, "", 403, onlyEdit + `"properties"`},
		{create, `{"fields":{},"historyMetadata":{}}`, "", 403, onlyEdit + `"historyMetadata"`},
		{create, `{"update":{"comment":[]}}`, "", 403, `"comment" is refused here: use its own group`},
		{create, `{"update":{"issuelinks":[]}}`, "", 403, `"issuelinks" is refused here`},
		{create, ``, "", 403, "the body is not a JSON object"},

		{trans, `{"transition":{"id":"31"}}`, "", 0, ""},
		{trans, `{"transition":{"id":31}}`, "", 0, ""},
		{trans, `{"fields":{"resolution":{"name":"Done"}},"transition":{"id":"31"}}`, "", 0, ""},
		{trans, `{"transition":{"id":"31"},"fields":{}}`, "", 0, ""},
		{"POST /issue/properties/transitions", `{"transition":{"id":"31"}}`, "", 403, "not an issue key or id"},
		{trans, `{"transition":{"id":"31"},"fields":{"summary":"x"}}`, "", 403, `only "resolution" is allowed in "fields", not "summary"`},
		{trans, `{"transition":{"id":"31"},"fields":{"Resolution":{}}}`, "", 403, `only "resolution" is allowed in "fields", not "Resolution"`},
		{trans, `{"transition":{"id":"31"},"fields":{"resolution":{},"RESOLUTION":{}}}`, "", 403, `"RESOLUTION" appears twice`},
		{trans, `{"transition":{"id":"31"},"fields":[]}`, "", 403, `"fields" must be an object`},
		{trans, `{"transition":{"id":"31"},"update":{"comment":[]}}`, "", 403, onlyTrans + `"update"`},
		{trans, `{"transition":{"id":"31"},"historyMetadata":{}}`, "", 403, onlyTrans + `"historyMetadata"`},
		{trans, `{"transition":{"id":"31"},"properties":[]}`, "", 403, onlyTrans + `"properties"`},
		{trans, `{"transition":{"id":"31"},"Transition":{"id":"32"}}`, "", 403, `"Transition" appears twice`},
		{trans, `{"fields":{"resolution":{"name":"Done"}}}`, "", 403, `"transition" is required`},
		{trans, `{}`, "", 403, `"transition" is required`},
		{trans, `{"transition":"31"}`, "", 403, `"transition" must be an object`},
		{trans, `{"transition":{"name":"Done"}}`, "", 403, `only "id" is allowed in "transition", not "name"`},
		{trans, `{"transition":{"id":"31","looped":true}}`, "", 403, `only "id" is allowed in "transition", not "looped"`},
		{trans, `{"transition":{}}`, "", 403, needsID},
		{trans, `{"transition":{"id":null}}`, "", 403, needsID},
		{trans, `{"transition":{"id":"x"}}`, "", 403, needsID},
		{trans, `{"transition":{"id":3.5}}`, "", 403, needsID},
		{trans, `{"transition":{"id":["31"]}}`, "", 403, needsID},

		{link, `{"type":{"name":"Blocks"},"inwardIssue":{"key":"A-1"},"outwardIssue":{"key":"A-2"}}`, "", 0, ""},
		{link, `{"type":{"name":"Blocks"},"comment":{"body":{}}}`, "", 403, `"comment" is refused here: use its own group`},
		{link, `{"Comment":{}}`, "", 403, `"Comment" is refused here: use its own group`},
		{link, `{"Type":{}}`, "", 403, `only "type", "inwardIssue" and "outwardIssue" are allowed, not "Type"`},
		{link, `[]`, "", 403, "the body is not a JSON object"},

		{assign, `{"accountId":"5b10"}`, "", 0, ""},
		{assign, `{"accountId":null}`, "", 0, ""},
		{"PUT /issue/properties/assignee", `{}`, "", 403, "not an issue key or id"},
		{watch + "?accountId=5b10", ``, "", 0, ""},
		{"DELETE /issue/properties/watchers", ``, "", 403, "not an issue key or id"},
	}
	for _, req := range []string{create, trans, link, assign, watch} {
		cases = append(cases,
			tcase{req, `{}`, "gzip", 403, "an encoded body is refused"},
			tcase{req, big, "", 413, "the body is over 1 MiB"},
			tcase{req + "?overrideEditableFlag=true", `{}`, "", 403, "overrideEditableFlag is refused"},
			tcase{req + "?a=1;b=2", `{}`, "", 403, "the query does not parse"})
	}
	for _, tc := range cases {
		name := tc.req + " " + tc.body[:min(len(tc.body), 80)]
		method, path, _ := strings.Cut(tc.req, " ")
		u, err := url.Parse("https://api.atlassian.com/ex/jira/" + checkCloud + "/rest/api/3" + path)
		if err != nil {
			t.Fatal(err)
		}
		if a, why := c.Decide(method, u); a != AccessCheck {
			t.Errorf("%s: Decide %v %q, want AccessCheck", name, a, why)
			continue
		}
		h := http.Header{}
		if tc.enc != "" {
			h.Set("Content-Encoding", tc.enc)
		}
		code, why := c.RunChecks(&CheckRequest{Method: method, URL: u, Header: h, Body: []byte(tc.body)})
		want := ""
		if tc.code != 0 {
			want = "services.jira: " + method + " " + u.Path + ": " + tc.why
		}
		if code != tc.code || !strings.HasPrefix(why, want) || (want == "" && why != "") {
			t.Errorf("%s: %d %q, want %d %q", name, code, why, tc.code, want)
		}
	}
}

// TestCheckedRuleScope: without issue.edit the REST edit is refused by path; a checked rule
// never allows a request through Decide alone, nor reaches another method or path.
func TestCheckedRuleScope(t *testing.T) {
	issue := "https://api.atlassian.com/ex/jira/" + checkCloud + "/rest/api/3/issue/ABC-12"
	for _, tc := range []struct {
		groups, method, u string
		want              Access
	}{
		{`["issue.read"]`, http.MethodPut, issue, AccessRefuse},
		{`["issue.read","issue.edit"]`, http.MethodPut, issue, AccessCheck},
		{`["issue.read","issue.edit"]`, http.MethodPost, issue, AccessRefuse},
		{`["issue.read","issue.edit"]`, http.MethodDelete, issue, AccessRefuse},
		{`["issue.read","issue.edit"]`, http.MethodPut, issue + "/comment/1", AccessRefuse},
		{`["issue.read","issue.edit"]`, http.MethodPut, issue + "/", AccessRefuse},
		{`["issue.read","issue.edit"]`, http.MethodGet, issue, AccessAllow},
		{`["issue.read","issue.edit"]`, http.MethodPut, "https://api.atlassian.com/cli/" + checkCloud + "/api/v1/jira/issue", AccessAllow},
	} {
		c := jiraPolicy(t, tc.groups)
		u, _ := url.Parse(tc.u)
		if a, why := c.Decide(tc.method, u); a != tc.want {
			t.Errorf("%s %s %s: %v %q, want %v", tc.groups, tc.method, tc.u, a, why, tc.want)
		}
	}
}
