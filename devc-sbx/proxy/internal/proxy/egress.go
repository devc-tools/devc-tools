package proxy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
)

// Egress to hosts other than GitHub's: the request's verdict (policy.DecideEgress) travels in
// the dial's context, and the guarded dial classes every address the host resolves to before
// dialing it, so a name that resolves (or re-resolves) to a refused address is refused.

type verdictKey struct{}

func withVerdict(ctx context.Context, v policy.EgressVerdict) context.Context {
	return context.WithValue(ctx, verdictKey{}, v)
}

func verdictFrom(ctx context.Context) (policy.EgressVerdict, bool) {
	v, ok := ctx.Value(verdictKey{}).(policy.EgressVerdict)
	return v, ok
}

// egressRefusal is a dial refused by the address check: answered 403 with its reason.
type egressRefusal struct {
	reason string
	ip     netip.Addr
}

func (e *egressRefusal) Error() string { return policy.ReasonPrefix + e.reason }

// attachedSubnets are the subnets of the proxy container's own interfaces (its internal network,
// and the bridge it joins after it starts), re-read at most every attachedTTL.
type attachedSubnets struct {
	read func() ([]net.Addr, error)

	mu   sync.Mutex
	at   time.Time
	nets []netip.Prefix
}

const attachedTTL = 2 * time.Second

func newAttachedSubnets(read func() ([]net.Addr, error)) (*attachedSubnets, error) {
	a := &attachedSubnets{read: read}
	nets, err := a.load()
	if err != nil {
		return nil, fmt.Errorf("reading this container's subnets: %w", err)
	}
	a.nets, a.at = nets, time.Now()
	return a, nil
}

func (a *attachedSubnets) load() ([]netip.Prefix, error) {
	addrs, err := a.read()
	if err != nil {
		return nil, err
	}
	var out []netip.Prefix
	for _, ad := range addrs {
		ipn, ok := ad.(*net.IPNet)
		if !ok {
			continue
		}
		ip, ok := netip.AddrFromSlice(ipn.IP)
		if !ok {
			continue
		}
		ones, _ := ipn.Mask.Size()
		ip = ip.Unmap()
		if ip.Is4() && ones > 32 {
			ones -= 96
		}
		p, err := ip.Prefix(ones)
		if err != nil {
			continue
		}
		out = append(out, p)
	}
	return out, nil
}

// get returns the current subnets. A failed re-read keeps the last list.
func (a *attachedSubnets) get() []netip.Prefix {
	a.mu.Lock()
	defer a.mu.Unlock()
	if time.Since(a.at) >= attachedTTL {
		if nets, err := a.load(); err == nil {
			a.nets = nets
		}
		a.at = time.Now()
	}
	return a.nets
}

// guardedDial dials addr ("host:port", from the CONNECT target or the plain-HTTP URL) under the
// verdict in ctx. Every address the host resolves to is checked first; one refused address
// refuses the request. Then the addresses are dialed in order, by IP, so nothing re-resolves.
// A dial without a verdict, or with one for another host or port, is refused.
func (s *Server) guardedDial(ctx context.Context, network, addr string) (net.Conn, error) {
	return s.checkedDial(ctx, network, addr, s.netDial)
}

// checkedDial is guardedDial with the dial of a checked "ip:port" given.
func (s *Server) checkedDial(ctx context.Context, network, addr string, dial func(ctx context.Context, network, addr string) (net.Conn, error)) (net.Conn, error) {
	v, ok := verdictFrom(ctx)
	host, portStr, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	port, _ := strconv.Atoi(portStr)
	if !ok || !v.Allowed || v.Host() != normHost(host) || v.Port() != port {
		return nil, &egressRefusal{reason: "no egress decision for " + addr}
	}
	var ips []netip.Addr
	if ip, err := netip.ParseAddr(host); err == nil {
		ips = []netip.Addr{ip}
	} else {
		if ips, err = s.resolve(ctx, host); err != nil {
			return nil, err
		}
		if len(ips) == 0 {
			return nil, fmt.Errorf("no address for %s", host)
		}
	}
	attached := s.attached.get()
	for _, ip := range ips {
		if reason := v.CheckAddr(ip, attached); reason != "" {
			return nil, &egressRefusal{reason: reason, ip: ip}
		}
	}
	var lastErr error
	for i, ip := range ips {
		dctx := ctx
		if dl, ok := ctx.Deadline(); ok && len(ips)-i > 1 {
			// Share what is left between the addresses still to try, as net.Dialer does.
			share := time.Until(dl) / time.Duration(len(ips)-i)
			var cancel context.CancelFunc
			dctx, cancel = context.WithTimeout(ctx, share)
			defer cancel()
		}
		conn, err := dial(dctx, network, net.JoinHostPort(ip.String(), portStr))
		if err == nil {
			return conn, nil
		}
		lastErr = err
		if ctx.Err() != nil {
			break
		}
	}
	return nil, lastErr
}

// defaultResolve resolves with the system resolver.
func defaultResolve(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

// checkedDialer is the network dial of an address guardedDial already checked. Its Control hook
// checks the socket's address once more against the same verdict (defence in depth).
func (s *Server) checkedDialer() *net.Dialer {
	return &net.Dialer{
		Timeout:   15 * time.Second,
		KeepAlive: 30 * time.Second,
		ControlContext: func(ctx context.Context, _, address string, _ syscall.RawConn) error {
			v, ok := verdictFrom(ctx)
			if !ok {
				return errors.New("devc-sbx: no egress decision")
			}
			ap, err := netip.ParseAddrPort(address)
			if err != nil {
				return err
			}
			if reason := v.CheckAddr(ap.Addr(), s.attached.get()); reason != "" {
				return &egressRefusal{reason: reason, ip: ap.Addr()}
			}
			return nil
		},
	}
}
