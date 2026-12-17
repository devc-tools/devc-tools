package proxy

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"testing"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

func testPolicy(t *testing.T, egress string) *policy.Policy {
	t.Helper()
	p, err := policy.Parse([]byte(`{"version":1,"placeholder":"` + testPH + `","github":{"repos":{}},"egress":` + egress + `}`))
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// The default network dial (no test override) checks the socket's address itself: a loopback
// listener is refused even when the verdict allows private addresses.
func TestCheckedDialerRefusesLoopback(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	a, _ := newAttachedSubnets(func() ([]net.Addr, error) { return nil, nil })
	s := &Server{attached: a}
	s.resolve = defaultResolve
	s.netDial = s.checkedDialer().DialContext
	_, port, _ := net.SplitHostPort(l.Addr().String())
	v := testPolicy(t, `{"mode":"open","private":["127.0.0.1"]}`).DecideEgress("127.0.0.1", mustPort(t, port))

	// Below the first check: the Control hook alone refuses.
	_, err = s.netDial(withVerdict(context.Background(), v), "tcp", l.Addr().String())
	if ref, ok := errors.AsType[*egressRefusal](err); !ok || ref.ip != netip.MustParseAddr("127.0.0.1") {
		t.Errorf("Control hook: %v", err)
	}
	// Without a verdict.
	if c, err := s.netDial(context.Background(), "tcp", l.Addr().String()); err == nil {
		c.Close()
		t.Error("dialed without a verdict")
	}
	// The whole guarded dial.
	if c, err := s.guardedDial(withVerdict(context.Background(), v), "tcp", l.Addr().String()); err == nil {
		c.Close()
		t.Error("guarded dial reached loopback")
	}
	// A verdict for another host or port is refused.
	other := testPolicy(t, `{"mode":"open"}`).DecideEgress("example.com", 443)
	if _, err := s.guardedDial(withVerdict(context.Background(), other), "tcp", "93.184.216.34:443"); err == nil {
		t.Error("dialed under another request's verdict")
	}
}

func mustPort(t *testing.T, p string) int {
	t.Helper()
	ap, err := netip.ParseAddrPort("0.0.0.0:" + p)
	if err != nil {
		t.Fatal(err)
	}
	return int(ap.Port())
}

func TestAttachedSubnets(t *testing.T) {
	a, err := newAttachedSubnets(func() ([]net.Addr, error) {
		return []net.Addr{
			&net.IPNet{IP: net.ParseIP("172.18.0.3"), Mask: net.CIDRMask(16, 32)}, // 16-byte IP, 4-byte mask
			&net.IPNet{IP: net.ParseIP("10.9.0.2"), Mask: net.CIDRMask(120, 128)}, // 16-byte mask
			&net.IPNet{IP: net.ParseIP("fd12:3456::2"), Mask: net.CIDRMask(64, 128)},
			&net.IPAddr{IP: net.ParseIP("1.2.3.4")},
		}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	got := a.get()
	want := []netip.Prefix{netip.MustParsePrefix("172.18.0.0/16"), netip.MustParsePrefix("10.9.0.0/24"), netip.MustParsePrefix("fd12:3456::/64")}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("got %v, want %v", got, want)
		}
	}
	if _, err := newAttachedSubnets(func() ([]net.Addr, error) { return nil, errors.New("boom") }); err == nil {
		t.Error("a failed first read was accepted")
	}
}
