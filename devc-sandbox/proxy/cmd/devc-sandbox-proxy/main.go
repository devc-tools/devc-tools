// Command devc-sandbox-proxy is devc-sandbox's credential-injecting GitHub proxy.
//
//	devc-sandbox-proxy --policy <file> --state-dir <dir> [--listen :3128] [--credential-file <file>]
//	devc-sandbox-proxy ca-cert --state-dir <dir>
//	devc-sandbox-proxy version
package main

import (
	"bufio"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/devc-tools/devc-tools/devc-sandbox/proxy/internal/ca"
	"github.com/devc-tools/devc-tools/devc-sandbox/proxy/internal/policy"
	"github.com/devc-tools/devc-tools/devc-sandbox/proxy/internal/proxy"
)

// version is set at build time with -ldflags "-X main.version=…".
var version = "dev"

const (
	defaultStateDir   = "/var/lib/devc-sandbox"
	defaultCredential = "/run/devc-sandbox/github-token"
	shutdownGrace     = 30 * time.Second
	pollInterval      = 2 * time.Second
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	if len(args) > 0 {
		switch args[0] {
		case "version":
			fmt.Println("devc-sandbox-proxy " + version)
			return 0
		case "ca-cert":
			return caCert(args[1:])
		}
	}
	return serve(args)
}

func caCert(args []string) int {
	fs := flag.NewFlagSet("ca-cert", flag.ContinueOnError)
	stateDir := fs.String("state-dir", defaultStateDir, "state dir holding ca/")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 {
		fmt.Fprintln(os.Stderr, "usage: devc-sandbox-proxy ca-cert --state-dir <dir>")
		return 2
	}
	c, err := ca.LoadOrCreate(*stateDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sandbox-proxy: CA:", err)
		return 1
	}
	os.Stdout.Write(c.CertPEM) //nolint:errcheck // stdout gone
	return 0
}

func serve(args []string) int {
	fs := flag.NewFlagSet("devc-sandbox-proxy", flag.ContinueOnError)
	policyPath := fs.String("policy", "", "resolved policy file (policy.json)")
	stateDir := fs.String("state-dir", defaultStateDir, "state dir: CA and check clones")
	listen := fs.String("listen", ":3128", "listen address")
	credPath := fs.String("credential-file", defaultCredential, "file holding the GitHub token")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *policyPath == "" || fs.NArg() > 0 {
		fmt.Fprintln(os.Stderr, "usage: devc-sandbox-proxy --policy <file> --state-dir <dir> [--listen :3128] [--credential-file <file>]")
		return 2
	}

	pol, err := policy.Load(*policyPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sandbox-proxy:", err)
		return 2
	}
	token, terr := readCredential(*credPath)
	c, err := ca.LoadOrCreate(*stateDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sandbox-proxy: CA:", err)
		return 1
	}
	srv, err := proxy.New(proxy.Options{Policy: pol, Token: token, CA: c, StateDir: *stateDir})
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sandbox-proxy:", err)
		return 1
	}
	if terr != nil {
		srv.LogEvent("credential", terr.Error())
	}

	ln, err := net.Listen("tcp", *listen)
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sandbox-proxy:", err)
		return 1
	}
	hs := &http.Server{Handler: srv, ReadHeaderTimeout: 60 * time.Second}
	srv.LogEvent("start", "devc-sandbox-proxy "+version+" listening on "+ln.Addr().String())

	reload := func(why string) {
		p, err := policy.Load(*policyPath)
		if err != nil {
			srv.LogEvent("reload", why+": policy kept: "+err.Error())
			return
		}
		tok, err := readCredential(*credPath)
		if err != nil {
			srv.LogEvent("reload", why+": "+err.Error())
		}
		srv.SetPolicy(p, tok)
		srv.LogEvent("reload", why+": policy loaded")
	}

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go watch(ctx, []string{*policyPath, *credPath}, func() { reload("file changed") })

	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGHUP, syscall.SIGTERM, syscall.SIGINT)
	served := make(chan error, 1)
	go func() { served <- hs.Serve(ln) }()
	for {
		select {
		case err := <-served:
			fmt.Fprintln(os.Stderr, "devc-sandbox-proxy:", err)
			return 1
		case sig := <-sigs:
			if sig == syscall.SIGHUP {
				reload("SIGHUP")
				continue
			}
			srv.LogEvent("stop", sig.String())
			sctx, cancel := context.WithTimeout(context.Background(), shutdownGrace)
			hs.Shutdown(sctx)  //nolint:errcheck // bounded by sctx
			srv.Shutdown(sctx) //nolint:errcheck // bounded by sctx
			cancel()
			return 0
		}
	}
}

// readCredential reads the token: the first line of the file, trimmed. The token itself never
// appears in an error.
func readCredential(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "", fmt.Errorf("no credential file at %s; injection is refused", path)
		}
		return "", fmt.Errorf("could not read the credential file %s", path)
	}
	defer f.Close()
	line, err := bufio.NewReader(io.LimitReader(f, 64<<10)).ReadString('\n')
	if err != nil && err != io.EOF {
		return "", fmt.Errorf("could not read the credential file %s", path)
	}
	tok := strings.TrimSpace(line)
	if tok == "" {
		return "", fmt.Errorf("the credential file %s is empty; injection is refused", path)
	}
	return tok, nil
}

// watch calls changed when any of the files' size, mode or modification time changes.
func watch(ctx context.Context, paths []string, changed func()) {
	stamp := func() string {
		var b strings.Builder
		for _, p := range paths {
			if fi, err := os.Stat(p); err == nil {
				fmt.Fprintf(&b, "%d %d %v|", fi.Size(), fi.ModTime().UnixNano(), fi.Mode())
			} else {
				b.WriteString("-|")
			}
		}
		return b.String()
	}
	last := stamp()
	t := time.NewTicker(pollInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if cur := stamp(); cur != last {
				last = cur
				changed()
			}
		}
	}
}
