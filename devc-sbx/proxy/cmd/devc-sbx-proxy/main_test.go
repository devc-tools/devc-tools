package main

import (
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

func TestReadAnthropic(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "anthropic-credential")
	pol := func(header, ph string) *policy.Policy {
		t.Helper()
		pp, err := policy.Parse([]byte(`{"version":2,"placeholder":"devcsbx_0123456789abcdefghijABCDEFGHIJ0123456789","github":{"repos":{}},` +
			`"anthropic":{"placeholder":"` + ph + `","header":"` + header + `","hosts":["api.anthropic.com"]}}`))
		if err != nil {
			t.Fatal(err)
		}
		return pp
	}
	bearer := pol(policy.HeaderBearer, "sk-ant-oat01-devcsbx_0123456789abcdefghijABCDEFGHIJ0123456789")
	key := pol(policy.HeaderAPIKey, "sk-ant-api03-devcsbx_0123456789abcdefghijABCDEFGHIJ0123456789")

	// No block: nothing read, no file needed.
	none, _ := policy.Parse([]byte(`{"version":1,"placeholder":"devcsbx_0123456789abcdefghijABCDEFGHIJ0123456789","github":{"repos":{}}}`))
	if v, err := readAnthropic(none, p); v != "" || err != nil {
		t.Errorf("no block: %q, %v", v, err)
	}
	if _, err := readAnthropic(bearer, p); err == nil {
		t.Error("missing file accepted")
	}
	os.WriteFile(p, []byte("sk-ant-oat01-secret\n"), 0o600)
	if v, err := readAnthropic(bearer, p); v != "sk-ant-oat01-secret" || err != nil {
		t.Errorf("bearer: %q, %v", v, err)
	}
	// A setup token is never sent as an API key, nor the reverse.
	if v, err := readAnthropic(key, p); v != "" || err == nil || strings.Contains(err.Error(), "secret") {
		t.Errorf("token for an x-api-key policy: %q, %v", v, err)
	}
}

func TestReadJira(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "jira-token")
	const gh = "DEVCSBX_0123456789abcdefghijABCDEFGHIJ0123456789"
	none, _ := policy.Parse([]byte(`{"version":1,"placeholder":"` + gh + `","github":{"repos":{}}}`))
	jira, err := policy.Parse([]byte(`{"version":3,"placeholder":"` + gh + `","github":{"repos":{}},` +
		`"jira":{"placeholder":"DEVCSBX_JiraJiraJiraJiraJiraJiraJiraJiraJira0123","email":"you@example.com",` +
		`"site":"yourcompany.atlassian.net","cloudId":"0a1b2c3d-4e5f-6789-abcd-ef0123456789","hosts":["api.atlassian.com"],"write":false}}`))
	if err != nil {
		t.Fatal(err)
	}

	// No block: nothing read, no file needed.
	if v, err := readJira(none, p); v != "" || err != nil {
		t.Errorf("no block: %q, %v", v, err)
	}
	if v, err := readJira(jira, p); v != "" || err == nil {
		t.Errorf("missing file: %q, %v", v, err)
	}
	os.WriteFile(p, []byte("ATATT3xSECRETone\n"), 0o600)
	if v, err := readJira(jira, p); v != "ATATT3xSECRETone" || err != nil {
		t.Errorf("token: %q, %v", v, err)
	}
	// Read again on every reload (SIGHUP, or the file changing): a rotated token is picked up.
	os.WriteFile(p, []byte("ATATT3xSECRETtwo\n"), 0o600)
	if v, err := readJira(jira, p); v != "ATATT3xSECRETtwo" || err != nil {
		t.Errorf("rotated token: %q, %v", v, err)
	}
	os.WriteFile(p, []byte("\n"), 0o600)
	if v, err := readJira(jira, p); v != "" || err == nil || strings.Contains(err.Error(), "SECRET") {
		t.Errorf("empty file: %q, %v", v, err)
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
