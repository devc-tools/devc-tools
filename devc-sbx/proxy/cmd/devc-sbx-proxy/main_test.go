package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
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

func TestReadServiceCredentials(t *testing.T) {
	dir := t.TempDir()
	const gh = "DEVCSBX_0123456789abcdefghijABCDEFGHIJ0123456789"
	entry := func(service, ph, host string) string {
		return `{"service":"` + service + `","placeholder":"` + ph + `","hosts":["` + host + `"],"auth":"bearer","rules":[]}`
	}
	pol := func(entries ...string) *policy.Policy {
		t.Helper()
		p, err := policy.Parse([]byte(`{"version":1,"placeholder":"` + gh + `","github":{"repos":{}},"credentials":[` +
			strings.Join(entries, ",") + `]}`))
		if err != nil {
			t.Fatal(err)
		}
		return p
	}
	claude := entry("claude", "sk-ant-oat01-DEVCSBX_ClaudeClaudeClaudeClaudeClaudeClaude0123", "api.anthropic.com")
	sentry := entry("sentry", "DEVCSBX_SentrySentrySentrySentrySentrySentry0123", "sentry.io")

	// No entries: nothing read, no file needed.
	if creds, errs := readServiceCredentials(pol(), filepath.Join(dir, "missing")); len(creds) != 0 || errs != nil {
		t.Errorf("no entries: %v, %v", creds, errs)
	}
	// A missing file is that entry's error, not the others'.
	os.WriteFile(filepath.Join(dir, "claude"), []byte("sk-ant-oat01-SECRETone\n"), 0o600)
	creds, errs := readServiceCredentials(pol(claude, sentry), dir)
	if creds["claude"] != "sk-ant-oat01-SECRETone" || creds["sentry"] != "" || len(errs) != 1 ||
		!strings.Contains(errs[0].Error(), "services.sentry") {
		t.Errorf("one missing: %v, %v", creds, errs)
	}
	// An entry added (SIGHUP re-reads with the new policy): its file is read.
	os.WriteFile(filepath.Join(dir, "sentry"), []byte("sntrys_SECRETtwo\n"), 0o600)
	if creds, errs := readServiceCredentials(pol(claude, sentry), dir); creds["sentry"] != "sntrys_SECRETtwo" || errs != nil {
		t.Errorf("added: %v, %v", creds, errs)
	}
	// An entry removed: its file is no longer read, even when it is still there.
	if creds, errs := readServiceCredentials(pol(claude), dir); len(creds) != 1 || creds["sentry"] != "" || errs != nil {
		t.Errorf("removed: %v, %v", creds, errs)
	}
	// An empty file: an error that never holds a token.
	os.WriteFile(filepath.Join(dir, "claude"), []byte("\n"), 0o600)
	if creds, errs := readServiceCredentials(pol(claude), dir); creds["claude"] != "" || len(errs) != 1 ||
		strings.Contains(errs[0].Error(), "SECRET") {
		t.Errorf("empty: %v, %v", creds, errs)
	}
}

func TestWatchServicesDir(t *testing.T) {
	dir := t.TempDir()
	changed := make(chan struct{}, 4)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go watch(ctx, nil, dir, func() { changed <- struct{}{} })
	time.Sleep(100 * time.Millisecond)
	os.WriteFile(filepath.Join(dir, "sentry"), []byte("x\n"), 0o600)
	select {
	case <-changed:
	case <-time.After(3 * pollInterval):
		t.Fatal("a file added to the services dir was not noticed")
	}
	os.Remove(filepath.Join(dir, "sentry"))
	select {
	case <-changed:
	case <-time.After(3 * pollInterval):
		t.Fatal("a file removed from the services dir was not noticed")
	}
}

func TestParseSubnets(t *testing.T) {
	if n, err := parseSubnets(""); err != nil || n != nil {
		t.Errorf("empty: %v, %v", n, err)
	}
	n, err := parseSubnets("172.20.0.0/16, fd00::/64")
	if err != nil || len(n) != 2 || n[0].String() != "172.20.0.0/16" || n[1].String() != "fd00::/64" {
		t.Errorf("two subnets: %v, %v", n, err)
	}
	if _, err := parseSubnets("172.20.0.1"); err == nil {
		t.Error("an address without a prefix length was accepted")
	}
	dir := t.TempDir()
	p := filepath.Join(dir, "policy.json")
	if code := run([]string{"--policy", p, "--listen-net", "nope"}); code != 2 {
		t.Errorf("bad --listen-net: exit %d, want 2", code)
	}
}

func TestSubnetListenAddrs(t *testing.T) {
	ipn := func(s string) *net.IPNet {
		ip, n, err := net.ParseCIDR(s)
		if err != nil {
			t.Fatal(err)
		}
		n.IP = ip
		return n
	}
	// The proxy container: loopback, the internal network, Docker's default bridge.
	addrs := []net.Addr{ipn("127.0.0.1/8"), ipn("172.20.0.2/16"), ipn("172.17.0.3/16"), ipn("::1/128")}
	subnets, _ := parseSubnets("172.20.0.0/16")
	got, err := subnetListenAddrs(":3128", subnets, func() ([]net.Addr, error) { return addrs, nil }, 0)
	if err != nil || strings.Join(got, " ") != "172.20.0.2:3128" {
		t.Errorf("got %v, %v; want only the internal-network address", got, err)
	}

	// An address that appears late is waited for.
	calls := 0
	late := func() ([]net.Addr, error) {
		calls++
		if calls < 3 {
			return addrs[:1], nil
		}
		return addrs, nil
	}
	if got, err := subnetListenAddrs(":3128", subnets, late, 5*time.Second); err != nil || len(got) != 1 {
		t.Errorf("late address: %v, %v", got, err)
	}

	// None in the subnet: an error, never a wildcard listen.
	other, _ := parseSubnets("10.9.0.0/24")
	if got, err := subnetListenAddrs(":3128", other, func() ([]net.Addr, error) { return addrs, nil }, 0); err == nil {
		t.Errorf("no address in the subnet: got %v", got)
	}

	// The proxy really listens there: a loopback stand-in for the internal network.
	lo, _ := parseSubnets("127.0.0.0/8")
	got, err = subnetListenAddrs("127.0.0.1:0", lo, net.InterfaceAddrs, 0)
	if err != nil || len(got) == 0 || !strings.HasPrefix(got[0], "127.") {
		t.Errorf("loopback: %v, %v", got, err)
	}
}

// rules prints the ruleset as JSON (exit 0); an invalid policy is exit 2.
func TestRulesCommand(t *testing.T) {
	var out, errOut bytes.Buffer
	if code := rules([]string{"--policy", "../../internal/ruleset/testdata/policy.json"}, &out, &errOut); code != 0 {
		t.Fatalf("exit %d: %s", code, errOut.String())
	}
	var rs struct {
		Services []struct{ Name string } `json:"services"`
	}
	if err := json.Unmarshal(out.Bytes(), &rs); err != nil || len(rs.Services) != 4 {
		t.Errorf("output %v %s", err, out.String())
	}
	bad := filepath.Join(t.TempDir(), "p.json")
	_ = os.WriteFile(bad, []byte(`{"version":1}`), 0o600)
	errOut.Reset()
	if code := rules([]string{"--policy", bad}, &out, &errOut); code != 2 || !strings.Contains(errOut.String(), "policy:") {
		t.Errorf("invalid policy: exit %d, %q", code, errOut.String())
	}
	if code := rules(nil, &out, &errOut); code != 2 {
		t.Errorf("no --policy: exit %d", code)
	}
	doc, _ := os.ReadFile("../../internal/ruleset/testdata/policy.json")
	out.Reset()
	if code := rules([]string{"--policy-json", string(doc)}, &out, &errOut); code != 0 || !strings.Contains(out.String(), `"sentry"`) {
		t.Errorf("--policy-json: exit %d", code)
	}
	if code := rules([]string{"--policy", "x", "--policy-json", "{}"}, &out, &errOut); code != 2 {
		t.Errorf("both: exit %d", code)
	}
}
