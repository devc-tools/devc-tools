// Command devc-sbx-proxy is devc-sbx's credential-injecting GitHub proxy.
//
//	devc-sbx-proxy --policy <file> --state-dir <dir> [--listen :3128] [--listen-net <cidr>[,<cidr>…]] [--credential-file <file>]
//	  [--anthropic-credential-file <file>] [--jira-credential-file <file>]
//	devc-sbx-proxy ca-cert --state-dir <dir>
//	devc-sbx-proxy version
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

	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/ca"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/policy"
	"github.com/devc-tools/devc-tools/devc-sbx/proxy/internal/proxy"
)

// version is set at build time with -ldflags "-X main.version=…".
var version = "dev"

const (
	defaultStateDir   = "/var/lib/devc-sbx"
	defaultCredential = "/run/devc-sbx/github-token"
	defaultAnthropic  = "/run/devc-sbx/anthropic-credential"
	defaultJira       = "/run/devc-sbx/jira-token"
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

func serve(args []string) int {
	fs := flag.NewFlagSet("devc-sbx-proxy", flag.ContinueOnError)
	policyPath := fs.String("policy", "", "resolved policy file (policy.json)")
	stateDir := fs.String("state-dir", defaultStateDir, "state dir: CA and check clones")
	listen := fs.String("listen", ":3128", "listen address")
	listenNet := fs.String("listen-net", "", "comma-separated subnets: listen only on this host's addresses in them, on --listen's port")
	credPath := fs.String("credential-file", defaultCredential, "file holding the GitHub token")
	anPath := fs.String("anthropic-credential-file", defaultAnthropic, "file holding the Claude credential (read when the policy has \"anthropic\")")
	jiraPath := fs.String("jira-credential-file", defaultJira, "file holding the Jira API token (read when the policy has \"jira\")")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *policyPath == "" || fs.NArg() > 0 {
		fmt.Fprintln(os.Stderr, "usage: devc-sbx-proxy --policy <file> --state-dir <dir> [--listen :3128] [--listen-net <cidr>[,<cidr>…]] [--credential-file <file>] [--anthropic-credential-file <file>] [--jira-credential-file <file>]")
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
	an, aerr := readAnthropic(pol, *anPath)
	jira, jerr := readJira(pol, *jiraPath)
	c, err := ca.LoadOrCreate(*stateDir)
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sbx-proxy: CA:", err)
		return 1
	}
	srv, err := proxy.New(proxy.Options{Policy: pol, Token: token, Anthropic: an, Jira: jira, CA: c, StateDir: *stateDir})
	if err != nil {
		fmt.Fprintln(os.Stderr, "devc-sbx-proxy:", err)
		return 1
	}
	if terr != nil {
		srv.LogEvent("credential", terr.Error())
	}
	if aerr != nil {
		srv.LogEvent("credential", aerr.Error())
	}
	if jerr != nil {
		srv.LogEvent("credential", jerr.Error())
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
		an, err := readAnthropic(p, *anPath)
		if err != nil {
			srv.LogEvent("reload", why+": "+err.Error())
		}
		jira, err := readJira(p, *jiraPath)
		if err != nil {
			srv.LogEvent("reload", why+": "+err.Error())
		}
		srv.SetPolicy(p, tok, an, jira)
		srv.LogEvent("reload", why+": policy loaded")
	}

	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go watch(ctx, []string{*policyPath, *credPath, *anPath, *jiraPath}, func() { reload("file changed") })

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

// readAnthropic reads the Claude credential when the policy has an "anthropic" block (else
// nothing, and no file is needed). A value without the prefix the block's header needs is refused
// (injection is then refused), so a Console key is never sent as a bearer token or the reverse.
func readAnthropic(p *policy.Policy, path string) (string, error) {
	if p.Anthropic == nil {
		return "", nil
	}
	v, err := readCredential(path)
	if err != nil {
		return "", err
	}
	if want := p.Anthropic.CredentialPrefix(); !strings.HasPrefix(v, want) {
		return "", fmt.Errorf("the Claude credential in %s does not start %s, as anthropic.header %q needs; injection is refused", path, want, p.Anthropic.Header)
	}
	return v, nil
}

// readJira reads the Jira API token when the policy has a "jira" block (else nothing, and no
// file is needed). The token never appears in an error.
func readJira(p *policy.Policy, path string) (string, error) {
	if p.Jira == nil {
		return "", nil
	}
	return readCredential(path)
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
