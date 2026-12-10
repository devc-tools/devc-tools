package ghapi

import (
	"fmt"
	"strings"
	"unicode"
)

// Search is scoped when its query names, by repo: qualifiers, only listed repos with a group
// that allows search (repo.read); then it reaches nothing else. Anything that could widen it
// makes it unscoped, needing the account-level search.read: no repo: qualifier, an org:, user:
// or owner: qualifier, a negated repo: (-repo:), or the boolean syntax (OR, NOT, parentheses),
// which could join a term matching anywhere.

// searchRepos reads a search query's repo: qualifiers. scoped is false when the query could
// reach past them.
func searchRepos(q string) (repos []string, scoped bool) {
	toks, ok := searchTokens(q)
	if !ok {
		return nil, false
	}
	for _, t := range toks {
		if !t.quoted && (t.text == "OR" || t.text == "NOT") {
			return nil, false
		}
		key, val, isQual := strings.Cut(t.text, ":")
		if !isQual || t.quoted {
			continue
		}
		neg := strings.HasPrefix(key, "-")
		key = strings.ToLower(strings.TrimPrefix(key, "-"))
		switch key {
		case "repo":
			if neg {
				return nil, false
			}
			val = strings.Trim(val, `"`)
			if val == "" || strings.ContainsAny(val, ` ,"`) {
				return nil, false
			}
			repos = append(repos, val)
		case "org", "user", "owner":
			if !neg {
				return nil, false
			}
		}
	}
	return repos, len(repos) > 0
}

type searchToken struct {
	text   string
	quoted bool
}

// searchTokens splits a query on whitespace outside double quotes. A parenthesis outside quotes,
// or an unterminated quote, is not ok.
func searchTokens(q string) ([]searchToken, bool) {
	var out []searchToken
	var cur strings.Builder
	inQuote, quotedWhole := false, false
	flush := func() {
		if cur.Len() > 0 {
			out = append(out, searchToken{text: cur.String(), quoted: quotedWhole})
		}
		cur.Reset()
		quotedWhole = false
	}
	for _, c := range q {
		switch {
		case c == '"':
			if !inQuote && cur.Len() == 0 {
				quotedWhole = true
			}
			inQuote = !inQuote
			cur.WriteRune(c)
		case inQuote:
			cur.WriteRune(c)
		case c == '(' || c == ')':
			return nil, false
		case unicode.IsSpace(c):
			flush()
		default:
			cur.WriteRune(c)
		}
	}
	if inQuote {
		return nil, false
	}
	flush()
	return out, true
}

// scopableSearch are the REST search kinds and GraphQL search types a repo: qualifier scopes.
var (
	scopableREST    = map[string]bool{"issues": true, "commits": true, "code": true, "repositories": true}
	scopableGraphQL = map[string]bool{"ISSUE": true, "ISSUE_ADVANCED": true, "DISCUSSION": true, "REPOSITORY": true}
)

// searchAllowed judges a search: scoped to listed repos whose groups list the "search" query
// field, or else the account-level groups' search (accountOK). It returns the refusal reason.
func (d *decider) searchAllowed(q string, scopable, accountOK bool) string {
	if accountOK {
		return ""
	}
	repos, scoped := searchRepos(q)
	if !scopable || !scoped {
		return "a search not scoped by repo: to listed repos needs the account-level search.read"
	}
	for _, name := range repos {
		repo := d.p.Repo(name)
		if repo == nil {
			return fmt.Sprintf("the search names %s, which is not in the sandbox's repo list (search.read searches everything)", name)
		}
		if !d.hasQuery(repo.Allow, "search") {
			return fmt.Sprintf("searching %s needs repo.read", repo.Label())
		}
	}
	return ""
}

// restSearch judges GET /search/<kind>?q=….
func (d *decider) restSearch(r Request, kind string) Verdict {
	if r.Method != "GET" && r.Method != "HEAD" {
		return refuse("%s /search/%s is not allowed", r.Method, kind)
	}
	qs := r.URL.Query()["q"]
	if len(qs) > 1 {
		return refuse("a search with two q parameters is refused")
	}
	q := ""
	if len(qs) == 1 {
		q = qs[0]
	}
	accountOK := d.hasQuery(d.p.GitHub.Allow, "search")
	if why := d.searchAllowed(q, scopableREST[kind], accountOK); why != "" {
		return refuse("%s", why)
	}
	return Verdict{Allow: true}
}
