package proxy

import (
	"encoding/base64"
	"net"
	"net/http"
	"path"
	"regexp"
	"strings"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

var (
	ownerRe = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$`)
	nameRe  = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)
)

// git smart-HTTP operations on github.com.
const (
	opFetch   = "fetch"    // upload-pack info/refs or POST
	opPushAdv = "push-adv" // receive-pack info/refs
	opPush    = "push"     // receive-pack POST
	opWeb     = "web"      // any other github.com path naming a repo
	opNoRepo  = "web"      // a github.com path naming no repo
	opAPI     = "api"
)

// ghHandler serves requests inside an intercepted connection to one of GitHub's hosts.
type ghHandler struct {
	s    *Server
	host string
}

func (h *ghHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s, host := h.s, h.host
	// The request must be for the host the client asked to CONNECT to.
	if rh := r.Host; rh != "" {
		if hh, _, err := net.SplitHostPort(rh); err == nil {
			rh = hh
		}
		if normHost(rh) != host {
			s.logLine(entry{Host: host, Op: opAPI, Verdict: policy.Refuse, Reason: "Host header names another host"})
			if host != hostGitHub {
				refuseAPI(w, "the Host header does not match the CONNECT host")
			} else {
				refuse(w, http.StatusBadRequest, "the Host header does not match the CONNECT host")
			}
			return
		}
	}
	st := s.state()
	// Host first: GitHub's hosts never get a credentials entry's token, so their placeholders go.
	stripAll(r.Header, st.policy.Placeholders()[1:])

	if host != hostGitHub && s.captureAPI {
		s.serveAPICapture(w, r, st, host)
		return
	}
	// Only the placeholder is accepted: some other credential, or the placeholder in no form the
	// proxy injects for, is refused before anything else is judged.
	if githubForeign(r.Header, st.policy.Placeholder) {
		stripPlaceholder(r.Header, st.policy.Placeholder)
		s.logLine(entry{Host: host, Op: opForeign(host), Verdict: policy.Refuse, Reason: reasonGitHubForeign})
		if host != hostGitHub {
			refuseAPI(w, reasonGitHubForeign)
		} else {
			refuse(w, http.StatusForbidden, reasonGitHubForeign)
		}
		return
	}
	if host != hostGitHub {
		s.serveAPI(w, r, st, host)
		return
	}

	owner, name, rest, ok, bad := splitRepoPath(r)
	if bad != "" {
		stripPlaceholder(r.Header, st.policy.Placeholder)
		s.logLine(entry{Host: host, Op: opWeb, Verdict: policy.Refuse, Reason: bad})
		refuse(w, http.StatusBadRequest, bad)
		return
	}
	if !ok {
		// No repo named: forwarded, never with a credential.
		stripPlaceholder(r.Header, st.policy.Placeholder)
		s.logLine(entry{Host: host, Op: opNoRepo, Verdict: policy.Allow})
		s.ghProxies[host].ServeHTTP(w, markCredential(r, false))
		return
	}
	repoName := owner + "/" + name
	repo := st.policy.Repo(repoName)
	op := classify(r, rest)
	e := entry{Host: host, Repo: repoName, Op: op}
	if repo != nil {
		e.Via = repo.Pattern
	}
	if op == opPushAdv {
		e.Op = opPush
	}
	deny := func(reason string) {
		stripPlaceholder(r.Header, st.policy.Placeholder)
		e.Verdict, e.Reason = policy.Refuse, reason
		s.logLine(e)
		refuse(w, http.StatusForbidden, reason)
	}

	switch op {
	case opFetch:
		switch {
		case repo == nil && st.policy.GitHub.Unlisted == policy.UnlistedAnonymous:
			r.Header.Del("Authorization")
			e.Verdict, e.Reason = policy.Allow, "unlisted, anonymous"
			s.logLine(e)
			s.ghProxies[host].ServeHTTP(w, markCredential(r, e.Reason == reasonInjected))
		case repo == nil:
			deny(repoName + " is not in the sandbox's repo list")
		case !repo.CanRead():
			deny("reading " + repo.Label() + " is not allowed")
		default:
			if !s.inject(w, r, st, &e) {
				return
			}
			if repo.NeedsAncestry() {
				s.clones.warm(repo.Name, st.token)
			}
			s.logLine(e)
			s.ghProxies[host].ServeHTTP(w, markCredential(r, e.Reason == reasonInjected))
		}
	case opPushAdv, opPush:
		switch {
		case repo == nil:
			deny(repoName + " is not in the sandbox's repo list; nothing is pushed to it")
		case !repo.CanRead():
			deny("reading " + repo.Label() + " is not allowed")
		case !repo.CanPush():
			deny(repo.Label() + " has no push rules")
		case op == opPushAdv:
			if !s.inject(w, r, st, &e) {
				return
			}
			s.logLine(e)
			s.ghProxies[host].ServeHTTP(w, markCredential(r, e.Reason == reasonInjected))
		default:
			s.handlePush(w, r, st, repo, e)
		}
	default: // opWeb
		switch {
		case repo == nil && st.policy.GitHub.Unlisted == policy.UnlistedAnonymous:
			r.Header.Del("Authorization")
		case repo == nil:
			deny(repoName + " is not in the sandbox's repo list")
			return
		case !repo.CanRead():
			deny("reading " + repo.Label() + " is not allowed")
			return
		default:
			stripPlaceholder(r.Header, st.policy.Placeholder)
		}
		e.Verdict = policy.Allow
		s.logLine(e)
		s.ghProxies[host].ServeHTTP(w, markCredential(r, e.Reason == reasonInjected))
	}
}

// reasonGitHubForeign is the refusal of a request to one of GitHub's hosts carrying some other
// credential.
const reasonGitHubForeign = "GitHub's hosts accept only the sandbox's placeholder in Authorization ($GH_TOKEN, also in /run/devc-sbx/services/github)"

// opForeign is the log op of a request refused for its credential, before it is classified.
func opForeign(host string) string {
	if host == hostGitHub {
		return opWeb
	}
	return opAPI
}

// inject swaps a placeholder Authorization for the real credential. A request carrying some
// other credential, or none, is left alone. It returns false after writing a refusal.
func (s *Server) inject(w http.ResponseWriter, r *http.Request, st *state, e *entry) bool {
	e.Verdict = policy.Allow
	switch authState(r.Header, st.policy.Placeholder) {
	case authPlaceholder:
		if st.token == "" {
			stripPlaceholder(r.Header, st.policy.Placeholder)
			e.Verdict, e.Reason = policy.Refuse, "no GitHub credential"
			s.logLine(*e)
			refuse(w, http.StatusServiceUnavailable, "the proxy has no GitHub credential")
			return false
		}
		r.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("x-access-token:"+st.token)))
		e.Reason = reasonInjected
	case authMangled:
		// Mentions the placeholder in no form the proxy injects for: drop it.
		stripPlaceholder(r.Header, st.policy.Placeholder)
	}
	return true
}

// splitRepoPath reads /<owner>/<repo>[.git]/<rest> from a github.com request. ok is false when
// the path names no repo; bad is set for a path the proxy will not judge (dot segments, empty
// segments, encoded slashes), which could otherwise reach a different repo than the one checked.
func splitRepoPath(r *http.Request) (owner, name, rest string, ok bool, bad string) {
	p := r.URL.Path
	esc := strings.ToLower(r.URL.EscapedPath())
	if strings.Contains(esc, "%2f") || strings.Contains(esc, "%5c") || strings.Contains(p, `\`) {
		return "", "", "", false, "encoded slashes in the path are refused"
	}
	if !strings.HasPrefix(p, "/") {
		return "", "", "", false, "the path must be absolute"
	}
	clean := path.Clean(p)
	if clean != p && clean+"/" != p {
		return "", "", "", false, "the path must be in normal form (no ., .. or empty segments)"
	}
	segs := strings.SplitN(strings.TrimPrefix(p, "/"), "/", 3)
	if len(segs) < 2 || segs[0] == "" || segs[1] == "" {
		return "", "", "", false, ""
	}
	owner, name = segs[0], strings.TrimSuffix(segs[1], ".git")
	if len(segs) == 3 {
		rest = segs[2]
	}
	if !ownerRe.MatchString(owner) || !nameRe.MatchString(name) || name == "." || name == ".." {
		// Not a repo GitHub could serve; it gets no credential either way.
		if isGitEndpoint(rest) {
			return "", "", "", false, "not a valid owner/repo"
		}
		return "", "", "", false, ""
	}
	return owner, name, rest, true, ""
}

func isGitEndpoint(rest string) bool {
	return rest == "info/refs" || rest == "git-upload-pack" || rest == "git-receive-pack"
}

func classify(r *http.Request, rest string) string {
	switch {
	case rest == "info/refs" && (r.Method == http.MethodGet || r.Method == http.MethodHead):
		switch r.URL.Query().Get("service") {
		case "git-upload-pack":
			return opFetch
		case "git-receive-pack":
			return opPushAdv
		}
	case rest == "git-upload-pack" && r.Method == http.MethodPost:
		return opFetch
	case rest == "git-receive-pack" && r.Method == http.MethodPost:
		return opPush
	}
	return opWeb
}
