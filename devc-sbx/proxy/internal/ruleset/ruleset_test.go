package ruleset

import (
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ghapi"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

func load(t *testing.T, edit func(map[string]any), o policy.Options) *Ruleset {
	t.Helper()
	b, err := os.ReadFile("testdata/policy.json")
	if err != nil {
		t.Fatal(err)
	}
	if edit != nil {
		var m map[string]any
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatal(err)
		}
		edit(m)
		if b, err = json.Marshal(m); err != nil {
			t.Fatal(err)
		}
	}
	p, err := policy.ParseWith(b, o)
	if err != nil {
		t.Fatal(err)
	}
	return Build(p)
}

func service(rs *Ruleset, name string) *Service {
	for _, s := range rs.Services {
		if s.Name == name {
			return s
		}
	}
	return nil
}

func names(s []*Service) string {
	var out []string
	for _, x := range s {
		out = append(out, x.Name)
	}
	return strings.Join(out, " ")
}

func groupNames(gs []*Group, applied bool) []string {
	var out []string
	for _, g := range gs {
		if g.Applied == applied && !strings.HasPrefix(g.Name, "(") {
			out = append(out, g.Name)
		}
	}
	return out
}

func TestServicesAndOrder(t *testing.T) {
	rs := load(t, nil, policy.Options{})
	if got := names(rs.Services); got != "github claude cloudflare gcloud jira sentry" {
		t.Errorf("services %q", got)
	}
	for _, s := range rs.Services {
		if !s.Configured {
			t.Errorf("%s not configured", s.Name)
		}
	}
	claude := service(rs, "claude")
	if len(claude.Groups) != 1 || claude.Groups[0].Name != All || claude.Groups[0].Rules[0].Kind != KindAny {
		t.Errorf("claude: %+v", claude.Groups)
	}
	sentry := service(rs, "sentry")
	if sentry.Groups[0].Name != OwnRules || sentry.Groups[0].Rules[0].Path != "/api/0/projects/acme/**" || !sentry.Groups[0].Rules[0].Wildcard {
		t.Errorf("sentry: %+v", sentry.Groups[0].Rules[0])
	}
	if !reflect.DeepEqual(rs.Egress, Egress{Public: []string{"pypi.org"}, Private: []string{"db.local:5432"}, Deny: []string{"evil.example"}}) {
		t.Errorf("egress %+v", rs.Egress)
	}
}

// Every catalog group appears, in the file's order, applied exactly when the policy names it.
func TestEveryGroupAppliedFlag(t *testing.T) {
	rs := load(t, nil, policy.Options{})
	jira := service(rs, "jira")
	cat := catalog.Get("jira")
	if got := append(groupNames(jira.Groups, true), groupNames(jira.Groups, false)...); len(got) != len(cat.Order) {
		t.Errorf("jira groups %v, want all %d", got, len(cat.Order))
	}
	if got := groupNames(jira.Groups, true); !reflect.DeepEqual(got, []string{"issue.read", "comment.add"}) {
		t.Errorf("jira applied %v", got)
	}
	if jira.Groups[0].Name != Public || jira.Groups[0].Token == nil || *jira.Groups[0].Token {
		t.Errorf("jira's first group %+v, want (public) without the token", jira.Groups[0])
	}
	for _, g := range jira.Groups[1:] {
		if g.Description == "" {
			t.Errorf("%s has no description", g.Name)
		}
		for _, r := range g.Rules {
			if strings.Contains(r.Path, "{cloudId}") {
				t.Errorf("%s: %s kept {cloudId}", g.Name, r.Path)
			}
		}
	}
	gh := service(rs, "github")
	if got := groupNames(gh.Account.Groups, true); !reflect.DeepEqual(got, []string{"user.read"}) {
		t.Errorf("account applied %v", got)
	}
	api := gh.Repos[0]
	if api.Repo != "acme/api" || !reflect.DeepEqual(groupNames(api.Groups, true), []string{"repo.read", "pr.create", "pr.comment"}) {
		t.Errorf("acme/api applied %v", groupNames(api.Groups, true))
	}
	if n := len(api.Groups) + len(gh.Account.Groups); n != len(catalog.Get("github").Order) {
		t.Errorf("github groups %d, want %d", n, len(catalog.Get("github").Order))
	}
	if r := api.Groups[0].Rules[0]; r.Path != "/repos/acme/api/**" {
		t.Errorf("repo.read's first rule %+v, want the repo filled in", r)
	}
	if !api.Git.Fetch || !api.Git.Web || len(api.Git.Push) != 2 || api.Git.Tags[0].Tag != "v*" || api.Git.Workflows {
		t.Errorf("acme/api git %+v", api.Git)
	}
}

// A policy without Jira still lists the Jira catalog, not configured, its params as patterns;
// without Claude, Claude is listed, not configured.
func TestNotConfigured(t *testing.T) {
	rs := load(t, func(m map[string]any) {
		m["credentials"] = m["credentials"].([]any)[2:]
	}, policy.Options{})
	if got := names(rs.Services); got != "github claude cloudflare gcloud jira sentry" {
		t.Errorf("services %q", got)
	}
	jira := service(rs, "jira")
	if jira.Configured || len(groupNames(jira.Groups, true)) != 0 || len(groupNames(jira.Groups, false)) == 0 {
		t.Errorf("jira %+v", jira)
	}
	if _, ok := jira.Params["cloudId"].(map[string]string); !ok {
		t.Errorf("cloudId %v, want its pattern", jira.Params["cloudId"])
	}
	if c := service(rs, "claude"); c.Configured || len(c.Groups) != 0 {
		t.Errorf("claude %+v", c)
	}
}

// With AllowMissingParams, a Jira entry without params keeps {cloudId} and lists its pattern;
// without the option the policy is refused.
func TestAllowMissingParams(t *testing.T) {
	drop := func(m map[string]any) {
		delete(m["credentials"].([]any)[1].(map[string]any), "params")
	}
	b, _ := os.ReadFile("testdata/policy.json")
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	drop(m)
	b, _ = json.Marshal(m)
	if _, err := policy.Parse(b); err == nil {
		t.Fatal("a Jira entry without params was accepted")
	}
	rs := load(t, drop, policy.Options{AllowMissingParams: true})
	jira := service(rs, "jira")
	if !jira.Configured || !strings.Contains(jira.Groups[1].Rules[0].Path, "{cloudId}") {
		t.Errorf("jira %+v", jira.Groups[1].Rules[0])
	}
	if _, ok := jira.Params["cloudId"].(map[string]string); !ok {
		t.Errorf("cloudId %v, want its pattern", jira.Params["cloudId"])
	}
}

// The checks' field lists are the walker's own.
func TestChecksAreTheWalkers(t *testing.T) {
	f := ghapi.WalkerFields()
	want := map[string][]string{"always": f.Always, "viewer": f.Viewer, "in-repo reads": f.InRepoEdges, "nested reads": f.ForeignLeaves}
	for _, c := range service(load(t, nil, policy.Options{}), "github").Checks {
		if w, ok := want[c.Name]; ok && !reflect.DeepEqual(c.Fields, w) {
			t.Errorf("%s fields %v, want %v", c.Name, c.Fields, w)
		}
		delete(want, c.Name)
	}
	if len(want) > 0 {
		t.Errorf("checks missing: %v", want)
	}
	if len(f.ForeignLeaves) == 0 || len(f.Always) == 0 {
		t.Error("walker lists empty")
	}
}

// The CLI's test fixtures (cli/tests/testdata/ruleset*.json) are this package's output for
// testdata/policy*.json: a change here that the CLI's tests have not seen fails. Regenerate with
// go run ./cmd/devc-sbx-proxy rules --policy internal/ruleset/testdata/policy.json.
func TestCLIFixtures(t *testing.T) {
	for policyFile, fixture := range map[string]string{
		"testdata/policy.json":     "../../../cli/tests/testdata/ruleset.json",
		"testdata/policy-min.json": "../../../cli/tests/testdata/ruleset-min.json",
	} {
		b, err := os.ReadFile(policyFile)
		if err != nil {
			t.Fatal(err)
		}
		p, err := policy.Parse(b)
		if err != nil {
			t.Fatal(err)
		}
		got, _ := json.MarshalIndent(Build(p), "", "  ")
		want, err := os.ReadFile(fixture)
		if err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(string(got)) != strings.TrimSpace(string(want)) {
			t.Errorf("%s is not %s's ruleset; regenerate it", fixture, policyFile)
		}
	}
}

// A pattern key is a row of its own, the key as written; {repo} in its paths is the key's
// pattern part.
func TestPatternRows(t *testing.T) {
	rs := load(t, func(m map[string]any) {
		repos := m["github"].(map[string]any)["repos"].(map[string]any)
		repos["acme/*"] = map[string]any{"allow": []any{"repo.read"}}
		repos["acme/svc-*"] = map[string]any{}
	}, policy.Options{})
	gh := service(rs, "github")
	var got []string
	for _, r := range gh.Repos {
		got = append(got, r.Repo)
	}
	if want := []string{"acme/*", "acme/api", "acme/svc-*", "acme/web"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("rows %v, want %v", got, want)
	}
	star := gh.Repos[0]
	if !reflect.DeepEqual(groupNames(star.Groups, true), []string{"repo.read"}) {
		t.Errorf("acme/* applied %v", groupNames(star.Groups, true))
	}
	if r := star.Groups[0].Rules[0]; r.Path != "/repos/acme/*/**" {
		t.Errorf("acme/*'s repo.read first rule %+v, want /repos/acme/*/**", r)
	}
	if r := gh.Repos[2].Groups[0].Rules[0]; r.Path != "/repos/acme/svc-*/**" {
		t.Errorf("acme/svc-*'s first rule %+v", r)
	}
}

// gcloud's project param is a list: listed as one, and each rule naming it is one rule per
// project; the checked rule carries the check's line.
func TestGcloudListParam(t *testing.T) {
	rs := load(t, nil, policy.Options{})
	g := service(rs, "gcloud")
	if !reflect.DeepEqual(g.Params["project"], []string{"acme-web", "acme-web-prod"}) {
		t.Errorf("project %v", g.Params["project"])
	}
	if got := groupNames(g.Groups, true); !reflect.DeepEqual(got, []string{"logging.read", "artifacts.read"}) {
		t.Fatalf("gcloud applied %v", got)
	}
	var got []string
	for _, r := range g.Groups[0].Rules {
		got = append(got, strings.Join(r.Methods, ",")+" "+r.Path+" "+r.Condition)
	}
	want := []string{
		"GET logging.googleapis.com/v2/projects/acme-web/logs ",
		"GET logging.googleapis.com/v2/projects/acme-web-prod/logs ",
		"POST logging.googleapis.com/v2/entries:list " + catalog.Checks[catalog.CheckGcloudLoggingEntriesList],
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("logging.read rules %q, want %q", got, want)
	}
	r := g.Groups[1].Rules[0]
	if r.Path != "us-central1-maven.pkg.dev/acme-web/libs-release/**" || r.Condition != catalog.Checks[catalog.CheckGcloudArtifactsRead] {
		t.Errorf("artifacts.read rule %+v", r)
	}
}

// Cloudflare: the account groups, then every kind with its listed resources; a kind's group is
// applied when some resource has it.
func TestCloudflare(t *testing.T) {
	rs := load(t, nil, policy.Options{})
	cf := service(rs, "cloudflare")
	if !cf.Configured || cf.Groups[0].Name != "account.read" || !cf.Groups[0].Applied || cf.Groups[1].Applied {
		t.Fatalf("account groups %+v", cf.Groups)
	}
	if len(cf.Kinds) != len(catalog.CloudflareKinds) {
		t.Fatalf("%d kinds", len(cf.Kinds))
	}
	workers := cf.Kinds[0]
	want := []*Resource{{Key: "dash", Allow: []string{"worker.deploy"}}, {Key: "dash-*", Allow: []string{}}}
	if workers.Kind != "workers" || !reflect.DeepEqual(workers.Resources, want) {
		t.Errorf("workers %+v", workers)
	}
	for _, g := range workers.Groups {
		if g.Applied != (g.Name == "worker.deploy") {
			t.Errorf("%s applied %v", g.Name, g.Applied)
		}
	}
	if got := workers.Groups[0].Rules[0].Path; got != "/client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/{script}" {
		t.Errorf("path %s", got)
	}
	if d1 := cf.Kinds[2]; len(d1.Resources) != 0 || len(d1.Groups) == 0 || d1.Groups[0].Applied {
		t.Errorf("a kind with nothing listed: %+v", d1)
	}

	cf = service(load(t, func(p map[string]any) {
		p["credentials"] = []any{}
	}, policy.Options{}), "cloudflare")
	if cf.Configured || len(cf.Groups) == 0 || len(cf.Kinds) != len(catalog.CloudflareKinds) || len(cf.Kinds[0].Resources) != 0 {
		t.Errorf("not configured: %+v", cf)
	}
}
