package proxy

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"sort"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// The GitHub API capture (devc-sbx-gh-api's step 0): a log-only mode, off unless the proxy is
// started with --capture-github-api, for a sandbox brought up for the capture pass on a test
// repo. api.github.com and uploads.github.com are then forwarded with the real token swapped in
// for the placeholder, no rule applied, and each request is logged with its shape: method, host,
// path, query keys, whether the token went, the response status and, for `POST /graphql`, the
// operations' types and top-level fields, the variable names and the repo- and id-naming
// arguments. Never a header, a query value or a body beyond that, never the token.

// CaptureOp is the "op" of a capture line.
const CaptureOp = "capture"

// CaptureWarning is the proxy's start warning while the capture is on (a "capture" event line).
const CaptureWarning = "GITHUB API CAPTURE IS ON: every api.github.com and uploads.github.com request is forwarded with your real token, no rule applied, and logged. For the capture pass on a test repo only; restart the sandbox without it when done."

// maxCaptureBody bounds the GraphQL body read for the summary; a larger one is forwarded whole
// and not summarized.
const maxCaptureBody = 1 << 20

// captureEntry is one capture line.
type captureEntry struct {
	T       string `json:"t"`
	Host    string `json:"host"`
	Op      string `json:"op"`
	Verdict string `json:"verdict"`
	Method  string `json:"method"`
	Path    string `json:"path"`
	// Query is the query string's keys, sorted; never their values.
	Query []string `json:"query,omitempty"`
	// Auth is what the request carried: "placeholder" (the GitHub one, in a form the proxy
	// swaps), "mangled" (the placeholder in another form: dropped), "other" (a credential that is
	// not the placeholder: forwarded as is), "none".
	Auth string `json:"auth"`
	// Token: the real token was sent upstream.
	Token   bool            `json:"token"`
	Status  int             `json:"status,omitempty"`
	GraphQL *graphQLSummary `json:"graphql,omitempty"`
	Reason  string          `json:"reason,omitempty"`
}

// serveAPICapture forwards one api.github.com or uploads.github.com request in capture mode.
func (s *Server) serveAPICapture(w http.ResponseWriter, r *http.Request, st *state, host string) {
	e := captureEntry{
		T: s.logTime(), Host: host, Op: CaptureOp, Verdict: policy.Allow,
		Method: r.Method, Path: r.URL.Path, Query: queryKeys(r), Auth: "none",
	}
	switch authState(r.Header, st.policy.Placeholder) {
	case authPlaceholder:
		e.Auth = "placeholder"
		if st.token == "" {
			stripPlaceholder(r.Header, st.policy.Placeholder)
			e.Reason = "no GitHub credential: forwarded without one"
		} else {
			r.Header.Set("Authorization", "token "+st.token)
			e.Token = true
		}
	case authMangled:
		e.Auth = "mangled"
		stripPlaceholder(r.Header, st.policy.Placeholder)
	default:
		if len(r.Header.Values("Authorization")) > 0 {
			e.Auth = "other"
		}
	}
	if host == hostAPI && r.Method == http.MethodPost && r.URL.Path == "/graphql" && r.Body != nil {
		body, err := io.ReadAll(io.LimitReader(r.Body, maxCaptureBody+1))
		switch {
		case err != nil:
			e.GraphQL = &graphQLSummary{Error: "the body could not be read"}
		case len(body) > maxCaptureBody:
			e.GraphQL = &graphQLSummary{Error: "the body is larger than 1 MiB: not read"}
		default:
			e.GraphQL = summarizeGraphQL(body)
		}
		r.Body = readCloser{io.MultiReader(bytes.NewReader(body), r.Body), r.Body}
	}
	sw := &statusWriter{ResponseWriter: w}
	s.ghProxies[host].ServeHTTP(sw, r)
	e.Status = sw.code
	s.logCapture(e)
}

func queryKeys(r *http.Request) []string {
	q := r.URL.Query()
	if len(q) == 0 {
		return nil
	}
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

type readCloser struct {
	io.Reader
	io.Closer
}

// statusWriter records the status code written.
type statusWriter struct {
	http.ResponseWriter
	code int
}

func (w *statusWriter) WriteHeader(code int) {
	if w.code == 0 {
		w.code = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	if w.code == 0 {
		w.code = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (s *Server) logCapture(e captureEntry) {
	b, err := json.Marshal(e)
	if err != nil {
		return
	}
	b = append(b, '\n')
	s.logMu.Lock()
	defer s.logMu.Unlock()
	s.logw.Write(b) //nolint:errcheck // nowhere to report it
}
