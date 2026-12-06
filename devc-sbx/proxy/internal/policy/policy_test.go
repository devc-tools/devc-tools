package policy

import (
	"encoding/json"
	"errors"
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

const ph = "devcsbx_0123456789abcdefghijABCDEFGHIJ0123456789"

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

func TestHostAllowed(t *testing.T) {
	p, err := Parse([]byte(`{"version":1,"placeholder":"` + ph + `","github":{"repos":{}},
		"egress":{"mode":"allowlist","allow":["registry.npmjs.org","*.example.com"]}}`))
	if err != nil {
		t.Fatal(err)
	}
	for host, want := range map[string]bool{
		"registry.npmjs.org":            true,
		"npmjs.org":                     false,
		"a.example.com":                 true,
		"a.b.example.com":               true,
		"example.com":                   false,
		"badexample.com":                false,
		"objects.githubusercontent.com": true,
		"codeload.github.com":           true,
		"raw.githubusercontent.com":     true,
		"evil.com":                      false,
	} {
		if got := p.HostAllowed(host); got != want {
			t.Errorf("HostAllowed(%q) = %v, want %v", host, got, want)
		}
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
		"repo":       {props(defs["repo"]), tags(Repo{})},
		"branchRule": {props(defs["branchRule"]), tags(Rule{})},
		"tagRule":    {props(defs["tagRule"]), tags(TagRule{})},
	} {
		if !reflect.DeepEqual(pair[0], pair[1]) {
			t.Errorf("%s: schema has %v, Go has %v", name, pair[0], pair[1])
		}
	}
}
