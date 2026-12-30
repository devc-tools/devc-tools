package proxy

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/gitproto"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// pushTimeout bounds the checks of one push (default-branch lookup, fetch, ancestry, workflow
// files).
const pushTimeout = 5 * time.Minute

// handlePush decides a receive-pack POST for a repo with push rules. The body is spooled to a
// file, its commands read (decoded when gzip), and the policy applied; an allowed push is
// forwarded byte for byte, a refused one answered with a receive-pack report.
func (s *Server) handlePush(w http.ResponseWriter, r *http.Request, st *state, repo *policy.Repo, e entry) {
	gz := false
	switch enc := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Encoding"))); enc {
	case "", "identity":
	case "gzip", "x-gzip":
		gz = true
	default:
		stripPlaceholder(r.Header, st.policy.Placeholder)
		e.Verdict, e.Reason = policy.Refuse, "unsupported Content-Encoding"
		s.logLine(e)
		refuse(w, http.StatusUnsupportedMediaType, "unsupported Content-Encoding "+enc)
		return
	}

	spool, err := os.CreateTemp(s.clones.tmp, "push-*")
	if err != nil {
		refuse(w, http.StatusInternalServerError, "could not spool the push")
		return
	}
	defer os.Remove(spool.Name())
	defer spool.Close()
	size, err := io.Copy(spool, r.Body)
	if err != nil {
		refuse(w, http.StatusBadRequest, "could not read the push")
		return
	}

	if !gz && isProbe(spool, size) {
		s.forwardPush(w, r, st, spool, size, e)
		return
	}

	body := &pushBody{f: spool, gz: gz}
	rd, closeRd, err := body.decoded()
	if err != nil {
		e.Verdict, e.Reason = policy.Refuse, "unreadable push"
		s.logLine(e)
		refuse(w, http.StatusBadRequest, "could not read the push: "+err.Error())
		return
	}
	push, err := gitproto.ParsePush(rd)
	closeRd()
	if err != nil {
		e.Verdict, e.Reason = policy.Refuse, "unreadable push"
		s.logLine(e)
		refuse(w, http.StatusBadRequest, "could not read the push: "+err.Error())
		return
	}
	body.push = push

	ctx, cancel := context.WithTimeout(r.Context(), pushTimeout)
	defer cancel()
	cmds := make([]policy.Command, len(push.Commands))
	for i, c := range push.Commands {
		cmds[i] = policy.Command{Old: c.Old, New: c.New, Ref: c.Ref}
	}
	ck := &pushChecker{ctx: ctx, s: s, repo: repo.Name, token: st.token, body: body}
	verdicts := policy.Decide(repo, cmds, ck)
	ck.close()

	allowed := true
	for _, v := range verdicts {
		if v.Verdict != policy.Allow {
			allowed = false
		}
	}
	e.Refs = verdicts
	for _, v := range verdicts {
		e.Workflows = append(e.Workflows, v.Workflows...)
	}
	if allowed {
		e.Verdict = policy.Allow
	} else {
		e.Verdict = policy.Refuse
	}

	if !allowed {
		stripPlaceholder(r.Header, st.policy.Placeholder)
		s.logLine(e)
		statuses := make([]gitproto.RefStatus, len(verdicts))
		var msgs []string
		for i, v := range verdicts {
			statuses[i] = gitproto.RefStatus{Ref: v.Ref, Reason: v.Reason}
			if v.Reason != policy.ReasonOtherRefused {
				msgs = append(msgs, v.Reason)
			}
		}
		band := 0
		switch {
		case push.HasCapability("side-band-64k"):
			band = gitproto.SidebandMax64k
		case push.HasCapability("side-band"):
			band = gitproto.SidebandMax
		}
		reportStatus := push.HasCapability("report-status") || push.HasCapability("report-status-v2")
		h := w.Header()
		h.Set("Content-Type", "application/x-git-receive-pack-result")
		h.Set("Cache-Control", "no-cache")
		w.WriteHeader(http.StatusOK)
		w.Write(gitproto.Report(statuses, msgs, band, reportStatus)) //nolint:errcheck // client gone
		return
	}

	s.forwardPush(w, r, st, spool, size, e)
}

// isProbe reports whether a push body is git's probe: a lone flush-pkt, no commands and no pack.
// git sends one to settle authentication before a push larger than http.postBuffer (1 MiB by
// default), whose chunked body it could not send twice. It can change no ref.
func isProbe(body io.ReaderAt, size int64) bool {
	if size != int64(len(gitproto.Flush)) {
		return false
	}
	b := make([]byte, size)
	n, _ := body.ReadAt(b, 0)
	return bytes.Equal(b[:n], gitproto.Flush)
}

// forwardPush sends a spooled push on to GitHub, byte for byte, with the real credential.
func (s *Server) forwardPush(w http.ResponseWriter, r *http.Request, st *state, spool *os.File, size int64, e entry) {
	if !s.inject(w, r, st, &e) {
		return
	}
	s.logLine(e)
	if _, err := spool.Seek(0, io.SeekStart); err != nil {
		refuse(w, http.StatusInternalServerError, "could not replay the push")
		return
	}
	r.Body = io.NopCloser(spool)
	r.ContentLength = size
	r.TransferEncoding = nil
	r.Header.Del("Transfer-Encoding")
	s.ghProxies[hostGitHub].ServeHTTP(w, markCredential(r, e.Reason == reasonInjected))
}

// pushBody is a spooled push request body.
type pushBody struct {
	f    *os.File
	gz   bool
	push *gitproto.Push
}

// decoded reads the body from its start, gunzipped when needed.
func (b *pushBody) decoded() (io.Reader, func(), error) {
	sr := io.NewSectionReader(b.f, 0, 1<<62)
	if !b.gz {
		return bufio.NewReaderSize(sr, 64<<10), func() {}, nil
	}
	zr, err := gzip.NewReader(bufio.NewReaderSize(sr, 64<<10))
	if err != nil {
		return nil, nil, err
	}
	return bufio.NewReaderSize(zr, 64<<10), func() { zr.Close() }, nil
}

// pack returns a reader positioned at the pack data.
func (b *pushBody) pack() (io.Reader, func(), error) {
	rd, closeRd, err := b.decoded()
	if err != nil {
		return nil, nil, err
	}
	if _, err := io.CopyN(io.Discard, rd, b.push.PackOffset); err != nil {
		closeRd()
		return nil, nil, err
	}
	return rd, closeRd, nil
}

// pushChecker answers policy.Decide's questions for one push. The check session (clone fetch,
// quarantine with the pushed objects) is opened on the first question that needs it and kept
// for the rest of the push.
type pushChecker struct {
	ctx   context.Context
	s     *Server
	repo  string
	token string
	body  *pushBody

	sess    *checkSession
	sessErr error
}

func (c *pushChecker) session() (*checkSession, error) {
	if c.sess == nil && c.sessErr == nil {
		var pack func() (io.Reader, func(), error)
		if c.body.push.HasPack {
			pack = c.body.pack
		}
		c.sess, c.sessErr = c.s.clones.open(c.ctx, c.repo, c.token, pack)
	}
	return c.sess, c.sessErr
}

func (c *pushChecker) close() {
	if c.sess != nil {
		c.sess.close()
		c.sess = nil
	}
}

func (c *pushChecker) DefaultBranch() (string, error) {
	return c.s.defaults.lookup(c.ctx, c.repo, c.token, defaultMaxAgeAtPush)
}

func (c *pushChecker) IsAncestor(ref, old, new string) (bool, error) {
	s, err := c.session()
	if err != nil {
		return false, err
	}
	return s.isAncestor(ref, old, new)
}

func (c *pushChecker) GuardedDiff(ref, old, new, def string) ([]string, []string, error) {
	s, err := c.session()
	if err != nil {
		return nil, nil, err
	}
	return s.guardedDiff(ref, old, new, def)
}
