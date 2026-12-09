package policy

import (
	"fmt"
	"net"
	"net/netip"
	"regexp"
	"strconv"
	"strings"
)

// Egress private values.
const (
	PrivateDeny  = "deny"
	PrivateAllow = "allow"
)

var (
	// entryRe is one egress.allow or egress.deny entry: a host (lower-case name, exact or
	// *.suffix, an IPv4 literal, or a bracketed IPv6 literal) and an optional port.
	entryRe = regexp.MustCompile(`^(` + hostPattern + `|\[[0-9a-f:.]+\])(?::(` + portPattern + `))?$`)

	hostPattern = `(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?`
	portPattern = `[1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]`

	// The GitHub download hosts an allowlist always lets through.
	gitHubDownloadHosts = map[string]bool{
		"objects.githubusercontent.com": true,
		"codeload.github.com":           true,
		"raw.githubusercontent.com":     true,
	}
	// The hosts the proxy intercepts; egress.deny may not name them.
	interceptedHosts = map[string]bool{"github.com": true, "api.github.com": true, "uploads.github.com": true}
)

// hostEntry is a parsed egress.allow or egress.deny entry.
type hostEntry struct {
	raw      string
	host     string     // the name, or the IP literal without brackets
	ip       netip.Addr // valid for an IP literal
	wildcard bool       // host is "*.suffix"; suffix is host without the "*"
	port     int        // 0: every port
}

func parseEntry(s string) (hostEntry, error) {
	m := entryRe.FindStringSubmatch(s)
	if m == nil {
		return hostEntry{}, fmt.Errorf("%q: want a lower-case host name or *.suffix, an IPv4 address or a bracketed IPv6 address, optionally with :port (1-65535)", s)
	}
	e := hostEntry{raw: s, host: m[1]}
	if m[2] != "" {
		e.port, _ = strconv.Atoi(m[2])
	}
	if strings.HasPrefix(e.host, "[") {
		e.host = strings.Trim(e.host, "[]")
		ip, err := netip.ParseAddr(e.host)
		if err != nil || !ip.Is6() || ip.Zone() != "" {
			return hostEntry{}, fmt.Errorf("%q: %q is not an IPv6 address", s, e.host)
		}
		e.ip = ip
		return e, nil
	}
	if ip, err := netip.ParseAddr(e.host); err == nil && ip.Is4() {
		e.ip = ip
	}
	e.wildcard = strings.HasPrefix(e.host, "*.")
	return e, nil
}

// matches reports whether the entry covers host (lower-case, no brackets) on port.
func (e hostEntry) matches(host string, port int) bool {
	if e.port != 0 && e.port != port {
		return false
	}
	if e.ip.IsValid() {
		ip, err := netip.ParseAddr(host)
		return err == nil && ip.WithZone("").Unmap() == e.ip.Unmap()
	}
	if e.wildcard {
		suffix := e.host[1:]
		return strings.HasSuffix(host, suffix) && len(host) > len(suffix)
	}
	return host == e.host
}

// exception reports whether the entry is a private-address exception: an exact host with a port.
func (e hostEntry) exception() bool { return !e.wildcard && e.port != 0 }

func parseEntries(list []string, key string) ([]hostEntry, error) {
	out := make([]hostEntry, 0, len(list))
	for i, s := range list {
		e, err := parseEntry(s)
		if err != nil {
			return nil, fmt.Errorf("%s[%d] %w", key, i, err)
		}
		out = append(out, e)
	}
	return out, nil
}

// validateEgress checks and defaults the egress object.
func (p *Policy) validateEgress() error {
	eg := &p.Egress
	switch eg.Mode {
	case "":
		eg.Mode = EgressOpen
	case EgressOpen, EgressAllowlist:
	default:
		return fmt.Errorf("egress.mode %q: want %q or %q", eg.Mode, EgressOpen, EgressAllowlist)
	}
	switch eg.Private {
	case "":
		eg.Private = PrivateDeny
	case PrivateDeny, PrivateAllow:
	default:
		return fmt.Errorf("egress.private %q: want %q or %q", eg.Private, PrivateDeny, PrivateAllow)
	}
	if eg.Allow == nil {
		eg.Allow = []string{}
	}
	if eg.Deny == nil {
		eg.Deny = []string{}
	}
	var err error
	if eg.allow, err = parseEntries(eg.Allow, "egress.allow"); err != nil {
		return err
	}
	if eg.deny, err = parseEntries(eg.Deny, "egress.deny"); err != nil {
		return err
	}
	for i, e := range eg.deny {
		if !e.wildcard && interceptedHosts[e.host] {
			return fmt.Errorf("egress.deny[%d] %q: %s is governed by the repo rules, never by egress", i, e.raw, e.host)
		}
	}
	return nil
}

// EgressVerdict is the decision on a tunnel or plain-HTTP request before dialing (steps 1-3 of
// the egress order). When Allowed, the dial-time check (CheckAddr) still applies.
type EgressVerdict struct {
	Allowed bool
	// PrivateOK: private addresses may be dialed (egress.private is "allow", or an exception
	// matched). The always-refused classes stay refused.
	PrivateOK bool
	// Reason is the refusal reason (without ReasonPrefix) when not Allowed.
	Reason string

	host string
	port int
	// near: an allow entry covers the request but is not an exception (wildcard or no port).
	near bool
}

// DecideEgress decides a request to host (lower-case, no trailing dot, IPv6 without brackets) on port.
// CONNECTs to the hosts the proxy intercepts (GitHub's, and the credentials entries') are not
// judged here; plain HTTP to them is, and an allowlist lets it through. The credentials handler
// asks it for an entry's host too, for the address check of its upstream dial.
func (p *Policy) DecideEgress(host string, port int) EgressVerdict {
	v := EgressVerdict{host: host, port: port}
	eg := &p.Egress
	for _, e := range eg.deny {
		if e.matches(host, port) {
			v.Reason = host + " is in egress.deny"
			return v
		}
	}
	listed := false
	exception := false
	for _, e := range eg.allow {
		if !e.matches(host, port) {
			continue
		}
		listed = true
		if e.exception() {
			exception = true
		} else {
			v.near = true
		}
	}
	if exception {
		v.near = false
	}
	if eg.Mode == EgressAllowlist && !listed && !gitHubDownloadHosts[host] && !interceptedHosts[host] && !p.isCredentialHost(host) {
		v.Reason = host + " is not in the sandbox's egress allowlist"
		return v
	}
	if isLoopbackName(host) {
		v.Reason = host + " is this machine (a loopback name), which is never allowed"
		return v
	}
	v.PrivateOK = eg.Private == PrivateAllow || exception
	if !v.PrivateOK && isDockerHostName(host) {
		v.Reason = host + " is the Docker host or this machine; add " + v.hint() + " to egress.allow to open it" + v.nearNote()
		return v
	}
	v.Allowed = true
	return v
}

func isLoopbackName(h string) bool { return h == "localhost" || strings.HasSuffix(h, ".localhost") }

func isDockerHostName(h string) bool {
	return h == "docker.internal" || strings.HasSuffix(h, ".docker.internal")
}

// hint is the exception entry that would open the request: "host:port", quoted.
func (v EgressVerdict) hint() string {
	return strconv.Quote(net.JoinHostPort(v.host, strconv.Itoa(v.port)))
}

func (v EgressVerdict) nearNote() string {
	if v.near {
		return ` (only an exact "host:port" entry opens a private address)`
	}
	return ""
}

// CheckAddr is the dial-time step: whether ip, an address the request's host resolved to (or the
// host itself), may be dialed. It returns "" when it may, else the refusal reason (without
// ReasonPrefix). attached are the subnets of the proxy's own interfaces.
func (v EgressVerdict) CheckAddr(ip netip.Addr, attached []netip.Prefix) string {
	c := AddrClass(ip, attached)
	if c == Public {
		return ""
	}
	what := v.host + " resolves to " + ip.String() + ", "
	if lit, err := netip.ParseAddr(v.host); err == nil && lit.WithZone("") == ip.WithZone("") {
		what = ip.String() + " is "
	}
	what += article(c.String()) + " " + c.String() + " address"
	if c.Always() {
		return what + ", which is never allowed"
	}
	if v.PrivateOK {
		return ""
	}
	return what + "; add " + v.hint() + ` to egress.allow to open it` + v.nearNote()
}

func article(word string) string {
	if word != "" && strings.ContainsRune("aeiouAEIOU", rune(word[0])) {
		return "an"
	}
	return "a"
}

// Class is an address class for the egress check.
type Class int

// Address classes. Public is dialed; the always-refused classes never are; the private ones
// only under egress.private "allow" or an exception.
const (
	Public Class = iota
	// Always refused.
	Loopback
	Unspecified
	Multicast
	Broadcast
	// Private.
	PrivateNetwork // 10/8, 172.16/12, 192.168/16, 64:ff9b:1::/48
	LinkLocal      // 169.254/16, fe80::/10
	CGNAT          // 100.64/10
	UniqueLocal    // fc00::/7
	DockerNetwork  // a subnet of an interface the proxy is attached to
)

func (c Class) String() string {
	switch c {
	case Public:
		return "public"
	case Loopback:
		return "loopback"
	case Unspecified:
		return "unspecified (this network)"
	case Multicast:
		return "multicast"
	case Broadcast:
		return "broadcast"
	case PrivateNetwork:
		return "private network"
	case LinkLocal:
		return "link-local"
	case CGNAT:
		return "carrier-grade NAT"
	case UniqueLocal:
		return "IPv6 unique local"
	case DockerNetwork:
		return "Docker network"
	}
	return "unknown"
}

// Always reports whether the class is refused whatever the policy says.
func (c Class) Always() bool { return c >= Loopback && c <= Broadcast }

// Private reports whether the class is refused under egress.private "deny" without an exception.
func (c Class) Private() bool { return c >= PrivateNetwork }

var (
	thisNet4   = netip.MustParsePrefix("0.0.0.0/8")
	loop4      = netip.MustParsePrefix("127.0.0.0/8")
	multi4     = netip.MustParsePrefix("224.0.0.0/4")
	bcast4     = netip.MustParseAddr("255.255.255.255")
	rfc1918    = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8"), netip.MustParsePrefix("172.16.0.0/12"), netip.MustParsePrefix("192.168.0.0/16")}
	linkLocal4 = netip.MustParsePrefix("169.254.0.0/16")
	cgnat      = netip.MustParsePrefix("100.64.0.0/10")
	ula        = netip.MustParsePrefix("fc00::/7")
	linkLocal6 = netip.MustParsePrefix("fe80::/10")
	multi6     = netip.MustParsePrefix("ff00::/8")
	compat     = netip.MustParsePrefix("::/96")
	nat64      = netip.MustParsePrefix("64:ff9b::/96")
	nat64Local = netip.MustParsePrefix("64:ff9b:1::/48")
)

// AddrClass classes an address. IPv4-mapped, IPv4-compatible and NAT64 (64:ff9b::/96) IPv6
// addresses are classed by their embedded IPv4 address. attached are the proxy's own subnets.
func AddrClass(ip netip.Addr, attached []netip.Prefix) Class {
	ip = ip.WithZone("")
	if !ip.IsValid() {
		return Unspecified
	}
	if ip.Is6() {
		switch {
		case ip.IsLoopback():
			return Loopback
		case ip.IsUnspecified():
			return Unspecified
		case ip.Is4In6():
			return AddrClass(ip.Unmap(), attached)
		case compat.Contains(ip), nat64.Contains(ip):
			b := ip.As16()
			return AddrClass(netip.AddrFrom4([4]byte{b[12], b[13], b[14], b[15]}), attached)
		case multi6.Contains(ip):
			return Multicast
		}
		if inAny(ip, attached) {
			return DockerNetwork
		}
		switch {
		case linkLocal6.Contains(ip):
			return LinkLocal
		case ula.Contains(ip):
			return UniqueLocal
		case nat64Local.Contains(ip):
			return PrivateNetwork
		}
		return Public
	}
	switch {
	case loop4.Contains(ip):
		return Loopback
	case thisNet4.Contains(ip):
		return Unspecified
	case multi4.Contains(ip):
		return Multicast
	case ip == bcast4:
		return Broadcast
	}
	if inAny(ip, attached) {
		return DockerNetwork
	}
	switch {
	case inAny(ip, rfc1918):
		return PrivateNetwork
	case linkLocal4.Contains(ip):
		return LinkLocal
	case cgnat.Contains(ip):
		return CGNAT
	}
	return Public
}

func inAny(ip netip.Addr, ps []netip.Prefix) bool {
	for _, p := range ps {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// Host is the request's host the verdict was made for.
func (v EgressVerdict) Host() string { return v.host }

// Port is the request's port the verdict was made for.
func (v EgressVerdict) Port() int { return v.port }

// Exceptions are the egress.allow entries that are also private-address exceptions (an exact
// host with a port), as written.
func (e *Egress) Exceptions() []string {
	out := []string{}
	for _, h := range e.allow {
		if h.exception() {
			out = append(out, h.raw)
		}
	}
	return out
}
