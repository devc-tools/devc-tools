package policy

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/pathmatch"
)

// MaxCheckBody is the largest request body a check reads; a longer one is refused (413).
const MaxCheckBody = 1 << 20

// CheckRequest is what a check judges: the request's method, URL and headers, and its body
// (read up to MaxCheckBody+1 bytes, so a longer body is seen as longer than MaxCheckBody).
type CheckRequest struct {
	Method string
	URL    *url.URL
	Header http.Header
	Body   []byte
}

// checkFunc judges a request a checked rule of entry c matched: "" when it passes, else the
// reason and the HTTP status to refuse with.
type checkFunc func(c *Credential, r *CheckRequest) (int, string)

// checks implement catalog.Checks by name.
var checks = map[string]checkFunc{
	catalog.CheckJiraIssueEdit:            checkJiraIssueEdit,
	catalog.CheckJiraIssueCreate:          checkJiraIssueEdit,
	catalog.CheckJiraIssueTransition:      checkJiraIssueTransition,
	catalog.CheckJiraIssueLink:            checkJiraIssueLink,
	catalog.CheckJiraIssueKey:             checkJiraIssueKey,
	catalog.CheckGcloudLoggingEntriesList: checkGcloudLoggingEntriesList,
	catalog.CheckGcloudArtifactsRead:      checkGcloudArtifactsRead,
}

// RunChecks judges a request Decide answered AccessCheck for: it passes when one of the checks of
// the rules it matched passes. Else the status and reason of the first (the reason without
// ReasonPrefix, naming the service, method and path).
func (c *Credential) RunChecks(r *CheckRequest) (int, string) {
	names := pathmatch.MatchedChecks(pathmatch.ForHost(c.allowed, r.URL.Hostname()), r.Method, r.URL.Path)
	code, why := http.StatusForbidden, "no check matched"
	for i, n := range names {
		f := checks[n]
		if f == nil {
			if i == 0 {
				why = "the proxy has no check " + n
			}
			continue
		}
		k, w := f(c, r)
		if w == "" {
			return 0, ""
		}
		if i == 0 {
			code, why = k, w
		}
	}
	return code, "services." + c.Service + ": " + r.Method + " " + r.URL.Path + ": " + why
}

// jiraIssueRe is an issue key (PROJECT-123) or an issue id.
var jiraIssueRe = regexp.MustCompile(`^(?:[A-Za-z][A-Za-z0-9_]*-[1-9][0-9]*|[1-9][0-9]*)$`)

// jiraOverrides are the query flags (Edit issue's, and others') that edit hidden or uneditable
// fields.
var jiraOverrides = []string{"overrideScreenSecurity", "overrideEditableFlag"}

// jiraOwnGroups are the field names an edit may not touch: each has its own group (and a
// comment removed through an edit is not in the issue's history).
var jiraOwnGroups = []string{"comment", "worklog", "issuelinks", "attachment"}

// jiraIssuePath is what the path of a request on one issue has before the issue's segment.
const jiraIssuePath = "/rest/api/3/issue/"

// checkJiraRequest is what every Jira check asks before it judges a body: the segment after
// jiraIssuePath, if the path has one, is an issue key or id; the query parses and has no
// screen-security override; an unencoded body of at most MaxCheckBody (no more of a longer one
// was read, so it could not be forwarded whole).
func checkJiraRequest(r *CheckRequest) (int, string) {
	refuse := func(why string) (int, string) { return http.StatusForbidden, why }
	if _, rest, ok := strings.Cut(r.URL.Path, jiraIssuePath); ok {
		seg, _, _ := strings.Cut(rest, "/")
		if !jiraIssueRe.MatchString(seg) {
			return refuse("not an issue key or id")
		}
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		// A pair Go skips might be read otherwise upstream.
		return refuse("the query does not parse")
	}
	for name := range query {
		for _, o := range jiraOverrides {
			if strings.EqualFold(name, o) {
				return refuse(o + " is refused")
			}
		}
	}
	if encoded(r.Header) {
		return refuse("an encoded body is refused")
	}
	if len(r.Body) > MaxCheckBody {
		return http.StatusRequestEntityTooLarge, "the body is over 1 MiB"
	}
	return 0, ""
}

// checkJiraIssueKey is catalog.CheckJiraIssueKey: checkJiraRequest and nothing more.
func checkJiraIssueKey(_ *Credential, r *CheckRequest) (int, string) { return checkJiraRequest(r) }

// checkJiraIssueEdit is catalog.CheckJiraIssueEdit and catalog.CheckJiraIssueCreate:
// checkJiraRequest, then one JSON object with no key twice (case folded) at its top level or in
// fields or update, only "fields" and "update", both objects, neither naming comment, worklog,
// issuelinks or attachment.
func checkJiraIssueEdit(_ *Credential, r *CheckRequest) (int, string) {
	if code, why := checkJiraRequest(r); why != "" {
		return code, why
	}
	refuse := func(why string) (int, string) { return http.StatusForbidden, why }
	top, err := jsonObject(r.Body)
	if err != nil {
		return refuse(err.Error())
	}
	for _, m := range top {
		if m.key != "fields" && m.key != "update" {
			return refuse(fmt.Sprintf(`only "fields" and "update" are allowed, not %q`, m.key))
		}
		inner, err := innerObject(m)
		if err != nil {
			return refuse(err.Error())
		}
		for _, f := range inner {
			for _, own := range jiraOwnGroups {
				if strings.EqualFold(f.key, own) {
					return refuse(fmt.Sprintf("%q is refused here: use its own group", f.key))
				}
			}
		}
	}
	return 0, ""
}

// jiraTransitionIDRe is a transition's id, as a string's value or a bare JSON integer.
var jiraTransitionIDRe = regexp.MustCompile(`^[0-9]+$`)

// checkJiraIssueTransition is catalog.CheckJiraIssueTransition: checkJiraRequest, then one JSON
// object (no key twice, here or inside) of "transition", an object of only a numeric "id", and
// optionally "fields", an object of only "resolution", whose value is not judged.
func checkJiraIssueTransition(_ *Credential, r *CheckRequest) (int, string) {
	if code, why := checkJiraRequest(r); why != "" {
		return code, why
	}
	refuse := func(why string) (int, string) { return http.StatusForbidden, why }
	top, err := jsonObject(r.Body)
	if err != nil {
		return refuse(err.Error())
	}
	found := false
	for _, m := range top {
		var only string
		switch m.key {
		case "transition":
			found, only = true, "id"
		case "fields":
			only = "resolution"
		default:
			return refuse(fmt.Sprintf(`only "transition" and "fields" are allowed, not %q`, m.key))
		}
		inner, err := innerObject(m)
		if err != nil {
			return refuse(err.Error())
		}
		id := ""
		for _, f := range inner {
			if f.key != only {
				return refuse(fmt.Sprintf("only %q is allowed in %q, not %q", only, m.key, f.key))
			}
			if json.Unmarshal(f.value, &id) != nil {
				id = string(f.value)
			}
		}
		if m.key == "transition" && !jiraTransitionIDRe.MatchString(id) {
			return refuse(`"transition" needs a numeric "id"`)
		}
	}
	if !found {
		return refuse(`"transition" is required`)
	}
	return 0, ""
}

// checkJiraIssueLink is catalog.CheckJiraIssueLink: checkJiraRequest, then one JSON object with
// no key twice, only "type", "inwardIssue" and "outwardIssue", whose values are not judged.
func checkJiraIssueLink(_ *Credential, r *CheckRequest) (int, string) {
	if code, why := checkJiraRequest(r); why != "" {
		return code, why
	}
	refuse := func(why string) (int, string) { return http.StatusForbidden, why }
	top, err := jsonObject(r.Body)
	if err != nil {
		return refuse(err.Error())
	}
	for _, m := range top {
		switch {
		case m.key == "type" || m.key == "inwardIssue" || m.key == "outwardIssue":
		case strings.EqualFold(m.key, "comment"):
			return refuse(fmt.Sprintf("%q is refused here: use its own group", m.key))
		default:
			return refuse(fmt.Sprintf(`only "type", "inwardIssue" and "outwardIssue" are allowed, not %q`, m.key))
		}
	}
	return 0, ""
}

// encoded reports a Content-Encoding other than identity.
func encoded(h http.Header) bool {
	for _, enc := range h.Values("Content-Encoding") {
		for _, e := range strings.Split(enc, ",") {
			if e = strings.TrimSpace(e); e != "" && !strings.EqualFold(e, "identity") {
				return true
			}
		}
	}
	return false
}

// gcloudProjectParam is the gcloud catalog's param listing the entry's projects.
const gcloudProjectParam = "project"

// gcloudQuery are the query parameters entries:list may carry: Google's system parameters that
// only shape the answer (gcloud sends alt).
var gcloudQuery = map[string]bool{"alt": true, "prettyPrint": true, "fields": true, "$.xgafv": true}

// gcloudEntriesKeys are entries:list's body keys, exactly as gcloud sends them (camelCase).
// Google also reads each field's snake_case name, so any other spelling is refused, not ignored.
var gcloudEntriesKeys = map[string]bool{
	"resourceNames": true, "filter": true, "orderBy": true, "pageSize": true, "pageToken": true,
}

// gcloudViewRe is a log view inside a project: the project id, then
// locations/<loc>/buckets/<bucket>/views/<view>.
var gcloudViewRe = regexp.MustCompile(`^projects/([^/]+)/locations/[A-Za-z0-9_-]+/buckets/[A-Za-z0-9_-]+/views/[A-Za-z0-9_-]+$`)

// checkGcloudLoggingEntriesList is catalog.CheckGcloudLoggingEntriesList: only Google's
// answer-shaping query parameters; no method override; x-goog-user-project absent or a listed
// project; an unencoded body of at most MaxCheckBody, one JSON object with no key twice and only
// gcloudEntriesKeys, whose resourceNames is a non-empty list of the entry's projects
// (projects/<id>) or log views in them.
func checkGcloudLoggingEntriesList(c *Credential, r *CheckRequest) (int, string) {
	refuse := func(why string) (int, string) { return http.StatusForbidden, why }
	listed := map[string]bool{}
	if c != nil {
		for _, p := range c.Params[gcloudProjectParam] {
			listed[p] = true
		}
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return refuse("the query does not parse")
	}
	for name := range query {
		if !gcloudQuery[name] {
			return refuse(fmt.Sprintf("the query parameter %q is refused", name))
		}
	}
	if len(r.Header.Values("X-Http-Method-Override")) > 0 {
		return refuse("a method override is refused")
	}
	if up := r.Header.Values("X-Goog-User-Project"); len(up) > 0 && (len(up) != 1 || !listed[up[0]]) {
		return refuse("x-goog-user-project must be a listed project")
	}
	if encoded(r.Header) {
		return refuse("an encoded body is refused")
	}
	if len(r.Body) > MaxCheckBody {
		return http.StatusRequestEntityTooLarge, "the body is over 1 MiB"
	}
	top, err := jsonObject(r.Body)
	if err != nil {
		return refuse(err.Error())
	}
	var names json.RawMessage
	for _, m := range top {
		if !gcloudEntriesKeys[m.key] {
			return refuse(fmt.Sprintf("%q is refused", m.key))
		}
		if m.key == "resourceNames" {
			names = m.value
		}
	}
	var list []json.RawMessage
	if names == nil || json.Unmarshal(names, &list) != nil || len(list) == 0 {
		return refuse("resourceNames must list the projects to read")
	}
	for _, raw := range list {
		var n string
		if json.Unmarshal(raw, &n) != nil {
			return refuse("resourceNames must list the projects to read")
		}
		id, ok := strings.CutPrefix(n, "projects/")
		if m := gcloudViewRe.FindStringSubmatch(n); m != nil {
			id = m[1]
		} else if !ok || strings.Contains(id, "/") {
			id = ""
		}
		if !listed[id] {
			return refuse(fmt.Sprintf("%q is not a listed project", n))
		}
	}
	return 0, ""
}

// methodOverrides are the headers some servers take the method from instead of the request line.
var methodOverrides = []string{"X-Http-Method-Override", "X-Http-Method", "X-Method-Override"}

// checkGcloudArtifactsRead is catalog.CheckGcloudArtifactsRead: no method override, no body.
func checkGcloudArtifactsRead(_ *Credential, r *CheckRequest) (int, string) {
	for _, h := range methodOverrides {
		if len(r.Header.Values(h)) > 0 {
			return http.StatusForbidden, "a method override is refused"
		}
	}
	if len(r.Body) > 0 {
		return http.StatusForbidden, "a body is refused"
	}
	return 0, ""
}

// member is one key of a JSON object and its raw value.
type member struct {
	key   string
	value json.RawMessage
}

var errNotObject = errors.New("the body is not a JSON object")

// jsonObject reads b as exactly one JSON object (whitespace around it aside) and returns its
// members in order. A key that appears twice, compared with case folded, is an error: decoders
// differ on which duplicate wins.
func jsonObject(b []byte) ([]member, error) {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	t, err := dec.Token()
	if d, ok := t.(json.Delim); err != nil || !ok || d != '{' {
		return nil, errNotObject
	}
	var out []member
	seen := map[string]bool{}
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return nil, errNotObject
		}
		k, ok := t.(string)
		if !ok {
			return nil, errNotObject
		}
		var v json.RawMessage
		if err := dec.Decode(&v); err != nil {
			return nil, errNotObject
		}
		f := foldKey(k)
		if seen[f] {
			return nil, fmt.Errorf("%q appears twice", k)
		}
		seen[f] = true
		out = append(out, member{key: k, value: v})
	}
	if t, err := dec.Token(); err != nil || t != json.Delim('}') {
		return nil, errNotObject
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errNotObject
	}
	return out, nil
}

// innerObject is jsonObject of m's value, which must be an object.
func innerObject(m member) ([]member, error) {
	inner, err := jsonObject(m.value)
	if errors.Is(err, errNotObject) {
		return nil, fmt.Errorf("%q must be an object", m.key)
	}
	return inner, err
}

// foldKey is k case folded for comparing keys (upper then lower, so ſ and s are one key).
func foldKey(k string) string { return strings.ToLower(strings.ToUpper(k)) }
