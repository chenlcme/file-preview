package server

import (
	"bufio"
	"context"
	"encoding/json"
	"io/fs"
	"mime"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func writeFixture(t *testing.T, root, name, content string) {
	t.Helper()
	filename := filepath.Join(root, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(filename), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filename, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func newTestServer(t *testing.T, cfg Config, files map[string]string) *Server {
	t.Helper()
	cfg.RootAbs = t.TempDir()
	for name, content := range files {
		writeFixture(t, cfg.RootAbs, name, content)
	}
	if cfg.SettingsPath == "" {
		cfg.SettingsPath = filepath.Join(t.TempDir(), "settings.json")
	}
	if cfg.WebFS == nil {
		cfg.WebFS = fstest.MapFS{
			"index.html":  &fstest.MapFile{Data: []byte("<html>app</html>")},
			"assets/a.js": &fstest.MapFile{Data: []byte("console.log(1)")},
		}
	}
	s, err := NewServer(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	return s
}

func serveRequest(t *testing.T, handler http.Handler, request *http.Request, status int) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, request)
	if w.Code != status {
		t.Fatalf("%s %s: status %d, want %d, body %s", request.Method, request.URL, w.Code, status, w.Body)
	}
	return w
}

func getJSON[T any](t *testing.T, s *Server, target string) T {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, target, nil)
	r.RemoteAddr = "127.0.0.1:12345"
	w := serveRequest(t, s, r, http.StatusOK)
	var result T
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func TestPathGuard(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "nested/valid.txt", "sample")
	guard, err := NewPathGuard(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, input := range []string{"../etc/passwd", "nested/../valid.txt", "%2e%2e", "%2E%2e%2fetc", "a\x00b", "..\\outside", "/etc/passwd"} {
		t.Run(input, func(t *testing.T) {
			if _, _, err := guard.Resolve(input); err == nil {
				t.Errorf("Resolve(%q) accepted an invalid path", input)
			}
		})
	}
	for input, want := range map[string]string{
		"": "", ".": "", "nested/./valid.txt": "nested/valid.txt", "nested/missing/future.txt": "nested/missing/future.txt",
	} {
		abs, rel, err := guard.Resolve(input)
		if err != nil || rel != want || abs != filepath.Join(guard.RootAbs, filepath.FromSlash(want)) {
			t.Errorf("Resolve(%q) = %q, %q, %v", input, abs, rel, err)
		}
	}

	t.Run("symlinks", func(t *testing.T) {
		outside := t.TempDir()
		writeFixture(t, outside, "secret", "outside")
		if err := os.Symlink(outside, filepath.Join(root, "out")); err != nil {
			t.Skipf("symlinks unavailable: %v", err)
		}
		for _, rel := range []string{"out", "out/secret", "out/future/file"} {
			if _, _, err := guard.Resolve(rel); err == nil {
				t.Errorf("Resolve(%q) accepted a symlink outside the root", rel)
			}
		}
		if err := os.Symlink("nested", filepath.Join(root, "in")); err != nil {
			t.Fatal(err)
		}
		abs, rel, err := guard.Resolve("in/valid.txt")
		if err != nil || rel != "in/valid.txt" || abs != filepath.Join(guard.RootAbs, "nested", "valid.txt") {
			t.Errorf("internal symlink: %q, %q, %v", abs, rel, err)
		}
		if err := os.Symlink(filepath.Join(outside, "missing"), filepath.Join(root, "dangling")); err != nil {
			t.Fatal(err)
		}
		if _, _, err := guard.Resolve("dangling/future"); err == nil {
			t.Error("accepted a dangling symlink")
		}
	})
}

func TestConfig(t *testing.T) {
	for mode, initial := range map[string]string{"dir": "", "file": "start.md"} {
		t.Run(mode, func(t *testing.T) {
			s := newTestServer(t, Config{
				Mode: mode, InitialPath: initial, RootName: "folder", ShowHidden: true, Version: "test-version",
			}, nil)
			got := getJSON[map[string]any](t, s, "/api/config")
			want := map[string]any{
				"rootName": "folder", "rootPath": s.cfg.RootAbs, "mode": mode, "initialPath": initial,
				"showHidden": true, "isLocalhost": true, "version": "test-version",
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("config = %v, want %v", got, want)
			}
			request := httptest.NewRequest(http.MethodGet, "/api/config", nil)
			request.RemoteAddr = "192.168.1.50:12345"
			w := serveRequest(t, s, request, http.StatusOK)
			got = nil
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			delete(want, "rootPath")
			want["isLocalhost"] = false
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("remote config = %v, want %v", got, want)
			}
		})
	}
}

func TestTree(t *testing.T) {
	s := newTestServer(t, Config{}, map[string]string{
		"z-dir/entry": "", "A-dir/entry": "", "Z.txt": "z", "b.md": "# b",
		".secret": "", ".git/private.txt": "", "node_modules/private.txt": "",
	})
	type response struct {
		Path    string
		Entries []fileEntry
	}
	for query, want := range map[string][]string{
		"hidden=0": {"A-dir", "z-dir", "b.md", "Z.txt"},
		"hidden=1": {".git", "A-dir", "node_modules", "z-dir", ".secret", "b.md", "Z.txt"},
	} {
		got := getJSON[response](t, s, "/api/tree?"+query)
		var names []string
		for _, entry := range got.Entries {
			names = append(names, entry.Name)
			if entry.Name == "b.md" && (entry.Kind != "markdown" || entry.Ext != ".md" || entry.Path != "b.md" || entry.Size != 3 || entry.ModTime.IsZero()) {
				t.Errorf("unexpected Markdown entry %+v", entry)
			}
		}
		if got.Path != "" || !reflect.DeepEqual(names, want) {
			t.Errorf("%s: tree %q %v, want %v", query, got.Path, names, want)
		}
	}
	nested := getJSON[response](t, s, "/api/tree?path=A-dir%2F.")
	if nested.Path != "A-dir" || len(nested.Entries) != 1 || nested.Entries[0].Path != "A-dir/entry" {
		t.Errorf("unexpected nested tree %+v", nested)
	}
}

func TestSearch(t *testing.T) {
	s := newTestServer(t, Config{}, map[string]string{
		"Alpha": "", "ALPHA.go": "", "z-alpha.md": "", "z-alpha-dir/nested.txt": "",
		".git/alpha-hidden": "", "node_modules/alpha-dependency": "",
	})
	type response struct {
		Query string
		Items []fileEntry
	}
	for query, want := range map[string][]string{
		"limit=2":  {"Alpha", "ALPHA.go"},
		"hidden=0": {"Alpha", "ALPHA.go", "z-alpha-dir", "z-alpha.md", "z-alpha-dir/nested.txt"},
		"hidden=1": {"Alpha", ".git/alpha-hidden", "ALPHA.go", "node_modules/alpha-dependency", "z-alpha-dir", "z-alpha.md", "z-alpha-dir/nested.txt"},
	} {
		got := getJSON[response](t, s, "/api/search?q=AlPhA&"+query)
		names := make([]string, 0, len(got.Items))
		for _, entry := range got.Items {
			names = append(names, entry.Path)
		}
		if got.Query != "AlPhA" || !reflect.DeepEqual(names, want) {
			t.Errorf("%s: search %q gave %v, want %v", query, got.Query, names, want)
		}
	}
}

func TestMeta(t *testing.T) {
	s := newTestServer(t, Config{}, map[string]string{
		"docs/ReadMe.MD": "# Example\n", "docs/site.tsx": "one\r\ntwo\nthree",
		"docs/B.png": "", "docs/a.avif": "", "docs/c.svg": "", "docs/.hidden.gif": "",
	})
	dir := getJSON[fileMeta](t, s, "/api/meta?path=docs")
	if !dir.IsDir || dir.ReadmePath != "docs/ReadMe.MD" {
		t.Errorf("directory meta = %+v", dir)
	}
	file := getJSON[fileMeta](t, s, "/api/meta?path=docs/site.tsx")
	if file.AbsPath != filepath.Join(s.cfg.RootAbs, "docs", "site.tsx") || file.IsDir ||
		file.Kind != "code" || file.IsBinary || file.LineCount != 3 ||
		!reflect.DeepEqual(file.SiblingImages, []string{"docs/a.avif", "docs/B.png"}) {
		t.Errorf("file meta = %+v", file)
	}
	hidden := getJSON[fileMeta](t, s, "/api/meta?path=docs/B.png&hidden=1")
	if !hidden.IsBinary || !reflect.DeepEqual(hidden.SiblingImages, []string{"docs/.hidden.gif", "docs/a.avif", "docs/B.png"}) {
		t.Errorf("image meta = %+v", hidden)
	}
	r := httptest.NewRequest(http.MethodGet, "/api/meta?path=docs/site.tsx", nil)
	w := serveRequest(t, s, r, http.StatusOK)
	if strings.Contains(w.Body.String(), `"absPath"`) {
		t.Errorf("meta exposed an absolute path to a remote client: %s", w.Body)
	}
}

func TestContent(t *testing.T) {
	s := newTestServer(t, Config{}, map[string]string{
		"sample.txt": "hello world", "binary.bin": "A\x00B", "utf8.txt": "ñ水",
	})
	type response struct {
		Path, Content, MIMEType string
		Size                    int64
		Truncated, IsBinary     bool
	}
	got := getJSON[response](t, s, "/api/content?path=sample.txt&maxBytes=5")
	if got.Path != "sample.txt" || got.Content != "hello" || got.Size != 11 || !got.Truncated || got.IsBinary ||
		got.MIMEType != "text/plain; charset=utf-8" {
		t.Errorf("text response = %+v", got)
	}
	got = getJSON[response](t, s, "/api/content?path=utf8.txt&maxBytes=3")
	if got.Content != "ñ" || !got.Truncated || got.IsBinary {
		t.Errorf("truncated UTF-8 response = %+v", got)
	}
	got = getJSON[response](t, s, "/api/content?path=binary.bin&mode=hex")
	if !got.IsBinary || got.Truncated || !strings.Contains(got.Content, "00000000  41 00 42") ||
		!strings.Contains(got.Content, "|A.B|") {
		t.Errorf("hex response = %+v", got)
	}
}

func TestRaw(t *testing.T) {
	s := newTestServer(t, Config{}, map[string]string{
		"sample.txt": "hello world", "site/main.css": "body {}", "site/main.mjs": "export {}",
		"site/index.html": "<!doctype html>", "site/icon.svg": "<svg/>",
	})
	r := httptest.NewRequest(http.MethodGet, "/api/raw/sample.txt", nil)
	r.Header.Set("Range", "bytes=0-4")
	w := serveRequest(t, s, r, http.StatusPartialContent)
	if w.Body.String() != "hello" || w.Header().Get("Content-Range") != "bytes 0-4/11" || w.Header().Get("Content-Length") != "5" {
		t.Errorf("range response = %s, %v", w.Body, w.Header())
	}
	r = httptest.NewRequest(http.MethodGet, "/api/raw/sample.txt?download=1", nil)
	w = serveRequest(t, s, r, http.StatusOK)
	disposition, params, err := mime.ParseMediaType(w.Header().Get("Content-Disposition"))
	if err != nil || disposition != "attachment" || params["filename"] != "sample.txt" {
		t.Errorf("invalid download disposition: %q (%v)", w.Header().Get("Content-Disposition"), err)
	}
	r = httptest.NewRequest(http.MethodGet, "/api/raw/sample.txt", nil)
	r.Header.Set("If-Modified-Since", w.Header().Get("Last-Modified"))
	serveRequest(t, s, r, http.StatusNotModified)

	for filename, want := range map[string]string{
		"main.css": "text/css; charset=utf-8", "main.mjs": "text/javascript; charset=utf-8",
		"index.html": "text/html; charset=utf-8", "icon.svg": "image/svg+xml",
	} {
		r := httptest.NewRequest(http.MethodGet, "/api/raw/site/"+filename, nil)
		w := serveRequest(t, s, r, http.StatusOK)
		if got := w.Header().Get("Content-Type"); got != want {
			t.Errorf("%s: Content-Type = %q, want %q", filename, got, want)
		}
		if got := w.Header().Get("Cache-Control"); got != "no-store" {
			t.Errorf("%s: Cache-Control = %q, want %q", filename, got, "no-store")
		}
	}
	for _, preview := range []struct {
		filename    string
		destination string
		policy      string
	}{
		{"index.html", "iframe", "sandbox allow-scripts allow-forms allow-popups"},
		{"index.html", "document", "sandbox allow-scripts"},
		{"icon.svg", "iframe", "sandbox allow-scripts"},
	} {
		r := httptest.NewRequest(http.MethodGet, "/api/raw/site/"+preview.filename, nil)
		r.Header.Set("Sec-Fetch-Dest", preview.destination)
		w := serveRequest(t, s, r, http.StatusOK)
		if got := w.Header().Get("Content-Security-Policy"); got != preview.policy {
			t.Errorf("%s as %s: Content-Security-Policy = %q, want %q", preview.filename, preview.destination, got, preview.policy)
		}
	}
	for _, target := range []string{"/api/raw/../sample.txt", "/api/raw/%2e%2e/sample.txt", "/api/raw/%252e%252e/sample.txt"} {
		serveRequest(t, s, httptest.NewRequest(http.MethodGet, target, nil), http.StatusBadRequest)
	}
}

func TestEvents(t *testing.T) {
	s := newTestServer(t, Config{}, map[string]string{"nested/sample.txt": "original"})
	api := httptest.NewServer(s)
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
	if res.StatusCode != http.StatusOK || res.Header.Get("Content-Type") != "text/event-stream" ||
		res.Header.Get("X-Accel-Buffering") != "no" {
		t.Fatalf("unexpected SSE response %s %v", res.Status, res.Header)
	}

	scanner := bufio.NewScanner(res.Body)
	await := func(kind, path string, isDir bool) {
		t.Helper()
		for scanner.Scan() {
			data, ok := strings.CutPrefix(scanner.Text(), "data: ")
			if !ok {
				continue
			}
			var event Event
			if err := json.Unmarshal([]byte(data), &event); err != nil {
				t.Fatal(err)
			}
			if event.Type == kind && event.Path == path {
				if event.IsDir != isDir || event.TS <= 0 {
					t.Fatalf("invalid event %+v", event)
				}
				return
			}
		}
		t.Fatalf("stream ended without %s event for %s: %v", kind, path, scanner.Err())
	}

	writeFixture(t, s.cfg.RootAbs, "nested/sample.txt", "changed")
	await("write", "nested/sample.txt", false)
	if err := os.Mkdir(filepath.Join(s.cfg.RootAbs, "added"), 0o755); err != nil {
		t.Fatal(err)
	}
	await("create", "added", true)
	writeFixture(t, s.cfg.RootAbs, "added/file.txt", "new")
	await("create", "added/file.txt", false)
}

func TestRemoteActionsForbidden(t *testing.T) {
	s := newTestServer(t, Config{}, nil)
	for _, action := range []string{"reveal", "open"} {
		r := httptest.NewRequest(http.MethodPost, "/api/action/"+action, strings.NewReader(`{"path":""}`))
		r.RemoteAddr = "192.168.1.50:12345"
		r.Header.Set("X-Forwarded-For", "127.0.0.1")
		w := serveRequest(t, s, r, http.StatusForbidden)
		if !strings.Contains(w.Header().Get("Content-Type"), "application/json") {
			t.Errorf("%s: expected JSON error, got %s", action, w.Body)
		}
	}
}

func TestStaticFallback(t *testing.T) {
	s := newTestServer(t, Config{}, nil)
	for target, want := range map[string]string{
		"/": "<html>app</html>", "/nested/preview": "<html>app</html>", "/assets/a.js": "console.log(1)",
	} {
		w := serveRequest(t, s, httptest.NewRequest(http.MethodGet, target, nil), http.StatusOK)
		if w.Body.String() != want {
			t.Errorf("%s: body = %q, want %q", target, w.Body, want)
		}
	}
	serveRequest(t, s, httptest.NewRequest(http.MethodGet, "/api/missing", nil), http.StatusNotFound)

	t.Run("missing embedded index", func(t *testing.T) {
		s := newTestServer(t, Config{WebFS: fstest.MapFS{".gitkeep": &fstest.MapFile{Mode: fs.ModePerm}}}, nil)
		serveRequest(t, s, httptest.NewRequest(http.MethodGet, "/", nil), http.StatusNotFound)
	})
}

func TestSettingsAndIgnoreNoise(t *testing.T) {
	s := newTestServer(t, Config{}, map[string]string{
		".gitignore":           "bin/\n",
		".git/HEAD":            "ref: refs/heads/main\n",
		"node_modules/a/b.js":  "console.log(1)\n",
		"src/app.ts":           "export const x = 1\n",
	})

	type settingsPayload struct {
		Settings UserSettings `json:"settings"`
		Path     string       `json:"path"`
		Writable bool         `json:"writable"`
	}
	r := httptest.NewRequest(http.MethodGet, "/api/settings", nil)
	r.RemoteAddr = "127.0.0.1:12345"
	w := serveRequest(t, s, r, http.StatusOK)
	var initial settingsPayload
	if err := json.Unmarshal(w.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if !initial.Writable || initial.Settings.Language != "auto" || initial.Settings.Theme != "system" || !initial.Settings.ShowHidden {
		t.Fatalf("unexpected initial settings: %+v", initial)
	}

	// Non-loopback clients cannot modify local settings.
	remoteReq := httptest.NewRequest(http.MethodPut, "/api/settings", strings.NewReader(`{"theme":"dark"}`))
	remoteReq.RemoteAddr = "192.168.1.50:12345"
	serveRequest(t, s, remoteReq, http.StatusForbidden)

	// Loopback partial update persists and normalizes invalid fields.
	putReq := httptest.NewRequest(http.MethodPut, "/api/settings", strings.NewReader(`{"language":"zh-CN","theme":"dark","accent":"blue","codeTabSize":99}`))
	putReq.RemoteAddr = "127.0.0.1:12345"
	w = serveRequest(t, s, putReq, http.StatusOK)
	var saved settingsPayload
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Settings.Language != "zh-CN" || saved.Settings.Theme != "dark" || saved.Settings.Accent != "blue" || saved.Settings.CodeTabSize != 4 {
		t.Fatalf("unexpected saved settings: %+v", saved.Settings)
	}
	if reloaded := NewSettingsStore(s.cfg.SettingsPath).Get(); reloaded.Language != "zh-CN" || reloaded.Accent != "blue" || reloaded.Theme != "dark" {
		t.Fatalf("settings did not persist on disk: %+v", reloaded)
	}

	invalidLangReq := httptest.NewRequest(http.MethodPut, "/api/settings", strings.NewReader(`{"language":"fr-FR"}`))
	invalidLangReq.RemoteAddr = "127.0.0.1:12345"
	w = serveRequest(t, s, invalidLangReq, http.StatusOK)
	if err := json.Unmarshal(w.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Settings.Language != "auto" {
		t.Fatalf("invalid language was not clamped to auto: %+v", saved.Settings.Language)
	}

	// ignoreNoise=1 hides .git and node_modules while preserving .gitignore.
	treeRes := getJSON[struct {
		Entries []fileEntry `json:"entries"`
	}](t, s, "/api/tree?path=&hidden=1&ignoreNoise=1")
	var names []string
	for _, entry := range treeRes.Entries {
		names = append(names, entry.Name)
	}
	if !reflect.DeepEqual(names, []string{"src", ".gitignore"}) {
		t.Fatalf("ignoreNoise tree entries = %v, want [src .gitignore]", names)
	}
	searchRes := getJSON[struct {
		Items []fileEntry `json:"items"`
	}](t, s, "/api/search?q=a&hidden=1&ignoreNoise=1")
	for _, item := range searchRes.Items {
		if strings.Contains(item.Path, "node_modules") || strings.Contains(item.Path, ".git/") {
			t.Fatalf("ignoreNoise search leaked noise item: %s", item.Path)
		}
	}
}

func TestLazyWatcherLifecycle(t *testing.T) {
	s := newTestServer(t, Config{LazyWatch: true}, map[string]string{"sample.txt": "original"})
	api := httptest.NewServer(s)
	defer api.Close()

	assertStats := func(wantSSE int64, wantWatching bool) {
		t.Helper()
		if sse, watching, _ := s.Stats(); sse != wantSSE || watching != wantWatching {
			t.Fatalf("stats = (%d, %t), want (%d, %t)", sse, watching, wantSSE, wantWatching)
		}
	}
	connectAndWrite := func(content string) {
		t.Helper()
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
		if res.StatusCode != http.StatusOK || res.Header.Get("Content-Type") != "text/event-stream" {
			t.Fatalf("unexpected SSE response %s %v", res.Status, res.Header)
		}
		assertStats(1, true)
		writeFixture(t, s.cfg.RootAbs, "sample.txt", content)
		scanner := bufio.NewScanner(res.Body)
		for scanner.Scan() {
			data, ok := strings.CutPrefix(scanner.Text(), "data: ")
			if !ok {
				continue
			}
			var event Event
			if err := json.Unmarshal([]byte(data), &event); err != nil {
				t.Fatal(err)
			}
			if event.Type == "write" && event.Path == "sample.txt" && !event.IsDir {
				return
			}
		}
		t.Fatalf("stream ended before the write event: %v", scanner.Err())
	}

	assertStats(0, false)
	connectAndWrite("first change")
	deadline := time.Now().Add(5 * time.Second)
	for {
		sse, _, _ := s.Stats()
		if sse == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("SSE client did not disconnect")
		}
		time.Sleep(10 * time.Millisecond)
	}
	assertStats(0, true)
	if !s.SuspendWatcher() {
		t.Fatal("watcher did not suspend")
	}
	assertStats(0, false)
	connectAndWrite("second change after reconnect")
}

func TestSharedSettingsStore(t *testing.T) {
	store := NewSettingsStore(filepath.Join(t.TempDir(), "settings.json"))
	first := newTestServer(t, Config{Settings: store}, nil)
	second := newTestServer(t, Config{Settings: store}, nil)

	read := func(s *Server) UserSettings {
		t.Helper()
		req := httptest.NewRequest(http.MethodGet, "/api/settings", nil)
		req.RemoteAddr = "127.0.0.1:12345"
		res := serveRequest(t, s, req, http.StatusOK)
		var payload struct {
			Settings UserSettings `json:"settings"`
		}
		if err := json.Unmarshal(res.Body.Bytes(), &payload); err != nil {
			t.Fatal(err)
		}
		return payload.Settings
	}

	if initial := read(second); initial.Theme != "system" {
		t.Fatalf("initial theme = %q", initial.Theme)
	}
	req := httptest.NewRequest(http.MethodPut, "/api/settings", strings.NewReader(`{"theme":"dark","showHidden":false}`))
	req.RemoteAddr = "127.0.0.1:12345"
	serveRequest(t, first, req, http.StatusOK)
	if settings := read(second); settings.Theme != "dark" || settings.ShowHidden {
		t.Fatalf("second server did not see saved settings: %+v", settings)
	}
}
