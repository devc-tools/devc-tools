package proxy

import (
	"encoding/json"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// entry is one decision line. It never holds headers, bodies or tokens.
type entry struct {
	T       string              `json:"t"`
	Host    string              `json:"host"`
	Repo    string              `json:"repo,omitempty"`
	Op      string              `json:"op"`
	Method  string              `json:"method,omitempty"`
	Path    string              `json:"path,omitempty"`
	Refs    []policy.RefVerdict `json:"refs,omitempty"`
	Verdict string              `json:"verdict"`
	Reason  string              `json:"reason,omitempty"`
	// IP is the address an egress refusal was decided on.
	IP string `json:"ip,omitempty"`
	// Workflows are the guarded paths that refused a push (paths only, never contents).
	Workflows []string `json:"workflows,omitempty"`
}

func (s *Server) logLine(e entry) {
	e.T = time.Now().UTC().Format(time.RFC3339)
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
	}{time.Now().UTC().Format(time.RFC3339), event, msg})
	if err != nil {
		return
	}
	b = append(b, '\n')
	s.logMu.Lock()
	defer s.logMu.Unlock()
	s.logw.Write(b) //nolint:errcheck // nowhere to report it
}
