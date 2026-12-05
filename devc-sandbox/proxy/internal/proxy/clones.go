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

	"github.com/devc-tools/devc-tools/devc-sandbox/proxy/internal/policy"
)

// clones keeps the proxy's check clones: bare, blobless clones of listed repos, fetched from
// GitHub with the real credential, used only to check that a push is a fast-forward. Nothing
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

// isAncestor checks old..new for a push of ref: fetch the check clone, require old to be
// GitHub's current value of ref (policy.ErrMoved otherwise), index the push's pack into a
// quarantine borrowing the clone's objects, and ask merge-base.
func (c *clones) isAncestor(ctx context.Context, repo, token, ref, old, new string, pack func() (io.Reader, func(), error)) (bool, error) {
	if token == "" {
		return false, errors.New("the proxy has no GitHub credential")
	}
	unlock, err := c.lock(repo)
	if err != nil {
		return false, err
	}
	defer unlock()
	if err := c.update(ctx, repo, token); err != nil {
		return false, fmt.Errorf("fetching from GitHub: %w", err)
	}
	p := c.path(repo)

	cur, err := c.run(ctx, token, nil, nil, "--git-dir="+p, "rev-parse", "--verify", "--quiet", "--end-of-options", ref)
	if err != nil || strings.TrimSpace(cur) != old {
		return false, policy.ErrMoved
	}

	q, err := os.MkdirTemp(c.tmp, "quarantine-*")
	if err != nil {
		return false, err
	}
	defer os.RemoveAll(q)
	qobj := filepath.Join(q, "objects")
	if err := os.MkdirAll(filepath.Join(qobj, "pack"), 0o700); err != nil {
		return false, err
	}
	qenv := []string{
		"GIT_OBJECT_DIRECTORY=" + qobj,
		"GIT_ALTERNATE_OBJECT_DIRECTORIES=" + filepath.Join(p, "objects"),
	}
	if pack != nil {
		rd, closeRd, err := pack()
		if err != nil {
			return false, err
		}
		// An empty remainder means the client sent no pack (all objects already present).
		br := &peekReader{r: rd}
		if br.nonEmpty() {
			_, err = c.run(ctx, token, br, qenv, "--git-dir="+p, "index-pack", "--stdin", "--fix-thin")
		}
		closeRd()
		if err != nil {
			return false, fmt.Errorf("reading the pushed objects: %w", err)
		}
	}
	_, err = c.run(ctx, token, nil, qenv, "--git-dir="+p, "merge-base", "--is-ancestor", "--end-of-options", old, new)
	if err == nil {
		return true, nil
	}
	var ge *gitError
	if errors.As(err, &ge) && ge.exitCode() == 1 {
		return false, nil
	}
	return false, err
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
