package pathmatch

import (
	"net/url"
	"testing"
)

func TestMatchPath(t *testing.T) {
	for _, tc := range []struct {
		pattern, path string
		want          bool
	}{
		{"/a/**", "/a", true},
		{"/a/**", "/a/", true},
		{"/a/**", "/a/b/c", true},
		{"/a/**", "/ab", false},
		{"/a/**", "/", false},
		{"/**", "/", true},
		{"/**", "/x/y", true},
		{"/a/*", "/a/b", true},
		{"/a/*", "/a/", false},
		{"/a/*", "/a/b/c", false},
		{"/a/*/c", "/a/b/c", true},
		{"/a/*/c", "/a//c", false},
		{"/a/b", "/a/b", true},
		{"/a/b", "/a/b/", false},
		{"/a/b/", "/a/b", false},
		{"/a/b/", "/a/b/", true},
		{"/A/b", "/a/b", false},
		{"/", "/", true},
		{"/", "/a", false},
		{"/api/0/projects/acme/*/files/dsyms/", "/api/0/projects/acme/web/files/dsyms/", true},
		{"/a/x*", "/a/xy", false},
	} {
		if got := MatchPath(tc.pattern, tc.path); got != tc.want {
			t.Errorf("MatchPath(%q, %q) = %v, want %v", tc.pattern, tc.path, got, tc.want)
		}
	}
}

func TestMatchMethods(t *testing.T) {
	rules := []Rule{{Methods: []string{"GET", "HEAD"}, Paths: []string{"/r/**"}}, {Methods: []string{"*"}, Paths: []string{"/any"}}}
	for _, tc := range []struct {
		method, path string
		want         bool
	}{
		{"GET", "/r/x", true},
		{"HEAD", "/r", true},
		{"POST", "/r/x", false},
		{"get", "/r/x", false},
		{"DELETE", "/any", true},
		{"DELETE", "/any/", false},
	} {
		if got := Match(rules, tc.method, tc.path); got != tc.want {
			t.Errorf("%s %s: %v, want %v", tc.method, tc.path, got, tc.want)
		}
	}
	if Match(nil, "GET", "/") {
		t.Error("no rules matched")
	}
}

func TestCheckRule(t *testing.T) {
	ok := []Rule{
		{Methods: []string{"GET"}, Paths: []string{"/"}},
		{Methods: []string{"*"}, Paths: []string{"/**"}},
		{Methods: []string{"POST"}, Paths: []string{"/a/*/b/", "/c/**"}},
		{Methods: []string{"GET"}, Paths: []string{"/{literal}"}},
	}
	for _, r := range ok {
		if err := CheckRule(r, nil); err != nil {
			t.Errorf("%v: %v", r, err)
		}
	}
	bad := []Rule{
		{Paths: []string{"/"}},
		{Methods: []string{"GET"}},
		{Methods: []string{"get"}, Paths: []string{"/"}},
		{Methods: []string{"GET1"}, Paths: []string{"/"}},
		{Methods: []string{"GET"}, Paths: []string{"a"}},
		{Methods: []string{"GET"}, Paths: []string{"/a*"}},
		{Methods: []string{"GET"}, Paths: []string{"/**/a"}},
		{Methods: []string{"GET"}, Paths: []string{"/a/../b"}},
		{Methods: []string{"GET"}, Paths: []string{"/a/./b"}},
		{Methods: []string{"GET"}, Paths: []string{"/a//b"}},
		{Methods: []string{"GET"}, Paths: []string{"/a b"}},
		{Methods: []string{"GET"}, Paths: []string{"/a?b"}},
	}
	for _, r := range bad {
		if err := CheckRule(r, nil); err == nil {
			t.Errorf("%v: accepted", r)
		}
	}
	if err := CheckRule(Rule{Methods: []string{"GET"}, Paths: []string{"/{x}"}}, map[string]bool{"y": true}); err == nil {
		t.Error("an undeclared param accepted")
	}
}

func TestUnsafePath(t *testing.T) {
	for raw, want := range map[string]bool{
		"/a/b":      false,
		"/a/b/":     false,
		"/":         false,
		"/a%2Fb":    true,
		"/a%2fb":    true,
		"/a%5Cb":    true,
		"/a/../b":   true,
		"/a/./b":    true,
		"/a//b":     true,
		"/a/b?x=..": false,
		"/a%20b/c":  false,
	} {
		u, err := url.Parse(raw)
		if err != nil {
			t.Fatal(err)
		}
		if got := UnsafePath(u) != ""; got != want {
			t.Errorf("UnsafePath(%q) = %v, want %v", raw, got, want)
		}
	}
}

func TestFill(t *testing.T) {
	got, err := Fill("/ex/jira/{cloudId}/**", map[string]string{"cloudId": "abc"})
	if err != nil || got != "/ex/jira/abc/**" {
		t.Errorf("%q %v", got, err)
	}
	if _, err := Fill("/{x}", nil); err == nil {
		t.Error("missing value filled")
	}
}

// TestCheckedRules: a rule with a check never matches through Match; MatchedChecks lists the
// checks of the matching ones, each once, in order. Only a catalog's rule may have one.
func TestCheckedRules(t *testing.T) {
	rules := []Rule{
		{Methods: []string{"PUT"}, Paths: []string{"/a/*"}, Check: "one"},
		{Methods: []string{"PUT"}, Paths: []string{"/a/x"}, Check: "two"},
		{Methods: []string{"PUT"}, Paths: []string{"/a/*"}, Check: "one"},
		{Methods: []string{"GET"}, Paths: []string{"/a/*"}},
	}
	if Match(rules, "PUT", "/a/x") {
		t.Error("PUT /a/x matched without a check")
	}
	if !Match(rules, "GET", "/a/x") {
		t.Error("GET /a/x did not match")
	}
	if got := MatchedChecks(rules, "PUT", "/a/x"); len(got) != 2 || got[0] != "one" || got[1] != "two" {
		t.Errorf("checks: %v", got)
	}
	if got := MatchedChecks(rules, "GET", "/a/x"); got != nil {
		t.Errorf("GET checks: %v", got)
	}
	if err := CheckRule(rules[0], nil); err == nil {
		t.Error("a check on a rule without params accepted")
	}
	if err := CheckRule(rules[0], map[string]bool{}); err != nil {
		t.Error(err)
	}
}

// A catalog path may start with a host (or a {param} standing for one); it holds on that host
// only, and never matches with its host still on.
func TestHostPaths(t *testing.T) {
	params := map[string]bool{"repo": true}
	for p, ok := range map[string]bool{
		"a.example/x": true, "{repo}/**": true, "{repo}": false, "a.example": false,
		"{other}/x": false, "nodot/x": false, "A.example/x": false, "*.example/x": false, "a.example//x": false,
	} {
		if err := CheckPath(p, params); (err == nil) != ok {
			t.Errorf("%q: %v, want ok %v", p, err, ok)
		}
		if CheckPath(p, nil) == nil {
			t.Errorf("%q accepted in a custom rule", p)
		}
	}
	rules := []Rule{{Methods: []string{"GET"}, Paths: []string{"a.example/x/**", "/any"}}}
	for _, tc := range []struct {
		host, path string
		want       bool
	}{
		{"a.example", "/x/y", true},
		{"b.example", "/x/y", false},
		{"", "/x/y", false},
		{"b.example", "/any", true},
	} {
		if got := Match(ForHost(rules, tc.host), "GET", tc.path); got != tc.want {
			t.Errorf("%s %s: %v, want %v", tc.host, tc.path, got, tc.want)
		}
	}
	if Match(rules, "GET", "/x/y") {
		t.Error("a path with its host matched")
	}
}
