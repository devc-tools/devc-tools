// Package cfapi decides requests to Cloudflare's API (api.cloudflare.com) under the policy's
// Cloudflare block: one account, and in it only the listed resources (workers, KV namespaces, D1
// databases, R2 buckets, queues, Pages projects), each with its own groups
// (catalog/cloudflare.json). Nothing passes that no listed group allows: no zone, DNS, route or
// custom domain request ever does.
//
// A path names its resource by name (workers, R2, Pages) or by an ID the proxy resolves to the
// name with the real token (KV, D1, queues; Lookup). A body that can name another resource (a
// deploy's bindings, a queue's consumer) is read whole and judged too (bodies.go): every resource
// it names must be listed. Such a body is not forwarded as received but written again from what
// was judged, so nothing upstream can read it differently.
package cfapi

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/pathmatch"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// Lookup resolves IDs with the real token.
type Lookup interface {
	// Name is the name of the KV namespace, D1 database or queue with this ID (a D1 database's
	// name does too). An error says why there is none.
	Name(ctx context.Context, kind, id string) (string, error)
}

// Verdict is the decision on one request.
type Verdict struct {
	Allow bool
	// Reason says why a request was refused (without the "devc-sbx: " prefix); Code is its status.
	Reason string
	Code   int
	// Resource is the listed resource judged for the log ("workers home-dash").
	Resource string
	// Upload: the request passes only with an upload token Cloudflare issued to this sandbox, never
	// with the stand-in.
	Upload bool
	// Issues: the answer holds such a token (result.jwt).
	Issues bool
}

const (
	apiPrefix      = "/client/v4/"
	accountsPrefix = "/client/v4/accounts/"
)

type decider struct {
	ctx context.Context
	cf  *policy.Cloudflare
	lk  Lookup
	// names: this request's lookups, so a body naming a resource twice asks once.
	names map[string]looked
}

type looked struct{ name, why string }

func refuse(format string, a ...any) Verdict {
	return Verdict{Code: http.StatusForbidden, Reason: "services.cloudflare: " + fmt.Sprintf(format, a...)}
}

// IsUpload reports whether the path is one of the asset uploads, which carry an upload token
// instead of the stand-in.
func IsUpload(u *url.URL) bool {
	p := u.Path
	return strings.HasPrefix(p, "/client/v4/pages/assets/") ||
		strings.HasPrefix(p, accountsPrefix) && strings.HasSuffix(p, "/workers/assets/upload")
}

// noDomains answers every route and domain request, which a wrangler config's "routes" and
// "custom_domain" make in the middle of a deploy.
const noDomains = "agents cannot manage domains, routes or DNS. Remove \"routes\" and \"custom_domain\" from the wrangler " +
	"config; the user adds the domain in the Cloudflare dashboard (the worker's Settings, Domains & Routes). " +
	"The worker's code may already be deployed"

// Decide judges r and, when a check read its body, puts the judged body in its place.
func Decide(ctx context.Context, cf *policy.Cloudflare, r *http.Request, lk Lookup) Verdict {
	d := &decider{ctx: ctx, cf: cf, lk: lk, names: map[string]looked{}}
	if r.Header.Get("X-HTTP-Method-Override") != "" || r.Header.Get("X-HTTP-Method") != "" || r.URL.Query().Has("_method") {
		return refuse("a method override is refused")
	}
	segs, why := splitPath(r.URL)
	if why != "" {
		return refuse("a path with %s is refused", why)
	}
	path := r.URL.Path
	if isDomainPath(path) {
		return refuse("%s", noDomains)
	}
	if rest, ok := strings.CutPrefix(path, accountsPrefix); ok {
		if id, _, _ := strings.Cut(rest, "/"); id != cf.Account {
			return refuse("%s is not the sandbox's Cloudflare account", clip(id))
		}
	}
	cat := catalog.Get(catalog.CloudflareCatalog)
	if cat == nil {
		return refuse("the proxy has no cloudflare catalog")
	}
	if v, ok := d.lookupRequest(r, segs); ok {
		return v
	}
	// Every group's rules the request matches: the first whose resource has the group decides
	// (with its check). Otherwise the refusal says what is missing.
	var needs []string
	var resource, notListed string
	for _, g := range cat.Order {
		kind := cat.Kind[g]
		for _, rule := range cat.Groups[g] {
			if !slices.Contains(rule.Methods, r.Method) {
				continue
			}
			seg, ok := matchAny(rule.Paths, segs, catalog.CloudflareParams[kind])
			if !ok {
				continue
			}
			c := candidate{group: g, kind: kind, rule: rule}
			switch {
			case kind == "":
				if !slices.Contains(cf.Allow, g) {
					needs = append(needs, g+" in services.cloudflare.allow")
					continue
				}
			case seg != "":
				name, entry, why := d.resolve(kind, seg)
				if why != "" {
					notListed = why
					continue
				}
				c.name, c.entry = name, entry
				resource = kind + " " + name
				if !entry.Has(g) {
					needs = append(needs, fmt.Sprintf("%s on services.cloudflare.%s.%q", g, kind, entry.Key))
					continue
				}
			case rule.Check != catalog.CheckCloudflareCreate && !cf.AnyHas(kind, g):
				needs = append(needs, g+" on a listed resource in services.cloudflare."+kind)
				continue
			}
			v := d.check(c, r)
			if v.Resource == "" {
				v.Resource = resource
			}
			return v
		}
	}
	v := refuse("%s %s is not allowed", r.Method, path)
	switch {
	case notListed != "":
		v = refuse("%s %s: %s", r.Method, path, notListed)
	case len(needs) > 0:
		v = refuse("%s %s needs %s", r.Method, path, strings.Join(slices.Compact(needs), ", or "))
	}
	v.Resource = resource
	return v
}

type candidate struct {
	group, kind, name string
	entry             *policy.CloudflareEntry
	rule              pathmatch.Rule
}

// resolve is the listed resource a path segment names, or why there is none.
func (d *decider) resolve(kind, seg string) (string, *policy.CloudflareEntry, string) {
	name := seg
	if byID(kind) {
		var why string
		if name, why = d.nameOf(kind, seg); why != "" {
			return "", nil, why
		}
	}
	e := d.cf.Match(kind, name)
	if e == nil {
		return "", nil, unlisted(kind, name)
	}
	return name, e, ""
}

// byID: the kinds a path or a binding names by ID.
func byID(kind string) bool {
	return kind == catalog.KindKV || kind == catalog.KindD1 || kind == catalog.KindQueues
}

var idRe = regexp.MustCompile(`^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$`)

// nameOf looks an ID up, once per request. A D1 path may hold the database's name instead.
func (d *decider) nameOf(kind, id string) (string, string) {
	if kind != catalog.KindD1 && !idRe.MatchString(id) {
		return "", fmt.Sprintf("%s is not an ID of %s", clip(id), one[kind])
	}
	key := kind + " " + id
	if l, ok := d.names[key]; ok {
		return l.name, l.why
	}
	var l looked
	n, err := d.lk.Name(d.ctx, kind, id)
	if err != nil {
		l.why = fmt.Sprintf("could not look up %s %s: %v", one[kind], clip(id), err)
	} else {
		l.name = n
	}
	d.names[key] = l
	return l.name, l.why
}

// listed says why a resource named in a body may not be used there, or "". Any listed entry will
// do, one with no groups too: listing is what says it is this sandbox's.
func (d *decider) listed(kind, name string) string {
	if d.cf.Match(kind, name) == nil {
		return unlisted(kind, name)
	}
	return ""
}

// listedID is listed for a resource named by ID.
func (d *decider) listedID(kind, id string) string {
	if !idRe.MatchString(id) {
		return fmt.Sprintf("%s is not an ID of %s", clip(id), one[kind])
	}
	name, why := d.nameOf(kind, id)
	if why != "" {
		return why
	}
	return d.listed(kind, name)
}

// one is a resource of each kind, for messages.
var one = map[string]string{
	catalog.KindWorkers: "worker", catalog.KindKV: "KV namespace", catalog.KindD1: "D1 database",
	catalog.KindR2: "R2 bucket", catalog.KindQueues: "queue", catalog.KindPages: "Pages project",
}

func unlisted(kind, name string) string {
	return fmt.Sprintf("the %s %q is not listed in services.cloudflare.%s", one[kind], clip(name), kind)
}

// lookupRequest answers the reads any listed resource allows whatever its groups: a deploy makes
// them for each resource it binds. GET queues?name=<one listed name>, a listed bucket's own
// details, a listed database's own details.
func (d *decider) lookupRequest(r *http.Request, segs []string) (Verdict, bool) {
	if r.Method != http.MethodGet || len(segs) < 5 {
		return Verdict{}, false
	}
	rest := segs[4:] // after client, v4, accounts, <account>
	switch {
	case len(rest) == 1 && rest[0] == "queues":
		q, err := url.ParseQuery(r.URL.RawQuery)
		names := q["name"]
		if err != nil || len(names) != 1 || names[0] == "" {
			return Verdict{}, false
		}
		if d.listed(catalog.KindQueues, names[0]) != "" {
			if slices.Contains(d.cf.Allow, "queue.list") {
				return Verdict{}, false
			}
			return refuse("GET %s: %s", r.URL.Path, unlisted(catalog.KindQueues, names[0])), true
		}
		return Verdict{Allow: true, Resource: catalog.KindQueues + " " + names[0]}, true
	case len(rest) == 3 && rest[0] == "r2" && rest[1] == "buckets" && d.listed(catalog.KindR2, rest[2]) == "":
		return Verdict{Allow: true, Resource: catalog.KindR2 + " " + rest[2]}, true
	case len(rest) == 3 && rest[0] == "d1" && rest[1] == "database" && rest[2] != "":
		if name, e, _ := d.resolve(catalog.KindD1, rest[2]); e != nil {
			return Verdict{Allow: true, Resource: catalog.KindD1 + " " + name}, true
		}
	}
	return Verdict{}, false
}

// isDomainPath: the zones API, and the workers' routes and custom domains.
func isDomainPath(p string) bool {
	if p == "/client/v4/zones" || strings.HasPrefix(p, "/client/v4/zones/") {
		return true
	}
	rest, ok := strings.CutPrefix(p, accountsPrefix)
	if !ok {
		return false
	}
	s := strings.Split(rest, "/")
	if len(s) >= 3 && s[1] == "workers" && s[2] == "domains" {
		return true
	}
	if len(s) >= 5 && s[1] == "workers" && s[2] == "scripts" && (s[4] == "domains" || s[4] == "routes") {
		return true
	}
	return len(s) >= 5 && s[1] == "pages" && s[2] == "projects" && s[4] == "domains"
}

// tailAt is where a path's free tail (a KV key, an R2 object's name) starts, or -1: after
// /storage/kv/namespaces/<id>/values/ (and metadata/) and /r2/buckets/<name>/objects/.
func tailAt(segs []string) int {
	if len(segs) >= 9 && segs[4] == "storage" && segs[5] == "kv" && segs[6] == "namespaces" && (segs[8] == "values" || segs[8] == "metadata") {
		return 9
	}
	if len(segs) >= 8 && segs[4] == "r2" && segs[5] == "buckets" && segs[7] == "objects" {
		return 8
	}
	return -1
}

var encodedAgain = regexp.MustCompile(`(?i)%(?:2e|2f|5c|25)`)

// splitPath is the path's segments, decoded, or what makes it unfit to judge (as
// pathmatch.UnsafePath). A KV key or an object's name may hold encoded slashes (wrangler sends a
// key as one encoded segment): there the decoded text must hold no ".", ".." or empty segment, no
// backslash and nothing that a second decoding would make one of them.
func splitPath(u *url.URL) ([]string, string) {
	raw := strings.Split(strings.TrimPrefix(u.EscapedPath(), "/"), "/")
	at := tailAt(raw)
	if at < 0 || at >= len(raw) {
		if bad := pathmatch.UnsafePath(u); bad != "" {
			return nil, bad
		}
		return strings.Split(strings.TrimPrefix(u.Path, "/"), "/"), ""
	}
	head, err := url.Parse("/" + strings.Join(raw[:at], "/"))
	if err != nil {
		return nil, "an encoding the proxy cannot read"
	}
	if bad := pathmatch.UnsafePath(head); bad != "" {
		return nil, bad
	}
	tail, err := url.PathUnescape(strings.Join(raw[at:], "/"))
	if err != nil {
		return nil, "an encoding the proxy cannot read"
	}
	if strings.Contains(tail, `\`) || encodedAgain.MatchString(tail) {
		return nil, "a backslash or a doubly encoded character"
	}
	for _, c := range tail {
		if c < ' ' || c == 0x7f {
			return nil, "a control character"
		}
	}
	for _, s := range strings.Split(tail, "/") {
		if s == "" || s == "." || s == ".." {
			return nil, fmt.Sprintf("a %q segment", s)
		}
	}
	return append(strings.Split(strings.TrimPrefix(head.Path, "/"), "/"), tail), ""
}

// matchAny matches the segments against the patterns; the segment of param, when the matching
// pattern has it.
func matchAny(patterns, segs []string, param string) (string, bool) {
	for _, p := range patterns {
		if seg, ok := match(strings.Split(p[1:], "/"), segs, "{"+param+"}"); ok {
			return seg, true
		}
	}
	return "", false
}

// match is pathmatch.MatchPath with {params}: {account} (compared already) and the resource's
// match one non-empty segment.
func match(ps, segs []string, param string) (string, bool) {
	found := ""
	for i, p := range ps {
		if p == "**" && i == len(ps)-1 {
			return found, len(segs) > i
		}
		if i >= len(segs) || segs[i] == "" {
			return "", false
		}
		switch {
		case p == param:
			found = segs[i]
		case p == "*" || strings.HasPrefix(p, "{"):
		case p != segs[i]:
			return "", false
		}
	}
	return found, len(ps) == len(segs)
}

// clip shortens a client's text for a message.
func clip(s string) string {
	if len(s) > 80 {
		return s[:80] + "…"
	}
	return s
}
