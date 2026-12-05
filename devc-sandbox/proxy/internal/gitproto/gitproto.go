// Package gitproto reads the command section of a git receive-pack request and writes
// receive-pack report-status responses.
package gitproto

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
)

// maxPktData is the largest pkt-line payload (65520 minus the 4-byte length).
const maxPktData = 65516

// Side-band payload limits (one byte of each packet is the channel).
const (
	SidebandMax64k = maxPktData - 1 // side-band-64k
	SidebandMax    = 1000 - 4 - 1   // side-band
)

var oidRe = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

// Command is one "<old> <new> <ref>" line.
type Command struct {
	Old, New, Ref string
}

// Push is the parsed head of a receive-pack request.
type Push struct {
	Commands     []Command
	Capabilities []string
	PushOptions  []string
	// PackOffset is the offset in the (decoded) body where the pack starts. HasPack is false for
	// a push of only deletes.
	PackOffset int64
	HasPack    bool
}

// HasCapability reports whether the client asked for capability c (a bare name, or the name
// before '=').
func (p *Push) HasCapability(c string) bool {
	for _, x := range p.Capabilities {
		if x == c || strings.HasPrefix(x, c+"=") {
			return true
		}
	}
	return false
}

// errFlush is returned by readPkt for a flush-pkt.
var errFlush = errors.New("flush")

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// readPkt reads one pkt-line. It returns errFlush for "0000"; delim (0001) and response-end
// (0002) packets are errors here, since protocol v0/v1 receive-pack does not use them.
func readPkt(r io.Reader) ([]byte, error) {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		if err == io.EOF {
			return nil, io.ErrUnexpectedEOF
		}
		return nil, err
	}
	n, err := strconv.ParseUint(string(hdr[:]), 16, 16)
	if err != nil {
		return nil, fmt.Errorf("bad pkt-line length %q", hdr[:])
	}
	switch {
	case n == 0:
		return nil, errFlush
	case n < 4:
		return nil, fmt.Errorf("unexpected special packet %04x", n)
	case n-4 > maxPktData:
		return nil, fmt.Errorf("pkt-line too long (%d)", n)
	}
	buf := make([]byte, n-4)
	if _, err := io.ReadFull(r, buf); err != nil {
		return nil, io.ErrUnexpectedEOF
	}
	return buf, nil
}

// ParsePush reads the command section of a (decoded) receive-pack request body: optional
// "shallow" lines, the commands (the first carrying "\0<capabilities>"), a flush-pkt, then
// push-options up to a flush-pkt when the client asked for them. It stops where the pack
// begins and does not read the pack.
func ParsePush(r io.Reader) (*Push, error) {
	// The count is of bytes readPkt consumed, so it is exact even when r is buffered.
	cr := &countingReader{r: r}
	p := &Push{}
	first := true
	for {
		line, err := readPkt(cr)
		if err == errFlush {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("reading push commands: %w", err)
		}
		if first {
			if bytes.HasPrefix(line, []byte("push-cert")) {
				return nil, errors.New("signed pushes are not supported")
			}
		}
		if bytes.HasPrefix(line, []byte("shallow ")) {
			continue
		}
		if first {
			if i := bytes.IndexByte(line, 0); i >= 0 {
				p.Capabilities = strings.Fields(string(line[i+1:]))
				line = line[:i]
			}
			first = false
		}
		s := strings.TrimSuffix(string(line), "\n")
		f := strings.SplitN(s, " ", 3)
		if len(f) != 3 || !oidRe.MatchString(f[0]) || !oidRe.MatchString(f[1]) || f[2] == "" {
			return nil, fmt.Errorf("bad push command %q", truncate(s, 120))
		}
		p.Commands = append(p.Commands, Command{Old: f[0], New: f[1], Ref: f[2]})
	}
	if len(p.Commands) == 0 {
		return nil, errors.New("push has no commands")
	}
	if p.HasCapability("push-options") {
		for {
			line, err := readPkt(cr)
			if err == errFlush {
				break
			}
			if err != nil {
				return nil, fmt.Errorf("reading push options: %w", err)
			}
			p.PushOptions = append(p.PushOptions, strings.TrimSuffix(string(line), "\n"))
		}
	}
	p.PackOffset = cr.n
	for _, c := range p.Commands {
		if strings.Trim(c.New, "0") != "" {
			p.HasPack = true
			break
		}
	}
	return p, nil
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n] + "…"
	}
	return s
}

// Pkt encodes one pkt-line.
func Pkt(data []byte) []byte {
	out := make([]byte, 0, len(data)+4)
	out = fmt.Appendf(out, "%04x", len(data)+4)
	return append(out, data...)
}

// Flush is the flush-pkt.
var Flush = []byte("0000")

// RefStatus is one line of the report: Reason empty means "ok".
type RefStatus struct {
	Ref    string
	Reason string
}

// Report encodes a receive-pack report-status response for a push the proxy refused itself:
// "unpack ok", then "ng <ref> <reason>" per command (or "ok <ref>" when Reason is empty). With
// sideband > 0 (the payload limit of the side-band the client asked for), the report goes on
// channel 1 and messages (one per line) on channel 2, before it. Without side-band, messages are
// dropped (git has nowhere to show them).
func Report(statuses []RefStatus, messages []string, sideband int, reportStatus bool) []byte {
	var report bytes.Buffer
	if reportStatus {
		report.Write(Pkt([]byte("unpack ok\n")))
		for _, s := range statuses {
			if s.Reason == "" {
				report.Write(Pkt([]byte("ok " + s.Ref + "\n")))
			} else {
				report.Write(Pkt([]byte("ng " + s.Ref + " " + oneLine(s.Reason) + "\n")))
			}
		}
		report.Write(Flush)
	}
	if sideband <= 0 {
		return report.Bytes()
	}
	var out bytes.Buffer
	for _, m := range messages {
		msg := []byte(oneLine(m) + "\n")
		for len(msg) > 0 {
			n := min(len(msg), sideband)
			out.Write(Pkt(append([]byte{2}, msg[:n]...)))
			msg = msg[n:]
		}
	}
	b := report.Bytes()
	for len(b) > 0 {
		n := min(len(b), sideband)
		out.Write(Pkt(append([]byte{1}, b[:n]...)))
		b = b[n:]
	}
	out.Write(Flush)
	return out.Bytes()
}

func oneLine(s string) string {
	return strings.NewReplacer("\n", " ", "\r", " ", "\x00", " ").Replace(s)
}
