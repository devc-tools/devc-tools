package proxy

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	testGcloudPH  = "DEVCSBX_GcloudGcloudGcloudGcloudGcloudGcloud0123"
	gcloudRefresh = "1//REFRESHrefreshREFRESHrefresh"
	gcloudSecret  = "GOCSPX-SECRETsecretSECRET"
	logging       = "https://logging.googleapis.com"
)

// gcloudLogin is the credential file's one line: an authorized_user login.
func gcloudLogin(refresh string) string {
	b, _ := json.Marshal(map[string]string{
		"type": "authorized_user", "client_id": "123-abc.apps.googleusercontent.com",
		"client_secret": gcloudSecret, "refresh_token": refresh,
	})
	return string(b)
}

func gcloudEntry(groups string) string {
	return credEntry("gcloud", testGcloudPH, "logging.googleapis.com", `"bearer"`,
		`"mint":"google-authorized-user","catalog":"gcloud","params":{"project":["acme-web","acme-web-prod"]},"groups":`+groups)
}

// tokenEndpoint is a fake Google token endpoint: each mint answers access token
// "ya29.minted-<n>" lasting an hour, unless fail is set (a status and a body).
type tokenEndpoint struct {
	mu       sync.Mutex
	calls    int
	forms    []url.Values
	failCode int
	failBody string
	delay    time.Duration
}

func (e *tokenEndpoint) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	r.ParseForm() //nolint:errcheck // the test reads what it got
	e.mu.Lock()
	e.calls++
	n, code, body, delay := e.calls, e.failCode, e.failBody, e.delay
	e.forms = append(e.forms, r.PostForm)
	e.mu.Unlock()
	time.Sleep(delay)
	w.Header().Set("Content-Type", "application/json")
	if code != 0 {
		w.WriteHeader(code)
		io.WriteString(w, body)
		return
	}
	fmt.Fprintf(w, `{"access_token":"ya29.minted-%d","expires_in":3599,"scope":"https://www.googleapis.com/auth/cloud-platform","token_type":"Bearer","id_token":"x"}`, n)
}

func (e *tokenEndpoint) count() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.calls
}

func (e *tokenEndpoint) fail(code int, body string) {
	e.mu.Lock()
	e.failCode, e.failBody = code, body
	e.mu.Unlock()
}

// gcloudHarness: the proxy with the gcloud entry, its minter pointed at a fake token endpoint,
// its clock settable.
func gcloudHarness(t *testing.T, groups, login string) (*credHarness, *tokenEndpoint, *time.Time) {
	t.Helper()
	ep := &tokenEndpoint{}
	ts := httptest.NewServer(ep)
	t.Cleanup(ts.Close)
	creds := map[string]string{"gcloud": login}
	h := newCredHarnessWith(t, credPolicy(gcloudEntry(groups)), creds, func(o *Options) {
		o.MintTokenURL = ts.URL + "/token"
		o.MintClient = ts.Client()
	})
	now := time.Now()
	var mu sync.Mutex
	h.srv.minter.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	t.Cleanup(func() {
		logs := h.logs.String()
		for _, s := range []string{gcloudRefresh, gcloudSecret, "ya29.minted", testGcloudPH} {
			if strings.Contains(logs, s) {
				t.Errorf("%s appears in the log", s)
			}
		}
	})
	return h, ep, &now
}

func bearer(tok string) map[string]string { return map[string]string{"Authorization": "Bearer " + tok} }

// TestGcloudMint: the first allowed request mints and swaps; the token is kept until 5 minutes
// before it expires; a changed credential drops it; concurrent requests mint once.
func TestGcloudMint(t *testing.T) {
	h, ep, now := gcloudHarness(t, `["logging.read"]`, gcloudLogin(gcloudRefresh))
	logs := logging + "/v2/projects/acme-web/logs"

	if code, body := h.do(http.MethodGet, logs, bearer(testGcloudPH)); code != 200 {
		t.Fatalf("first request: %d %s", code, body)
	}
	if got := h.last(); got.auth != "Bearer ya29.minted-1" || got.host != "logging.googleapis.com" {
		t.Errorf("upstream saw %+v", got)
	}
	f := ep.forms[0]
	if f.Get("grant_type") != "refresh_token" || f.Get("refresh_token") != gcloudRefresh ||
		f.Get("client_secret") != gcloudSecret || f.Get("client_id") == "" {
		t.Errorf("token request form %v", f)
	}

	h.do(http.MethodGet, logs, bearer(testGcloudPH))
	if ep.count() != 1 || h.last().auth != "Bearer ya29.minted-1" {
		t.Errorf("second request minted again: %d mints, %q", ep.count(), h.last().auth)
	}

	// 4 minutes before the hour: within the margin, a new token.
	*now = now.Add(3599*time.Second - 4*time.Minute)
	h.do(http.MethodGet, logs, bearer(testGcloudPH))
	if ep.count() != 2 || h.last().auth != "Bearer ya29.minted-2" {
		t.Errorf("near expiry: %d mints, %q", ep.count(), h.last().auth)
	}

	// Ten at once after expiry: one mint.
	*now = now.Add(2 * time.Hour)
	ep.mu.Lock()
	ep.delay = 200 * time.Millisecond
	ep.mu.Unlock()
	var wg sync.WaitGroup
	for range 10 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if code, body := h.do(http.MethodGet, logs, bearer(testGcloudPH)); code != 200 {
				t.Errorf("concurrent: %d %s", code, body)
			}
		}()
	}
	wg.Wait()
	if ep.count() != 3 {
		t.Errorf("ten concurrent requests: %d mints, want 3 in all", ep.count())
	}
	ep.mu.Lock()
	ep.delay = 0
	ep.mu.Unlock()

	// A new login (up re-read the file): the kept token is dropped.
	h.creds = map[string]string{"gcloud": gcloudLogin("1//OTHERrefresh")}
	h.setPolicy(credPolicy(gcloudEntry(`["logging.read"]`)))
	h.do(http.MethodGet, logs, bearer(testGcloudPH))
	if ep.count() != 4 || ep.forms[3].Get("refresh_token") != "1//OTHERrefresh" {
		t.Errorf("changed login: %d mints", ep.count())
	}
}

// TestGcloudMintErrors: an expired login is 503 with the re-login line; another failure is 502
// and the next request tries again; nothing reaches the upstream meanwhile.
func TestGcloudMintErrors(t *testing.T) {
	h, ep, _ := gcloudHarness(t, `["logging.read"]`, gcloudLogin(gcloudRefresh))
	logs := logging + "/v2/projects/acme-web/logs"

	ep.fail(http.StatusBadRequest, `{"error":"invalid_grant","error_description":"Token has been expired or revoked."}`)
	code, body := h.do(http.MethodGet, logs, bearer(testGcloudPH))
	want := `devc-sbx: services.gcloud: the Google login has expired or was revoked; run "gcloud auth application-default login" on your computer, then devc-sbx up`
	if code != 503 || serviceError(body) != want {
		t.Errorf("invalid_grant: %d %q", code, body)
	}

	ep.fail(http.StatusInternalServerError, `oops`)
	code, body = h.do(http.MethodGet, logs, bearer(testGcloudPH))
	if code != 502 || serviceError(body) != "devc-sbx: services.gcloud: could not get an access token: HTTP 500" {
		t.Errorf("500: %d %q", code, body)
	}
	ep.fail(http.StatusOK, `{"token_type":"Bearer"}`)
	code, body = h.do(http.MethodGet, logs, bearer(testGcloudPH))
	if code != 502 || !strings.Contains(serviceError(body), "no access_token or expires_in") {
		t.Errorf("no token in the answer: %d %q", code, body)
	}
	if h.count() != 0 {
		t.Errorf("reached the upstream %d times", h.count())
	}

	ep.fail(0, "")
	if code, body := h.do(http.MethodGet, logs, bearer(testGcloudPH)); code != 200 || h.last().auth != "Bearer ya29.minted-4" {
		t.Errorf("retry: %d %s %q", code, body, h.last().auth)
	}
}

// TestGcloudNoMint: a refused request, or one without the stand-in, never mints; a credential
// that is not a user login is 503.
func TestGcloudNoMint(t *testing.T) {
	h, ep, _ := gcloudHarness(t, `["logging.read"]`, gcloudLogin(gcloudRefresh))
	code, body := h.do(http.MethodGet, logging+"/v2/projects/acme-web/sinks", bearer(testGcloudPH))
	if code != 403 || serviceError(body) != "devc-sbx: services.gcloud: GET /v2/projects/acme-web/sinks is not allowed" {
		t.Errorf("sinks: %d %q", code, body)
	}
	code, body = h.do(http.MethodGet, logging+"/v2/projects/other-proj/logs", bearer(testGcloudPH))
	if code != 403 {
		t.Errorf("another project's logs: %d %q", code, body)
	}
	if code, _ := h.do(http.MethodGet, logging+"/v2/projects/acme-web/logs", nil); code != 200 || h.last().auth != "" {
		t.Errorf("no stand-in: %d, upstream auth %q", code, h.last().auth)
	}
	if ep.count() != 0 {
		t.Errorf("%d mints, want none", ep.count())
	}

	bad, ep2, _ := gcloudHarness(t, `["logging.read"]`, `{"type":"service_account","private_key":"x"}`)
	code, body = bad.do(http.MethodGet, logging+"/v2/projects/acme-web/logs", bearer(testGcloudPH))
	if code != 503 || !strings.Contains(serviceError(body), "not a Google user login") || ep2.count() != 0 {
		t.Errorf("service account credential: %d %q", code, body)
	}
}

// TestGcloudEntriesList: entries:list through the proxy, the body checked and forwarded byte
// for byte with the minted token; another project's read is refused before the upstream.
func TestGcloudEntriesList(t *testing.T) {
	h, _, _ := gcloudHarness(t, `["logging.read"]`, gcloudLogin(gcloudRefresh))
	send := func(body string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(http.MethodPost, logging+"/v2/entries:list?alt=json", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+testGcloudPH)
		req.Header.Set("Content-Type", "application/json")
		resp, err := h.client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	body := `{"filter": "severity>=DEFAULT", "orderBy": "timestamp desc", "pageSize": 5, "resourceNames": ["projects/acme-web"]}`
	if code, resp := send(body); code != 200 {
		t.Fatalf("allowed read: %d %s", code, resp)
	}
	if got := h.last(); got.body != body || got.auth != "Bearer ya29.minted-1" || got.path != "/v2/entries:list" {
		t.Errorf("upstream saw %+v", got)
	}
	n := h.count()
	code, resp := send(`{"resourceNames": ["organizations/123456789012"]}`)
	if code != 403 || serviceError(resp) != `devc-sbx: services.gcloud: POST /v2/entries:list: "organizations/123456789012" is not a listed project` || h.count() != n {
		t.Errorf("organization: %d %q", code, resp)
	}
	if !strings.Contains(h.logs.String(), `is not a listed project`) {
		t.Errorf("no refusal reason in the log:\n%s", h.logs.String())
	}

	// Without logging.read: refused by path.
	h.setPolicy(credPolicy(gcloudEntry(`[]`)))
	if code, resp := send(body); code != 403 || h.count() != n {
		t.Errorf("without logging.read: %d %q", code, resp)
	}
}
