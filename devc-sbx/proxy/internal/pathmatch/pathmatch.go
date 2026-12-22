// Package pathmatch is the one method-and-path matcher of devc-sbx's service rules: a catalog's
// groups and public rules (after their {param} segments are filled) and a custom service's
// rules use it alike.
//
// A pattern is split on "/" into segments. "*" is exactly one non-empty segment; a final "/**"
// matches the path before it, that path with a trailing "/", and anything below; anything else
// is literal and case-sensitive, a trailing "/" counting. Methods are upper-case names, or "*"
// for any. Requests are matched on the decoded path, the query ignored, and only after
// UnsafePath found nothing wrong with them.
//
// A built-in catalog's path may start with a host instead of "/" ("logging.googleapis.com/v2/…",
// or a {param} whose value starts with one): it holds on that host only. ForHost picks a host's
// rules; a path still carrying its host matches nothing.
package pathmatch

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
)

// Rule is one rule: a request matches when its method is one of Methods and its path matches
// one of Paths. Check, only in a catalog's group rules, names a further check the proxy runs on
// a request the rule matches (see Match and MatchedChecks); a custom service's rule has none.
type Rule struct {
	Methods []string `json:"methods"`
	Paths   []string `json:"paths"`
	Check   string   `json:"check,omitempty"`
}

var methodRe = regexp.MustCompile(`^[A-Z]+$`)

// paramRe is a catalog's {param} segment.
var paramRe = regexp.MustCompile(`^\{([A-Za-z][A-Za-z0-9]*)\}$`)

// CheckRule reports what is wrong with a rule: an empty method or path list, a method that is
// not upper-case letters or "*", a bad path pattern (see CheckPath), a check on a rule that is
// not a catalog's. params, when non-nil, are the {param} names a path may use (a catalog's); nil
// means braces are literal and the rule may have no check. A check's name is the catalog's to
// judge.
func CheckRule(r Rule, params map[string]bool) error {
	if params == nil && r.Check != "" {
		return errors.New("check is only for the built-in catalogs' rules")
	}
	if len(r.Methods) == 0 {
		return errors.New("methods is empty")
	}
	if len(r.Paths) == 0 {
		return errors.New("paths is empty")
	}
	for _, m := range r.Methods {
		if m != "*" && !methodRe.MatchString(m) {
			return fmt.Errorf("method %q is not upper-case letters or \"*\"", m)
		}
	}
	for _, p := range r.Paths {
		if err := CheckPath(p, params); err != nil {
			return err
		}
	}
	return nil
}

// leadRe is a catalog path's leading host: a lower-case name with a dot.
var leadRe = regexp.MustCompile(`^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$`)

// ForHost is the rules as they hold on host: paths starting "/" as they are, those starting with
// host without it, the others left out (and a rule with no path left).
func ForHost(rules []Rule, host string) []Rule {
	out := make([]Rule, 0, len(rules))
	for _, r := range rules {
		paths := make([]string, 0, len(r.Paths))
		for _, p := range r.Paths {
			if strings.HasPrefix(p, "/") {
				paths = append(paths, p)
			} else if h, rest, ok := strings.Cut(p, "/"); ok && host != "" && h == host {
				paths = append(paths, "/"+rest)
			}
		}
		if len(paths) > 0 {
			out = append(out, Rule{Methods: r.Methods, Paths: paths, Check: r.Check})
		}
	}
	return out
}

// CheckPath reports what is wrong with a path pattern: not starting "/" (or, with params
// non-nil, a host or a {name} and then "/"), a "*" or "**" inside a
// segment, "**" not last, a ".", ".." or empty segment (a trailing "/" excepted), a backslash,
// a control character or whitespace. With params non-nil, a {name} segment must name one of
// them, and braces may appear nowhere else.
func CheckPath(p string, params map[string]bool) error {
	full := p
	if !strings.HasPrefix(p, "/") {
		lead, _, ok := strings.Cut(p, "/")
		m := paramRe.FindStringSubmatch(lead)
		if params == nil || !ok || m == nil && !leadRe.MatchString(lead) {
			return fmt.Errorf("path %q does not start with /", p)
		}
		if m != nil && !params[m[1]] {
			return fmt.Errorf("path %q: no param %q", p, m[1])
		}
		p = p[len(lead):]
	}
	for _, c := range p {
		if c <= ' ' || c == 0x7f || c == '\\' || c == '?' || c == '#' {
			return fmt.Errorf("path %q has a character paths cannot hold (space, control, \\, ? or #)", p)
		}
	}
	segs := strings.Split(p[1:], "/")
	for i, s := range segs {
		last := i == len(segs)-1
		switch {
		case s == "" && last:
		case s == "":
			return fmt.Errorf("path %q has an empty segment", full)
		case s == "." || s == "..":
			return fmt.Errorf("path %q has a %s segment", full, s)
		case s == "**":
			if !last {
				return fmt.Errorf("path %q: ** is only allowed as the last segment", full)
			}
		case s == "*":
		case strings.Contains(s, "*"):
			return fmt.Errorf("path %q: * and ** stand for whole segments", full)
		case params != nil && strings.ContainsAny(s, "{}"):
			m := paramRe.FindStringSubmatch(s)
			if m == nil {
				return fmt.Errorf("path %q: a {param} is a whole segment", full)
			}
			if !params[m[1]] {
				return fmt.Errorf("path %q: no param %q", full, m[1])
			}
		}
	}
	return nil
}

// Fill replaces each {name} segment of a path pattern with values[name]. A name with no value
// is an error (CheckPath with the same names has passed).
func Fill(p string, values map[string]string) (string, error) {
	segs := strings.Split(p, "/")
	for i, s := range segs {
		if m := paramRe.FindStringSubmatch(s); m != nil {
			v, ok := values[m[1]]
			if !ok {
				return "", fmt.Errorf("path %q: no value for %q", p, m[1])
			}
			segs[i] = v
		}
	}
	return strings.Join(segs, "/"), nil
}

// UnsafePath names what makes a request path unfit to judge (so no rule can be fooled by what
// the upstream normalises): an encoded slash or backslash, a backslash, a ".", ".." or empty
// segment (a trailing "/" excepted), or a path not starting "/". Empty when the path is plain.
func UnsafePath(u *url.URL) string {
	ep := strings.ToLower(u.EscapedPath())
	if strings.Contains(ep, "%2f") || strings.Contains(ep, "%5c") || strings.Contains(u.Path, `\`) {
		return "an encoded slash or a backslash"
	}
	if !strings.HasPrefix(u.Path, "/") {
		return "a path not starting with /"
	}
	segs := strings.Split(u.Path[1:], "/")
	for i, seg := range segs {
		switch {
		case seg == "." || seg == "..":
			return "a " + seg + " segment"
		case seg == "" && i < len(segs)-1:
			return "an empty segment"
		}
	}
	return ""
}

// Match reports whether a request (method, decoded path) matches one of rules that has no
// check. A rule with a check never matches here: see MatchedChecks.
func Match(rules []Rule, method, path string) bool {
	for _, r := range rules {
		if r.Check == "" && matchRule(r, method, path) {
			return true
		}
	}
	return false
}

// MatchedChecks are the checks of the rules with one that the request matches, in rule order,
// each once.
func MatchedChecks(rules []Rule, method, path string) []string {
	var out []string
	seen := map[string]bool{}
	for _, r := range rules {
		if r.Check != "" && !seen[r.Check] && matchRule(r, method, path) {
			seen[r.Check] = true
			out = append(out, r.Check)
		}
	}
	return out
}

func matchRule(r Rule, method, path string) bool {
	if !methodIn(r.Methods, method) {
		return false
	}
	for _, p := range r.Paths {
		if MatchPath(p, path) {
			return true
		}
	}
	return false
}

func methodIn(methods []string, m string) bool {
	for _, x := range methods {
		if x == "*" || x == m {
			return true
		}
	}
	return false
}

// MatchPath reports whether the decoded path matches the pattern.
func MatchPath(pattern, path string) bool {
	if !strings.HasPrefix(pattern, "/") || !strings.HasPrefix(path, "/") {
		return false
	}
	ps := strings.Split(pattern[1:], "/")
	xs := strings.Split(path[1:], "/")
	for i, s := range ps {
		if s == "**" && i == len(ps)-1 {
			return true
		}
		if i >= len(xs) {
			return false
		}
		if s == "*" {
			if xs[i] == "" {
				return false
			}
			continue
		}
		if s != xs[i] {
			return false
		}
	}
	return len(ps) == len(xs)
}
