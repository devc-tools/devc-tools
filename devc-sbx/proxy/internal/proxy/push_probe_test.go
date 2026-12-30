package proxy

import (
	"crypto/rand"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestLargePush: a push over http.postBuffer, which git sends chunked after a probe POST of a
// lone flush-pkt, goes through; the rules still hold for it.
func TestLargePush(t *testing.T) {
	h := newHarness(t, policyJSON(`{"o/r":{"push":[{"branch":"feat"}]}}`, "refuse", openEgress))
	h.upstreamRepo("o/r")
	work := filepath.Join(h.dir, "work")
	h.git("", "clone", "--quiet", "https://github.com/o/r.git", work)
	h.git(work, "checkout", "--quiet", "-b", "feat")
	big := make([]byte, 2<<20) // over the 1 MiB default, and incompressible
	rand.Read(big)
	if err := os.WriteFile(filepath.Join(work, "big"), big, 0o644); err != nil {
		t.Fatal(err)
	}
	h.git(work, "add", "big")
	h.git(work, "commit", "--quiet", "-m", "big")

	if out, err := h.gitTry(work, "push", "origin", "feat:other"); err == nil || !strings.Contains(out, "remote rejected") {
		t.Errorf("large push the rules refuse: %v\n%s", err, out)
	}
	if out, err := h.gitTry(work, "push", "origin", "feat"); err != nil {
		t.Fatalf("large push: %v\n%s", err, out)
	}
	if got, want := h.upstreamRef("o/r", "refs/heads/feat"), strings.TrimSpace(h.git(work, "rev-parse", "HEAD")); got != want {
		t.Errorf("upstream feat = %q, want %q", got, want)
	}
	h.checkLogs()
}
