package main

import (
	"bytes"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func startForward(t *testing.T, target string) *net.TCPAddr {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go serveForward(ln, target, func(string, ...any) {}) //nolint:errcheck // ends with ln
	return ln.Addr().(*net.TCPAddr)
}

func dialForward(t *testing.T, a *net.TCPAddr) *net.TCPConn {
	t.Helper()
	c, err := net.DialTCP("tcp", nil, a)
	if err != nil {
		t.Fatal(err)
	}
	c.SetDeadline(time.Now().Add(5 * time.Second)) //nolint:errcheck
	t.Cleanup(func() { c.Close() })
	return c
}

// The server answers only after the client's end of data, so this passes only if a half-close
// crosses the forwarder and the other direction stays open.
func TestForwardHalfClose(t *testing.T) {
	srv, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	go func() {
		for {
			c, err := srv.Accept()
			if err != nil {
				return
			}
			go func() {
				defer c.Close()
				b, _ := io.ReadAll(c)
				c.Write([]byte("got " + string(b))) //nolint:errcheck
			}()
		}
	}()
	c := dialForward(t, startForward(t, srv.Addr().String()))
	if _, err := c.Write([]byte("hello")); err != nil {
		t.Fatal(err)
	}
	if err := c.CloseWrite(); err != nil {
		t.Fatal(err)
	}
	b, err := io.ReadAll(c)
	if err != nil || string(b) != "got hello" {
		t.Fatalf("got %q, %v", b, err)
	}
}

func TestForwardTargetDownThenUp(t *testing.T) {
	hold, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	target := hold.Addr().String()
	hold.Close()
	a := startForward(t, target)
	if b, _ := io.ReadAll(dialForward(t, a)); len(b) != 0 {
		t.Fatalf("data from no server: %q", b)
	}
	srv, err := net.Listen("tcp", target)
	if err != nil {
		t.Skip("the port was taken meanwhile:", err)
	}
	defer srv.Close()
	go func() {
		if c, err := srv.Accept(); err == nil {
			c.Write([]byte("up")) //nolint:errcheck
			c.Close()
		}
	}()
	if b, err := io.ReadAll(dialForward(t, a)); err != nil || string(b) != "up" {
		t.Fatalf("got %q, %v", b, err)
	}
}

func TestForwardArguments(t *testing.T) {
	for _, args := range [][]string{
		{},
		{"--to", "x", "1:2"},
		{"--listen-net", "10.0.0.0/8", "1:2"},
		{"--listen-net", "10.0.0.0/8", "--to", "x"},
		{"--listen-net", "nope", "--to", "x", "1:2"},
		{"--listen-net", ",", "--to", "x", "1:2"},
		{"--listen-net", "10.0.0.0/8", "--to", "x", "1"},
		{"--listen-net", "10.0.0.0/8", "--to", "x", "0:2"},
		{"--listen-net", "10.0.0.0/8", "--to", "x", "1:65536"},
		{"--listen-net", "10.0.0.0/8", "--to", "x", "1:2:3"},
	} {
		var stderr bytes.Buffer
		if code := forward(args, &stderr); code != 2 || !strings.Contains(stderr.String(), "forward") {
			t.Errorf("%q: exit %d, %q", args, code, stderr.String())
		}
	}
}
