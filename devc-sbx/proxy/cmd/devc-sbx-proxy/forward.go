package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

const forwardUsage = "usage: devc-sbx-proxy forward --listen-net <cidr>[,<cidr>…] --to <host> LISTEN:TARGET..."

const forwardDialTimeout = 10 * time.Second

// portPair is one LISTEN:TARGET argument.
type portPair struct{ listen, target string }

func parsePortPair(s string) (portPair, error) {
	l, t, ok := strings.Cut(s, ":")
	if ok {
		for _, p := range []string{l, t} {
			if n, err := strconv.Atoi(p); err != nil || n < 1 || n > 65535 {
				ok = false
			}
		}
	}
	if !ok {
		return portPair{}, fmt.Errorf("%q is not LISTEN:TARGET", s)
	}
	return portPair{l, t}, nil
}

// forward is a sandbox's appPort forwarder: raw TCP from this container's addresses in
// --listen-net (the network whose ports Docker publishes) to the sandbox. It listens on no other
// address, so the sandbox cannot connect to it. It reads no policy, credential, CA or state dir.
func forward(args []string, stderr io.Writer) int {
	fs := flag.NewFlagSet("forward", flag.ContinueOnError)
	fs.SetOutput(stderr)
	listenNet := fs.String("listen-net", "", "comma-separated subnets: listen only on this host's addresses in them")
	to := fs.String("to", "", "the host connections go to")
	if err := fs.Parse(args); err != nil || *listenNet == "" || *to == "" || fs.NArg() == 0 {
		fmt.Fprintln(stderr, forwardUsage)
		return 2
	}
	subnets, err := parseSubnets(*listenNet)
	if err != nil || len(subnets) == 0 {
		fmt.Fprintln(stderr, "devc-sbx-proxy: forward: --listen-net: not a list of subnets:", *listenNet)
		return 2
	}
	var pairs []portPair
	for _, a := range fs.Args() {
		p, err := parsePortPair(a)
		if err != nil {
			fmt.Fprintln(stderr, "devc-sbx-proxy: forward:", err)
			return 2
		}
		pairs = append(pairs, p)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	logf := func(format string, a ...any) {
		fmt.Fprintf(stderr, "devc-sbx-proxy: forward: "+format+"\n", a...)
	}
	served := make(chan error, 1)
	for _, p := range pairs {
		addrs, err := subnetListenAddrs(net.JoinHostPort("", p.listen), subnets, net.InterfaceAddrs, listenNetWait)
		if err != nil {
			logf("%v", err)
			return 1
		}
		for _, a := range addrs {
			ln, err := net.Listen("tcp", a)
			if err != nil {
				logf("%v", err)
				return 1
			}
			defer ln.Close()
			target := net.JoinHostPort(*to, p.target)
			logf("%s to %s", ln.Addr(), target)
			go func() {
				err := serveForward(ln, target, logf)
				select {
				case served <- err:
				default:
				}
			}()
		}
	}
	select {
	case <-ctx.Done():
		return 0
	case err := <-served:
		logf("%v", err)
		return 1
	}
}

// serveForward pipes every connection ln accepts to target until ln is closed.
func serveForward(ln net.Listener, target string, logf func(string, ...any)) error {
	for {
		c, err := ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return err
			}
			// Out of descriptors, or a client gone before the accept: neither ends the forwarder.
			logf("accept: %v", err)
			time.Sleep(100 * time.Millisecond)
			continue
		}
		go func() {
			defer c.Close()
			// The name is resolved for every connection: a restarted sandbox has a new address.
			up, err := net.DialTimeout("tcp", target, forwardDialTimeout)
			if err != nil {
				logf("%v (is the server listening on 0.0.0.0?)", err)
				return
			}
			defer up.Close()
			pipe(c.(*net.TCPConn), up.(*net.TCPConn))
		}()
	}
}

// pipe copies both ways until both directions end. An end of data is passed on as a half-close;
// an error closes both connections.
func pipe(a, b *net.TCPConn) {
	var wg sync.WaitGroup
	one := func(dst, src *net.TCPConn) {
		defer wg.Done()
		if _, err := io.Copy(dst, src); err != nil {
			a.Close()
			b.Close()
			return
		}
		dst.CloseWrite() //nolint:errcheck // the peer is gone
	}
	wg.Add(2)
	go one(a, b)
	go one(b, a)
	wg.Wait()
}
