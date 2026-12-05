package proxy

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	// defaultCacheTTL is how long a looked-up default branch is kept at all.
	defaultCacheTTL = 5 * time.Minute
	// defaultMaxAgeAtPush is the oldest answer a push decision accepts; older ones are fetched
	// again.
	defaultMaxAgeAtPush = 60 * time.Second
)

type defaultEntry struct {
	branch string
	at     time.Time
}

// defaultBranches looks up repos' default branches on api.github.com with the real credential.
type defaultBranches struct {
	client *http.Client
	mu     sync.Mutex
	cache  map[string]defaultEntry
}

// lookup returns repo's default branch, from the cache when the entry is younger than maxAge.
// A failed lookup is an error; it never falls back to a guess.
func (d *defaultBranches) lookup(ctx context.Context, repo, token string, maxAge time.Duration) (string, error) {
	key := strings.ToLower(repo)
	d.mu.Lock()
	for k, e := range d.cache {
		if time.Since(e.at) > defaultCacheTTL {
			delete(d.cache, k)
		}
	}
	e, ok := d.cache[key]
	d.mu.Unlock()
	if ok && time.Since(e.at) <= maxAge {
		return e.branch, nil
	}
	if token == "" {
		return "", errors.New("the proxy has no GitHub credential")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://"+hostAPI+"/repos/"+repo, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "token "+token)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "devc-sandbox-proxy")
	resp, err := d.client.Do(req)
	if err != nil {
		var ue interface{ Timeout() bool }
		if errors.As(err, &ue) && ue.Timeout() {
			return "", errors.New("timed out")
		}
		return "", errors.New("request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	var body struct {
		DefaultBranch string `json:"default_branch"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(&body); err != nil || body.DefaultBranch == "" {
		return "", errors.New("no default_branch in GitHub's answer")
	}
	d.mu.Lock()
	d.cache[key] = defaultEntry{branch: body.DefaultBranch, at: time.Now()}
	d.mu.Unlock()
	return body.DefaultBranch, nil
}
