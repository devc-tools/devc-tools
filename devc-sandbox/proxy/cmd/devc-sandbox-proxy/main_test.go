package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBadPolicyExits2(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "policy.json")
	os.WriteFile(p, []byte(`{"version":1}`), 0o600)
	if code := run([]string{"--policy", p, "--state-dir", dir, "--listen", "127.0.0.1:0"}); code != 2 {
		t.Errorf("bad policy: exit %d, want 2", code)
	}
	if code := run([]string{"--state-dir", dir}); code != 2 {
		t.Errorf("no --policy: exit %d, want 2", code)
	}
}

func TestReadCredential(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "token")
	os.WriteFile(p, []byte("ghs_secret123\nignored\n"), 0o600)
	if tok, err := readCredential(p); err != nil || tok != "ghs_secret123" {
		t.Errorf("got %q, %v", tok, err)
	}
	os.WriteFile(p, []byte("  \n"), 0o600)
	if _, err := readCredential(p); err == nil {
		t.Error("empty file accepted")
	}
	_, err := readCredential(filepath.Join(dir, "missing"))
	if err == nil || strings.Contains(err.Error(), "ghs_") {
		t.Errorf("missing file: %v", err)
	}
}
