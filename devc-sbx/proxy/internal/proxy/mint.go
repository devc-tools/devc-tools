package proxy

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// googleTokenURL is Google's OAuth token endpoint, where the proxy turns the user's login (a
// refresh token) into access tokens for an entry with "mint".
const googleTokenURL = "https://oauth2.googleapis.com/token"

// mintTimeout bounds one call to the token endpoint.
const mintTimeout = 10 * time.Second

// mintMargin: a kept access token is used until this long before it expires.
const mintMargin = 5 * time.Minute

// googleLogin is the credential file of an entry with "mint": an authorized_user Application
// Default Credentials object (gcloud auth application-default login), the CLI keeping only these
// keys.
type googleLogin struct {
	Type         string `json:"type"`
	ClientID     string `json:"client_id"`
	ClientSecret string `json:"client_secret"`
	RefreshToken string `json:"refresh_token"`
}

// minter keeps one access token per minting entry, minted from the entry's login, and mints a
// new one when it is within mintMargin of expiring. One mint runs at a time per entry; requests
// arriving meanwhile wait for it.
type minter struct {
	url    string
	client *http.Client
	now    func() time.Time

	mu      sync.Mutex
	entries map[string]*mintEntry
}

type mintEntry struct {
	mu      sync.Mutex
	login   string // the credential the token was minted from: a changed file drops the token
	token   string
	expires time.Time
}

func newMinter(tokenURL string, client *http.Client) *minter {
	if tokenURL == "" {
		tokenURL = googleTokenURL
	}
	if client == nil {
		client = &http.Client{Transport: &http.Transport{
			Proxy:               nil,
			ForceAttemptHTTP2:   true,
			TLSHandshakeTimeout: mintTimeout,
			IdleConnTimeout:     90 * time.Second,
		}}
	}
	return &minter{url: tokenURL, client: client, now: time.Now, entries: map[string]*mintEntry{}}
}

// mintError is why no access token could be had: the status to refuse with and the reason
// (without policy.ReasonPrefix). It never holds a credential.
type mintError struct {
	code   int
	reason string
}

func (e *mintError) Error() string { return e.reason }

// token is entry c's access token, minted from login (the entry's credential file) when there is
// none, it is within mintMargin of expiring, or login changed since.
func (m *minter) token(ctx context.Context, c *policy.Credential, login string) (string, error) {
	m.mu.Lock()
	e := m.entries[c.Service]
	if e == nil {
		e = &mintEntry{}
		m.entries[c.Service] = e
	}
	m.mu.Unlock()

	e.mu.Lock()
	defer e.mu.Unlock()
	if e.login != login {
		e.login, e.token, e.expires = login, "", time.Time{}
	}
	if e.token != "" && m.now().Before(e.expires.Add(-mintMargin)) {
		return e.token, nil
	}
	e.token = ""
	var l googleLogin
	if err := json.Unmarshal([]byte(login), &l); err != nil || l.Type != "authorized_user" ||
		l.ClientID == "" || l.ClientSecret == "" || l.RefreshToken == "" {
		return "", &mintError{http.StatusServiceUnavailable, "services." + c.Service +
			": the proxy's credential is not a Google user login (see the proxy's log)"}
	}
	tok, ttl, err := m.mint(ctx, c.Service, l)
	if err != nil {
		return "", err
	}
	e.token, e.expires = tok, m.now().Add(ttl)
	return tok, nil
}

// mint asks the token endpoint for an access token: the token and how long it lasts.
func (m *minter) mint(ctx context.Context, service string, l googleLogin) (string, time.Duration, error) {
	fail := func(why string) (string, time.Duration, error) {
		return "", 0, &mintError{http.StatusBadGateway, "services." + service + ": could not get an access token: " + why}
	}
	form := url.Values{
		"grant_type":    {"refresh_token"},
		"client_id":     {l.ClientID},
		"client_secret": {l.ClientSecret},
		"refresh_token": {l.RefreshToken},
	}
	ctx, cancel := context.WithTimeout(ctx, mintTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.url, strings.NewReader(form.Encode()))
	if err != nil {
		return fail("bad token endpoint")
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	resp, err := m.client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return fail("no answer in " + strconv.Itoa(int(mintTimeout/time.Second)) + " s")
		}
		return fail("the token endpoint could not be reached")
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return fail("the answer could not be read")
	}
	var answer struct {
		AccessToken string          `json:"access_token"`
		ExpiresIn   json.RawMessage `json:"expires_in"`
		Error       string          `json:"error"`
	}
	jsonErr := json.Unmarshal(body, &answer)
	if (resp.StatusCode == http.StatusBadRequest || resp.StatusCode == http.StatusUnauthorized) &&
		jsonErr == nil && answer.Error == "invalid_grant" {
		return "", 0, &mintError{http.StatusServiceUnavailable, "services." + service +
			`: the Google login has expired or was revoked; run "gcloud auth application-default login" on your computer, then devc-sbx up`}
	}
	if resp.StatusCode != http.StatusOK {
		return fail("HTTP " + strconv.Itoa(resp.StatusCode))
	}
	if jsonErr != nil {
		return fail("the answer is not JSON")
	}
	var secs float64
	if err := json.Unmarshal(answer.ExpiresIn, &secs); err != nil || secs <= 0 || answer.AccessToken == "" {
		return fail("the answer has no access_token or expires_in")
	}
	return answer.AccessToken, time.Duration(secs * float64(time.Second)), nil
}
