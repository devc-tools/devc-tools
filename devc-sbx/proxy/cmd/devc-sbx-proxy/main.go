// Command devc-sbx-proxy is devc-sbx's credential-injecting proxy (GitHub and the policy's
// service credentials).
//
//	devc-sbx-proxy --policy <file> --state-dir <dir> [--listen :3128] [--listen-net <cidr>[,<cidr>…]] [--credential-file <file>]
//	  [--service-credentials-dir <dir>] [--capture-github-api]
//	devc-sbx-proxy ca-cert --state-dir <dir>
//	devc-sbx-proxy rules (--policy <file> | --policy-json <document>) [--allow-missing-params]
//	devc-sbx-proxy forward --listen-net <cidr>[,<cidr>…] --to <host> LISTEN:TARGET...
//	devc-sbx-proxy version
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ca"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/proxy"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ruleset"
)

// version is set at build time with -ldflags "-X main.version=…".
var version = "dev"

const (
	defaultStateDir   = "/var/lib/devc-sbx"
	defaultCredential = "/run/devc-sbx/github-token"
	defaultServices   = "/run/devc-sbx/services"
	shutdownGrace     = 30 * time.Second
	pollInterval      = 2 * time.Second
	// How long --listen-net waits for an address in its subnets to appear.
	listenNetWait = 10 * time.Second
)

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(args []string) int {
	if len(args) > 0 {
		switch args[0] {
		case "version":
			fmt.Println("devc-sbx-proxy " + version)
			return 0
		case "ca-cert":
			return caCert(args[1:])
		case "rules":
			return rules(args[1:], os.Stdout, os.Stderr)
		case "forward":
			return forward(args[1:], os.Stderr)
		}
	}
	return serve(args)
}

func caCert(args []string) int {
	fs := flag.NewFlagSet("ca-cert", flag.ContinueOnError)
	stateDir := fs.String("state-dir", defaultStateDir, "state dir holding ca/")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 {
		fmt.Fprintln(os.Stderr, "usage: devc-sbx-proxy ca-cert --state-dir <dir>")
		return 2
	}
	c, err := ca.LoadOrCreate(*stateDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sbx-proxy: CA:", err)
		return 1
	}
	os.Stdout.Write(c.CertPEM) //nolint:errcheck // stdout gone
	return 0
}

// rules prints the ruleset a policy gives (ruleset.Build) as JSON: what devc-sbx policy shows.
// The policy is a file (a running proxy's own) or the document itself (--policy-json: the CLI
// runs the image with no mount). It loads the policy as serve does (an invalid one: exit 2, the
// same message), listens on nothing, reads no credential and calls nothing.
func rules(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("rules", flag.ContinueOnError)
	fs.SetOutput(stderr)
	policyPath := fs.String("policy", "", "resolved policy file (policy.json)")
	policyJSON := fs.String("policy-json", "", "the resolved policy document itself")
	allowMissing := fs.Bool("allow-missing-params", false, "a catalog-backed entry may leave out params")
	if err := fs.Parse(args); err != nil || fs.NArg() > 0 || (*policyPath == "") == (*policyJSON == "") {
		fmt.Fprintln(stderr, "usage: devc-sbx-proxy rules (--policy <file> | --policy-json <document>) [--allow-missing-params]")
		return 2
	}
	b := []byte(*policyJSON)
	if *policyPath != "" {
		var err error
		if b, err = os.ReadFile(*policyPath); err != nil {
			fmt.Fprintln(stderr, "devc-sbx-proxy:", err)
			return 2
		}
	}
	p, err := policy.ParseWith(b, policy.Options{AllowMissingParams: *allowMissing})
	if err != nil {
		fmt.Fprintln(stderr, "devc-sbx-proxy:", err)
		return 2
	}
	enc := json.NewEncoder(stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(ruleset.Build(p)); err != nil {
		fmt.Fprintln(stderr, "devc-sbx-proxy:", err)
		return 1
	}
	return 0
}

func serve(args []string) int {
	fs := flag.NewFlagSet("devc-sbx-proxy", flag.ContinueOnError)
	policyPath := fs.String("policy", "", "resolved policy file (policy.json)")
	stateDir := fs.String("state-dir", defaultStateDir, "state dir: CA and check clones")
	listen := fs.String("listen", ":3128", "listen address")
	listenNet := fs.String("listen-net", "", "comma-separated subnets: listen only on this host's addresses in them, on --listen's port")
	credPath := fs.String("credential-file", defaultCredential, "file holding the GitHub token")
	svcDir := fs.String("service-credentials-dir", defaultServices, "dir holding one file per credentials entry, named by its service")
	capture := fs.Bool("capture-github-api", false, "the GitHub API capture pass only: forward every api.github.com and uploads.github.com request with the real token, no rule applied, and log each")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *policyPath == "" || fs.NArg() > 0 {
		fmt.Fprintln(os.Stderr, "usage: devc-sbx-proxy --policy <file> --state-dir <dir> [--listen :3128] [--listen-net <cidr>[,<cidr>…]] [--credential-file <file>] [--service-credentials-dir <dir>] [--capture-github-api]")
		return 2
	}
	subnets, err := parseSubnets(*listenNet)
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sbx-proxy: --listen-net:", err)
		return 2
	}

	pol, err := policy.Load(*policyPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sbx-proxy:", err)
		return 2
	}
	token, terr := readCredential(*credPath)
	creds, cerrs := readServiceCredentials(pol, *svcDir)
	c, err := ca.LoadOrCreate(*stateDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sbx-proxy: CA:", err)
		return 1
	}
	srv, err := proxy.New(proxy.Options{Policy: pol, Token: token, Credentials: creds, CA: c, StateDir: *stateDir, CaptureGitHubAPI: *capture})
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sbx-proxy:", err)
		return 1
	}
	if terr != nil {
		srv.LogEvent("credential", terr.Error())
	}
	for _, err := range cerrs {
		srv.LogEvent("credential", err.Error())
	}

	addrs := []string{*listen}
	if len(subnets) > 0 {
		if addrs, err = subnetListenAddrs(*listen, subnets, net.InterfaceAddrs, listenNetWait); err != nil {
			fmt.Fprintln(os.Stderr, "devc-sbx-proxy: --listen-net:", err)
			return 1
		}
	}
	var lns []net.Listener
	for _, a := range addrs {
		ln, err := net.Listen("tcp", a)
		if err != nil {
			for _, l := range lns {
				l.Close()
			}
			fmt.Fprintln(os.Stderr, "devc-sbx-proxy:", err)
			return 1
		}
		lns = append(lns, ln)
	}
	hs := &http.Server{Handler: srv, ReadHeaderTimeout: 60 * time.Second}
	bound := make([]string, len(lns))
	for i, ln := range lns {
		bound[i] = ln.Addr().String()
	}
	srv.LogEvent("start", "devc-sbx-proxy "+version+" listening on "+strings.Join(bound, ", "))
	if *capture {
		srv.LogEvent("capture", proxy.CaptureWarning)
	}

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
		creds, errs := readServiceCredentials(p, *svcDir)
		for _, err := range errs {
			srv.LogEvent("reload", why+": "+err.Error())
		}
		srv.SetPolicy(p, tok, creds)
		srv.LogEvent("reload", why+": policy loaded")
	}

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go watch(ctx, []string{*policyPath, *credPath}, *svcDir, func() { reload("file changed") })

	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, syscall.SIGHUP, syscall.SIGTERM, syscall.SIGINT)
	served := make(chan error, len(lns))
	for _, ln := range lns {
		go func() { served <- hs.Serve(ln) }()
	}
	for {
		select {
		case err := <-served:
			fmt.Fprintln(os.Stderr, "devc-sbx-proxy:", err)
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

// parseSubnets reads --listen-net: comma-separated CIDRs; empty means none.
func parseSubnets(v string) ([]*net.IPNet, error) {
	var out []*net.IPNet
	for _, f := range strings.Split(v, ",") {
		f = strings.TrimSpace(f)
		if f == "" {
			continue
		}
		_, n, err := net.ParseCIDR(f)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, nil
}

// subnetListenAddrs is the --listen-net mechanism: the listen addresses are this host's own
// addresses inside the given subnets (the sandbox's internal network), on listen's port, and no
// others. So the proxy is not reachable on the default bridge network it is connected to for
// internet access, however late or early that connection is made. It waits up to wait for such
// an address to appear.
func subnetListenAddrs(listen string, subnets []*net.IPNet, ifAddrs func() ([]net.Addr, error), wait time.Duration) ([]string, error) {
	_, port, err := net.SplitHostPort(listen)
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(wait)
	for {
		as, err := ifAddrs()
		if err != nil {
			return nil, err
		}
		var out []string
		for _, a := range as {
			ipn, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			for _, n := range subnets {
				if n.Contains(ipn.IP) {
					out = append(out, net.JoinHostPort(ipn.IP.String(), port))
					break
				}
			}
		}
		if len(out) > 0 {
			return out, nil
		}
		if !time.Now().Before(deadline) {
			nets := make([]string, len(subnets))
			for i, n := range subnets {
				nets[i] = n.String()
			}
			return nil, fmt.Errorf("no address of this host is in %s", strings.Join(nets, ", "))
		}
		time.Sleep(200 * time.Millisecond)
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

// readServiceCredentials reads each credentials entry's token from dir/<service> (no file is
// needed for a service the policy does not list). A missing or unreadable file is that entry's
// error (its injection is refused), not a failure to start. Tokens never appear in an error.
func readServiceCredentials(p *policy.Policy, dir string) (map[string]string, []error) {
	out := map[string]string{}
	var errs []error
	for _, c := range p.Credentials {
		v, err := readCredential(filepath.Join(dir, c.Service))
		if err != nil {
			errs = append(errs, fmt.Errorf("services.%s: %w", c.Service, err))
			continue
		}
		out[c.Service] = v
	}
	return out, errs
}

// watch calls changed when any of the files' size, mode or modification time changes, or a
// file in dir is added, removed or changed.
func watch(ctx context.Context, paths []string, dir string, changed func()) {
	stamp := func() string {
		var b strings.Builder
		one := func(p string) {
			if fi, err := os.Stat(p); err == nil {
				fmt.Fprintf(&b, "%d %d %v|", fi.Size(), fi.ModTime().UnixNano(), fi.Mode())
			} else {
				b.WriteString("-|")
			}
		}
		for _, p := range paths {
			one(p)
		}
		if es, err := os.ReadDir(dir); err == nil {
			for _, e := range es {
				b.WriteString(e.Name() + "=")
				one(filepath.Join(dir, e.Name()))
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
