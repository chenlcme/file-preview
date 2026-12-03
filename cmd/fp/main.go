package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/chenlcme/file-preview/internal/server"
)

const defaultPort = 8765

var version = "0.2.0"

const usage = `Usage: fp [options] [path]

Preview a local file or directory in your browser.

  -p, --port <port>  Listen on this port (default 8765, auto-fallback if busy)
  -H, --host <host>  Listen on this host (default 127.0.0.1)
      --no-open      Do not open the browser
      --show-hidden  Show hidden files by default (default true)
      --hide-hidden  Hide dotfiles and node_modules by default
  -v, --version     Print the version
  -h, --help        Show this help
`

type options struct {
	target             string
	host               string
	port               int
	portExplicit       bool
	noOpen             bool
	showHidden         bool
	showHiddenExplicit bool
	version            bool
	help               bool
}

func parseOptions(args []string) (options, error) {
	var opts options
	var hideHidden bool
	flags := flag.NewFlagSet("fp", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	flags.IntVar(&opts.port, "p", defaultPort, "")
	flags.IntVar(&opts.port, "port", defaultPort, "")
	flags.StringVar(&opts.host, "H", "127.0.0.1", "")
	flags.StringVar(&opts.host, "host", "127.0.0.1", "")
	flags.BoolVar(&opts.noOpen, "no-open", false, "")
	flags.BoolVar(&opts.showHidden, "show-hidden", true, "")
	flags.BoolVar(&hideHidden, "hide-hidden", false, "")
	flags.BoolVar(&opts.version, "v", false, "")
	flags.BoolVar(&opts.version, "version", false, "")
	flags.BoolVar(&opts.help, "h", false, "")
	flags.BoolVar(&opts.help, "help", false, "")

	var flagArgs, positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		if arg == "-" || !strings.HasPrefix(arg, "-") {
			positional = append(positional, arg)
			continue
		}
		flagArgs = append(flagArgs, arg)
		name, _, hasValue := strings.Cut(strings.TrimPrefix(strings.TrimPrefix(arg, "-"), "-"), "=")
		f := flags.Lookup(name)
		if f == nil || hasValue {
			continue
		}
		if b, ok := f.Value.(interface{ IsBoolFlag() bool }); ok && b.IsBoolFlag() {
			continue
		}
		if i+1 < len(args) {
			i++
			flagArgs = append(flagArgs, args[i])
		}
	}
	if err := flags.Parse(flagArgs); err != nil {
		return options{}, err
	}
	flags.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "p", "port":
			opts.portExplicit = true
		case "show-hidden", "hide-hidden":
			opts.showHiddenExplicit = true
		}
	})
	if hideHidden {
		opts.showHidden = false
	}
	switch len(positional) {
	case 0:
		opts.target = "."
	case 1:
		opts.target = positional[0]
	default:
		return options{}, errors.New("expected at most one path")
	}
	if opts.port < 0 || opts.port > 65535 {
		return options{}, errors.New("port must be between 0 and 65535")
	}
	return opts, nil
}

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, "fp:", err)
		os.Exit(1)
	}
}

func run(args []string, stdout, stderr io.Writer) error {
	opts, err := parseOptions(args)
	if err != nil {
		return err
	}
	if opts.help {
		_, err := io.WriteString(stdout, usage)
		return err
	}
	if opts.version {
		_, err := fmt.Fprintln(stdout, version)
		return err
	}

	target, err := filepath.Abs(opts.target)
	if err != nil {
		return err
	}
	info, err := os.Stat(target)
	if err != nil {
		return err
	}
	cfg := server.Config{
		RootAbs: target, RootName: filepath.Base(target), Mode: "dir",
		ShowHidden: opts.showHidden, ShowHiddenExplicit: opts.showHiddenExplicit,
		Host: opts.host, Version: version,
	}
	if info.Mode().IsRegular() {
		resolved, err := filepath.EvalSymlinks(target)
		if err != nil {
			return err
		}
		cfg.RootAbs = filepath.Dir(resolved)
		cfg.RootName = filepath.Base(cfg.RootAbs)
		cfg.Mode = "file"
		cfg.InitialPath = filepath.Base(resolved)
	} else if !info.IsDir() {
		return fmt.Errorf("%q is neither a directory nor a regular file", target)
	}

	listener, err := listenWithFallback(opts.host, opts.port, opts.portExplicit)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}
	defer listener.Close()
	bound := listener.Addr().(*net.TCPAddr)
	cfg.Port = bound.Port
	preview, err := server.NewServer(cfg)
	if err != nil {
		return fmt.Errorf("initialize preview: %w", err)
	}
	defer preview.Close()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	httpServer := &http.Server{
		Handler: preview, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: time.Minute,
	}
	served := make(chan error, 1)
	go func() { served <- httpServer.Serve(listener) }()

	browserHost := opts.host
	switch browserHost {
	case "", "0.0.0.0":
		browserHost = "127.0.0.1"
	case "::":
		browserHost = "::1"
	}
	address := (&url.URL{
		Scheme: "http", Host: net.JoinHostPort(browserHost, strconv.Itoa(cfg.Port)),
	}).String()
	fmt.Fprintf(stdout, "fp serving %s at %s\n", target, address)
	if !opts.noOpen {
		go func() {
			if err := server.OpenWithDefaultApp(address); err != nil {
				fmt.Fprintln(stderr, "fp: open browser:", err)
			}
		}()
	}

	select {
	case err := <-served:
		return err
	case <-ctx.Done():
		stop()
		_ = preview.CloseEvents()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := httpServer.Shutdown(shutdownCtx); err != nil {
			_ = httpServer.Close()
			return err
		}
		if err := <-served; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}

func listenWithFallback(host string, port int, explicit bool) (net.Listener, error) {
	if explicit {
		return net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(port)))
	}
	for candidate := port; candidate <= port+20 && candidate <= 65535; candidate++ {
		if l, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(candidate))); err == nil {
			return l, nil
		}
	}
	return net.Listen("tcp", net.JoinHostPort(host, "0"))
}
