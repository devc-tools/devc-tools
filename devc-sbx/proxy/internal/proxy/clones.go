package proxy

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// clones keeps the proxy's check clones: bare, blobless clones of listed repos, fetched from
// GitHub with the real credential, used only to check a push (fast-forward, workflow files). Nothing
// from the sandbox is ever written into one; a push's objects go in a quarantine dir that is
// dropped after the check.
type clones struct {
	dir    string   // <state-dir>/clones
	tmp    string   // <state-dir>/tmp
	home   string   // HOME for git
	remote string   // "https://github.com"
	env    []string // test-only additions

	mu     sync.Mutex
	locks  map[string]*sync.Mutex
	warmed sync.Map // lower-case owner/repo → struct{}
}

func (c *clones) path(repo string) string {
	owner, name, _ := strings.Cut(strings.ToLower(repo), "/")
	return filepath.Join(c.dir, owner, name+".git")
}

// lock takes the repo's in-process mutex and its file lock (proxies of several sandboxes share
// the state volume).
func (c *clones) lock(repo string) (func(), error) {
	key := strings.ToLower(repo)
	c.mu.Lock()
	m, ok := c.locks[key]
	if !ok {
		m = &sync.Mutex{}
		c.locks[key] = m
	}
	c.mu.Unlock()
	m.Lock()
	p := c.path(repo)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		m.Unlock()
		return nil, err
	}
	f, err := os.OpenFile(p+".lock", os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		m.Unlock()
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX); err != nil {
		f.Close()
		m.Unlock()
		return nil, err
	}
	return func() {
		syscall.Flock(int(f.Fd()), syscall.LOCK_UN) //nolint:errcheck // Close releases it too
		f.Close()
		m.Unlock()
	}, nil
}

// gitEnv is the environment of every git command run in a check clone: no system or global
// config, hooks off, https only, no prompts, and the credential (when given) as an extra header
// passed through the environment, never written to the clone's config or put on a command line.
func (c *clones) gitEnv(token string, extra ...string) []string {
	cfg := [][2]string{
		{"core.hooksPath", "/dev/null"},
		{"protocol.allow", "never"},
		{"protocol.https.allow", "always"},
		{"credential.helper", ""},
		{"core.fsmonitor", "false"},
		{"gc.auto", "0"},
		{"maintenance.auto", "false"},
	}
	if token != "" {
		cfg = append(cfg, [2]string{"http.extraHeader", "Authorization: Basic " +
			base64.StdEncoding.EncodeToString([]byte("x-access-token:"+token))})
	}
	env := []string{
		"PATH=" + os.Getenv("PATH"),
		"HOME=" + c.home,
		"GIT_CONFIG_NOSYSTEM=1",
		"GIT_CONFIG_GLOBAL=/dev/null",
		"GIT_TERMINAL_PROMPT=0",
		"GIT_ASKPASS=/bin/false",
		"LC_ALL=C",
		"GIT_CONFIG_COUNT=" + strconv.Itoa(len(cfg)),
	}
	for i, kv := range cfg {
		env = append(env, fmt.Sprintf("GIT_CONFIG_KEY_%d=%s", i, kv[0]), fmt.Sprintf("GIT_CONFIG_VALUE_%d=%s", i, kv[1]))
	}
	env = append(env, c.env...)
	return append(env, extra...)
}

// run runs git; the error carries git's stderr with the token scrubbed.
func (c *clones) run(ctx context.Context, token string, stdin io.Reader, extraEnv []string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Env = c.gitEnv(token, extraEnv...)
	cmd.Dir = c.home
	cmd.Stdin = stdin
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if err != nil {
		msg := strings.TrimSpace(stderr.String())
		if token != "" {
			msg = strings.ReplaceAll(msg, token, "***")
		}
		if i := strings.LastIndexByte(msg, '\n'); i >= 0 {
			msg = msg[i+1:]
		}
		return stdout.String(), &gitError{args: args[0:min(len(args), 3)], msg: msg, err: err}
	}
	return stdout.String(), nil
}

type gitError struct {
	args []string
	msg  string
	err  error
}

func (e *gitError) Error() string {
	if e.msg != "" {
		return "git " + e.args[len(e.args)-1] + ": " + e.msg
	}
	return "git " + e.args[len(e.args)-1] + ": " + e.err.Error()
}

func (e *gitError) exitCode() int {
	var ee *exec.ExitError
	if errors.As(e.err, &ee) {
		return ee.ExitCode()
	}
	return -1
}

// update brings the check clone up to date with GitHub, creating it when missing. Call with
// the repo's lock held.
func (c *clones) update(ctx context.Context, repo, token string) error {
	p := c.path(repo)
	if _, err := os.Stat(filepath.Join(p, "HEAD")); err == nil {
		_, err := c.run(ctx, token, nil, nil, "--git-dir="+p, "fetch", "--quiet", "--prune", "--no-tags", "origin")
		return err
	}
	tmp, err := os.MkdirTemp(filepath.Dir(p), ".clone-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	dst := filepath.Join(tmp, "repo.git")
	url := c.remote + "/" + repo + ".git"
	if _, err := c.run(ctx, token, nil, nil, "clone", "--quiet", "--bare", "--filter=blob:none", "--no-tags", "--", url, dst); err != nil {
		return err
	}
	if _, err := c.run(ctx, token, nil, nil, "--git-dir="+dst, "config", "remote.origin.fetch", "+refs/heads/*:refs/heads/*"); err != nil {
		return err
	}
	os.RemoveAll(p) // a partial leftover without HEAD
	return os.Rename(dst, p)
}

// warm starts a background update of a repo's check clone, once per proxy run.
func (c *clones) warm(repo, token string) {
	if token == "" {
		return
	}
	if _, loaded := c.warmed.LoadOrStore(strings.ToLower(repo), struct{}{}); loaded {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		unlock, err := c.lock(repo)
		if err != nil {
			return
		}
		defer unlock()
		c.update(ctx, repo, token) //nolint:errcheck // a push retries inline
	}()
}

// emptyTree is git's empty tree (SHA-1), known to git without being stored.
const emptyTree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

// checkSession is one push's view of a check clone: the clone brought up to date once, under
// the repo's lock, and the push's objects indexed once into a quarantine that borrows the
// clone's objects. Nothing is written into the clone; the quarantine goes at close.
type checkSession struct {
	c      *clones
	ctx    context.Context
	token  string
	p      string   // the check clone
	q      string   // the quarantine dir
	qenv   []string // git env pointing at the quarantine
	unlock func()
}

// open fetches repo's check clone and indexes the push's pack (nil: no pack) into a fresh
// quarantine. The caller must close the session.
func (c *clones) open(ctx context.Context, repo, token string, pack func() (io.Reader, func(), error)) (*checkSession, error) {
	if token == "" {
		return nil, errors.New("the proxy has no GitHub credential")
	}
	unlock, err := c.lock(repo)
	if err != nil {
		return nil, err
	}
	s := &checkSession{c: c, ctx: ctx, token: token, p: c.path(repo), unlock: unlock}
	if err := c.update(ctx, repo, token); err != nil {
		s.close()
		return nil, fmt.Errorf("fetching from GitHub: %w", err)
	}
	if s.q, err = os.MkdirTemp(c.tmp, "quarantine-*"); err != nil {
		s.close()
		return nil, err
	}
	qobj := filepath.Join(s.q, "objects")
	if err := os.MkdirAll(filepath.Join(qobj, "pack"), 0o700); err != nil {
		s.close()
		return nil, err
	}
	s.qenv = []string{
		"GIT_OBJECT_DIRECTORY=" + qobj,
		"GIT_ALTERNATE_OBJECT_DIRECTORIES=" + filepath.Join(s.p, "objects"),
	}
	if pack != nil {
		rd, closeRd, err := pack()
		if err != nil {
			s.close()
			return nil, err
		}
		// An empty remainder means the client sent no pack (all objects already present).
		br := &peekReader{r: rd}
		if br.nonEmpty() {
			_, err = s.git(br, "index-pack", "--stdin", "--fix-thin")
		}
		closeRd()
		if err != nil {
			s.close()
			return nil, fmt.Errorf("reading the pushed objects: %w", err)
		}
	}
	return s, nil
}

func (s *checkSession) close() {
	if s.q != "" {
		os.RemoveAll(s.q)
	}
	s.unlock()
}

// git runs git on the check clone, seeing the quarantine's objects too.
func (s *checkSession) git(stdin io.Reader, args ...string) (string, error) {
	return s.c.run(s.ctx, s.token, stdin, s.qenv, append([]string{"--git-dir=" + s.p}, args...)...)
}

// checkCurrent returns policy.ErrMoved unless old is the check clone's (that is, GitHub's
// current) value of ref.
func (s *checkSession) checkCurrent(ref, old string) error {
	cur, err := s.git(nil, "rev-parse", "--verify", "--quiet", "--end-of-options", ref)
	if err != nil || strings.TrimSpace(cur) != old {
		return policy.ErrMoved
	}
	return nil
}

// isAncestor checks old..new for a push of ref: old must be GitHub's current value of ref
// (policy.ErrMoved otherwise), then merge-base decides.
func (s *checkSession) isAncestor(ref, old, new string) (bool, error) {
	if err := s.checkCurrent(ref, old); err != nil {
		return false, err
	}
	_, err := s.git(nil, "merge-base", "--is-ancestor", "--end-of-options", old, new)
	if err == nil {
		return true, nil
	}
	var ge *gitError
	if errors.As(err, &ge) && ge.exitCode() == 1 {
		return false, nil
	}
	return false, err
}

// tree returns the tree of the commit oid peels to; ok is false when oid names an object that
// is not (and does not peel to) a commit.
func (s *checkSession) tree(oid string) (tree string, ok bool, err error) {
	out, err := s.git(nil, "rev-parse", "--verify", "--quiet", "--end-of-options", oid+"^{commit}^{tree}")
	if err == nil {
		return strings.TrimSpace(out), true, nil
	}
	if _, err := s.git(nil, "cat-file", "-t", "--end-of-options", oid); err != nil {
		return "", false, fmt.Errorf("object %.12s not found", oid)
	}
	return "", false, nil
}

// guardedDiff answers policy.Checker.GuardedDiff with plumbing tree diffs (no external diff,
// textconv or rename pairing; names only, so no blob is needed).
func (s *checkSession) guardedDiff(ref, old, new, def string) ([]string, []string, error) {
	hasOld := !policy.IsZeroOID(old)
	if hasOld && strings.HasPrefix(ref, "refs/heads/") {
		if err := s.checkCurrent(ref, old); err != nil {
			return nil, nil, err
		}
	}
	n, ok, err := s.tree(new)
	if err != nil {
		return nil, nil, err
	}
	if !ok {
		return nil, nil, nil // not a commit: no files
	}
	// No default branch on GitHub (an empty repo) compares against nothing: every guarded
	// file in new is listed.
	d := emptyTree
	if out, err := s.git(nil, "rev-parse", "--verify", "--quiet", "--end-of-options", "refs/heads/"+def+"^{commit}^{tree}"); err == nil {
		d = strings.TrimSpace(out)
	}
	vsDefault, err := s.changed(d, n)
	if err != nil || len(vsDefault) == 0 || !hasOld {
		return vsDefault, nil, err
	}
	r, ok, err := s.tree(old)
	if err != nil {
		return nil, nil, err
	}
	if !ok {
		r = emptyTree
	}
	vsRemote, err := s.changed(r, n)
	return vsDefault, vsRemote, err
}

// changed lists the files under policy.WorkflowPaths that differ between two trees.
func (s *checkSession) changed(a, b string) ([]string, error) {
	args := append([]string{"diff-tree", "-r", "--no-renames", "--name-only", "-z", a, b, "--"}, policy.WorkflowPaths...)
	out, err := s.git(nil, args...)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, p := range strings.Split(out, "\x00") {
		if p != "" {
			paths = append(paths, p)
		}
	}
	return paths, nil
}

// peekReader reports whether a reader has any data without losing it.
type peekReader struct {
	r    io.Reader
	head []byte
}

func (p *peekReader) nonEmpty() bool {
	buf := make([]byte, 1)
	n, _ := io.ReadFull(p.r, buf)
	p.head = buf[:n]
	return n > 0
}

func (p *peekReader) Read(b []byte) (int, error) {
	if len(p.head) > 0 {
		n := copy(b, p.head)
		p.head = p.head[n:]
		return n, nil
	}
	return p.r.Read(b)
}

// commitTree returns the tree of rev's commit in the session, "" when rev names none.
func (s *checkSession) commitTree(rev string) string {
	out, err := s.git(nil, "rev-parse", "--verify", "--quiet", "--end-of-options", rev+"^{commit}^{tree}")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// mergeGuarded lists the guarded files a merge of pull request number (head head) into base
// would bring: files the pull request changes (merge-base → head) whose head version differs
// from base's, and either differs from the default branch's or was changed on base too (a
// merge of both; refused rather than computed). The head is fetched into the session's
// quarantine (refs/pull/<n>/head; no ref and no FETCH_HEAD written in the clone).
func (c *clones) mergeGuarded(ctx context.Context, repo, token string, number int, head, base, def string) ([]string, error) {
	s, err := c.open(ctx, repo, token, nil)
	if err != nil {
		return nil, err
	}
	defer s.close()
	if _, err := s.git(nil, "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", fmt.Sprintf("refs/pull/%d/head", number)); err != nil {
		return nil, fmt.Errorf("fetching the pull request: %w", err)
	}
	headTree := s.commitTree(head)
	if headTree == "" {
		return nil, errors.New("the pull request's head moved; retry")
	}
	baseTree := s.commitTree("refs/heads/" + base)
	if baseTree == "" {
		return nil, fmt.Errorf("no branch %s on GitHub", base)
	}
	mbTree := emptyTree
	if out, err := s.git(nil, "merge-base", "--end-of-options", "refs/heads/"+base, head); err == nil {
		if t := s.commitTree(strings.TrimSpace(out)); t != "" {
			mbTree = t
		}
	}
	defTree := s.commitTree("refs/heads/" + def)
	if defTree == "" {
		defTree = emptyTree
	}
	inPR, err := s.changed(mbTree, headTree)
	if err != nil || len(inPR) == 0 {
		return nil, err
	}
	vsBase, err := s.changed(baseTree, headTree)
	if err != nil {
		return nil, err
	}
	vsDefault, err := s.changed(defTree, headTree)
	if err != nil {
		return nil, err
	}
	onBase, err := s.changed(mbTree, baseTree)
	if err != nil {
		return nil, err
	}
	set := func(l []string) map[string]bool {
		m := map[string]bool{}
		for _, p := range l {
			m[p] = true
		}
		return m
	}
	b, d, o := set(vsBase), set(vsDefault), set(onBase)
	var out []string
	for _, p := range inPR {
		if b[p] && (d[p] || o[p]) {
			out = append(out, p)
		}
	}
	return out, nil
}

// targetGuarded lists the guarded files that differ between the default branch def and target
// (a branch on GitHub or a commit id; "" is def).
func (c *clones) targetGuarded(ctx context.Context, repo, token, target, def string) ([]string, error) {
	s, err := c.open(ctx, repo, token, nil)
	if err != nil {
		return nil, err
	}
	defer s.close()
	if target == "" {
		target = def
	}
	t := s.commitTree("refs/heads/" + target)
	if t == "" && isOID(target) {
		t = s.commitTree(target)
	}
	if t == "" {
		return nil, fmt.Errorf("%s is no branch or commit of %s on GitHub", target, repo)
	}
	d := s.commitTree("refs/heads/" + def)
	if d == "" {
		d = emptyTree
	}
	return s.changed(d, t)
}

func isOID(s string) bool {
	if len(s) != 40 && len(s) != 64 {
		return false
	}
	for _, c := range s {
		if !('0' <= c && c <= '9' || 'a' <= c && c <= 'f') {
			return false
		}
	}
	return true
}
