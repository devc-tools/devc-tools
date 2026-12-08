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
