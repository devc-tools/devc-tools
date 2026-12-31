package policy

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
)

// CloudflareService is the only service an entry with a cloudflare block may be, and
// CloudflareHost its only host (no other entry may have it).
const (
	CloudflareService = "cloudflare"
	CloudflareHost    = "api.cloudflare.com"
)

// Cloudflare is the Cloudflare entry's block: the one account, the groups for requests naming no
// resource, and each listed resource's groups, by kind (catalog.CloudflareKinds) and by name or
// "<prefix>*". A resource listed with no groups may still be bound to a listed worker.
type Cloudflare struct {
	Account   string                         `json:"account"`
	Allow     []string                       `json:"allow"`
	Resources map[string]map[string][]string `json:"resources"`
}

// CloudflareEntry is the entry a resource's name matched.
type CloudflareEntry struct {
	// Key is the config's key: the name, or the pattern it matched through.
	Key    string
	Groups []string
}

// Has reports whether the entry has group g.
func (e *CloudflareEntry) Has(g string) bool { return slices.Contains(e.Groups, g) }

var (
	cloudflareAccountRe = regexp.MustCompile(`^[0-9a-f]{32}$`)
	// cloudflareNameRe: the names each kind may have. A KV namespace's and a D1 database's are
	// free text (cloudflareText).
	cloudflareNameRe = map[string]*regexp.Regexp{
		catalog.KindWorkers: regexp.MustCompile(`^[a-z0-9_][a-z0-9_-]*$`),
		catalog.KindPages:   regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`),
		catalog.KindR2:      regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`),
		catalog.KindQueues:  regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]*$`),
	}
	// cloudflareIDRe: what Cloudflare's API also takes in place of a name.
	cloudflareIDRe = regexp.MustCompile(`^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`)
)

// CloudflareName reports whether s is a name a resource of kind may have. A worker, a bucket or a
// Pages project is named in paths, where Cloudflare may also take an ID: something that looks like
// one is not a name, so an ID can never match a pattern.
func CloudflareName(kind, s string) bool {
	if re := cloudflareNameRe[kind]; re != nil {
		return re.MatchString(s) && !cloudflareIDRe.MatchString(s)
	}
	if s == "" || len(s) > 512 || strings.Contains(s, "*") || strings.TrimSpace(s) != s {
		return false
	}
	return !strings.ContainsFunc(s, func(r rune) bool { return !unicode.IsPrint(r) })
}

// cloudflareKeyOK: a name, or a prefix of one ("" too) and a final "*".
func cloudflareKeyOK(kind, key string) bool {
	prefix, pattern := strings.CutSuffix(key, "*")
	if !pattern {
		return CloudflareName(kind, key)
	}
	// "x" makes a prefix a whole name: one may end in a space or be the empty string.
	return CloudflareName(kind, prefix+"x")
}

// Match is the entry of the resource of kind called name: the exact key's, else that of the
// longest prefix pattern; nil when it is not listed. Entries are never merged.
func (c *Cloudflare) Match(kind, name string) *CloudflareEntry {
	if !CloudflareName(kind, name) {
		return nil
	}
	m := c.Resources[kind]
	if g, ok := m[name]; ok {
		return &CloudflareEntry{Key: name, Groups: g}
	}
	best := ""
	for key := range m {
		if prefix, ok := strings.CutSuffix(key, "*"); ok && strings.HasPrefix(name, prefix) && len(key) > len(best) {
			best = key
		}
	}
	if best == "" {
		return nil
	}
	return &CloudflareEntry{Key: best, Groups: m[best]}
}

// AnyHas reports whether some listed resource of kind has group g.
func (c *Cloudflare) AnyHas(kind, g string) bool {
	for _, groups := range c.Resources[kind] {
		if slices.Contains(groups, g) {
			return true
		}
	}
	return false
}

// validateCloudflare checks the entry's cloudflare block, and that the service, the host and the
// block come together.
func (c *Credential) validateCloudflare() error {
	isHost := c.HasHost(CloudflareHost)
	cf := c.Cloudflare
	if cf == nil {
		switch {
		case c.Service == CloudflareService:
			return errors.New("cloudflare is missing")
		case isHost:
			return fmt.Errorf("hosts: %q is Cloudflare's", CloudflareHost)
		}
		return nil
	}
	switch {
	case c.Service != CloudflareService:
		return errors.New("cloudflare: only the cloudflare entry has it")
	case len(c.Hosts) != 1 || !isHost:
		return fmt.Errorf("hosts: the cloudflare entry's only host is %q", CloudflareHost)
	case c.Auth.Kind != AuthBearer:
		return errors.New(`auth: the cloudflare entry's is "bearer"`)
	case c.Catalog != "" || c.Groups != nil || c.Params != nil || c.Rules != nil || c.Mint != "":
		return errors.New("cloudflare: the entry has no catalog, groups, params, rules or mint")
	case !cloudflareAccountRe.MatchString(cf.Account):
		return errors.New("cloudflare.account must be 32 lower-case hex characters")
	}
	cat := catalog.Get(catalog.CloudflareCatalog)
	if cat == nil {
		return errors.New("cloudflare: the proxy has no cloudflare catalog")
	}
	if cf.Allow == nil {
		cf.Allow = []string{}
	}
	if err := checkCloudflareGroups(cat, "", cf.Allow); err != nil {
		return fmt.Errorf("cloudflare.allow: %w", err)
	}
	for kind, entries := range cf.Resources {
		if !slices.Contains(catalog.CloudflareKinds, kind) {
			return fmt.Errorf("cloudflare.resources: %q is not one of %s", kind, strings.Join(catalog.CloudflareKinds, ", "))
		}
		for key, groups := range entries {
			if !cloudflareKeyOK(kind, key) {
				return fmt.Errorf("cloudflare.resources.%s: %q is not a name or <prefix>*", kind, key)
			}
			if err := checkCloudflareGroups(cat, kind, groups); err != nil {
				return fmt.Errorf("cloudflare.resources.%s[%q]: %w", kind, key, err)
			}
		}
	}
	return nil
}

func checkCloudflareGroups(cat *catalog.Catalog, kind string, groups []string) error {
	known := cat.CloudflareGroups(kind)
	for i, g := range groups {
		if !slices.Contains(known, g) {
			return fmt.Errorf("%q is not one of its groups (%s)", g, strings.Join(known, ", "))
		}
		if slices.Contains(groups[:i], g) {
			return fmt.Errorf("%q is listed twice", g)
		}
	}
	return nil
}
