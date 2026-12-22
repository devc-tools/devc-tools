package policy

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
)

const gcloudPH = "DEVCSBX_Gc1Gc1Gc1Gc1Gc1Gc1Gc1Gc1Gc1Gc1Gc1Gc1Gc1x"

// gcloudEntry is the gcloud credentials entry, with extra keys (`,"k":v`) appended.
func gcloudEntry(groups, extra string) string {
	return `{"service":"gcloud","placeholder":"` + gcloudPH + `","hosts":["logging.googleapis.com"],` +
		`"auth":"bearer","mint":"google-authorized-user","catalog":"gcloud",` +
		`"params":{"project":["acme-web","acme-web-prod"]},"groups":` + groups + extra + `}`
}

func gcloudPolicy(t *testing.T, groups string) *Credential {
	t.Helper()
	p, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{}},"credentials":[` +
		gcloudEntry(groups, "") + `]}`))
	if err != nil {
		t.Fatal(err)
	}
	_, c := p.CredentialFor("logging.googleapis.com")
	return c
}

// TestGcloudEntriesListCheck: the gcloud-logging-entries-list check's contract, case by case.
func TestGcloudEntriesListCheck(t *testing.T) {
	c := gcloudPolicy(t, `["logging.read"]`)
	const list = "/v2/entries:list"
	view := "projects/acme-web/locations/global/buckets/_Default/views/_AllLogs"
	for _, tc := range []struct {
		name, path, body string
		hdr              map[string]string
		code             int    // 0: allowed
		why              string // the reason after "services.gcloud: POST /v2/entries:list: "
	}{
		{"one project", list, `{"resourceNames":["projects/acme-web"],"filter":"severity>=ERROR","pageSize":5}`, nil, 0, ""},
		{"gcloud's paged body", list + "?alt=json", `{"filter":"severity>=DEFAULT","orderBy":"timestamp desc","pageSize":500,"pageToken":"abc","resourceNames":["projects/acme-web"]}`, nil, 0, ""},
		{"both projects", list, `{"resourceNames":["projects/acme-web","projects/acme-web-prod"]}`, nil, 0, ""},
		{"a listed view", list, `{"resourceNames":["` + view + `"]}`, nil, 0, ""},
		{"answer-shaping query", list + "?alt=json&prettyPrint=false&fields=entries&%24.xgafv=2", `{"resourceNames":["projects/acme-web"]}`, nil, 0, ""},
		{"user project listed", list, `{"resourceNames":["projects/acme-web"]}`, map[string]string{"X-Goog-User-Project": "acme-web-prod"}, 0, ""},
		{"identity encoding", list, `{"resourceNames":["projects/acme-web"]}`, map[string]string{"Content-Encoding": "identity"}, 0, ""},

		{"another project", list, `{"resourceNames":["projects/other-proj"]}`, nil, 403, `"projects/other-proj" is not a listed project`},
		{"one listed, one not", list, `{"resourceNames":["projects/acme-web","projects/other-proj"]}`, nil, 403, `"projects/other-proj" is not a listed project`},
		{"organization", list, `{"resourceNames":["organizations/123456789012"]}`, nil, 403, `"organizations/123456789012" is not a listed project`},
		{"folder", list, `{"resourceNames":["folders/1"]}`, nil, 403, `"folders/1" is not a listed project`},
		{"billing account", list, `{"resourceNames":["billingAccounts/000000-000000-000000"]}`, nil, 403, `is not a listed project`},
		{"project number", list, `{"resourceNames":["projects/123456789"]}`, nil, 403, `"projects/123456789" is not a listed project`},
		{"another project's view", list, `{"resourceNames":["projects/other-proj/locations/global/buckets/_Default/views/_AllLogs"]}`, nil, 403, "is not a listed project"},
		{"a bucket, not a view", list, `{"resourceNames":["projects/acme-web/locations/global/buckets/_Default"]}`, nil, 403, "is not a listed project"},
		{"prefix of a listed id", list, `{"resourceNames":["projects/acme-we"]}`, nil, 403, "is not a listed project"},
		{"resource_names", list, `{"resource_names":["projects/acme-web"]}`, nil, 403, `"resource_names" is refused`},
		{"resource_names beside resourceNames", list, `{"resourceNames":["projects/acme-web"],"resource_names":["organizations/1"]}`, nil, 403, `"resource_names" is refused`},
		{"resourceNames twice", list, `{"resourceNames":["projects/acme-web"],"resourceNames":["organizations/1"]}`, nil, 403, `"resourceNames" appears twice`},
		{"projectIds", list, `{"resourceNames":["projects/acme-web"],"projectIds":["other-proj"]}`, nil, 403, `"projectIds" is refused`},
		{"unknown key", list, `{"resourceNames":["projects/acme-web"],"x":1}`, nil, 403, `"x" is refused`},
		{"no resourceNames", list, `{"filter":"x"}`, nil, 403, "resourceNames must list the projects to read"},
		{"empty resourceNames", list, `{"resourceNames":[]}`, nil, 403, "resourceNames must list the projects to read"},
		{"resourceNames a string", list, `{"resourceNames":"projects/acme-web"}`, nil, 403, "resourceNames must list the projects to read"},
		{"a number in resourceNames", list, `{"resourceNames":[1]}`, nil, 403, "resourceNames must list the projects to read"},
		{"array body", list, `[]`, nil, 403, "the body is not a JSON object"},
		{"empty body", list, ``, nil, 403, "the body is not a JSON object"},
		{"two objects", list, `{} {}`, nil, 403, "the body is not a JSON object"},
		{"userProject query", list + "?userProject=x", `{"resourceNames":["projects/acme-web"]}`, nil, 403, `the query parameter "userProject" is refused`},
		{"field as query", list + "?resourceNames=organizations/1", `{"resourceNames":["projects/acme-web"]}`, nil, 403, `the query parameter "resourceNames" is refused`},
		{"query that does not parse", list + "?alt=json;x=1", `{"resourceNames":["projects/acme-web"]}`, nil, 403, "the query does not parse"},
		{"method override", list, `{"resourceNames":["projects/acme-web"]}`, map[string]string{"X-HTTP-Method-Override": "DELETE"}, 403, "a method override is refused"},
		{"user project not listed", list, `{"resourceNames":["projects/acme-web"]}`, map[string]string{"X-Goog-User-Project": "other-proj"}, 403, "x-goog-user-project must be a listed project"},
		{"gzip", list, `{"resourceNames":["projects/acme-web"]}`, map[string]string{"Content-Encoding": "gzip"}, 403, "an encoded body is refused"},
		{"over 1 MiB", list, `{"resourceNames":["projects/acme-web"],"filter":"` + strings.Repeat("a", MaxCheckBody) + `"}`, nil, 413, "the body is over 1 MiB"},
	} {
		u, err := url.Parse("https://logging.googleapis.com" + tc.path)
		if err != nil {
			t.Fatal(err)
		}
		if a, why := c.Decide(http.MethodPost, u); a != AccessCheck {
			t.Errorf("%s: Decide %v %q, want AccessCheck", tc.name, a, why)
			continue
		}
		h := http.Header{}
		for k, v := range tc.hdr {
			h.Set(k, v)
		}
		code, why := c.RunChecks(&CheckRequest{Method: http.MethodPost, URL: u, Header: h, Body: []byte(tc.body)})
		prefix := "services.gcloud: POST " + u.Path + ": "
		ok := code == tc.code && why == ""
		if tc.code != 0 {
			ok = code == tc.code && strings.HasPrefix(why, prefix) && strings.Contains(why[len(prefix):], tc.why)
		}
		if !ok {
			t.Errorf("%s: %d %q, want %d %q", tc.name, code, why, tc.code, tc.why)
		}
	}
}

// TestGcloudLoggingReadScope: logging.read allows the listed projects' log names and checks
// entries:list; everything else on logging.googleapis.com is refused, as is all of it without
// the group.
func TestGcloudLoggingReadScope(t *testing.T) {
	const base = "https://logging.googleapis.com"
	for _, tc := range []struct {
		groups, method, path string
		want                 Access
	}{
		{`["logging.read"]`, http.MethodGet, "/v2/projects/acme-web/logs", AccessAllow},
		{`["logging.read"]`, http.MethodGet, "/v2/projects/acme-web-prod/logs?pageToken=x", AccessAllow},
		{`["logging.read"]`, http.MethodPost, "/v2/entries:list", AccessCheck},
		{`["logging.read"]`, http.MethodGet, "/v2/projects/other-proj/logs", AccessRefuse},
		{`["logging.read"]`, http.MethodGet, "/v2/projects/acme-web/logs/x", AccessRefuse},
		{`["logging.read"]`, http.MethodDelete, "/v2/projects/acme-web/logs/x", AccessRefuse},
		{`["logging.read"]`, http.MethodGet, "/v2/projects/acme-web/sinks", AccessRefuse},
		{`["logging.read"]`, http.MethodGet, "/v2/projects/acme-web/settings", AccessRefuse},
		{`["logging.read"]`, http.MethodGet, "/v2/projects/acme-web/locations/global/recentQueries", AccessRefuse},
		{`["logging.read"]`, http.MethodGet, "/v2/projects/acme-web/locations/global/savedQueries", AccessRefuse},
		{`["logging.read"]`, http.MethodGet, "/v2/monitoredResourceDescriptors", AccessRefuse},
		{`["logging.read"]`, http.MethodPost, "/v2/entries:write", AccessRefuse},
		{`["logging.read"]`, http.MethodPost, "/v2/entries:tail", AccessRefuse},
		{`["logging.read"]`, http.MethodPost, "/v2/entries:list/", AccessRefuse},
		{`["logging.read"]`, http.MethodPost, "/batch", AccessRefuse},
		{`["logging.read"]`, http.MethodPost, "/v1/entries:list", AccessRefuse},
		{`["logging.read"]`, http.MethodGet, "/v2/entries:list", AccessRefuse},
		{`[]`, http.MethodGet, "/v2/projects/acme-web/logs", AccessRefuse},
		{`[]`, http.MethodPost, "/v2/entries:list", AccessRefuse},
	} {
		c := gcloudPolicy(t, tc.groups)
		u, _ := url.Parse(base + tc.path)
		if a, why := c.Decide(tc.method, u); a != tc.want {
			t.Errorf("%s %s %s: %v %q, want %v", tc.groups, tc.method, tc.path, a, why, tc.want)
		}
	}
}

// TestGcloudEntryLoad: mint only on the gcloud entry with bearer auth; list params checked.
func TestGcloudEntryLoad(t *testing.T) {
	load := func(entry string) error {
		_, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{}},"credentials":[` + entry + `]}`))
		return err
	}
	if err := load(gcloudEntry(`["logging.read"]`, "")); err != nil {
		t.Errorf("the gcloud entry: %v", err)
	}
	one := strings.Replace(gcloudEntry(`["logging.read"]`, ""), `["acme-web","acme-web-prod"]`, `"acme-web"`, 1)
	if err := load(one); err != nil {
		t.Errorf("a single project as a string: %v", err)
	}
	for name, tc := range map[string]struct{ entry, want string }{
		"unknown mint":            {strings.Replace(gcloudEntry(`[]`, ""), `"google-authorized-user"`, `"aws"`, 1), "mint"},
		"mint on another service": {strings.Replace(gcloudEntry(`[]`, ""), `"service":"gcloud"`, `"service":"other"`, 1), "only the gcloud entry"},
		"mint with basic auth":    {strings.Replace(gcloudEntry(`[]`, ""), `"auth":"bearer"`, `"auth":{"basic":"me"}`, 1), "bearer"},
		"mint null":               {strings.Replace(gcloudEntry(`[]`, ""), `"google-authorized-user"`, `null`, 1), "null"},
		"empty project list":      {strings.Replace(gcloudEntry(`[]`, ""), `["acme-web","acme-web-prod"]`, `[]`, 1), "empty"},
		"project twice":           {strings.Replace(gcloudEntry(`[]`, ""), `["acme-web","acme-web-prod"]`, `["acme-web","acme-web"]`, 1), "twice"},
		"project number":          {strings.Replace(gcloudEntry(`[]`, ""), `["acme-web","acme-web-prod"]`, `["123456789"]`, 1), "does not match"},
		"project with a slash":    {strings.Replace(gcloudEntry(`[]`, ""), `["acme-web","acme-web-prod"]`, `["acme-web/x"]`, 1), "does not match"},
		"a list of numbers":       {strings.Replace(gcloudEntry(`[]`, ""), `["acme-web","acme-web-prod"]`, `[1]`, 1), "param"},
	} {
		err := load(tc.entry)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: %v, want an error naming %q", name, err, tc.want)
		}
	}
}

// TestGcloudArtifactsAlone: artifacts.read needs no project; a repo's host must be the entry's.
func TestGcloudArtifactsAlone(t *testing.T) {
	entry := strings.Replace(gcloudEntry(`["artifacts.read"]`, ""), `"project":["acme-web","acme-web-prod"]`,
		`"artifact":["us-maven.pkg.dev/acme-web/libs"]`, 1)
	load := func(e string) error {
		_, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{}},"credentials":[` + e + `]}`))
		return err
	}
	if err := load(entry); err == nil || !strings.Contains(err.Error(), "not on one of the entry's hosts") {
		t.Errorf("a repo on a host the entry lacks: %v", err)
	}
	if err := load(strings.Replace(entry, `"logging.googleapis.com"`, `"logging.googleapis.com","us-maven.pkg.dev"`, 1)); err != nil {
		t.Errorf("artifacts.read alone: %v", err)
	}
}
