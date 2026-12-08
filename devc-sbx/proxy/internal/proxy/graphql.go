package proxy

import (
	"encoding/json"
	"sort"
	"strings"

	"github.com/vektah/gqlparser/v2/ast"
	"github.com/vektah/gqlparser/v2/parser"
)

// graphQLSummary is what the GitHub API capture logs of a `POST /graphql` body: the shape of the
// request, enough to map it to an operation group and a repo, never its content. Operation and
// field names come from the document; values only for the arguments and variables that name a
// repo or an object (owner, name, repo, id and *Id keys), never titles, bodies or other text.
type graphQLSummary struct {
	Operations []graphQLOperation `json:"operations,omitempty"`
	// Variables are the variables' names, nested object keys as dotted paths ("input.title").
	Variables []string `json:"variables,omitempty"`
	// Args are "<top-level field>.<argument>[.<key>…]=<value>" for the repo- and id-naming
	// arguments of the operations' top-level fields, variables resolved.
	Args []string `json:"args,omitempty"`
	// Error says why nothing else could be read (the body is not JSON, the document does not
	// parse); never a piece of the body.
	Error string `json:"error,omitempty"`
}

type graphQLOperation struct {
	Type string `json:"type"`
	Name string `json:"name,omitempty"`
	// Fields are the operation's top-level field names (not aliases), fragments followed.
	Fields []string `json:"fields"`
}

// maxCapturedValue bounds one logged argument value.
const maxCapturedValue = 200

// summarizeGraphQL reads a GraphQL request body (`{"query", "variables", "operationName"}`).
func summarizeGraphQL(body []byte) *graphQLSummary {
	var req struct {
		Query     *string         `json:"query"`
		Variables json.RawMessage `json:"variables"`
	}
	if err := json.Unmarshal(body, &req); err != nil {
		return &graphQLSummary{Error: "the body is not a JSON object"}
	}
	if req.Query == nil {
		return &graphQLSummary{Error: "the body has no query"}
	}
	var vars map[string]any
	if len(req.Variables) > 0 && string(req.Variables) != "null" {
		if err := json.Unmarshal(req.Variables, &vars); err != nil {
			return &graphQLSummary{Error: "the variables are not a JSON object"}
		}
	}
	sum := &graphQLSummary{Variables: variablePaths(vars)}
	doc, err := parser.ParseQuery(&ast.Source{Input: *req.Query})
	if err != nil {
		// The parser's message can quote a token of the document: not logged.
		sum.Error = "the document does not parse"
		return sum
	}
	args := map[string]bool{}
	for _, op := range doc.Operations {
		o := graphQLOperation{Type: string(op.Operation), Name: op.Name, Fields: []string{}}
		if o.Type == "" {
			o.Type = "query"
		}
		seen := map[string]bool{}
		for _, f := range topLevelFields(op.SelectionSet, doc.Fragments, map[string]bool{}) {
			if !seen[f.Name] {
				seen[f.Name] = true
				o.Fields = append(o.Fields, f.Name)
			}
			for _, a := range f.Arguments {
				for _, kv := range argValues(f.Name+"."+a.Name, a.Name, a.Value, vars) {
					args[kv] = true
				}
			}
		}
		sum.Operations = append(sum.Operations, o)
	}
	for kv := range args {
		sum.Args = append(sum.Args, kv)
	}
	sort.Strings(sum.Args)
	return sum
}

// topLevelFields is a selection set's fields, through fragment spreads and inline fragments.
func topLevelFields(set ast.SelectionSet, frags ast.FragmentDefinitionList, visiting map[string]bool) []*ast.Field {
	var out []*ast.Field
	for _, sel := range set {
		switch s := sel.(type) {
		case *ast.Field:
			out = append(out, s)
		case *ast.InlineFragment:
			out = append(out, topLevelFields(s.SelectionSet, frags, visiting)...)
		case *ast.FragmentSpread:
			if visiting[s.Name] {
				continue
			}
			if fd := frags.ForName(s.Name); fd != nil {
				visiting[s.Name] = true
				out = append(out, topLevelFields(fd.SelectionSet, frags, visiting)...)
				delete(visiting, s.Name)
			}
		}
	}
	return out
}

// namesRepoOrID reports whether an argument or input key's value is logged: it names a repo
// (owner, name, repo, repository, nameWithOwner, a ref's qualifiedName) or an object (id, ids,
// *Id, *Ids).
func namesRepoOrID(key string) bool {
	switch strings.ToLower(key) {
	case "owner", "name", "repo", "repository", "namewithowner", "qualifiedname", "id", "ids":
		return true
	}
	return strings.HasSuffix(key, "Id") || strings.HasSuffix(key, "Ids") || strings.HasSuffix(key, "ID")
}

// argValues lists "<path>=<value>" for a document value: its own when key names a repo or an
// id, and those of the keys inside an object (input objects, a variable holding one).
func argValues(path, key string, v *ast.Value, vars map[string]any) []string {
	if v == nil {
		return nil
	}
	switch v.Kind {
	case ast.Variable:
		val, ok := vars[v.Raw]
		if !ok {
			if namesRepoOrID(key) {
				return []string{path + "=$" + v.Raw + " (unset)"}
			}
			return nil
		}
		return jsonValues(path, key, val)
	case ast.ObjectValue:
		var out []string
		for _, c := range v.Children {
			out = append(out, argValues(path+"."+c.Name, c.Name, c.Value, vars)...)
		}
		return out
	case ast.ListValue:
		var out []string
		for _, c := range v.Children {
			out = append(out, argValues(path, key, c.Value, vars)...)
		}
		return out
	case ast.StringValue, ast.IntValue, ast.EnumValue:
		if namesRepoOrID(key) {
			return []string{path + "=" + clip(v.Raw)}
		}
	}
	return nil
}

// jsonValues is argValues for a variable's JSON value.
func jsonValues(path, key string, val any) []string {
	switch x := val.(type) {
	case map[string]any:
		var out []string
		for k, c := range x {
			out = append(out, jsonValues(path+"."+k, k, c)...)
		}
		return out
	case []any:
		var out []string
		for _, c := range x {
			out = append(out, jsonValues(path, key, c)...)
		}
		return out
	case string:
		if namesRepoOrID(key) {
			return []string{path + "=" + clip(x)}
		}
	case float64, json.Number:
		if namesRepoOrID(key) {
			b, _ := json.Marshal(x)
			return []string{path + "=" + string(b)}
		}
	}
	return nil
}

// variablePaths lists the variables' names and, inside object values, their keys as dotted
// paths (at most three levels). Names only.
func variablePaths(vars map[string]any) []string {
	var out []string
	var walk func(prefix string, v any, depth int)
	walk = func(prefix string, v any, depth int) {
		m, ok := v.(map[string]any)
		if !ok || depth >= 3 {
			return
		}
		for k, c := range m {
			p := k
			if prefix != "" {
				p = prefix + "." + k
			}
			out = append(out, p)
			walk(p, c, depth+1)
		}
	}
	walk("", vars, 0)
	sort.Strings(out)
	return out
}

func clip(s string) string {
	if len(s) > maxCapturedValue {
		return s[:maxCapturedValue] + "…"
	}
	return s
}
