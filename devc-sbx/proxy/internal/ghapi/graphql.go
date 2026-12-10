package ghapi

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/vektah/gqlparser/v2/ast"
	"github.com/vektah/gqlparser/v2/parser"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
)

// GraphQL (POST /graphql): one operation per document, every top-level field judged.
//
// Queries: repository(owner:, name:) for a listed repo with repo.read; node(id:) and
// nodes(ids:) with each id resolved (by the proxy, with the real token) to a listed repo with
// repo.read; search (search.go); viewer with user.read or any repo group, identity fields only;
// rateLimit, __type, __schema and __typename always. Mutations: the field in a group listed for
// the repo every id argument resolves to, the subject's type among the group's node types (user
// ids exempt), and the ref check for a merge (refs.go).
//
// Below a top-level field the selection is walked without a schema, by field name. In the repo
// (under repository, node, nodes, search results and a mutation's payload) any leaf passes and
// an object field stays in the repo when its name is one of inRepoEdges (checked against
// GitHub's schema: on every type reachable that way it returns the same repo's objects).
// Any other object field may lead outside the repo (an author, a parent issue, a linked project,
// a fork): below it only identity fields pass (foreignLeaves, foreignEdges), so nothing of
// another repo is read but its name, an object's number, title, state and url. A fragment on an
// account, repository or project type is treated the same way.

var (
	// inRepoEdges are the object fields that stay in the repo of their parent.
	inRepoEdges = setOf(`nodes edges node pageInfo
		pullRequest pullRequests issue issues issueOrPullRequest
		comments reviews latestReviews latestOpinionatedReviews reviewThreads reviewRequests
		commits commit files labels label milestone milestones
		headRef baseRef ref refs defaultBranchRef target mergeCommit potentialMergeCommit
		statusCheckRollup contexts checkSuite checkSuites checkRuns workflowRun workflow
		autoMergeRequest branchProtectionRule subIssuesSummary
		releases release latestRelease releaseAssets reactionGroups authors committer
		codeOfConduct contactLinks fundingLinks licenseInfo primaryLanguage languages repositoryTopics
		issueTemplates pullRequestTemplates history parents tree entries object`)
	// payloadEdges are a mutation payload's fields that return the mutation's own objects.
	payloadEdges = setOf(`pullRequest issue comment commentEdge issueComment pullRequestReview
		pullRequestReviewComment thread subject labelable assignable closable reopenable reviewEdge`)
	// foreignLeaves are the fields read of an object that may be outside the repo.
	foreignLeaves = setOf(`__typename id databaseId fullDatabaseId number title state stateReason url
		resourcePath name nameWithOwner login slug avatarUrl totalCount hasNextPage
		hasPreviousPage endCursor startCursor cursor closed isPrivate isFork optionId color description`)
	// foreignEdges are the object fields followed outside the repo (identity only below them).
	foreignEdges = setOf(`nodes edges node pageInfo owner repository organization project column
		fieldValueByName user author`)
	// alwaysQuery are the top-level query fields any request may ask for.
	alwaysQuery = setOf(`__typename __type __schema rateLimit`)
	// viewerLeaves are the viewer's identity fields.
	viewerLeaves = setOf(`__typename login id databaseId name url avatarUrl`)
	// gatewayTypes are the types from which other repos' data is reachable: a fragment on one,
	// below the top, reads identity fields only.
	gatewayTypes = setOf(`Repository RepositoryInfo RepositoryOwner User Organization Bot Mannequin
		EnterpriseUserAccount Enterprise Team App MarketplaceListing ProjectV2 Project ProjectV2Item
		ProjectCard ProjectColumn ProjectV2Owner ProjectOwner ProjectV2Recent Topic Gist Actor
		ProfileOwner Sponsorable Sponsor PackageOwner Assignee RequestedReviewer Reactor
		MemberStatusable Starrable Subscribable SearchResultItem`)
	// exemptIDKeys are mutation input keys whose ids name users, teams or bots (not resolved).
	exemptIDKeys = setOf(`assigneeIds actorIds actorId userIds reviewerIds teamIds botIds`)
	// attachmentKinds are objects a mutation may name besides its subject (same repo only).
	attachmentKinds = setOf(`Label Milestone Repository`)
)

// Fields are the walker's field lists, each sorted: what devc-sbx-proxy rules prints, read from
// the sets the walker uses.
type Fields struct {
	// Always: top-level query fields any request may ask for.
	Always []string
	// Viewer: the fields of viewer that may be read.
	Viewer []string
	// InRepoEdges: object fields that stay in the repo of their parent.
	InRepoEdges []string
	// ForeignLeaves and ForeignEdges: what may be read below a field that may leave the repo.
	ForeignLeaves []string
	ForeignEdges  []string
}

// WalkerFields returns the walker's field lists.
func WalkerFields() Fields {
	return Fields{
		Always: sorted(alwaysQuery), Viewer: sorted(viewerLeaves), InRepoEdges: sorted(inRepoEdges),
		ForeignLeaves: sorted(foreignLeaves), ForeignEdges: sorted(foreignEdges),
	}
}

func sorted(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for k := range set {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func setOf(s string) map[string]bool {
	m := map[string]bool{}
	for _, f := range strings.Fields(s) {
		m[f] = true
	}
	return m
}

// maxSteps bounds the selections walked for one document (fragments are memoized).
const maxSteps = 50000

type mode int

const (
	modeRepo    mode = iota // in the repo: any leaf, in-repo edges
	modeForeign             // past a field that may leave the repo: identity only
	modeViewer              // the viewer: identity fields only
	modePayload             // a mutation payload's own fields
)

type gql struct {
	d     *decider
	doc   *ast.QueryDocument
	op    *ast.OperationDefinition
	vars  map[string]any
	steps int
	memo  map[string]string
	busy  map[string]bool
	repo  string
	// via: the pattern key repo was matched through, if any.
	via string
}

// graphQL judges a POST /graphql body.
func (d *decider) graphQL(body []byte) Verdict {
	g, why := parseGraphQL(d, body)
	if why != "" {
		return refuse("%s", why)
	}
	fields, why := g.rootFields(g.op.SelectionSet, map[string]bool{})
	v := Verdict{GraphQL: summary(g.op, fields)}
	if why != "" {
		v.Reason = why
		return v
	}
	for _, f := range fields {
		switch g.op.Operation {
		case ast.Query:
			why = g.queryField(f)
		case ast.Mutation:
			why = g.mutationField(f)
		default:
			why = "GraphQL subscriptions are refused"
		}
		if why != "" {
			v.Reason, v.Repo, v.Via = why, g.repo, g.via
			return v
		}
	}
	v.Allow, v.Repo, v.Via = true, g.repo, g.via
	return v
}

func summary(op *ast.OperationDefinition, fields []*ast.Field) string {
	t := string(op.Operation)
	if t == "" {
		t = "query"
	}
	seen := map[string]bool{}
	var names []string
	for _, f := range fields {
		if !seen[f.Name] {
			seen[f.Name] = true
			names = append(names, f.Name)
		}
	}
	return strings.TrimSpace(t + " " + strings.Join(names, ","))
}

// parseGraphQL reads {"query", "variables", "operationName"}: one JSON object, no key twice,
// one operation in the document.
func parseGraphQL(d *decider, body []byte) (*gql, string) {
	if len(body) == 0 {
		return nil, "a GraphQL request with no body"
	}
	if err := noDuplicateKeys(body); err != nil {
		return nil, "the GraphQL body " + err.Error()
	}
	var req map[string]json.RawMessage
	if err := json.Unmarshal(body, &req); err != nil || req == nil {
		return nil, "the GraphQL body is not a JSON object"
	}
	for k := range req {
		if k != "query" && k != "variables" && k != "operationName" {
			return nil, fmt.Sprintf("the GraphQL body has the key %q (only query, variables, operationName)", clip(k))
		}
	}
	var query string
	if err := json.Unmarshal(req["query"], &query); err != nil || query == "" {
		return nil, "the GraphQL body has no query string"
	}
	g := &gql{d: d, vars: map[string]any{}, memo: map[string]string{}, busy: map[string]bool{}}
	if raw, ok := req["variables"]; ok && string(raw) != "null" {
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		if err := dec.Decode(&g.vars); err != nil || g.vars == nil {
			return nil, "the GraphQL variables are not a JSON object"
		}
	}
	opName := ""
	if raw, ok := req["operationName"]; ok && string(raw) != "null" {
		if err := json.Unmarshal(raw, &opName); err != nil {
			return nil, "the GraphQL operationName is not a string"
		}
	}
	doc, err := parser.ParseQuery(&ast.Source{Input: query})
	if err != nil {
		return nil, "the GraphQL document does not parse"
	}
	if len(doc.Operations) != 1 {
		return nil, fmt.Sprintf("a GraphQL document must hold one operation (it has %d)", len(doc.Operations))
	}
	g.doc, g.op = doc, doc.Operations[0]
	if opName != "" && opName != g.op.Name {
		return nil, "the GraphQL operationName names no operation of the document"
	}
	seen := map[string]bool{}
	for _, f := range doc.Fragments {
		if seen[f.Name] {
			return nil, "a GraphQL fragment is defined twice"
		}
		seen[f.Name] = true
	}
	return g, ""
}

// rootFields are the operation's top-level fields, through fragments.
func (g *gql) rootFields(set ast.SelectionSet, visiting map[string]bool) ([]*ast.Field, string) {
	var out []*ast.Field
	for _, sel := range set {
		switch s := sel.(type) {
		case *ast.Field:
			out = append(out, s)
		case *ast.InlineFragment:
			fs, why := g.rootFields(s.SelectionSet, visiting)
			if why != "" {
				return nil, why
			}
			out = append(out, fs...)
		case *ast.FragmentSpread:
			fd := g.doc.Fragments.ForName(s.Name)
			if fd == nil || visiting[s.Name] {
				return nil, "a GraphQL fragment is missing or spreads itself"
			}
			visiting[s.Name] = true
			fs, why := g.rootFields(fd.SelectionSet, visiting)
			delete(visiting, s.Name)
			if why != "" {
				return nil, why
			}
			out = append(out, fs...)
		}
	}
	return out, ""
}

// value is a document value with variables resolved (a variable's default when unset), as
// JSON values: string, json.Number, bool, nil, []any, map[string]any.
func (g *gql) value(v *ast.Value) any {
	if v == nil {
		return nil
	}
	switch v.Kind {
	case ast.Variable:
		if x, ok := g.vars[v.Raw]; ok {
			return x
		}
		if def := g.op.VariableDefinitions.ForName(v.Raw); def != nil && def.DefaultValue != nil {
			return g.value(def.DefaultValue)
		}
		return nil
	case ast.IntValue, ast.FloatValue:
		return json.Number(v.Raw)
	case ast.StringValue, ast.BlockValue, ast.EnumValue:
		return v.Raw
	case ast.BooleanValue:
		return v.Raw == "true"
	case ast.ListValue:
		out := make([]any, 0, len(v.Children))
		for _, c := range v.Children {
			out = append(out, g.value(c.Value))
		}
		return out
	case ast.ObjectValue:
		out := map[string]any{}
		for _, c := range v.Children {
			out[c.Name] = g.value(c.Value)
		}
		return out
	}
	return nil
}

func (g *gql) stringArg(f *ast.Field, name string) (string, bool) {
	a := f.Arguments.ForName(name)
	if a == nil {
		return "", false
	}
	s, ok := g.value(a.Value).(string)
	return s, ok
}

// queryField judges one top-level query field.
func (g *gql) queryField(f *ast.Field) string {
	d := g.d
	if alwaysQuery[f.Name] {
		return ""
	}
	switch f.Name {
	case "viewer":
		if !d.hasQuery(d.p.GitHub.Allow, "viewer") && !d.anyRepoGroup() {
			return "viewer needs the account-level user.read (or a group on a listed repo)"
		}
		return g.walk(f.SelectionSet, modeViewer, true, "viewer")
	case "repository":
		owner, ok1 := g.stringArg(f, "owner")
		name, ok2 := g.stringArg(f, "name")
		if !ok1 || !ok2 {
			return "repository needs owner and name"
		}
		if why := g.readRepo(owner+"/"+name, "repository"); why != "" {
			return why
		}
		return g.walk(f.SelectionSet, modeRepo, true, "repository")
	case "node", "nodes":
		var ids []string
		if f.Name == "node" {
			id, ok := g.stringArg(f, "id")
			if !ok {
				return "node needs an id"
			}
			ids = []string{id}
		} else {
			a := f.Arguments.ForName("ids")
			if a == nil {
				return "nodes needs ids"
			}
			list, ok := g.value(a.Value).([]any)
			if !ok || len(list) == 0 {
				return "nodes needs ids"
			}
			for _, x := range list {
				s, ok := x.(string)
				if !ok {
					return "nodes: an id is not a string"
				}
				ids = append(ids, s)
			}
		}
		nodes, why := g.resolve(ids)
		if why != "" {
			return why
		}
		for _, id := range ids {
			n := nodes[id]
			if n.Repo == "" {
				return fmt.Sprintf("%s: %s is a %s, which belongs to no repo", f.Name, clip(id), n.Type)
			}
			if why := g.readRepo(n.Repo, f.Name); why != "" {
				return why
			}
		}
		return g.walk(f.SelectionSet, modeRepo, true, f.Name)
	case "search":
		q, _ := g.stringArg(f, "query")
		typ, _ := g.stringArg(f, "type")
		if why := d.searchAllowed(q, scopableGraphQL[typ], d.hasQuery(d.p.GitHub.Allow, "search")); why != "" {
			return why
		}
		return g.walk(f.SelectionSet, modeRepo, true, "search")
	}
	return fmt.Sprintf("the GraphQL query field %s is not allowed (repository, node, nodes, search, viewer, rateLimit)", f.Name)
}

// readRepo: repoName is listed and one of its groups lists the query field.
func (g *gql) readRepo(repoName, field string) string {
	repo := g.d.p.Repo(repoName)
	if repo == nil {
		return fmt.Sprintf("%s is not in the sandbox's repo list (no API access)", repoName)
	}
	if g.repo == "" {
		g.repo, g.via = repo.Name, repo.Pattern
	}
	if !g.d.hasQuery(repo.Allow, field) {
		return fmt.Sprintf("reading %s needs repo.read (groups: %s)", repo.Label(), listOrNone(repo.Allow))
	}
	return ""
}

// anyRepoGroup reports whether any repo key, exact or "owner/<prefix>*", has a group.
func (d *decider) anyRepoGroup() bool {
	for _, r := range d.p.GitHub.Repos {
		if len(r.Allow) > 0 {
			return true
		}
	}
	return false
}

// resolve resolves ids; every one must resolve.
func (g *gql) resolve(ids []string) (map[string]Node, string) {
	nodes, err := g.d.lk.Nodes(g.d.ctx, ids)
	if err != nil {
		return nil, "could not resolve node ids: " + shortError(err)
	}
	for _, id := range ids {
		if _, ok := nodes[id]; !ok {
			return nil, fmt.Sprintf("node id %s does not resolve (no such object, or not visible)", clip(id))
		}
	}
	return nodes, ""
}

// mutationField judges one top-level mutation field.
func (g *gql) mutationField(f *ast.Field) string {
	d := g.d
	m := f.Name
	if m == "__typename" {
		return ""
	}
	if catalog.RefMutations[m] && !catalog.CheckedRefMutations[m] {
		return fmt.Sprintf("the mutation %s changes a ref; that is done by push, not the API", m)
	}
	var withM []string
	for _, gname := range d.gh.RepoGroupNames() {
		if q := d.gh.GraphQL[gname]; q != nil && q.Mutation[m] != nil {
			withM = append(withM, gname)
		}
	}
	if len(withM) == 0 {
		return fmt.Sprintf("the mutation %s is in no group", m)
	}
	ids := map[string]bool{}
	var expectedHead, prID string
	for _, a := range f.Arguments {
		collectIDs(a.Name, g.value(a.Value), ids)
		if in, ok := g.value(a.Value).(map[string]any); ok {
			expectedHead, _ = in["expectedHeadOid"].(string)
			prID, _ = in["pullRequestId"].(string)
		}
	}
	if len(ids) == 0 {
		return fmt.Sprintf("the mutation %s names no object", m)
	}
	list := sortedKeys(ids)
	nodes, why := g.resolve(list)
	if why != "" {
		return why
	}
	repoName := ""
	for _, id := range list {
		n := nodes[id]
		switch {
		case n.Repo == "":
			return fmt.Sprintf("%s: %s is a %s, which belongs to no repo", m, clip(id), n.Type)
		case repoName == "":
			repoName = n.Repo
		case !strings.EqualFold(repoName, n.Repo):
			return fmt.Sprintf("%s names objects of %s and %s; a mutation's objects are one repo's", m, repoName, n.Repo)
		}
	}
	repo := d.p.Repo(repoName)
	if repo == nil {
		return fmt.Sprintf("%s is not in the sandbox's repo list (no API access)", repoName)
	}
	if g.repo == "" {
		g.repo, g.via = repo.Name, repo.Pattern
	}
	kind := ""
	ok := false
	for _, gname := range repo.Allow {
		q := d.gh.GraphQL[gname]
		if q == nil || q.Mutation[m] == nil {
			continue
		}
		var k string
		if k, ok = subjectOK(q.Mutation[m], list, nodes); ok {
			break
		}
		kind = k
	}
	if !ok {
		if kind == "" {
			kind = subjectKind(list, nodes)
		}
		var need []string
		for _, gname := range withM {
			if allowsKind(d.gh.GraphQL[gname].Mutation[m], kind) {
				need = append(need, gname)
			}
		}
		return fmt.Sprintf("%s on %s in %s needs %s (groups: %s)", m, kindName(kind), repo.Label(), orList(need), listOrNone(repo.Allow))
	}
	if catalog.CheckedRefMutations[m] {
		if why := d.checkMerge(repo, prID, expectedHead); why != "" {
			return why
		}
	}
	return g.walk(f.SelectionSet, modePayload, true, m)
}

// collectIDs gathers the node ids of a mutation's arguments: the values of keys id, ids, *Id and
// *Ids at any depth, user, team and bot ids excepted.
func collectIDs(key string, v any, out map[string]bool) {
	switch x := v.(type) {
	case map[string]any:
		for k, c := range x {
			collectIDs(k, c, out)
		}
	case []any:
		for _, c := range x {
			collectIDs(key, c, out)
		}
	case string:
		if exemptIDKeys[key] {
			return
		}
		if key == "id" || key == "ids" || strings.HasSuffix(key, "Id") || strings.HasSuffix(key, "Ids") {
			out[x] = true
		}
	}
}

// subjectOK: the ids' subjects (all but attachments) are at least one, each of a kind the
// group's node types allow ([]: the repository itself). It returns the offending kind.
func subjectOK(kinds []string, ids []string, nodes map[string]Node) (string, bool) {
	subjects := 0
	for _, id := range ids {
		k := nodes[id].Kind
		if allowsKind(kinds, k) {
			subjects++
			continue
		}
		if attachmentKinds[k] {
			continue
		}
		return k, false
	}
	if subjects == 0 {
		return subjectKind(ids, nodes), false
	}
	return "", true
}

func allowsKind(kinds []string, k string) bool {
	if len(kinds) == 0 {
		return k == "Repository"
	}
	for _, x := range kinds {
		if x == k {
			return true
		}
	}
	return false
}

// subjectKind names the first non-attachment kind, else the first.
func subjectKind(ids []string, nodes map[string]Node) string {
	for _, id := range ids {
		if k := nodes[id].Kind; !attachmentKinds[k] {
			return k
		}
	}
	if len(ids) > 0 {
		return nodes[ids[0]].Kind
	}
	return ""
}

// kindName is a kind with its article: "a pull request", "an issue", "a Label".
func kindName(k string) string {
	switch k {
	case "PullRequest":
		return "a pull request"
	case "Issue":
		return "an issue"
	case "Repository":
		return "the repository"
	}
	return "a " + k
}

func orList(l []string) string {
	switch len(l) {
	case 0:
		return "a group (none allows it)"
	case 1:
		return l[0]
	}
	return strings.Join(l[:len(l)-1], ", ") + " or " + l[len(l)-1]
}

// walk judges a selection set in a mode; top is the set directly under a top-level field,
// whose object is the field's own (a fragment's type condition there narrows nothing it can
// reach). It returns the refusal reason.
func (g *gql) walk(set ast.SelectionSet, m mode, top bool, path string) string {
	if strings.Count(path, ".") > 40 {
		return "the GraphQL selection is nested too deeply"
	}
	for _, sel := range set {
		g.steps++
		if g.steps > maxSteps {
			return "the GraphQL document is too large to judge"
		}
		switch s := sel.(type) {
		case *ast.Field:
			if why := g.field(s, m, path); why != "" {
				return why
			}
		case *ast.InlineFragment:
			if why := g.walk(s.SelectionSet, g.fragmentMode(m, s.TypeCondition, top), top, path); why != "" {
				return why
			}
		case *ast.FragmentSpread:
			fd := g.doc.Fragments.ForName(s.Name)
			if fd == nil {
				return "a GraphQL fragment is missing"
			}
			fm := g.fragmentMode(m, fd.TypeCondition, top)
			key := fmt.Sprintf("%s/%d/%v", s.Name, fm, top)
			if why, done := g.memo[key]; done {
				if why != "" {
					return why
				}
				continue
			}
			if g.busy[s.Name] {
				return "a GraphQL fragment spreads itself"
			}
			g.busy[s.Name] = true
			why := g.walk(fd.SelectionSet, fm, top, path)
			delete(g.busy, s.Name)
			g.memo[key] = why
			if why != "" {
				return why
			}
		}
	}
	return ""
}

func (g *gql) fragmentMode(m mode, typeCond string, top bool) mode {
	if !top && (m == modeRepo || m == modePayload) && gatewayTypes[typeCond] {
		return modeForeign
	}
	return m
}

// field judges one field below the top.
func (g *gql) field(f *ast.Field, m mode, path string) string {
	name := f.Name
	at := path + "." + name
	if name == "__typename" {
		return ""
	}
	if strings.HasPrefix(name, "__") {
		return fmt.Sprintf("%s: introspection inside a selection is refused", at)
	}
	if len(f.SelectionSet) == 0 {
		switch m {
		case modeForeign:
			if !foreignLeaves[name] {
				return fmt.Sprintf("%s: only identity fields (id, number, title, state, url, name, login, …) are read of objects that may be outside the repo", at)
			}
		case modeViewer:
			if !viewerLeaves[name] {
				return fmt.Sprintf("%s: only the viewer's identity is read (login, id, databaseId, name, url, avatarUrl)", at)
			}
		}
		return ""
	}
	var next mode
	switch m {
	case modeRepo:
		next = modeForeign
		if inRepoEdges[name] {
			next = modeRepo
		}
	case modePayload:
		next = modeForeign
		if payloadEdges[name] {
			next = modeRepo
		}
	case modeForeign:
		if !foreignEdges[name] {
			return fmt.Sprintf("%s: the field may lead outside the repo (only identity fields are read there)", at)
		}
		next = modeForeign
	case modeViewer:
		return fmt.Sprintf("%s: only the viewer's identity is read (login, id, databaseId, name, url, avatarUrl)", at)
	}
	return g.walk(f.SelectionSet, next, false, at)
}
