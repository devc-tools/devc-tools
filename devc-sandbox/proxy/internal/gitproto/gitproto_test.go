package gitproto

import (
	"bytes"
	"compress/gzip"
	"io"
	"strings"
	"testing"
)

var (
	a = strings.Repeat("a", 40)
	b = strings.Repeat("b", 40)
	z = strings.Repeat("0", 40)
)

func body(lines []string, opts []string, pack []byte) []byte {
	var buf bytes.Buffer
	for _, l := range lines {
		buf.Write(Pkt([]byte(l)))
	}
	buf.Write(Flush)
	if opts != nil {
		for _, o := range opts {
			buf.Write(Pkt([]byte(o + "\n")))
		}
		buf.Write(Flush)
	}
	buf.Write(pack)
	return buf.Bytes()
}

func TestParsePush(t *testing.T) {
	pack := []byte("PACK\x00\x00\x00\x02rest")
	raw := body([]string{
		a + " " + b + " refs/heads/main\x00report-status side-band-64k push-options agent=git/2.56\n",
		z + " " + b + " refs/tags/v1\n",
	}, []string{"ci.skip", "x=y"}, pack)

	for name, rd := range map[string]func() io.Reader{
		"plain": func() io.Reader { return bytes.NewReader(raw) },
		"gzip": func() io.Reader {
			var gz bytes.Buffer
			w := gzip.NewWriter(&gz)
			w.Write(raw)
			w.Close()
			r, err := gzip.NewReader(&gz)
			if err != nil {
				t.Fatal(err)
			}
			return r
		},
	} {
		t.Run(name, func(t *testing.T) {
			p, err := ParsePush(rd())
			if err != nil {
				t.Fatal(err)
			}
			if len(p.Commands) != 2 || p.Commands[0] != (Command{a, b, "refs/heads/main"}) || p.Commands[1].Ref != "refs/tags/v1" {
				t.Errorf("commands: %+v", p.Commands)
			}
			if !p.HasCapability("side-band-64k") || !p.HasCapability("agent") || p.HasCapability("side-band") {
				t.Errorf("capabilities: %v", p.Capabilities)
			}
			if strings.Join(p.PushOptions, ",") != "ci.skip,x=y" {
				t.Errorf("push options: %v", p.PushOptions)
			}
			if !p.HasPack || !bytes.Equal(raw[p.PackOffset:], pack) {
				t.Errorf("pack offset %d wrong", p.PackOffset)
			}
		})
	}
}

func TestParsePushDeleteOnlyAndShallow(t *testing.T) {
	raw := body([]string{
		"shallow " + a + "\n",
		a + " " + z + " refs/heads/gone\x00report-status\n",
	}, nil, nil)
	p, err := ParsePush(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Commands) != 1 || p.Commands[0].Ref != "refs/heads/gone" || p.HasPack || p.PackOffset != int64(len(raw)) {
		t.Errorf("got %+v", p)
	}
	if !p.HasCapability("report-status") {
		t.Errorf("capabilities: %v", p.Capabilities)
	}
}

func TestParsePushErrors(t *testing.T) {
	for name, raw := range map[string][]byte{
		"empty":       nil,
		"no commands": Flush,
		"bad oid":     body([]string{"xyz " + b + " refs/heads/x\n"}, nil, nil),
		"no ref":      body([]string{a + " " + b + "\n"}, nil, nil),
		"truncated":   []byte("00ffabc"),
		"bad length":  []byte("zzzz"),
		"push-cert":   body([]string{"push-cert\x00report-status\n"}, nil, nil),
		"no flush":    Pkt([]byte(a + " " + b + " refs/heads/x\n")),
	} {
		if _, err := ParsePush(bytes.NewReader(raw)); err == nil {
			t.Errorf("%s: parsed, want an error", name)
		}
	}
}

// readPkts splits a pkt-line stream into payloads, "" for a flush.
func readPkts(t *testing.T, b []byte) []string {
	t.Helper()
	var out []string
	r := bytes.NewReader(b)
	for r.Len() > 0 {
		p, err := readPkt(r)
		if err == errFlush {
			out = append(out, "")
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, string(p))
	}
	return out
}

func TestReport(t *testing.T) {
	st := []RefStatus{{Ref: "refs/heads/a", Reason: "devc-sandbox: no\nnewline"}, {Ref: "refs/heads/b"}}

	plain := readPkts(t, Report(st, []string{"msg"}, 0, true))
	want := []string{"unpack ok\n", "ng refs/heads/a devc-sandbox: no newline\n", "ok refs/heads/b\n", ""}
	if strings.Join(plain, "|") != strings.Join(want, "|") {
		t.Errorf("plain report: %q", plain)
	}

	sb := readPkts(t, Report(st, []string{"devc-sandbox: why"}, SidebandMax64k, true))
	if len(sb) != 3 || sb[0] != "\x02devc-sandbox: why\n" || sb[1][0] != 1 || sb[2] != "" {
		t.Fatalf("side-band report: %q", sb)
	}
	inner := readPkts(t, []byte(sb[1][1:]))
	if strings.Join(inner, "|") != strings.Join(want, "|") {
		t.Errorf("side-band inner report: %q", inner)
	}

	// Small side-band packets split the report and the messages.
	long := strings.Repeat("x", 2500)
	small := readPkts(t, Report([]RefStatus{{Ref: "r", Reason: long}}, []string{long}, SidebandMax, true))
	var ch1, ch2 bytes.Buffer
	for _, p := range small {
		if p == "" {
			continue
		}
		if len(p) > SidebandMax+1 {
			t.Errorf("packet of %d bytes", len(p))
		}
		switch p[0] {
		case 1:
			ch1.WriteString(p[1:])
		case 2:
			ch2.WriteString(p[1:])
		}
	}
	if ch2.String() != long+"\n" {
		t.Errorf("channel 2 lost data")
	}
	if got := readPkts(t, ch1.Bytes()); len(got) != 3 || got[1] != "ng r "+long+"\n" {
		t.Errorf("channel 1 report wrong")
	}

	// Without report-status, only the side-band messages are sent.
	if got := readPkts(t, Report(st, []string{"m"}, SidebandMax64k, false)); len(got) != 2 || got[0] != "\x02m\n" {
		t.Errorf("no report-status: %q", got)
	}
}
