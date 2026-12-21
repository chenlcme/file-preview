package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/chenlcme/file-preview/internal/daemon"
)

func TestParseOptions(t *testing.T) {
	t.Setenv("FP_PORT", "")
	t.Setenv("FP_IDLE_TIMEOUT", "")
	for _, args := range [][]string{
		{"-f", "--idle-timeout", "15m", "-p", "1234", "--hide-hidden", "some path"},
		{"some path", "--foreground", "--idle-timeout=15m", "-p", "1234", "--hide-hidden"},
		{"--foreground", "some path", "--idle-timeout", "15m", "--port=1234", "--hide-hidden"},
	} {
		opts, err := parseOptions(args)
		if err != nil {
			t.Fatal(err)
		}
		want := options{
			target: "some path", host: daemon.DefaultHost, foreground: true,
			port: 1234, portExplicit: true, idleTimeout: 15 * time.Minute,
			idleTimeoutExplicit: true, showHiddenExplicit: true,
		}
		if opts != want {
			t.Errorf("parseOptions(%q) = %+v, want %+v", args, opts, want)
		}
	}
	opts, err := parseOptions([]string{"-H", "::1", "--idle-timeout", "0", "--port", "0"})
	if err != nil || opts.target != "." || opts.open || opts.host != "::1" ||
		opts.port != 0 || !opts.portExplicit || opts.idleTimeout != 0 || !opts.idleTimeoutExplicit ||
		!opts.showHidden || opts.showHiddenExplicit {
		t.Fatalf("explicit zero and defaults: %+v, %v", opts, err)
	}
	for _, args := range [][]string{{"-o"}, {"--open"}} {
		opts, err = parseOptions(args)
		if err != nil || !opts.open {
			t.Fatalf("parseOptions(%q) = %+v, %v, want open=true", args, opts, err)
		}
	}
	opts, err = parseOptions([]string{"--open", "--no-open"})
	if err != nil || opts.open {
		t.Fatalf("parseOptions(--open --no-open) = %+v, %v, want open=false", opts, err)
	}

	for _, args := range [][]string{
		{"-p", "-1"}, {"-p", "65536"}, {"--port", "bad"}, {"-p"},
		{"--idle-timeout", "30"}, {"--idle-timeout", "-1s"}, {"--idle-timeout"},
		{"one", "two"},
	} {
		if _, err := parseOptions(args); err == nil {
			t.Errorf("parseOptions(%q) should fail", args)
		}
	}
}

func TestEnvDefaults(t *testing.T) {
	t.Setenv("FP_PORT", "")
	t.Setenv("FP_IDLE_TIMEOUT", "")
	opts, err := envDefaults()
	if err != nil || opts.port != daemon.DefaultPort || opts.portExplicit ||
		opts.idleTimeout != daemon.DefaultIdleTimeout || opts.idleTimeoutExplicit {
		t.Fatalf("unset env defaults: %+v, %v", opts, err)
	}

	t.Setenv("FP_PORT", "0")
	t.Setenv("FP_IDLE_TIMEOUT", "0")
	opts, err = envDefaults()
	if err != nil || opts.port != 0 || !opts.portExplicit || opts.idleTimeout != 0 || !opts.idleTimeoutExplicit {
		t.Fatalf("zero env defaults: %+v, %v", opts, err)
	}
	t.Setenv("FP_PORT", "65535")
	t.Setenv("FP_IDLE_TIMEOUT", "1h15m")
	opts, err = envDefaults()
	if err != nil || opts.port != 65535 || !opts.portExplicit || opts.idleTimeout != 75*time.Minute || !opts.idleTimeoutExplicit {
		t.Fatalf("configured env defaults: %+v, %v", opts, err)
	}
	opts, err = parseOptions([]string{"-p", "1234", "--idle-timeout=10s"})
	if err != nil || opts.port != 1234 || opts.idleTimeout != 10*time.Second {
		t.Fatalf("CLI did not override env: %+v, %v", opts, err)
	}
	t.Setenv("FP_PORT", "65536")
	if _, err := envDefaults(); err == nil || !strings.Contains(err.Error(), "FP_PORT") {
		t.Errorf("invalid FP_PORT: %v", err)
	}
	t.Setenv("FP_PORT", "")
	t.Setenv("FP_IDLE_TIMEOUT", "bad")
	if _, err := envDefaults(); err == nil || !strings.Contains(err.Error(), "FP_IDLE_TIMEOUT") {
		t.Errorf("invalid FP_IDLE_TIMEOUT: %v", err)
	}
}

func TestSubcommandRouting(t *testing.T) {
	t.Setenv("FP_HOME", t.TempDir())
	t.Setenv("FP_PORT", "")
	t.Setenv("FP_IDLE_TIMEOUT", "")
	for _, tc := range []struct {
		args          []string
		command, path string
	}{
		{[]string{"daemon"}, "daemon", ""},
		{[]string{"ls"}, "ls", ""},
		{[]string{"list"}, "list", ""},
		{[]string{"close"}, "close", ""},
		{[]string{"./daemon"}, "", "./daemon"},
		{[]string{"--", "daemon"}, "", "daemon"},
		{[]string{"--", "-ls"}, "", "-ls"},
		{[]string{"/ls"}, "", "/ls"},
		{[]string{`\close`}, "", `\close`},
		{[]string{"some-folder"}, "", "some-folder"},
	} {
		if got := subcommand(tc.args); got != tc.command {
			t.Errorf("subcommand(%q) = %q, want %q", tc.args, got, tc.command)
		}
		if tc.path != "" {
			opts, err := parseOptions(tc.args)
			if err != nil || opts.target != tc.path {
				t.Errorf("path for %q = %q, %v", tc.args, opts.target, err)
			}
		}
	}

	for _, command := range []string{"daemon", "ls", "list", "close"} {
		var out, stderr bytes.Buffer
		if err := run([]string{command, "--help"}, &out, &stderr); err != nil ||
			!strings.HasPrefix(out.String(), "Usage: fp "+strings.ReplaceAll(command, "list", "ls")) || stderr.Len() != 0 {
			t.Fatalf("%s --help: stdout %q, stderr %q, err %v", command, out.String(), stderr.String(), err)
		}
	}
}

func TestOfflineListAndClose(t *testing.T) {
	t.Setenv("FP_HOME", t.TempDir())
	dir := daemon.StateDir()
	t.Chdir(t.TempDir())
	if err := os.Mkdir("relative path", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join("relative path", "preview.txt"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	current, _, _, _, err := daemon.ResolveTarget(".")
	if err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(current, "relative path")
	missing := filepath.Join(current, "missing")
	records := []daemon.WorkspaceRecord{
		{ID: daemon.WorkspaceID(current), RootAbs: current, RootName: "current", LastAccessed: time.Now()},
		{ID: daemon.WorkspaceID(nested), RootAbs: nested, RootName: "nested"},
		{ID: daemon.WorkspaceID(missing) + "-2", RootAbs: missing, RootName: "missing"},
	}
	if err := daemon.SaveRecordsOnly(dir, records); err != nil {
		t.Fatal(err)
	}

	ctx := context.Background()
	var out bytes.Buffer
	if err := runListCmd(ctx, dir, nil, &out); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"ID", "NAME", "STATUS", "URL", "PATH", "inactive", "missing", "/w/" + records[0].ID + "/", nested} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("list output missing %q: %s", want, out.String())
		}
	}
	out.Reset()
	if err := runListCmd(ctx, dir, []string{"--json"}, &out); err != nil {
		t.Fatal(err)
	}
	var listed []daemon.WorkspaceInfo
	if err := json.Unmarshal(out.Bytes(), &listed); err != nil || len(listed) != 3 || !listed[0].Exists || listed[0].Active {
		t.Fatalf("offline list JSON: %s, err %v", out.String(), err)
	}

	checkClose := func(args, wantIDs []string, count string) {
		t.Helper()
		out.Reset()
		if err := runCloseCmd(ctx, dir, args, &out); err != nil {
			t.Fatal(err)
		}
		saved, err := daemon.LoadRecordsOnly(dir)
		if err != nil {
			t.Fatal(err)
		}
		got := make([]string, 0, len(saved))
		for _, record := range saved {
			got = append(got, record.ID)
		}
		if !reflect.DeepEqual(got, wantIDs) || !strings.Contains(out.String(), "closed "+count+" workspace") {
			t.Fatalf("close %q: remaining %q, output %q, want %q and count %s", args, got, out.String(), wantIDs, count)
		}
	}
	checkClose([]string{"relative path/preview.txt"}, []string{records[0].ID, records[2].ID}, "1")
	checkClose(nil, []string{records[2].ID}, "1")
	checkClose([]string{records[2].ID}, []string{}, "1")
	if err := daemon.SaveRecordsOnly(dir, records); err != nil {
		t.Fatal(err)
	}
	checkClose([]string{"-a"}, []string{}, "3")
	checkClose([]string{"--all"}, []string{}, "0")
	for _, args := range [][]string{{"--all", "."}, {"one", "two"}} {
		if err := runCloseCmd(ctx, dir, args, &out); err == nil {
			t.Errorf("close %q should fail", args)
		}
	}
	out.Reset()
	if err := runListCmd(ctx, dir, []string{"--json"}, &out); err != nil || out.String() != "[]\n" {
		t.Fatalf("empty list: %q, %v", out.String(), err)
	}
}

func TestPrintLogs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "daemon.log")
	for _, content := range []string{"first\nsecond\nthird\n", "first\nsecond\nthird", "one\n\n", ""} {
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		for _, lines := range []int{0, 1, 2, 50} {
			var out bytes.Buffer
			if err := printLogs(context.Background(), path, lines, false, &out); err != nil {
				t.Fatal(err)
			}
			parts := strings.SplitAfter(content, "\n")
			if parts[len(parts)-1] == "" {
				parts = parts[:len(parts)-1]
			}
			want := strings.Join(parts[max(len(parts)-lines, 0):], "")
			if out.String() != want {
				t.Errorf("last %d of %q = %q, want %q", lines, content, out.String(), want)
			}
		}
	}
}
