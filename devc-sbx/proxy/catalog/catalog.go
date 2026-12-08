// Package catalog holds the built-in services' group catalogs: one JSON file per catalog
// (jira.json, …), embedded in the proxy and read by the CLI too (to refuse an unknown group
// name). A catalog names its params (each with the pattern a value must match), its groups (a
// name, noun.verb, and its method and path rules, with {param} segments) and its public rules
// (passing on the entry's hosts whatever the groups, never with the credential).
//
// Not a JSON Schema file: Load checks every catalog, and a test loads them all.
package catalog

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"path"
	"regexp"
	"sort"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/pathmatch"
)

//go:embed *.json
var files embed.FS

// Catalog is one loaded and checked catalog.
type Catalog struct {
	Name   string
	Params map[string]*regexp.Regexp
	Public []pathmatch.Rule
	Groups map[string][]pathmatch.Rule
}

type raw struct {
	Params map[string]string           `json:"params"`
	Public []pathmatch.Rule            `json:"public"`
	Groups map[string][]pathmatch.Rule `json:"groups"`
}

var (
	nameRe  = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)
	paramRe = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]*$`)
	groupRe = regexp.MustCompile(`^[a-z]+\.[a-z]+$`)
)

var (
	all     map[string]*Catalog
	loadErr error
)

func init() { all, loadErr = loadAll() }

func loadAll() (map[string]*Catalog, error) {
	entries, err := files.ReadDir(".")
	if err != nil {
		return nil, err
	}
	out := map[string]*Catalog{}
	for _, e := range entries {
		b, err := files.ReadFile(e.Name())
		if err != nil {
			return nil, err
		}
		c, err := Parse(strings.TrimSuffix(e.Name(), path.Ext(e.Name())), b)
		if err != nil {
			return nil, err
		}
		out[c.Name] = c
	}
	return out, nil
}

// Err is the error loading the embedded catalogs, if any (a test makes sure there is none).
func Err() error { return loadErr }

// Get returns the embedded catalog name, or nil.
func Get(name string) *Catalog { return all[name] }

// Names are the embedded catalogs' names, sorted.
func Names() []string {
	out := make([]string, 0, len(all))
	for n := range all {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

// Parse checks one catalog file: no unknown keys; param names and patterns that compile; group
// names noun.verb; every rule well formed, its {param} segments naming a declared param.
func Parse(name string, b []byte) (*Catalog, error) {
	if !nameRe.MatchString(name) {
		return nil, fmt.Errorf("catalog %q: not a catalog name", name)
	}
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.DisallowUnknownFields()
	var r raw
	if err := dec.Decode(&r); err != nil {
		return nil, fmt.Errorf("catalog %s: %w", name, err)
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, fmt.Errorf("catalog %s: trailing data", name)
	}
	c := &Catalog{Name: name, Params: map[string]*regexp.Regexp{}, Public: r.Public, Groups: r.Groups}
	names := map[string]bool{}
	for p, pat := range r.Params {
		if !paramRe.MatchString(p) {
			return nil, fmt.Errorf("catalog %s: param %q: not a param name", name, p)
		}
		if !strings.HasPrefix(pat, "^") || !strings.HasSuffix(pat, "$") {
			return nil, fmt.Errorf("catalog %s: param %q: the pattern must be anchored (^…$)", name, p)
		}
		re, err := regexp.Compile(pat)
		if err != nil {
			return nil, fmt.Errorf("catalog %s: param %q: %w", name, p, err)
		}
		c.Params[p] = re
		names[p] = true
	}
	for i, rule := range r.Public {
		if err := pathmatch.CheckRule(rule, names); err != nil {
			return nil, fmt.Errorf("catalog %s: public[%d]: %w", name, i, err)
		}
	}
	if len(r.Groups) == 0 {
		return nil, fmt.Errorf("catalog %s: no groups", name)
	}
	for g, rules := range r.Groups {
		if !groupRe.MatchString(g) {
			return nil, fmt.Errorf("catalog %s: group %q is not noun.verb (lower-case letters)", name, g)
		}
		if len(rules) == 0 {
			return nil, fmt.Errorf("catalog %s: group %s has no rules", name, g)
		}
		for i, rule := range rules {
			if err := pathmatch.CheckRule(rule, names); err != nil {
				return nil, fmt.Errorf("catalog %s: groups[%q][%d]: %w", name, g, i, err)
			}
		}
	}
	return c, nil
}

// GroupNames are the catalog's group names, sorted.
func (c *Catalog) GroupNames() []string {
	out := make([]string, 0, len(c.Groups))
	for g := range c.Groups {
		out = append(out, g)
	}
	sort.Strings(out)
	return out
}

// CheckParams checks an entry's params against the catalog: every param given, no other, each
// value matching its pattern and holding none of / * { }.
func (c *Catalog) CheckParams(values map[string]string) error {
	for p := range c.Params {
		if _, ok := values[p]; !ok {
			return fmt.Errorf("missing param %q (catalog %s)", p, c.Name)
		}
	}
	for p, v := range values {
		re, ok := c.Params[p]
		if !ok {
			return fmt.Errorf("catalog %s has no param %q", c.Name, p)
		}
		if v == "" || strings.ContainsAny(v, "/*{}") || !re.MatchString(v) {
			return fmt.Errorf("param %q: %q does not match %s", p, v, re)
		}
	}
	return nil
}

// Expand is the rules of groups, their {param} segments filled from values (CheckParams has
// passed). An unknown group is an error.
func (c *Catalog) Expand(groups []string, values map[string]string) ([]pathmatch.Rule, error) {
	var out []pathmatch.Rule
	for _, g := range groups {
		rules, ok := c.Groups[g]
		if !ok {
			return nil, fmt.Errorf("catalog %s has no group %q (groups: %s)", c.Name, g, strings.Join(c.GroupNames(), ", "))
		}
		filled, err := fill(rules, values)
		if err != nil {
			return nil, err
		}
		out = append(out, filled...)
	}
	return out, nil
}

// PublicRules is the catalog's public rules, filled from values.
func (c *Catalog) PublicRules(values map[string]string) ([]pathmatch.Rule, error) {
	return fill(c.Public, values)
}

func fill(rules []pathmatch.Rule, values map[string]string) ([]pathmatch.Rule, error) {
	out := make([]pathmatch.Rule, 0, len(rules))
	for _, r := range rules {
		paths := make([]string, len(r.Paths))
		for i, p := range r.Paths {
			f, err := pathmatch.Fill(p, values)
			if err != nil {
				return nil, err
			}
			paths[i] = f
		}
		out = append(out, pathmatch.Rule{Methods: r.Methods, Paths: paths})
	}
	return out, nil
}
