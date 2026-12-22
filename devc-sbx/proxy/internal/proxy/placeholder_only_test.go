package proxy

import (
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// doHeader is credHarness.do that also returns the response's headers.
func (h *credHarness) doHeader(method, u string, hdr map[string][]string) (int, string, http.Header) {
	h.t.Helper()
	req, err := http.NewRequest(method, u, nil)
	if err != nil {
		h.t.Fatal(err)
	}
	for k, vs := range hdr {
		for _, v := range vs {
			req.Header.Add(k, v)
		}
	}
	resp, err := h.client.Do(req)
	if err != nil {
		h.t.Fatalf("%s %s: %v", method, u, err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b), resp.Header
}

func one(k, v string) map[string][]string { return map[string][]string{k: {v}} }

// TestCredentialsPlaceholderOnly: on a credentials entry's host only the entry's placeholder is
// accepted in its own header; a request with none is forwarded; every forwarded response says
// whether the credential was injected.
func TestCredentialsPlaceholderOnly(t *testing.T) {
	h := newCredHarness(t, credPolicy(jiraEntry, sentryEntry, registryEntry), allCreds())
	jiraMsg := `devc-sbx: services.jira: only the sandbox's placeholder is accepted here, as "Authorization: Bearer <placeholder>" ` +
		`(or Basic, with the account's email as the user); it is in /run/devc-sbx/services/jira`

	// The placeholder: injected, and the response says so.
	code, body, hdr := h.doHeader(http.MethodGet, myURL, one("Authorization", basic(jiraEmail+":"+testJiraPH)))
	if code != 200 || hdr.Get(CredentialHeader) != "injected" || h.last().auth != basic(jiraEmail+":"+realJira) {
		t.Errorf("placeholder: %d %q %q", code, body, hdr.Get(CredentialHeader))
	}
	// No credential: forwarded untouched, "none".
	n := h.count()
	code, body, hdr = h.doHeader(http.MethodGet, myURL, nil)
	if code != 200 || hdr.Get(CredentialHeader) != "none" || h.count() != n+1 || h.last().auth != "" {
		t.Errorf("no credential: %d %q %q", code, body, hdr.Get(CredentialHeader))
	}
	// A whitespace-only header counts as none.
	code, _, hdr = h.doHeader(http.MethodGet, myURL, one("Authorization", "   "))
	if code != 200 || hdr.Get(CredentialHeader) != "none" {
		t.Errorf("whitespace-only: %d %q", code, hdr.Get(CredentialHeader))
	}
	// Upstream claiming "injected" on a request the proxy did not inject: overwritten.
	code, _, hdr = h.doHeader(http.MethodGet, myURL, one("X-Upstream-Cred", "injected"))
	if code != 200 || hdr.Get(CredentialHeader) != "none" {
		t.Errorf("upstream's own header: %d %q", code, hdr.Get(CredentialHeader))
	}

	// Some other credential: refused before upstream, whatever the path, its value never echoed.
	for name, tc := range map[string]struct{ u, k, v, want string }{
		"basic, right user, wrong token": {myURL, "Authorization", basic(jiraEmail + ":wrongSECRET"), jiraMsg},
		"basic, other user":              {myURL, "Authorization", basic("other:wrongSECRET"), jiraMsg},
		"bearer, wrong token":            {myURL, "Authorization", "Bearer wrongSECRET", jiraMsg},
		"path in no group":               {atl + "/admin/x", "Authorization", basic(jiraEmail + ":wrongSECRET"), jiraMsg},
		"bearer entry": {"https://sentry.io/api/0/x", "Authorization", "Bearer wrongSECRET",
			`devc-sbx: services.sentry: only the sandbox's placeholder is accepted here, as "Authorization: Bearer <placeholder>"; it is in /run/devc-sbx/services/sentry`},
		"header entry": {"https://registry.example.com/v2/x/manifests/1", "X-Registry-Token", "wrongSECRET",
			`devc-sbx: services.registry: only the sandbox's placeholder is accepted here, as "X-Registry-Token: <placeholder>"; it is in /run/devc-sbx/services/registry`},
	} {
		n := h.count()
		code, body, hdr := h.doHeader(http.MethodGet, tc.u, one(tc.k, tc.v))
		if code != 403 || serviceError(body) != tc.want || h.count() != n || hdr.Get(CredentialHeader) != "" {
			t.Errorf("%s: %d %q (upstream reached: %v, header %q)", name, code, body, h.count() != n, hdr.Get(CredentialHeader))
		}
	}
	if strings.Contains(h.logs.String(), "wrongSECRET") {
		t.Error("a refused credential's value is in the log")
	}

	// A header entry looks only at its own header: an unrelated Authorization passes along.
	code, body, hdr = h.doHeader(http.MethodPut, "https://registry.example.com/v2/x/manifests/1", map[string][]string{
		"X-Registry-Token": {testRegistryPH}, "Authorization": {"Bearer unrelated"},
	})
	if code != 200 || hdr.Get(CredentialHeader) != "injected" || h.last().key != realRegistry || h.last().auth != "Bearer unrelated" {
		t.Errorf("header entry with an unrelated Authorization: %d %q %+v", code, body, h.last())
	}
}

// TestGcloudForeignNoMint: a foreign Bearer on a minting entry is refused before any mint.
func TestGcloudForeignNoMint(t *testing.T) {
	h, ep, _ := gcloudHarness(t, `["logging.read"]`, gcloudLogin(gcloudRefresh))
	code, body, _ := h.doHeader(http.MethodGet, logging+"/v2/projects/acme-web/logs", one("Authorization", "Bearer ya29.own"))
	if code != 403 || !strings.Contains(serviceError(body), "services.gcloud: only the sandbox's placeholder is accepted here") ||
		ep.count() != 0 || h.count() != 0 {
		t.Errorf("foreign bearer: %d %q, %d mints, %d upstream", code, body, ep.count(), h.count())
	}
}

// TestGitHubPlaceholderOnly: on GitHub's intercepted hosts only the placeholder is accepted in
// Authorization; a request with none is forwarded; forwarded responses carry the header.
func TestGitHubPlaceholderOnly(t *testing.T) {
	requireGit(t)
	h := newHarness(t, policyJSON(`{"o/r":{"push":[{"branch":"feat"}],"allow":["repo.read"]}}`, "refuse", openEgress))
	h.upstreamRepo("o/r")
	c := h.client()
	do := func(u string, auth ...string) (int, string, http.Header) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodGet, u, nil)
		for _, a := range auth {
			req.Header.Add("Authorization", a)
		}
		resp, err := c.Do(req)
		if err != nil {
			t.Fatalf("GET %s: %v", u, err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b), resp.Header
	}
	seen := func() int { h.gh.mu.Lock(); defer h.gh.mu.Unlock(); return len(h.gh.seen) }

	// API: a foreign token is refused as GitHub's JSON, upstream never reached.
	n := seen()
	code, body, hdr := do("https://api.github.com/repos/o/r", "token ghp_ownSECRET")
	if code != 403 || serviceError(body) != "devc-sbx: "+reasonGitHubForeign || seen() != n || hdr.Get(CredentialHeader) != "" {
		t.Errorf("api, foreign token: %d %q", code, body)
	}
	// API: the placeholder is injected.
	code, body, hdr = do("https://api.github.com/repos/o/r", "token "+testPH)
	if code != 200 || hdr.Get(CredentialHeader) != "injected" {
		t.Errorf("api, placeholder: %d %q %q", code, body, hdr.Get(CredentialHeader))
	}
	// Two Authorization values, one the placeholder: refused.
	code, body, _ = do("https://api.github.com/repos/o/r", "token "+testPH, "token ghp_ownSECRET")
	if code != 403 || serviceError(body) != "devc-sbx: "+reasonGitHubForeign {
		t.Errorf("api, two values: %d %q", code, body)
	}
	// github.com: a foreign Basic on upload-pack is refused as plain text.
	n = seen()
	code, body, _ = do("https://github.com/o/r.git/info/refs?service=git-upload-pack", basic("x:ghp_ownSECRET"))
	if code != 403 || body != "devc-sbx: "+reasonGitHubForeign+"\n" || seen() != n {
		t.Errorf("github.com, foreign basic: %d %q", code, body)
	}
	// The placeholder as a Basic user with no password is still injected.
	code, body, hdr = do("https://github.com/o/r.git/info/refs?service=git-upload-pack", basic(testPH+":"))
	if code != 200 || hdr.Get(CredentialHeader) != "injected" {
		t.Errorf("github.com, placeholder as user: %d %q %q", code, body, hdr.Get(CredentialHeader))
	}
	// No credential on a path naming no repo: forwarded, "none".
	code, _, hdr = do("https://github.com/")
	if hdr.Get(CredentialHeader) != "none" {
		t.Errorf("github.com, no repo, no credential: %d %q", code, hdr.Get(CredentialHeader))
	}
	if strings.Contains(h.logs.String(), "ghp_ownSECRET") {
		t.Error("a refused credential's value is in the log")
	}

	// A push the rules allow: its receive-pack POST response says injected.
	work := filepath.Join(h.dir, "work")
	h.git("", "clone", "--quiet", "https://github.com/o/r.git", work)
	h.git(work, "checkout", "--quiet", "-b", "feat")
	os.WriteFile(filepath.Join(work, "f"), []byte("x\n"), 0o644)
	h.git(work, "add", "f")
	h.git(work, "commit", "--quiet", "-m", "x")
	cmd := exec.Command("git", "push", "origin", "feat")
	cmd.Dir = work
	cmd.Env = append(h.gitEnv(), "GIT_TRACE_CURL=1", "GIT_TRACE_CURL_NO_DATA=1")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("push: %v\n%s", err, out)
	}
	trace := strings.ToLower(string(out))
	post := strings.Index(trace, "post /o/r.git/git-receive-pack")
	if post < 0 || !strings.Contains(trace[post:], "recv header: devc-sbx-credential: injected") {
		t.Errorf("push response lacks %s: injected:\n%s", CredentialHeader, out)
	}
}

// TestCapturePlaceholderOnlyOff: the API capture proxy keeps today's behavior: a foreign
// credential is forwarded and no response carries the header.
func TestCapturePlaceholderOnlyOff(t *testing.T) {
	requireGit(t)
	h := newHarnessWith(t, policyJSON(`{}`, "refuse", openEgress), func(o *Options) { o.CaptureGitHubAPI = true })
	req, _ := http.NewRequest(http.MethodGet, "https://api.github.com/repos/o/r", nil)
	req.Header.Set("Authorization", "token ghp_own")
	resp, err := h.client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, resp.Body)
	if resp.StatusCode == 403 || resp.Header.Get(CredentialHeader) != "" {
		t.Errorf("capture, foreign token: %d %q", resp.StatusCode, resp.Header.Get(CredentialHeader))
	}
}
