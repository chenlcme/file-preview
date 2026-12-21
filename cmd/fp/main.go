package main

import (
	"bytes"
	"context"
	"encoding/json"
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
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"

	"github.com/chenlcme/file-preview/internal/daemon"
	"github.com/chenlcme/file-preview/internal/server"
)

var version = "0.4.0"

const usage = `Usage: fp [options] [path]
       fp daemon <command>
       fp ls [--json]
       fp close [--all | <id-or-path>]

Preview a local file or directory in your browser.

  -p, --port <port>  Listen on this port (default 8765, auto-fallback if busy)
  -H, --host <host>  Listen on this host (default 127.0.0.1)
  -f, --foreground    Run a standalone server
      --idle-timeout  Daemon idle duration (default 30m, 0 disables)
  -o, --open         Open the preview in your browser
      --show-hidden  Show hidden files by default (default true)
      --hide-hidden  Hide dotfiles and node_modules by default
  -v, --version     Print the version
  -h, --help        Show this help
`

type options struct {
	target              string
	host                string
	port                int
	portExplicit        bool
	foreground          bool
	idleTimeout         time.Duration
	idleTimeoutExplicit bool
	open                bool
	showHidden          bool
	showHiddenExplicit  bool
	version             bool
	help                bool
}

func parsePort(value string) (int, error) {
	port, err := strconv.Atoi(value)
	if err != nil || port < 0 || port > 65535 {
		return 0, fmt.Errorf("invalid port %q (expected 0..65535)", value)
	}
	return port, nil
}

func parseIdleTimeout(value string) (time.Duration, error) {
	d, err := time.ParseDuration(value)
	if err != nil || d < 0 {
		return 0, fmt.Errorf("invalid idle timeout %q (expected a non-negative duration)", value)
	}
	return d, nil
}

func envDefaults() (options, error) {
	opts := options{host: daemon.DefaultHost, port: daemon.DefaultPort, idleTimeout: daemon.DefaultIdleTimeout, showHidden: true}
	var err error
	if value := os.Getenv("FP_PORT"); value != "" {
		opts.port, err = parsePort(value)
		if err != nil {
			return options{}, fmt.Errorf("FP_PORT: %w", err)
		}
		opts.portExplicit = true
	}
	if value := os.Getenv("FP_IDLE_TIMEOUT"); value != "" {
		opts.idleTimeout, err = parseIdleTimeout(value)
		if err != nil {
			return options{}, fmt.Errorf("FP_IDLE_TIMEOUT: %w", err)
		}
		opts.idleTimeoutExplicit = true
	}
	return opts, nil
}

func newFlags(name string) *flag.FlagSet {
	flags := flag.NewFlagSet(name, flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	return flags
}

func bindListenFlags(flags *flag.FlagSet, opts *options) {
	port := func(value string) error {
		p, err := parsePort(value)
		if err == nil {
			opts.port, opts.portExplicit = p, true
		}
		return err
	}
	flags.Func("p", "port", port)
	flags.Func("port", "port", port)
	flags.StringVar(&opts.host, "H", opts.host, "")
	flags.StringVar(&opts.host, "host", opts.host, "")
}

func bindIdleFlag(flags *flag.FlagSet, opts *options) {
	flags.Func("idle-timeout", "idle duration", func(value string) error {
		d, err := parseIdleTimeout(value)
		if err == nil {
			opts.idleTimeout, opts.idleTimeoutExplicit = d, true
		}
		return err
	})
}

func bindHelpFlags(flags *flag.FlagSet, help *bool) {
	flags.BoolVar(help, "h", false, "")
	flags.BoolVar(help, "help", false, "")
}

func parseOptions(args []string) (options, error) {
	opts, err := envDefaults()
	if err != nil {
		return options{}, err
	}
	var hideHidden, noOpen bool
	flags := newFlags("fp")
	bindListenFlags(flags, &opts)
	bindIdleFlag(flags, &opts)
	bindHelpFlags(flags, &opts.help)
	flags.BoolVar(&opts.foreground, "f", false, "")
	flags.BoolVar(&opts.foreground, "foreground", false, "")
	flags.BoolVar(&opts.open, "o", false, "")
	flags.BoolVar(&opts.open, "open", false, "")
	flags.BoolVar(&noOpen, "no-open", false, "")
	flags.BoolVar(&opts.showHidden, "show-hidden", opts.showHidden, "")
	flags.BoolVar(&hideHidden, "hide-hidden", false, "")
	flags.BoolVar(&opts.version, "v", false, "")
	flags.BoolVar(&opts.version, "version", false, "")
	positional, err := parseInterspersed(flags, args)
	if err != nil {
		return options{}, err
	}
	flags.Visit(func(f *flag.Flag) {
		if f.Name == "show-hidden" || f.Name == "hide-hidden" {
			opts.showHiddenExplicit = true
		}
	})
	if noOpen {
		opts.open = false
	}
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
	return opts, nil
}

func parseInterspersed(flags *flag.FlagSet, args []string) ([]string, error) {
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
		return nil, err
	}
	return positional, nil
}

func main() {
	if err := run(os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, "fp:", err)
		os.Exit(1)
	}
}

func run(args []string, stdout, stderr io.Writer) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	stateDir := daemon.StateDir()
	switch subcommand(args) {
	case "daemon":
		return runDaemonCmd(ctx, stateDir, args[1:], stdout)
	case "ls", "list":
		return runListCmd(ctx, stateDir, args[1:], stdout)
	case "close":
		return runCloseCmd(ctx, stateDir, args[1:], stdout)
	}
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
	root, name, mode, initial, err := daemon.ResolveTarget(target)
	if err != nil {
		return err
	}
	if opts.foreground || !daemon.IsLoopbackHost(opts.host) {
		if !opts.foreground {
			fmt.Fprintln(stderr, "fp: non-loopback host requires foreground mode")
		}
		cfg := server.Config{
			RootAbs: root, RootName: name, Mode: mode, InitialPath: initial,
			ShowHidden: opts.showHidden, ShowHiddenExplicit: opts.showHiddenExplicit,
			Host: opts.host, Version: version,
		}
		return runForeground(ctx, opts, cfg, target, stdout, stderr)
	}

	st, err := ensureDaemon(ctx, stateDir, opts)
	if err != nil {
		return err
	}
	resp, err := daemon.OpenWorkspace(ctx, st, daemon.OpenRequest{
		Path: target, ShowHidden: opts.showHidden, ShowHiddenExplicit: opts.showHiddenExplicit,
	})
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "fp serving %s at %s\n", target, resp.URL)
	if opts.open {
		openBrowser(resp.URL, stderr)
	}
	return nil
}

func subcommand(args []string) string {
	if len(args) == 0 || args[0] == "" || strings.ContainsRune("-./\\", rune(args[0][0])) {
		return ""
	}
	switch args[0] {
	case "daemon", "ls", "list", "close":
		return args[0]
	}
	return ""
}

func ensureDaemon(ctx context.Context, stateDir string, opts options) (daemon.State, error) {
	// EnsureRunning compares an explicit port with the daemon's actual port.
	// Resolve an explicit zero to a concrete port before calling it.
	if opts.portExplicit && opts.port == 0 {
		if _, status, err := daemon.RunningState(ctx, stateDir); err == nil {
			opts.port = status.Port
		} else {
			listener, err := net.Listen("tcp", net.JoinHostPort(opts.host, "0"))
			if err != nil {
				return daemon.State{}, fmt.Errorf("select daemon port: %w", err)
			}
			opts.port = listener.Addr().(*net.TCPAddr).Port
			if err := listener.Close(); err != nil {
				return daemon.State{}, err
			}
		}
	}
	execPath, execModTime := daemon.ExecIdentity()
	return daemon.EnsureRunning(ctx, daemon.EnsureOptions{
		StateDir: stateDir, Host: opts.host, Port: opts.port, PortExplicit: opts.portExplicit,
		IdleTimeout: opts.idleTimeout, IdleTimeoutExplicit: opts.idleTimeoutExplicit,
		Version: version, ExecPath: execPath, ExecModTime: execModTime,
	})
}

func openBrowser(address string, stderr io.Writer) {
	if err := server.OpenWithDefaultApp(address); err != nil {
		fmt.Fprintln(stderr, "fp: open browser:", err)
	}
}

func runForeground(ctx context.Context, opts options, cfg server.Config, target string, stdout, stderr io.Writer) error {
	listener, err := server.ListenWithFallback(opts.host, opts.port, opts.portExplicit)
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

	httpServer := &http.Server{
		Handler: preview, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: time.Minute,
	}
	served := make(chan error, 1)
	go func() { served <- httpServer.Serve(listener) }()

	address := (&url.URL{
		Scheme: "http", Host: net.JoinHostPort(daemon.BrowserHost(opts.host), strconv.Itoa(cfg.Port)),
	}).String()
	fmt.Fprintf(stdout, "fp serving %s at %s\n", target, address)
	if opts.open {
		go openBrowser(address, stderr)
	}

	select {
	case err := <-served:
		return err
	case <-ctx.Done():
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

const daemonUsage = `Usage: fp daemon <command>

  start, restart [-p|--port <port>] [-H|--host <host>] [--idle-timeout <dur>]
  stop
  status
  logs [-n <lines>] [-f]
  install [-p|--port <port>] [-H|--host <host>]
  uninstall
`

func runDaemonCmd(ctx context.Context, stateDir string, args []string, out io.Writer) error {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" {
		_, err := io.WriteString(out, daemonUsage)
		return err
	}

	command := args[0]
	flags := newFlags("fp daemon " + command)
	var help, follow bool
	var lines int
	var opts options
	bindHelpFlags(flags, &help)
	switch command {
	case "start", "restart", "install", "_run":
		var err error
		if command == "_run" {
			// The parent or service passes the effective settings on its command line.
			opts = options{host: daemon.DefaultHost, port: daemon.DefaultPort, idleTimeout: daemon.DefaultIdleTimeout}
			var explicit bool
			flags.BoolVar(&explicit, "port-explicit", false, "")
			flags.StringVar(&opts.host, "host", opts.host, "")
			flags.Func("port", "port", func(value string) error {
				var err error
				opts.port, err = parsePort(value)
				return err
			})
			bindIdleFlag(flags, &opts)
			if err := parseNoPositionals(flags, args[1:]); err != nil {
				return err
			}
			if help {
				_, err := io.WriteString(out, daemonUsage)
				return err
			}
			return daemon.RunDaemon(ctx, daemon.RunOptions{
				StateDir: stateDir, Host: opts.host, Port: opts.port, PortExplicit: explicit,
				IdleTimeout: opts.idleTimeout, Version: version,
			})
		}
		opts, err = envDefaults()
		if err != nil {
			return err
		}
		bindListenFlags(flags, &opts)
		if command != "install" {
			bindIdleFlag(flags, &opts)
		}
	case "logs":
		flags.IntVar(&lines, "n", 50, "")
		flags.BoolVar(&follow, "f", false, "")
	case "stop", "status", "uninstall":
	default:
		return fmt.Errorf("unknown daemon command %q", command)
	}
	if err := parseNoPositionals(flags, args[1:]); err != nil {
		return err
	}
	if help {
		_, err := io.WriteString(out, daemonUsage)
		return err
	}

	switch command {
	case "start", "restart", "install":
		if !daemon.IsLoopbackHost(opts.host) {
			return errors.New("daemon requires a loopback host")
		}
	}
	switch command {
	case "start", "restart":
		if command == "restart" {
			if _, err := daemon.Stop(ctx, stateDir); err != nil {
				return err
			}
		}
		st, err := ensureDaemon(ctx, stateDir, opts)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "fp daemon running (pid=%d, url=%s, idle=%s)\n", st.PID, st.BaseURL(), st.IdleTimeout)
		return err
	case "stop":
		stopped, err := daemon.Stop(ctx, stateDir)
		if err != nil {
			return err
		}
		message := "fp daemon not running"
		if stopped {
			message = "fp daemon stopped"
		}
		_, err = fmt.Fprintln(out, message)
		return err
	case "status":
		return printDaemonStatus(ctx, stateDir, out)
	case "logs":
		if lines < 0 {
			return errors.New("log line count must be non-negative")
		}
		return printLogs(ctx, daemon.LogFilePath(stateDir), lines, follow, out)
	case "install":
		return installDaemonService(ctx, stateDir, opts, out)
	case "uninstall":
		path, err := daemon.UninstallService()
		_, stopErr := daemon.Stop(ctx, stateDir)
		if err := errors.Join(err, stopErr); err != nil {
			return err
		}
		_, err = fmt.Fprintf(out, "fp daemon service uninstalled (%s)\n", path)
		return err
	}
	return nil
}

func parseNoPositionals(flags *flag.FlagSet, args []string) error {
	positional, err := parseInterspersed(flags, args)
	if err != nil {
		return err
	}
	if len(positional) > 0 {
		return fmt.Errorf("unexpected argument %q", positional[0])
	}
	return nil
}

func printDaemonStatus(ctx context.Context, stateDir string, out io.Writer) error {
	st, status, err := daemon.RunningState(ctx, stateDir)
	if err != nil {
		fmt.Fprintln(out, "fp daemon not running")
	} else {
		fmt.Fprintf(out, "fp daemon running\nPID: %d\nVersion: %s\nURL: %s\nUptime: %s\nIdle timeout: %s\nWorkspaces: %d (%d active)\nSSE clients: %d\n",
			status.PID, status.Version, st.BaseURL(), time.Duration(status.UptimeSec)*time.Second,
			status.IdleTimeout, status.WorkspaceCount, status.ActiveWorkspaces, status.ActiveSSE)
	}
	fmt.Fprintf(out, "Log: %s\n", daemon.LogFilePath(stateDir))
	service := daemon.QueryServiceStatus()
	if !service.Supported {
		_, err := fmt.Fprintln(out, "Auto-start service: unsupported")
		return err
	}
	serviceState := "not installed"
	if service.Running {
		serviceState = "running"
	} else if service.Installed {
		serviceState = "installed, not running"
	}
	_, err = fmt.Fprintf(out, "Auto-start service: %s (%s, %s)\n", serviceState, service.Platform, service.ConfigPath)
	return err
}

func installDaemonService(ctx context.Context, stateDir string, opts options, out io.Writer) error {
	if _, err := daemon.Stop(ctx, stateDir); err != nil {
		return err
	}
	execPath, _ := daemon.ExecIdentity()
	path, err := daemon.InstallService(daemon.ServiceOptions{
		ExecPath: execPath, StateDir: stateDir, Host: opts.host, Port: opts.port, PortExplicit: opts.portExplicit,
	})
	if err != nil {
		return err
	}
	fmt.Fprintf(out, "fp daemon service installed (%s)\n", path)
	pollCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		if st, _, err := daemon.RunningState(pollCtx, stateDir); err == nil {
			_, err = fmt.Fprintln(out, st.BaseURL())
			return err
		}
		select {
		case <-pollCtx.Done():
			_, err := fmt.Fprintln(out, "fp daemon service is not ready yet")
			return err
		case <-tick.C:
		}
	}
}

func printLogs(ctx context.Context, path string, lines int, follow bool, out io.Writer) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	data, err := io.ReadAll(f)
	if err != nil {
		return err
	}
	start := len(data)
	if lines > 0 {
		end := len(bytes.TrimSuffix(data, []byte("\n")))
		for lines > 0 {
			idx := bytes.LastIndexByte(data[:end], '\n')
			start = idx + 1
			if idx < 0 {
				break
			}
			end = idx
			lines--
		}
	}
	if _, err := out.Write(data[start:]); err != nil || !follow {
		return err
	}
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-tick.C:
			if _, err := io.Copy(out, f); err != nil {
				return err
			}
		}
	}
}

func runListCmd(ctx context.Context, stateDir string, args []string, out io.Writer) error {
	flags := newFlags("fp ls")
	var asJSON, help bool
	bindHelpFlags(flags, &help)
	flags.BoolVar(&asJSON, "json", false, "")
	if err := parseNoPositionals(flags, args); err != nil {
		return err
	}
	if help {
		_, err := fmt.Fprintln(out, "Usage: fp ls [--json]")
		return err
	}

	_, status, err := daemon.RunningState(ctx, stateDir)
	workspaces := status.Workspaces
	if err != nil {
		records, err := daemon.LoadRecordsOnly(stateDir)
		if err != nil {
			return err
		}
		sort.Slice(records, func(i, j int) bool { return records[i].LastAccessed.After(records[j].LastAccessed) })
		for _, rec := range records {
			info, err := os.Stat(rec.RootAbs)
			workspaces = append(workspaces, daemon.WorkspaceInfo{
				ID: rec.ID, RootName: rec.RootName, RootPath: rec.RootAbs,
				URL: "/w/" + rec.ID + "/", Git: rec.Git, LastAccessed: rec.LastAccessed,
				Exists: err == nil && info.IsDir(),
			})
		}
	}
	if asJSON {
		if workspaces == nil {
			workspaces = []daemon.WorkspaceInfo{}
		}
		return json.NewEncoder(out).Encode(workspaces)
	}
	table := tabwriter.NewWriter(out, 0, 4, 2, ' ', 0)
	fmt.Fprintln(table, "ID\tNAME\tSTATUS\tURL\tPATH")
	for _, ws := range workspaces {
		state := "inactive"
		switch {
		case !ws.Exists:
			state = "missing"
		case ws.Active:
			state = "active"
		}
		fmt.Fprintf(table, "%s\t%s\t%s\t%s\t%s\n", ws.ID, ws.RootName, state, ws.URL, ws.RootPath)
	}
	return table.Flush()
}

var workspaceIDPattern = regexp.MustCompile(`^[0-9a-f]{12}(-[0-9]+)?$`)

func runCloseCmd(ctx context.Context, stateDir string, args []string, out io.Writer) error {
	flags := newFlags("fp close")
	var all, help bool
	bindHelpFlags(flags, &help)
	flags.BoolVar(&all, "a", false, "")
	flags.BoolVar(&all, "all", false, "")
	positional, err := parseInterspersed(flags, args)
	if err != nil {
		return err
	}
	if help {
		_, err := fmt.Fprintln(out, "Usage: fp close [--all | <id-or-path>]")
		return err
	}
	if len(positional) > 1 || (all && len(positional) != 0) {
		return errors.New("expected --all or at most one workspace ID or path")
	}

	target := ""
	if !all {
		target = "."
		if len(positional) == 1 {
			target = positional[0]
		}
		if !workspaceIDPattern.MatchString(target) {
			target, err = filepath.Abs(target)
			if err != nil {
				return err
			}
		}
	}

	var removed int
	if st, _, err := daemon.RunningState(ctx, stateDir); err == nil {
		removed, err = daemon.CloseWorkspaceRemote(ctx, st, target, all)
		if err != nil {
			return err
		}
	} else {
		removed, err = closeOffline(stateDir, target, all)
		if err != nil {
			return err
		}
	}
	_, err = fmt.Fprintf(out, "fp closed %d workspace(s)\n", removed)
	return err
}

func closeOffline(stateDir, target string, all bool) (int, error) {
	records, err := daemon.LoadRecordsOnly(stateDir)
	if err != nil {
		return 0, err
	}
	canonical := target
	if filepath.IsAbs(target) {
		if resolved, err := filepath.EvalSymlinks(target); err == nil {
			canonical = resolved
			if info, err := os.Stat(resolved); err == nil && info.Mode().IsRegular() {
				canonical = filepath.Dir(resolved)
			}
		}
	}
	kept := records[:0]
	for _, rec := range records {
		if !all && rec.ID != target && rec.RootAbs != canonical {
			kept = append(kept, rec)
		}
	}
	removed := len(records) - len(kept)
	if removed == 0 {
		return 0, nil
	}
	return removed, daemon.SaveRecordsOnly(stateDir, kept)
}
