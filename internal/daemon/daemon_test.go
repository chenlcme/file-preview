package daemon

import (
	"context"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func testStateDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	t.Setenv("FP_HOME", dir)
	t.Setenv("FP_LAUNCHAGENTS_DIR", filepath.Join(dir, "LaunchAgents"))
	t.Setenv("FP_SYSTEMD_DIR", filepath.Join(dir, "systemd"))
	return dir
}

func testManager(t *testing.T, cfg ManagerConfig) *Manager {
	t.Helper()
	cfg.WebFS = fstest.MapFS{"index.html": {Data: []byte("preview")}}
	m, err := NewManager(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(m.CloseAllServers)
	return m
}

func openRecord(t *testing.T, m *Manager, path string) WorkspaceRecord {
	t.Helper()
	rec, _, _, err := m.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	return rec
}

func writeTestFile(t *testing.T, path, body string, mode os.FileMode) {
	t.Helper()
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
}

func TestWorkspaceIDDeterminism(t *testing.T) {
	m := testManager(t, ManagerConfig{StateDir: testStateDir(t)})
	root := t.TempDir()
	canonical, _, _, _, err := ResolveTarget(root)
	if err != nil {
		t.Fatal(err)
	}
	id := WorkspaceID(canonical)
	if !regexp.MustCompile(`^[0-9a-f]{12}$`).MatchString(id) || id != WorkspaceID(canonical) {
		t.Fatalf("unexpected workspace ID %q", id)
	}

	// Seed the occupied IDs instead of trying to find a real hash collision.
	m.records[id] = WorkspaceRecord{ID: id, RootAbs: t.TempDir()}
	m.records[id+"-2"] = WorkspaceRecord{ID: id + "-2", RootAbs: t.TempDir()}
	first := openRecord(t, m, root)
	second := openRecord(t, m, root)
	if first.ID != id+"-3" || second.ID != first.ID || len(m.records) != 3 {
		t.Fatalf("collision resolution was not stable: %q, %q, %d records", first.ID, second.ID, len(m.records))
	}
}

func testDaemonRequest(d *Daemon, method, path, remote, bearer, origin string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, d.state.BaseURL()+path, nil)
	req.RemoteAddr = remote
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	res := httptest.NewRecorder()
	d.ServeHTTP(res, req)
	return res
}

func TestMultiWorkspaceIsolationAndSecurity(t *testing.T) {
	m := testManager(t, ManagerConfig{StateDir: testStateDir(t)})
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is required for this fixture")
	}
	gitRoot, plainRoot := t.TempDir(), t.TempDir()
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	git := func(args ...string) {
		t.Helper()
		cmd := exec.Command(gitPath, args...)
		cmd.Dir = gitRoot
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	git("init", "--quiet", "--initial-branch=feature/topic")
	writeTestFile(t, filepath.Join(gitRoot, "hello.txt"), "from git\n", 0o644)
	writeTestFile(t, filepath.Join(plainRoot, "plain.txt"), "plain\n", 0o644)
	git("add", "hello.txt")
	git("-c", "user.name=fp tests", "-c", "user.email=fp@example.invalid", "commit", "--quiet", "-m", "fixture")
	a := "/w/" + openRecord(t, m, gitRoot).ID
	bRec := openRecord(t, m, plainRoot)
	b := "/w/" + bRec.ID
	d := NewDaemon(State{Host: DefaultHost, Port: DefaultPort, Token: "test-token", StartedAt: time.Now()}, m, func() {})

	const loopback = "127.0.0.1:2345"
	const remote = "192.0.2.1:2345"
	for _, tc := range []struct {
		method, path, remote, token, origin string
		code                                int
		contains, excludes                  string
	}{
		{"GET", a + "/api/tree", loopback, "", "", 200, "hello.txt", "plain.txt"},
		{"GET", b + "/api/tree", loopback, "", "", 200, "plain.txt", "hello.txt"},
		{"GET", a, loopback, "", "", 307, "", ""},
		{"GET", "/w/unknown/api/tree", loopback, "", "", 404, "", ""},
		{"GET", a + "/api/raw/../secret", loopback, "", "", 400, "", ""},
		{"GET", a + "/api/raw/%2e%2e/secret", loopback, "", "", 400, "", ""},
		{"GET", a + "/api/git/raw/feature%2Ftopic/hello.txt", loopback, "", "", 200, "from git\n", ""},
		{"GET", "/_daemon/status", loopback, "", "", 401, "", ""},
		{"GET", "/_daemon/status", loopback, "wrong", "", 401, "", ""},
		{"GET", "/_daemon/status", remote, "test-token", "", 401, "", ""},
		{"GET", "/_daemon/status", loopback, "test-token", "", 200, `"workspaceCount":2`, ""},
		{"DELETE", "/api/workspaces/" + bRec.ID, loopback, "", "https://example.invalid", 403, "", ""},
		{"DELETE", "/api/workspaces/" + bRec.ID, remote, "", d.state.BaseURL(), 403, "", ""},
		{"DELETE", "/api/workspaces/" + bRec.ID, loopback, "", d.state.BaseURL(), 200, "", ""},
		{"GET", b + "/api/tree", loopback, "", "", 404, "", ""},
		{"POST", "/api/workspaces", loopback, "", d.state.BaseURL(), 405, "", ""},
	} {
		res := testDaemonRequest(d, tc.method, tc.path, tc.remote, tc.token, tc.origin)
		if res.Code != tc.code {
			t.Fatalf("%s %s: status %d, want %d, body %s", tc.method, tc.path, res.Code, tc.code, res.Body)
		}
		if tc.code == 307 && res.Header().Get("Location") != a+"/" {
			t.Errorf("wrong redirect location: %q", res.Header().Get("Location"))
		}
		body := res.Body.String()
		if !strings.Contains(body, tc.contains) || (tc.excludes != "" && strings.Contains(body, tc.excludes)) {
			t.Errorf("%s %s: unexpected body %s", tc.method, tc.path, body)
		}
	}
}

func TestManagerSweepAndIdleShutdown(t *testing.T) {
	const watcherIdle, daemonIdle = time.Minute, 3 * time.Minute
	shutdowns := 0
	m := testManager(t, ManagerConfig{
		StateDir: testStateDir(t), WatcherIdleTimeout: watcherIdle, DaemonIdleTimeout: daemonIdle,
		OnIdleShutdown: func() { shutdowns++ },
	})
	rec := openRecord(t, m, t.TempDir())
	srv, _, err := m.GetServer(rec.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Wait for the handler itself to return before testing its idle timestamps.
	done := make(chan struct{})
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		srv.ServeHTTP(w, r)
	}))
	defer api.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, api.URL+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := api.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("SSE status = %s", res.Status)
	}
	m.Sweep(time.Now().Add(10 * daemonIdle))
	sse, watching, _ := srv.Stats()
	if sse != 1 || !watching || m.servers[rec.ID] != srv || shutdowns != 0 {
		t.Fatalf("active SSE did not protect the watcher, server and daemon: %d, %t, %d", sse, watching, shutdowns)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("SSE handler did not exit")
	}

	sse, watching, last := srv.Stats()
	if sse != 0 || !watching {
		t.Fatalf("before idle sweep, SSE=%d watching=%t", sse, watching)
	}
	m.Sweep(last.Add(watcherIdle - time.Nanosecond))
	if _, watching, _ := srv.Stats(); !watching {
		t.Fatal("watcher suspended before its timeout")
	}
	m.Sweep(last.Add(watcherIdle))
	if _, watching, _ := srv.Stats(); watching || m.servers[rec.ID] != srv {
		t.Fatal("first idle sweep should suspend the watcher but retain the server")
	}
	m.Sweep(last.Add(2 * watcherIdle))
	if m.servers[rec.ID] != nil || m.records[rec.ID].ID != rec.ID || shutdowns != 0 {
		t.Fatal("second idle sweep should evict only the server")
	}
	m.Sweep(last.Add(daemonIdle))
	m.Sweep(last.Add(2 * daemonIdle))
	if shutdowns != 1 {
		t.Fatalf("idle callback called %d times, want once", shutdowns)
	}
}

func TestStateFilePermissionsAndTokenGuard(t *testing.T) {
	dir := testStateDir(t)
	st := State{Service: ServiceName, PID: os.Getpid(), Host: DefaultHost, Port: DefaultPort, Token: "test-token"}
	if err := WriteState(dir, st); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(StateFilePath(dir))
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Errorf("state file permissions = %o, want 600", info.Mode().Perm())
	}
	if err := RemoveState(dir, "wrong-token"); err != nil {
		t.Fatal(err)
	}
	if retained, err := ReadState(dir); err != nil || retained.Token != st.Token {
		t.Fatalf("mismatched token removed or changed state: %v", err)
	}
	if err := RemoveState(dir, st.Token); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(StateFilePath(dir)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("state file should be gone, stat returned %v", err)
	}
}

func TestWorkspacePersistenceAcrossRestart(t *testing.T) {
	cfg := ManagerConfig{StateDir: testStateDir(t)}
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "persisted.txt"), "keep this", 0o644)
	first := testManager(t, cfg)
	rec := openRecord(t, first, root)
	first.CloseAllServers()

	records, err := LoadRecordsOnly(cfg.StateDir)
	if err != nil || len(records) != 1 || records[0].ID != rec.ID || records[0].RootAbs != rec.RootAbs {
		t.Fatalf("saved records = %+v, err = %v", records, err)
	}
	second := testManager(t, cfg)
	if err := second.Load(); err != nil {
		t.Fatal(err)
	}
	if count, active, _ := second.Stats(); count != 1 || active != 0 {
		t.Fatalf("restored workspace count = %d, active = %d", count, active)
	}
	d := NewDaemon(State{Host: DefaultHost, Port: DefaultPort}, second, func() {})
	res := testDaemonRequest(d, http.MethodGet, "/w/"+rec.ID+"/api/tree", "127.0.0.1:2345", "", "")
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), "persisted.txt") {
		t.Fatalf("restored tree: %d %s", res.Code, res.Body)
	}
}

func TestServiceRender(t *testing.T) {
	var command string
	switch runtime.GOOS {
	case "darwin":
		command = "launchctl"
	case "linux":
		command = "systemctl"
	default:
		t.Skip("no launchd or systemd renderer on this platform")
	}

	dir := testStateDir(t)
	binDir := t.TempDir()
	// Exercise the platform renderer through InstallService, with no real service manager.
	writeTestFile(t, filepath.Join(binDir, command), "#!/bin/sh\nexit 0\n", 0o755)
	t.Setenv("PATH", binDir)
	executable := filepath.Join(dir, `fp & <preview> "tool"\bin`)
	path, err := InstallService(ServiceOptions{ExecPath: executable, StateDir: dir, PortExplicit: true})
	if err != nil {
		t.Fatal(err)
	}
	content, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS == "linux" {
		for _, want := range []string{` & <preview> \"tool\"\\bin" daemon _run --idle-timeout 0`, "--port 0 --port-explicit", "Environment=FP_HOME=" + dir} {
			if !strings.Contains(string(content), want) {
				t.Errorf("unit missing %q:\n%s", want, content)
			}
		}
		return
	}
	if !strings.Contains(string(content), "&amp; &lt;preview&gt;") {
		t.Errorf("plist does not escape XML: %s", content)
	}
	decoder := xml.NewDecoder(strings.NewReader(string(content)))
	var values []string
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		if start, ok := token.(xml.StartElement); ok && start.Name.Local == "string" {
			var value string
			if err := decoder.DecodeElement(&value, &start); err != nil {
				t.Fatal(err)
			}
			values = append(values, value)
		}
	}
	wantArgs := []string{executable, "daemon", "_run", "--idle-timeout", "0", "--host", DefaultHost, "--port", "0", "--port-explicit"}
	if len(values) < 1+len(wantArgs) {
		t.Fatalf("missing plist arguments: %q", values)
	}
	for i, want := range wantArgs {
		if values[i+1] != want {
			t.Errorf("plist argument %d = %q, want %q", i, values[i+1], want)
		}
	}
}

func TestWorkspaceDynamicGitInit(t *testing.T) {
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is required for this fixture")
	}
	stateDir := testStateDir(t)
	m := testManager(t, ManagerConfig{StateDir: stateDir})
	dir := t.TempDir()
	writeTestFile(t, filepath.Join(dir, "notes.md"), "# notes\n", 0o644)

	rec := openRecord(t, m, dir)
	if rec.Git {
		t.Fatal("plain workspace initially reported git=true")
	}
	d := NewDaemon(State{Host: DefaultHost, Port: DefaultPort, Token: "test-token", StartedAt: time.Now()}, m, func() {})
	const loopback = "127.0.0.1:2345"

	res := testDaemonRequest(d, "GET", "/w/"+rec.ID+"/api/config", loopback, "", "")
	if res.Code != http.StatusOK || strings.Contains(res.Body.String(), `"git":true`) {
		t.Fatalf("initial config = %d %s", res.Code, res.Body)
	}

	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	cmd := exec.Command(gitPath, "init", "--quiet", "--initial-branch=main")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git init: %v\n%s", err, out)
	}

	// Refreshing config on the already-open workspace should immediately recognize Git.
	res = testDaemonRequest(d, "GET", "/w/"+rec.ID+"/api/config", loopback, "", "")
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"git":true`) {
		t.Fatalf("config after git init = %d %s", res.Code, res.Body)
	}
	res = testDaemonRequest(d, "GET", "/w/"+rec.ID+"/api/git/status", loopback, "", "")
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"notes.md":"?"`) {
		t.Fatalf("git status after git init = %d %s", res.Code, res.Body)
	}
	res = testDaemonRequest(d, "GET", "/api/workspaces", loopback, "", "")
	if res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"git":true`) {
		t.Fatalf("workspaces list after git init = %d %s", res.Code, res.Body)
	}
	records, err := LoadRecordsOnly(stateDir)
	if err != nil || len(records) != 1 || !records[0].Git {
		t.Fatalf("persisted records after git init = %+v, err=%v", records, err)
	}

	// Removing .git should propagate back to config and workspace metadata.
	if err := os.RemoveAll(filepath.Join(dir, ".git")); err != nil {
		t.Fatal(err)
	}
	res = testDaemonRequest(d, "GET", "/w/"+rec.ID+"/api/config", loopback, "", "")
	if res.Code != http.StatusOK || strings.Contains(res.Body.String(), `"git":true`) {
		t.Fatalf("config after git removal = %d %s", res.Code, res.Body)
	}
	res = testDaemonRequest(d, "GET", "/api/workspaces", loopback, "", "")
	if res.Code != http.StatusOK || strings.Contains(res.Body.String(), `"git":true`) {
		t.Fatalf("workspaces list after git removal = %d %s", res.Code, res.Body)
	}
}
