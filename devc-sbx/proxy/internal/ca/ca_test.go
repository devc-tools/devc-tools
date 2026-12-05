package ca

import (
	"bytes"
	"crypto/x509"
	"os"
	"path/filepath"
	"testing"
)

func TestLoadOrCreate(t *testing.T) {
	dir := t.TempDir()
	c1, err := LoadOrCreate(dir)
	if err != nil {
		t.Fatal(err)
	}
	fi, err := os.Stat(filepath.Join(dir, "ca", "ca.key"))
	if err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("ca.key: %v %v", err, fi.Mode())
	}
	c2, err := LoadOrCreate(dir)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(c1.CertPEM, c2.CertPEM) {
		t.Fatal("a second load made a new CA")
	}

	leaf, err := c2.Leaf("github.com")
	if err != nil {
		t.Fatal(err)
	}
	if again, _ := c2.Leaf("github.com"); again != leaf {
		t.Error("leaf not cached")
	}
	pool := x509.NewCertPool()
	pool.AddCert(c1.Cert)
	if _, err := leaf.Leaf.Verify(x509.VerifyOptions{DNSName: "github.com", Roots: pool}); err != nil {
		t.Errorf("leaf does not verify against the CA: %v", err)
	}
	if _, err := leaf.Leaf.Verify(x509.VerifyOptions{DNSName: "api.github.com", Roots: pool}); err == nil {
		t.Error("leaf verifies for another host")
	}

	// One file without the other is an error, not a silent new CA.
	os.Remove(filepath.Join(dir, "ca", "ca.crt"))
	if _, err := LoadOrCreate(dir); err == nil {
		t.Error("loaded with ca.crt missing")
	}
}
