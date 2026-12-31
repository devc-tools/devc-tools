package proxy

import (
	"encoding/json"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// entry is one decision line. It never holds headers, bodies or tokens.
type entry struct {
	T    string `json:"t"`
	Host string `json:"host"`
	Repo string `json:"repo,omitempty"`
	// Via is the "owner/<prefix>*" key Repo was matched through, if any.
	Via string `json:"via,omitempty"`
	Op  string `json:"op"`
	// Resource is the listed Cloudflare resource judged ("workers home-dash").
	Resource string              `json:"resource,omitempty"`
	Method   string              `json:"method,omitempty"`
	Path     string              `json:"path,omitempty"`
	Refs     []policy.RefVerdict `json:"refs,omitempty"`
	Verdict  string              `json:"verdict"`
	Reason   string              `json:"reason,omitempty"`
	// IP is the address an egress refusal was decided on.
	IP string `json:"ip,omitempty"`
	// Workflows are the guarded paths that refused a push (paths only, never contents).
	Workflows []string `json:"workflows,omitempty"`
	// GraphQL is a GraphQL request's operation type and top-level fields ("mutation addComment").
	GraphQL string `json:"graphql,omitempty"`
}

// logTime is a log line's "t": to the second, or to the nanosecond while the GitHub API capture
// is on (its report places each line in the command that made it).
func (s *Server) logTime() string {
	if s.captureAPI {
		return time.Now().UTC().Format(time.RFC3339Nano)
	}
	return time.Now().UTC().Format(time.RFC3339)
}

func (s *Server) logLine(e entry) {
	e.T = s.logTime()
	b, err := json.Marshal(e)
	if err != nil {
		return
	}
	b = append(b, '\n')
	s.logMu.Lock()
	defer s.logMu.Unlock()
	s.logw.Write(b) //nolint:errcheck // nowhere to report it
}

// LogEvent writes a non-decision line (start, reload) in the same JSON-lines stream.
func (s *Server) LogEvent(event, msg string) {
	b, err := json.Marshal(struct {
		T     string `json:"t"`
		Event string `json:"event"`
		Msg   string `json:"msg"`
	}{s.logTime(), event, msg})
	if err != nil {
		return
	}
	b = append(b, '\n')
	s.logMu.Lock()
	defer s.logMu.Unlock()
	s.logw.Write(b) //nolint:errcheck // nowhere to report it
}
