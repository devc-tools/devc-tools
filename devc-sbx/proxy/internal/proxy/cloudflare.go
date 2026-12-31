package proxy

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/catalog"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/cfapi"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// cloudflareOtherAuth are the other headers Cloudflare's API takes a credential in: refused, as
// only the placeholder is accepted.
var cloudflareOtherAuth = []string{"X-Auth-Key", "X-Auth-Email", "X-Auth-User-Service-Key", "Cookie"}

// serveCloudflare judges one api.cloudflare.com request by the entry's cloudflare block
// (internal/cfapi) and forwards what it allows, with the real token in place of the stand-in. An
// asset upload carries a token Cloudflare issued for it instead: only one this proxy saw issued
// to the sandbox passes.
func (s *Server) serveCloudflare(w http.ResponseWriter, r *http.Request, st *state, c *policy.Credential, e *entry, refuseWith func(int, string)) {
	const only = "services.cloudflare: only the sandbox's placeholder is accepted here, as " +
		`"Authorization: Bearer <placeholder>"; it is in /run/devc-sbx/services/cloudflare`
	auth := credAuthState(r, c, c.Auth)
	for _, h := range cloudflareOtherAuth {
		if hasValue(r.Header, h) {
			refuseWith(http.StatusForbidden, only)
			return
		}
	}
	issued := auth == authForeign && cfapi.IsUpload(r.URL) && s.cfTokens.has(r.Header)
	switch {
	case auth == authForeign && !issued:
		refuseWith(http.StatusForbidden, only)
		return
	case auth == authMangled:
		refuseWith(http.StatusForbidden, "services.cloudflare: its placeholder is swapped only as "+c.AuthForms(e.Host)+
			"; this request carries it some other way")
		return
	}
	// Each lookup has its own timeout: the upload being read here may take longer than one.
	v := cfapi.Decide(r.Context(), c.Cloudflare, r, &cloudflareLookup{s: s, token: st.creds[c.Service], account: c.Cloudflare.Account})
	e.Resource = v.Resource
	if !v.Allow {
		refuseWith(v.Code, redact(v.Reason, st.policy.Placeholders()))
		return
	}
	if v.Upload && !issued {
		refuseWith(http.StatusForbidden, "services.cloudflare: "+r.Method+" "+e.Path+" is passed only with the upload token Cloudflare issued for it")
		return
	}
	if auth == authPlaceholder {
		tok := st.creds[c.Service]
		if tok == "" {
			refuseWith(http.StatusServiceUnavailable, "services.cloudflare: the proxy has no credential for it (see the proxy's log)")
			return
		}
		r.Header.Set("Authorization", "Bearer "+tok)
		e.Reason = reasonInjected
	}
	s.logLine(*e)
	r = markCredential(r, e.Reason == reasonInjected)
	if v.Issues {
		// The answer is read: let the transport decompress it.
		r.Header.Del("Accept-Encoding")
		r = r.WithContext(context.WithValue(r.Context(), cloudflareIssuesKey{}, true))
	}
	s.credProxy.ServeHTTP(w, r)
}

// cloudflareIssuesKey marks a request whose answer holds an upload token.
type cloudflareIssuesKey struct{}

// credResponse marks a credentials host's response and keeps the upload token of one that issues
// it.
func (s *Server) credResponse(resp *http.Response) error {
	if err := markResponse(resp); err != nil {
		return err
	}
	if resp.Request == nil || resp.Request.Context().Value(cloudflareIssuesKey{}) == nil ||
		resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil
	}
	const limit = 8 << 20
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit))
	if err != nil {
		return err
	}
	rest := resp.Body
	resp.Body = struct {
		io.Reader
		io.Closer
	}{io.MultiReader(bytes.NewReader(b), rest), rest}
	var a struct {
		Result struct {
			JWT string `json:"jwt"`
		} `json:"result"`
	}
	if json.Unmarshal(b, &a) == nil && a.Result.JWT != "" {
		s.cfTokens.add(a.Result.JWT)
	}
	return nil
}

// cloudflareTokenTTL is how long an issued upload token is accepted (Cloudflare's last an hour).
const cloudflareTokenTTL = 2 * time.Hour

// cloudflareTokens are the upload tokens Cloudflare issued to the sandbox, by hash.
type cloudflareTokens struct {
	mu sync.Mutex
	m  map[[32]byte]time.Time
}

func (t *cloudflareTokens) add(tok string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for k, at := range t.m {
		if time.Since(at) > cloudflareTokenTTL {
			delete(t.m, k)
		}
	}
	t.m[sha256.Sum256([]byte(tok))] = time.Now()
}

// has: the one Authorization value is "Bearer <an issued token>".
func (t *cloudflareTokens) has(h http.Header) bool {
	vals := h.Values("Authorization")
	if len(vals) != 1 {
		return false
	}
	scheme, tok, ok := strings.Cut(strings.TrimSpace(vals[0]), " ")
	if !ok || !strings.EqualFold(scheme, "bearer") {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	at, ok := t.m[sha256.Sum256([]byte(strings.TrimSpace(tok)))]
	return ok && time.Since(at) <= cloudflareTokenTTL
}

type cloudflareName struct {
	name string
	at   time.Time
}

// cloudflareNames keeps resolved IDs' names (found ones only) for nodeTTL: a resource can be
// renamed.
type cloudflareNames struct {
	mu sync.Mutex
	m  map[string]cloudflareName
}

func (c *cloudflareNames) get(key string) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.m[key]
	if !ok || time.Since(e.at) > nodeTTL {
		delete(c.m, key)
		return "", false
	}
	return e.name, true
}

func (c *cloudflareNames) put(key, name string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, e := range c.m {
		if len(c.m) > 10000 && time.Since(e.at) > nodeTTL {
			delete(c.m, k)
		}
	}
	c.m[key] = cloudflareName{name, time.Now()}
}

// cloudflareLookup is cfapi.Lookup on Cloudflare with the real token.
type cloudflareLookup struct {
	s              *Server
	token, account string
}

func (l *cloudflareLookup) Name(ctx context.Context, kind, id string) (string, error) {
	path := map[string]string{
		catalog.KindKV: "storage/kv/namespaces/", catalog.KindD1: "d1/database/", catalog.KindQueues: "queues/",
	}[kind]
	if path == "" {
		return "", errors.New("the proxy cannot look it up")
	}
	key := l.account + " " + kind + " " + id
	if n, ok := l.s.cfNames.get(key); ok {
		return n, nil
	}
	if l.token == "" {
		return "", errors.New("the proxy has no Cloudflare credential")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://"+policy.CloudflareHost+"/client/v4/accounts/"+l.account+"/"+path+url.PathEscape(id), nil)
	if err != nil {
		return "", errors.New("not an ID")
	}
	req.Header.Set("Authorization", "Bearer "+l.token)
	req.Header.Set("User-Agent", "devc-sbx-proxy")
	client := &http.Client{Transport: l.s.credTr, Timeout: 30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return "", errors.New("the request to Cloudflare failed")
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNotFound:
		return "", errors.New("Cloudflare has none with this ID or name in the account")
	case resp.StatusCode != http.StatusOK:
		return "", fmt.Errorf("Cloudflare answered HTTP %d (does the token have read access to it?)", resp.StatusCode)
	}
	var a struct {
		Success bool `json:"success"`
		Result  struct {
			ID        string `json:"id"`
			Title     string `json:"title"`
			UUID      string `json:"uuid"`
			Name      string `json:"name"`
			QueueID   string `json:"queue_id"`
			QueueName string `json:"queue_name"`
		} `json:"result"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&a); err != nil || !a.Success {
		return "", errors.New("an answer from Cloudflare the proxy cannot read")
	}
	gotID, name := a.Result.ID, a.Result.Title
	switch kind {
	case catalog.KindD1:
		gotID, name = a.Result.UUID, a.Result.Name
	case catalog.KindQueues:
		gotID, name = a.Result.QueueID, a.Result.QueueName
	}
	if name == "" || gotID != id && (kind != catalog.KindD1 || name != id) {
		return "", errors.New("Cloudflare answered for something else")
	}
	l.s.cfNames.put(key, name)
	return name, nil
}

// cloudflareRefusalCode is the error code of the proxy's own refusals: none of Cloudflare's, some of
// which wrangler acts on.
const cloudflareRefusalCode = 990403

// refuseCloudflare writes a refusal in the shape of Cloudflare's API, which wrangler prints:
// {"success":false,"errors":[{"code":…,"message":"devc-sbx: <reason>"}],…}.
func refuseCloudflare(w http.ResponseWriter, code int, reason string) {
	type apiError struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	}
	body, _ := json.Marshal(struct {
		Success  bool       `json:"success"`
		Errors   []apiError `json:"errors"`
		Messages []string   `json:"messages"`
		Result   any        `json:"result"`
	}{false, []apiError{{cloudflareRefusalCode, policy.ReasonPrefix + reason}}, []string{}, nil})
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Del("Content-Length")
	w.WriteHeader(code)
	w.Write(append(body, '\n')) //nolint:errcheck // client gone
}
