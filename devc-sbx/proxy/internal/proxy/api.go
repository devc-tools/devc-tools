package proxy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ghapi"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// apiTimeout bounds the lookups of one API decision (node ids, a pull request, a check clone
// fetch for a merge's workflow check).
const apiTimeout = 5 * time.Minute

// serveAPI judges one api.github.com or uploads.github.com request by the policy's GitHub
// groups (internal/ghapi) and forwards what they allow, with the real token in place of the
// placeholder. A refusal is GitHub's own 403 JSON shape.
func (s *Server) serveAPI(w http.ResponseWriter, r *http.Request, st *state, host string) {
	e := entry{Host: host, Op: opAPI, Method: r.Method, Path: r.URL.Path}
	deny := func(reason string) {
		stripPlaceholder(r.Header, st.policy.Placeholder)
		e.Verdict, e.Reason = policy.Refuse, reason
		s.logLine(e)
		refuseAPI(w, reason)
	}
	req := ghapi.Request{Host: host, Method: r.Method, URL: r.URL, Header: r.Header}
	if ghapi.NeedsBody(host, r.Method, r.URL) {
		if enc := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Encoding"))); enc != "" && enc != "identity" {
			deny("a Content-Encoding the proxy does not read (" + clipHeader(enc) + ")")
			return
		}
		var body []byte
		if r.Body != nil {
			var err error
			body, err = io.ReadAll(io.LimitReader(r.Body, ghapi.MaxBody+1))
			if err != nil {
				deny("the request body could not be read")
				return
			}
		}
		if len(body) > ghapi.MaxBody {
			deny("a request body larger than 1 MiB is refused")
			return
		}
		req.Body = body
		r.Body = io.NopCloser(bytes.NewReader(body))
		r.ContentLength = int64(len(body))
		r.Header.Del("Transfer-Encoding")
	}
	ctx, cancel := context.WithTimeout(r.Context(), apiTimeout)
	defer cancel()
	v := ghapi.Decide(ctx, st.policy, req, &apiLookup{s: s, token: st.token})
	e.Repo, e.Via, e.GraphQL = v.Repo, v.Via, v.GraphQL
	if !v.Allow {
		deny(v.Reason)
		return
	}
	e.Verdict = policy.Allow
	switch authState(r.Header, st.policy.Placeholder) {
	case authPlaceholder:
		if st.token == "" {
			deny("the proxy has no GitHub credential")
			return
		}
		r.Header.Set("Authorization", "token "+st.token)
		e.Reason = reasonInjected
	case authMangled:
		stripPlaceholder(r.Header, st.policy.Placeholder)
	}
	s.logLine(e)
	s.ghProxies[host].ServeHTTP(w, markCredential(r, e.Reason == reasonInjected))
}

func clipHeader(s string) string {
	if len(s) > 40 {
		return s[:40] + "…"
	}
	return s
}

// nodeTTL is how long a resolved node id is kept. An issue can be transferred to another repo,
// so the answer is not kept for the proxy's life.
const nodeTTL = 10 * time.Minute

// nodeBatch is the most ids resolved in one GraphQL request (GitHub's nodes limit).
const nodeBatch = 100

type nodeEntry struct {
	n  ghapi.Node
	at time.Time
}

// nodeCache keeps resolved node ids (found ones only).
type nodeCache struct {
	mu sync.Mutex
	m  map[string]nodeEntry
}

func (c *nodeCache) get(id string) (ghapi.Node, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[id]
	if !ok || time.Since(e.at) > nodeTTL {
		delete(c.m, id)
		return ghapi.Node{}, false
	}
	return e.n, true
}

func (c *nodeCache) put(id string, n ghapi.Node) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.m) > 50000 {
		for k, e := range c.m {
			if time.Since(e.at) > nodeTTL {
				delete(c.m, k)
			}
		}
	}
	c.m[id] = nodeEntry{n: n, at: time.Now()}
}

// apiLookup is ghapi.Lookup on GitHub with the real token.
type apiLookup struct {
	s     *Server
	token string
}

var errNoToken = errors.New("the proxy has no GitHub credential")

func (l *apiLookup) client() *http.Client {
	return &http.Client{Transport: l.s.upstream, Timeout: 30 * time.Second}
}

// do sends one request to api.github.com and decodes a 200 answer into out. A 404 is
// errNotFound.
func (l *apiLookup) do(ctx context.Context, method, path string, body any, out any) error {
	if l.token == "" {
		return errNoToken
	}
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "https://"+hostAPI+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "token "+l.token)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "devc-sbx-proxy")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := l.client().Do(req)
	if err != nil {
		var te interface{ Timeout() bool }
		if errors.As(err, &te) && te.Timeout() {
			return errors.New("timed out")
		}
		return errors.New("request failed")
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNotFound:
		return errNotFound
	case resp.StatusCode != http.StatusOK:
		return fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(out); err != nil {
		return errors.New("an unreadable answer from GitHub")
	}
	return nil
}

var errNotFound = errors.New("HTTP 404")

type gqlError struct {
	Type    string `json:"type"`
	Message string `json:"message"`
}

func (l *apiLookup) graphql(ctx context.Context, query string, vars map[string]any, data any) ([]gqlError, error) {
	var out struct {
		Data   json.RawMessage `json:"data"`
		Errors []gqlError      `json:"errors"`
	}
	if err := l.do(ctx, http.MethodPost, "/graphql", map[string]any{"query": query, "variables": vars}, &out); err != nil {
		return nil, err
	}
	if len(out.Data) == 0 || string(out.Data) == "null" {
		if len(out.Errors) > 0 {
			return out.Errors, errors.New("GitHub: " + out.Errors[0].Message)
		}
		return nil, errors.New("no data in GitHub's answer")
	}
	if err := json.Unmarshal(out.Data, data); err != nil {
		return nil, errors.New("an unreadable answer from GitHub")
	}
	return out.Errors, nil
}

// nodesQuery resolves ids to their type and owning repo; an IssueComment also says whether it
// is on a pull request.
const nodesQuery = `query($ids:[ID!]!){nodes(ids:$ids){__typename ` +
	`...on Repository{nameWithOwner} ` +
	`...on RepositoryNode{repository{nameWithOwner}} ` +
	`...on Label{repository{nameWithOwner}} ` +
	`...on Milestone{repository{nameWithOwner}} ` +
	`...on Release{repository{nameWithOwner}} ` +
	`...on Ref{repository{nameWithOwner}} ` +
	`...on Commit{repository{nameWithOwner}} ` +
	`...on PullRequestReviewThread{repository{nameWithOwner}} ` +
	`...on IssueComment{pullRequest{id}}}}`

type resolvedNode struct {
	Typename      string `json:"__typename"`
	NameWithOwner string `json:"nameWithOwner"`
	Repository    *struct {
		NameWithOwner string `json:"nameWithOwner"`
	} `json:"repository"`
	PullRequest *struct {
		ID string `json:"id"`
	} `json:"pullRequest"`
}

func (n resolvedNode) node() ghapi.Node {
	out := ghapi.Node{Type: n.Typename, Kind: n.Typename}
	switch {
	case n.Typename == "Repository":
		out.Repo = n.NameWithOwner
	case n.Repository != nil:
		out.Repo = n.Repository.NameWithOwner
	}
	switch n.Typename {
	case "IssueComment":
		out.Kind = "Issue"
		if n.PullRequest != nil {
			out.Kind = "PullRequest"
		}
	case "PullRequestReview", "PullRequestReviewComment", "PullRequestReviewThread":
		out.Kind = "PullRequest"
	}
	return out
}

func (l *apiLookup) Nodes(ctx context.Context, ids []string) (map[string]ghapi.Node, error) {
	out := map[string]ghapi.Node{}
	var todo []string
	for _, id := range ids {
		if n, ok := l.s.nodes.get(id); ok {
			out[id] = n
		} else {
			todo = append(todo, id)
		}
	}
	for len(todo) > 0 {
		batch := todo[:min(len(todo), nodeBatch)]
		todo = todo[len(batch):]
		var data struct {
			Nodes []*resolvedNode `json:"nodes"`
		}
		errs, err := l.graphql(ctx, nodesQuery, map[string]any{"ids": batch}, &data)
		if err != nil {
			return nil, err
		}
		if len(data.Nodes) != len(batch) {
			return nil, errors.New("GitHub answered for a different number of ids")
		}
		for _, e := range errs {
			if e.Type != "NOT_FOUND" {
				return nil, errors.New("GitHub: " + e.Message)
			}
		}
		for i, rn := range data.Nodes {
			if rn == nil || rn.Typename == "" {
				continue
			}
			n := rn.node()
			l.s.nodes.put(batch[i], n)
			out[batch[i]] = n
		}
	}
	return out, nil
}

func (l *apiLookup) PullRequest(ctx context.Context, id string) (*ghapi.PullRequest, error) {
	var data struct {
		Node *struct {
			Number      int    `json:"number"`
			State       string `json:"state"`
			BaseRefName string `json:"baseRefName"`
			HeadRefOid  string `json:"headRefOid"`
			Repository  struct {
				NameWithOwner string `json:"nameWithOwner"`
			} `json:"repository"`
		} `json:"node"`
	}
	const q = `query($id:ID!){node(id:$id){...on PullRequest{number state baseRefName headRefOid repository{nameWithOwner}}}}`
	if _, err := l.graphql(ctx, q, map[string]any{"id": id}, &data); err != nil {
		return nil, err
	}
	if data.Node == nil || data.Node.Number == 0 {
		return nil, errors.New("not a pull request")
	}
	n := data.Node
	return &ghapi.PullRequest{Number: n.Number, Repo: n.Repository.NameWithOwner, State: n.State, Base: n.BaseRefName, HeadOID: n.HeadRefOid}, nil
}

func (l *apiLookup) DefaultBranch(ctx context.Context, repo string) (string, error) {
	return l.s.defaults.lookup(ctx, repo, l.token, defaultMaxAgeAtPush)
}

// escapeRef escapes each segment of a ref name for a REST path.
func escapeRef(name string) string {
	segs := strings.Split(name, "/")
	for i, s := range segs {
		segs[i] = url.PathEscape(s)
	}
	return strings.Join(segs, "/")
}

func (l *apiLookup) TagExists(ctx context.Context, repo, tag string) (bool, error) {
	var out struct {
		Ref string `json:"ref"`
	}
	err := l.do(ctx, http.MethodGet, "/repos/"+repo+"/git/ref/tags/"+escapeRef(tag), nil, &out)
	switch {
	case errors.Is(err, errNotFound):
		return false, nil
	case err != nil:
		return false, err
	}
	return out.Ref == "refs/tags/"+tag, nil
}

func (l *apiLookup) Release(ctx context.Context, repo, id string) (*ghapi.Release, error) {
	var out struct {
		TagName         string `json:"tag_name"`
		TargetCommitish string `json:"target_commitish"`
	}
	if err := l.do(ctx, http.MethodGet, "/repos/"+repo+"/releases/"+url.PathEscape(id), nil, &out); err != nil {
		return nil, err
	}
	return &ghapi.Release{Tag: out.TagName, Target: out.TargetCommitish}, nil
}

func (l *apiLookup) MergeWorkflowPaths(ctx context.Context, repo string, pr *ghapi.PullRequest, def string) ([]string, error) {
	if l.token == "" {
		return nil, errNoToken
	}
	if !isOID(pr.HeadOID) {
		return nil, errors.New("no head commit")
	}
	return l.s.clones.mergeGuarded(ctx, repo, l.token, pr.Number, pr.HeadOID, pr.Base, def)
}

func (l *apiLookup) TargetWorkflowPaths(ctx context.Context, repo, target, def string) ([]string, error) {
	if l.token == "" {
		return nil, errNoToken
	}
	return l.s.clones.targetGuarded(ctx, repo, l.token, target, def)
}
