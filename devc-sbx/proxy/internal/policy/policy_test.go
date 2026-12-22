package policy

import (
	"encoding/json"
	"errors"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
)

const schemaDir = "../../../schema"

type fixtureCase struct {
	Name          string         `json:"name"`
	Repo          string         `json:"repo"`
	DefaultBranch *string        `json:"default_branch"`
	Commands      [][3]string    `json:"commands"`
	Ancestry      map[string]any `json:"ancestry"`
	// Guarded answers GuardedDiff, keyed "<old>..<new>": an object with "vs_default" and
	// "vs_remote" path lists, or "moved" or "error".
	Guarded map[string]json.RawMessage `json:"guarded"`
	Expect  []fixtureExpected          `json:"expect"`
}

type fixtureExpected struct {
	Ref          string `json:"ref"`
	Verdict      string `json:"verdict"`
	ReasonPrefix string `json:"reason_prefix"`
}

// fixtureChecker answers from a case: a null default_branch is a failed lookup; ancestry
// values are true, false or "moved".
type fixtureChecker struct {
	t *testing.T
	c fixtureCase
}

func (f fixtureChecker) DefaultBranch() (string, error) {
	if f.c.DefaultBranch == nil {
		return "", errors.New("HTTP 404")
	}
	return *f.c.DefaultBranch, nil
}

func (f fixtureChecker) IsAncestor(_, old, new string) (bool, error) {
	v, ok := f.c.Ancestry[old+".."+new]
	if !ok {
		f.t.Errorf("%s: ancestry %s..%s asked but not in the case", f.c.Name, old[:7], new[:7])
		return false, errors.New("not in the case")
	}
	switch v {
	case true:
		return true, nil
	case false:
		return false, nil
	case "moved":
		return false, ErrMoved
	}
	f.t.Fatalf("%s: bad ancestry value %v", f.c.Name, v)
	return false, nil
}

func (f fixtureChecker) GuardedDiff(_, old, new, def string) ([]string, []string, error) {
	if f.c.DefaultBranch == nil || def != *f.c.DefaultBranch {
		f.t.Errorf("%s: GuardedDiff given default branch %q", f.c.Name, def)
	}
	raw, ok := f.c.Guarded[old+".."+new]
	if !ok {
		f.t.Errorf("%s: workflow files of %s..%s asked but not in the case", f.c.Name, old[:7], new[:7])
		return nil, nil, errors.New("not in the case")
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		switch s {
		case "moved":
			return nil, nil, ErrMoved
		case "error":
			return nil, nil, errors.New("git diff-tree: fatal: bad object")
		}
		f.t.Fatalf("%s: bad guarded value %q", f.c.Name, s)
	}
	var d struct {
		VsDefault []string `json:"vs_default"`
		VsRemote  []string `json:"vs_remote"`
	}
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&d); err != nil {
		f.t.Fatalf("%s: bad guarded value: %v", f.c.Name, err)
	}
	return d.VsDefault, d.VsRemote, nil
}

func TestFixtures(t *testing.T) {
	dirs, err := filepath.Glob(filepath.Join(schemaDir, "fixtures", "*"))
	if err != nil || len(dirs) == 0 {
		t.Fatalf("no fixtures: %v", err)
	}
	for _, dir := range dirs {
		if strings.HasPrefix(filepath.Base(dir), "credentials") {
			t.Run(filepath.Base(dir), func(t *testing.T) { runCredentialFixture(t, dir) })
			continue
		}
		if strings.HasPrefix(filepath.Base(dir), "egress") {
			t.Run(filepath.Base(dir), func(t *testing.T) { runEgressFixture(t, dir) })
			continue
		}
		if strings.HasPrefix(filepath.Base(dir), "repo-keys") {
			t.Run(filepath.Base(dir), func(t *testing.T) { runRepoKeyFixture(t, dir) })
			continue
		}
		if strings.HasPrefix(filepath.Base(dir), "github-api") {
			// The API decision's fixtures: run by internal/ghapi; here the policy loads.
			if _, err := Load(filepath.Join(dir, "policy.json")); err != nil {
				t.Errorf("%s: %v", filepath.Base(dir), err)
			}
			continue
		}
		t.Run(filepath.Base(dir), func(t *testing.T) {
			p, err := Load(filepath.Join(dir, "policy.json"))
			if err != nil {
				t.Fatal(err)
			}
			b, err := os.ReadFile(filepath.Join(dir, "cases.json"))
			if err != nil {
				t.Fatal(err)
			}
			var cases []fixtureCase
			dec := json.NewDecoder(strings.NewReader(string(b)))
			dec.DisallowUnknownFields()
			if err := dec.Decode(&cases); err != nil {
				t.Fatal(err)
			}
			for _, c := range cases {
				repo := p.Repo(c.Repo)
				if repo == nil {
					t.Errorf("%s: repo %s not listed", c.Name, c.Repo)
					continue
				}
				cmds := make([]Command, len(c.Commands))
				for i, x := range c.Commands {
					cmds[i] = Command{Old: x[0], New: x[1], Ref: x[2]}
				}
				got := Decide(repo, cmds, fixtureChecker{t: t, c: c})
				if len(got) != len(c.Expect) {
					t.Errorf("%s: %d verdicts, want %d", c.Name, len(got), len(c.Expect))
					continue
				}
				for i, want := range c.Expect {
					g := got[i]
					if g.Ref != want.Ref || g.Verdict != want.Verdict || !strings.HasPrefix(g.Reason, want.ReasonPrefix) ||
						(want.ReasonPrefix == "" && g.Reason != "") {
						t.Errorf("%s: %s: got %s %q, want %s %q…", c.Name, want.Ref, g.Verdict, g.Reason, want.Verdict, want.ReasonPrefix)
					}
				}
			}
		})
	}
}

// egressCase is a case of the fixtures/egress* directories: a request to host:port, and the
// address the host resolves to (none: the decision before dialing must settle it).
type egressCase struct {
	Name         string   `json:"name"`
	Host         string   `json:"host"`
	Port         int      `json:"port"`
	IP           string   `json:"ip"`
	Attached     []string `json:"attached"`
	Want         string   `json:"want"`
	ReasonPrefix string   `json:"reason_prefix"`
}

func runEgressFixture(t *testing.T, dir string) {
	p, err := Load(filepath.Join(dir, "policy.json"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []egressCase
	dec := json.NewDecoder(strings.NewReader(string(b)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		var attached []netip.Prefix
		for _, a := range c.Attached {
			attached = append(attached, netip.MustParsePrefix(a))
		}
		v := p.DecideEgress(c.Host, c.Port)
		verdict, reason := Allow, ""
		if !v.Allowed {
			verdict, reason = Refuse, ReasonPrefix+v.Reason
		} else if c.IP != "" {
			if r := v.CheckAddr(netip.MustParseAddr(c.IP), attached); r != "" {
				verdict, reason = Refuse, ReasonPrefix+r
			}
		} else if c.Want == Allow {
			t.Errorf("%s: an allowed case needs the ip it resolves to", c.Name)
		}
		if verdict != c.Want || !strings.HasPrefix(reason, c.ReasonPrefix) || (c.ReasonPrefix == "" && reason != "") {
			t.Errorf("%s: got %s %q, want %s %q…", c.Name, verdict, reason, c.Want, c.ReasonPrefix)
		}
	}
}

// credentialCase is a case of the fixtures/credentials* directories: the credential the
// host-first decision picks for host (and the entry's service), whether plain egress to it on
// port 443 is allowed, and the entry's verdict on requests ("allow", "public", "refuse", or
// "check": allowed only if a checked rule's check passes, which needs the body).
type credentialCase struct {
	Name       string `json:"name"`
	Host       string `json:"host"`
	Credential string `json:"credential"`
	Service    string `json:"service"`
	Egress     string `json:"egress"`
	Requests   []struct {
		Method       string `json:"method"`
		Path         string `json:"path"`
		Want         string `json:"want"`
		ReasonPrefix string `json:"reason_prefix"`
	} `json:"requests"`
}

func runCredentialFixture(t *testing.T, dir string) {
	p, err := Load(filepath.Join(dir, "policy.json"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []credentialCase
	dec := json.NewDecoder(strings.NewReader(string(b)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		kind, entry := p.CredentialFor(c.Host)
		if kind != c.Credential {
			t.Errorf("%s: credential %s, want %s", c.Name, kind, c.Credential)
		}
		if entry != nil && entry.Service != c.Service || entry == nil && c.Service != "" {
			t.Errorf("%s: service %v, want %q", c.Name, entry, c.Service)
		}
		v := p.DecideEgress(c.Host, 443)
		if got := map[bool]string{true: Allow, false: Refuse}[v.Allowed]; got != c.Egress {
			t.Errorf("%s: egress %s (%s), want %s", c.Name, got, v.Reason, c.Egress)
		}
		if len(c.Requests) > 0 && entry == nil {
			t.Errorf("%s: requests on a host with no entry", c.Name)
			continue
		}
		for _, r := range c.Requests {
			u, err := url.Parse("https://" + c.Host + r.Path)
			if err != nil {
				t.Fatal(err)
			}
			a, reason := entry.Decide(r.Method, u)
			got := map[Access]string{AccessAllow: "allow", AccessPublic: "public", AccessRefuse: "refuse", AccessCheck: "check"}[a]
			if got != r.Want || !strings.HasPrefix(reason, r.ReasonPrefix) {
				t.Errorf("%s: %s %s: %s %q, want %s %q…", c.Name, r.Method, r.Path, got, reason, r.Want, r.ReasonPrefix)
			}
		}
	}
}

func TestInvalidPolicies(t *testing.T) {
	files, _ := filepath.Glob(filepath.Join(schemaDir, "invalid", "*.json"))
	if len(files) == 0 {
		t.Fatal("no invalid fixtures")
	}
	for _, f := range files {
		if _, err := Load(f); err == nil {
			t.Errorf("%s: loaded, want an error", filepath.Base(f))
		}
	}
}

const ph = "DEVCSBX_0123456789abcdefghijABCDEFGHIJ0123456789"

// TestPlaceholderCase: DEVCSBX_ is made now; devcsbx_ (before 2026-12-07) is still read.
func TestPlaceholderCase(t *testing.T) {
	for _, tc := range []struct {
		ph string
		ok bool
	}{
		{ph, true},
		{"devcsbx_0123456789abcdefghijABCDEFGHIJ0123456789", true},
		{"DevcSbx_0123456789abcdefghijABCDEFGHIJ0123456789", false},
	} {
		_, err := Parse([]byte(`{"version":1,"placeholder":"` + tc.ph + `","github":{"repos":{}}}`))
		if (err == nil) != tc.ok {
			t.Errorf("%s: err = %v, want ok %v", tc.ph, err, tc.ok)
		}
	}
}

func TestDefaults(t *testing.T) {
	p, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{"O/R":{}}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if p.GitHub.Unlisted != UnlistedRefuse || p.Egress.Mode != EgressOpen {
		t.Errorf("defaults: unlisted %q, egress %q", p.GitHub.Unlisted, p.Egress.Mode)
	}
	r := p.Repo("o/r")
	if r == nil || !r.CanRead() || r.CanPush() || r.Name != "O/R" || r.Workflows {
		t.Fatalf("repo defaults wrong: %+v", r)
	}
	if p.Repo("o/other") != nil {
		t.Error("unlisted repo found")
	}
	if _, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{}}} {}`)); err == nil {
		t.Error("trailing data accepted")
	}
}

func TestWorkflowsKey(t *testing.T) {
	p, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{"o/a":{"workflows":true},"o/b":{"workflows":false}}}}`))
	if err != nil {
		t.Fatal(err)
	}
	if !p.Repo("o/a").Workflows || p.Repo("o/b").Workflows {
		t.Error("workflows not read")
	}
	if _, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{"o/a":{"workflows":"yes"}}}}`)); err == nil {
		t.Error("a non-boolean workflows accepted")
	}
}

func TestNewGuardedPaths(t *testing.T) {
	for _, c := range []struct {
		def, rem  []string
		hasRemote bool
		want      []string
	}{
		{nil, nil, false, nil},
		{[]string{"a", "b"}, nil, false, []string{"a", "b"}},
		{[]string{"a", "b"}, []string{"b", "c"}, true, []string{"b"}},
		{[]string{"a"}, nil, true, nil},
	} {
		if got := NewGuardedPaths(c.def, c.rem, c.hasRemote); !reflect.DeepEqual(got, c.want) {
			t.Errorf("NewGuardedPaths(%v, %v, %v) = %v, want %v", c.def, c.rem, c.hasRemote, got, c.want)
		}
	}
}

func TestDecideEgress(t *testing.T) {
	p, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{}},
		"egress":{"mode":"allowlist","public":["registry.npmjs.org","*.example.com"],"private":["api.test:8443","10.0.0.5:5432","[fd00::5]:80","*.corp.test"]}}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Egress.Deny) != 0 {
		t.Errorf("defaults: deny %v", p.Egress.Deny)
	}
	for _, c := range []struct {
		host      string
		port      int
		allowed   bool
		publicOK  bool
		privateOK bool
	}{
		{"registry.npmjs.org", 443, true, true, false},
		{"npmjs.org", 443, false, false, false},
		{"a.example.com", 443, true, true, false},
		{"a.b.example.com", 8080, true, true, false},
		{"example.com", 443, false, false, false},
		{"badexample.com", 443, false, false, false},
		{"objects.githubusercontent.com", 443, true, true, false},
		{"codeload.github.com", 443, true, true, false},
		{"raw.githubusercontent.com", 443, true, true, false},
		{"evil.com", 443, false, false, false},
		{"api.test", 8443, true, false, true},
		{"api.test", 443, false, false, false},
		{"10.0.0.5", 5432, true, false, true},
		{"fd00::5", 80, true, false, true},
		{"fd00:0::5", 80, true, false, true},
		{"fd00::5", 81, false, false, false},
		{"db.corp.test", 5432, true, false, true},
		{"a.b.corp.test", 22, true, false, true},
		{"corp.test", 22, false, false, false},
	} {
		v := p.DecideEgress(c.host, c.port)
		if v.Allowed != c.allowed || v.Allowed && (v.PublicOK != c.publicOK || v.PrivateOK != c.privateOK) {
			t.Errorf("DecideEgress(%q, %d) = %+v, want allowed %v publicOK %v privateOK %v", c.host, c.port, v, c.allowed, c.publicOK, c.privateOK)
		}
	}
	for _, bad := range []string{
		`{"mode":"open","private":"deny"}`,
		`{"mode":"open","private":["*"]}`,
		`{"mode":"open","allow":["a.com"]}`,
		`{"mode":"open","public":["a.com:0"]}`,
		`{"mode":"open","public":["a.com:65536"]}`,
		`{"mode":"open","public":["a.com:080"]}`,
		`{"mode":"open","public":["*:443"]}`,
		`{"mode":"open","public":["A.com"]}`,
		`{"mode":"open","public":["fd00::5"]}`,
		`{"mode":"open","public":["[fd00::zz]"]}`,
		`{"mode":"open","public":["[10.0.0.1]"]}`,
		`{"mode":"open","public":["10.0.0.0/8"]}`,
		`{"mode":"open","deny":["github.com"]}`,
		`{"mode":"open","deny":["api.github.com:443"]}`,
		`{"mode":"open","deny":["uploads.github.com"]}`,
		`{"public":[]}`,
	} {
		if _, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{}},"egress":` + bad + `}`)); err == nil {
			t.Errorf("egress %s accepted", bad)
		}
	}
	if _, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{}},"egress":{"mode":"open","deny":["*.github.com","gist.github.com:443","[::1]:80","65535.example:65535"]}}`)); err != nil {
		t.Errorf("valid deny list refused: %v", err)
	}
}

func TestAddrClass(t *testing.T) {
	attached := []netip.Prefix{netip.MustParsePrefix("172.18.0.0/16"), netip.MustParsePrefix("203.0.113.0/24"), netip.MustParsePrefix("2001:db8:1::/64")}
	for addr, want := range map[string]Class{
		"93.184.216.34":        Public,
		"8.8.8.8":              Public,
		"2606:4700::1111":      Public,
		"127.0.0.1":            Loopback,
		"127.255.0.9":          Loopback,
		"::1":                  Loopback,
		"0.0.0.0":              Unspecified,
		"0.1.2.3":              Unspecified,
		"::":                   Unspecified,
		"224.0.0.1":            Multicast,
		"239.255.255.250":      Multicast,
		"ff02::1":              Multicast,
		"255.255.255.255":      Broadcast,
		"10.1.2.3":             PrivateNetwork,
		"172.16.0.1":           PrivateNetwork,
		"172.31.255.255":       PrivateNetwork,
		"172.32.0.1":           Public,
		"192.168.65.254":       PrivateNetwork,
		"169.254.169.254":      LinkLocal,
		"100.64.0.1":           CGNAT,
		"100.127.255.255":      CGNAT,
		"100.128.0.1":          Public,
		"fd00::1":              UniqueLocal,
		"fc00::1":              UniqueLocal,
		"fe80::1":              LinkLocal,
		"fe80::1%eth0":         LinkLocal,
		"::ffff:10.0.0.1":      PrivateNetwork,
		"::ffff:127.0.0.1":     Loopback,
		"::ffff:93.184.216.34": Public,
		"::10.0.0.1":           PrivateNetwork,
		"::127.0.0.1":          Loopback,
		"64:ff9b::a00:1":       PrivateNetwork,
		"64:ff9b::7f00:1":      Loopback,
		"64:ff9b::5db8:d822":   Public,
		"64:ff9b:1::1":         PrivateNetwork,
		"172.18.0.3":           DockerNetwork,
		"203.0.113.7":          DockerNetwork,
		"::ffff:203.0.113.7":   DockerNetwork,
		"2001:db8:1::4":        DockerNetwork,
		"2001:db8:2::4":        Public,
	} {
		if got := AddrClass(netip.MustParseAddr(addr), attached); got != want {
			t.Errorf("AddrClass(%s) = %v, want %v", addr, got, want)
		}
	}
	if !Loopback.Always() || !Broadcast.Always() || Loopback.Private() || !DockerNetwork.Private() || Public.Always() || Public.Private() {
		t.Error("Always/Private wrong")
	}
}

func TestRuleSelection(t *testing.T) {
	rules := []Rule{
		{Branch: "*"},
		{Branch: "a/*"},
		{Branch: "a/b"},
		{Branch: "a/*/c"},
		{Branch: "x*"},
		{Branch: "*y"},
		{Branch: "main", Default: true},
	}
	for b, want := range map[string]int{
		"zzz":   0,
		"a/q":   1,
		"a/b":   2,
		"a/q/c": 3,
		"a/b/c": 3,
		"a/b/d": 1,
		"xy":    4, // "x*" and "*y" tie; the earlier wins
		"main":  -1,
	} {
		got := MatchBranch(rules, b, "main")
		gi := -1
		for i := range rules {
			if got == &rules[i] {
				gi = i
			}
		}
		if b == "main" {
			if got == nil || !got.Default {
				t.Errorf("main: got %+v, want the default rule", got)
			}
			continue
		}
		if gi != want {
			t.Errorf("MatchBranch(%q) = rule %d, want %d", b, gi, want)
		}
	}
	if MatchBranch([]Rule{{Branch: "*"}, {Branch: "main"}}, "main", "main") != nil {
		t.Error("the default branch matched a rule without default: true")
	}
	if MatchBranch([]Rule{{Branch: "dev", Default: true}}, "dev", "main") != nil {
		t.Error("a default rule matched a branch that is not the default")
	}
}

// A branch equal to the default branch but for case collides with it in a clone on a
// case-insensitive filesystem; it is treated as the default branch, which no rule then matches.
func TestDefaultBranchCaseVariant(t *testing.T) {
	rules := []Rule{
		{Branch: "*", Force: true},
		{Branch: "MAIN", Force: true},
		{Branch: "M*", Force: true},
		{Branch: "main", Default: true},
	}
	for _, b := range []string{"MAIN", "Main", "mAIN"} {
		if got := MatchBranch(rules, b, "main"); got != nil {
			t.Errorf("MatchBranch(%q) with default main = %+v, want no rule", b, got)
		}
	}
	if got := MatchBranch(rules, "main", "main"); got == nil || !got.Default {
		t.Errorf("main: got %+v, want the default rule", got)
	}
	if got := MatchBranch(rules, "mainline", "main"); got == nil || got.Branch != "*" {
		t.Errorf("mainline: got %+v, want *", got)
	}
	// The default branch itself may have capitals; its lower-case variant is refused too.
	if got := MatchBranch([]Rule{{Branch: "*"}, {Branch: "Main", Default: true}}, "main", "Main"); got != nil {
		t.Errorf("main with default Main: got %+v, want no rule", got)
	}

	main := "main"
	repo := &Repo{Name: "o/r", Push: rules, Workflows: true}
	got := Decide(repo, []Command{
		{Old: strings.Repeat("0", 40), New: strings.Repeat("1", 40), Ref: "refs/heads/feature"},
		{Old: strings.Repeat("0", 40), New: strings.Repeat("1", 40), Ref: "refs/heads/MAIN"},
	}, fixtureChecker{t: t, c: fixtureCase{Name: "case variant", DefaultBranch: &main}})
	want := ReasonPrefix + "MAIN differs from the default branch main of o/r only in case"
	if got[1].Verdict != Refuse || got[1].Reason != want {
		t.Errorf("MAIN: got %s %q, want refuse %q", got[1].Verdict, got[1].Reason, want)
	}
	if got[0].Verdict != Refuse || got[0].Reason != ReasonOtherRefused {
		t.Errorf("feature: got %s %q, want the other-refused reason", got[0].Verdict, got[0].Reason)
	}
}

func TestGlob(t *testing.T) {
	for _, c := range []struct {
		p, n string
		want bool
	}{
		{"*", "", true},
		{"*", "a/b/c", true},
		{"a*", "a", true},
		{"a*a", "a", false},
		{"a*a", "aa", true},
		{"*-rc", "release/v1-rc", true},
		{"a*b*c", "abc", true},
		{"a*b*c", "acb", false},
		{"v*", "x1", false},
	} {
		if got := Glob(c.p, c.n); got != c.want {
			t.Errorf("Glob(%q, %q) = %v, want %v", c.p, c.n, got, c.want)
		}
	}
}

// TestSchemaMatchesStructs keeps policy.schema.json's property names in step with the Go types.
func TestSchemaMatchesStructs(t *testing.T) {
	b, err := os.ReadFile(filepath.Join(schemaDir, "policy.schema.json"))
	if err != nil {
		t.Fatal(err)
	}
	var schema map[string]any
	if err := json.Unmarshal(b, &schema); err != nil {
		t.Fatal(err)
	}
	props := func(obj any) []string {
		m := obj.(map[string]any)["properties"].(map[string]any)
		var out []string
		for k := range m {
			out = append(out, k)
		}
		sort.Strings(out)
		return out
	}
	tags := func(v any) []string {
		rt := reflect.TypeOf(v)
		var out []string
		for i := range rt.NumField() {
			tag := strings.Split(rt.Field(i).Tag.Get("json"), ",")[0]
			if tag != "" && tag != "-" {
				out = append(out, tag)
			}
		}
		sort.Strings(out)
		return out
	}
	top := schema["properties"].(map[string]any)
	defs := schema["$defs"].(map[string]any)
	for name, pair := range map[string][2][]string{
		"policy":     {props(schema), tags(Policy{})},
		"github":     {props(top["github"]), tags(GitHub{})},
		"egress":     {props(top["egress"]), tags(Egress{})},
		"credential": {props(defs["credential"]), tags(Credential{})},
		"repo":       {props(defs["repo"]), tags(Repo{})},
		"branchRule": {props(defs["branchRule"]), tags(Rule{})},
		"tagRule":    {props(defs["tagRule"]), tags(TagRule{})},
	} {
		if !reflect.DeepEqual(pair[0], pair[1]) {
			t.Errorf("%s: schema has %v, Go has %v", name, pair[0], pair[1])
		}
	}
}

// repoKeyCase is a case of the fixtures/repo-keys* directories: the key a repo name is matched
// through (null: none, the repo is unlisted). The CLI's matchRepo runs the same cases.
type repoKeyCase struct {
	Name string  `json:"name"`
	Repo string  `json:"repo"`
	Key  *string `json:"key"`
}

func runRepoKeyFixture(t *testing.T, dir string) {
	p, err := Load(filepath.Join(dir, "policy.json"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var cases []repoKeyCase
	dec := json.NewDecoder(strings.NewReader(string(b)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		r := p.Repo(c.Repo)
		switch {
		case c.Key == nil && r != nil:
			t.Errorf("%s: %s matched %s, want none", c.Name, c.Repo, r.Label())
		case c.Key == nil:
		case r == nil:
			t.Errorf("%s: %s matched nothing, want %s", c.Name, c.Repo, *c.Key)
		case r.Pattern != "" && r.Pattern != *c.Key, r.Pattern == "" && r.Name != *c.Key:
			t.Errorf("%s: %s matched %s, want %s", c.Name, c.Repo, r.Label(), *c.Key)
		}
	}
}

func TestRepoKeys(t *testing.T) {
	for key, ok := range map[string]bool{
		"acme/api": true, "acme/*": true, "acme/svc-*": true, "acme/a.b_c-*": true,
		"*/*": false, "*/x": false, "acme/*-svc": false, "acme/a*b": false, "acme/**": false,
		"acme*/x": false, "acme/": false, "/x": false,
	} {
		_, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{"` + key + `":{}}}}`))
		if (err == nil) != ok {
			t.Errorf("%s: err = %v, want ok %v", key, err, ok)
		}
	}
	_, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{"acme/*":{},"ACME/*":{}}}}`))
	if err == nil || !strings.Contains(err.Error(), "listed twice") {
		t.Errorf("acme/* and ACME/*: err = %v, want listed twice", err)
	}
	// A pattern and the exact name it would match are two keys, not a duplicate.
	if _, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{"acme/*":{},"acme/x":{}}}}`)); err != nil {
		t.Errorf("acme/* and acme/x: %v", err)
	}
}

func TestRepoPatternCopy(t *testing.T) {
	p, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{
		"acme/*":{"push":[{"branch":"agent/*"}],"allow":["repo.read"]},
		"acme/api":{}}}}`))
	if err != nil {
		t.Fatal(err)
	}
	shared := p.GitHub.Repos["acme/*"]
	r := p.Repo("Acme/Web")
	if r == nil {
		t.Fatal("Acme/Web: no entry")
	}
	if r == shared {
		t.Fatal("the shared entry was returned, want a copy")
	}
	if r.Name != "Acme/Web" || r.Pattern != "acme/*" {
		t.Errorf("Name %q Pattern %q, want Acme/Web and acme/*", r.Name, r.Pattern)
	}
	if got := r.Label(); got != "Acme/Web (via acme/*)" {
		t.Errorf("Label() = %q", got)
	}
	if len(r.Push) != 1 || r.Push[0].Branch != "agent/*" || !reflect.DeepEqual(r.Allow, []string{"repo.read"}) {
		t.Errorf("the copy's rules: %+v", r)
	}
	if shared.Name != "acme/*" || shared.Pattern != "" {
		t.Errorf("the shared entry changed: Name %q Pattern %q", shared.Name, shared.Pattern)
	}
	if p.Repo("acme/other").Name != "acme/other" {
		t.Error("a second lookup did not get its own name")
	}
	exact := p.Repo("ACME/API")
	if exact != p.GitHub.Repos["acme/api"] || exact.Pattern != "" || exact.Label() != "acme/api" {
		t.Errorf("exact: %+v %q", exact, exact.Label())
	}
	if p.Repo("acme/") != nil || p.Repo("acme/x/y") != nil {
		t.Error("a name that is not owner/repo matched a pattern")
	}
}

func TestPatternRefusalText(t *testing.T) {
	p, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{
		"acme/*":{"push":[{"branch":"agent/*"}]}}}}`))
	if err != nil {
		t.Fatal(err)
	}
	main := "main"
	c := fixtureCase{Name: "pattern", DefaultBranch: &main}
	got := Decide(p.Repo("acme/web"), []Command{{Old: strings.Repeat("0", 40), New: strings.Repeat("1", 40), Ref: "refs/heads/feature"}}, fixtureChecker{t: t, c: c})
	if len(got) != 1 || got[0].Verdict != Refuse || got[0].Reason != "devc-sbx: no push rule for feature in acme/web (via acme/*)" {
		t.Errorf("got %+v", got)
	}
}
