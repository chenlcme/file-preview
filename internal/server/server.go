package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/chenlcme/file-preview/internal/webembed"
)

type Config struct {
	RootAbs            string
	RootName           string
	Mode               string
	InitialPath        string
	ShowHidden         bool
	ShowHiddenExplicit bool
	Host               string
	Port               int
	Version            string
	SettingsPath       string
	Settings           *SettingsStore
	WebFS              fs.FS
	LazyWatch          bool
	Daemon             bool
	WorkspaceID        string
}

// Server serves previews rooted at one directory and owns its filesystem watcher.
type Server struct {
	cfg          Config
	guard        *PathGuard
	root         *os.Root
	watcherMu    sync.Mutex
	watcher      *Watcher
	closed       bool
	activeSSE    atomic.Int64
	lastActivity atomic.Int64
	gitRefreshMu sync.Mutex
	gitMu        sync.RWMutex
	git          *gitRepo
	settings     *SettingsStore
	web          http.Handler
	routes       *http.ServeMux
}

func NewServer(cfg Config) (*Server, error) {
	guard, err := NewPathGuard(cfg.RootAbs)
	if err != nil {
		return nil, err
	}
	if cfg.WebFS == nil {
		cfg.WebFS, err = webembed.FS()
		if err != nil {
			return nil, err
		}
	}
	cfg.RootAbs = guard.RootAbs
	if cfg.RootName == "" {
		cfg.RootName = filepath.Base(guard.RootAbs)
	}
	root, err := os.OpenRoot(guard.RootAbs)
	if err != nil {
		return nil, err
	}
	settings := cfg.Settings
	if settings == nil {
		settings = NewSettingsStore(cfg.SettingsPath)
	}
	s := &Server{
		cfg: cfg, guard: guard, root: root, git: detectGitRepo(guard.RootAbs),
		settings: settings,
		web:      http.FileServerFS(cfg.WebFS), routes: http.NewServeMux(),
	}
	s.lastActivity.Store(time.Now().UnixNano())
	if !cfg.LazyWatch {
		if _, err := s.ensureWatcher(false); err != nil {
			_ = root.Close()
			return nil, err
		}
	}
	s.routes.HandleFunc("GET /api/config", s.config)
	s.routes.HandleFunc("GET /api/settings", s.getSettings)
	s.routes.HandleFunc("PUT /api/settings", s.putSettings)
	s.routes.HandleFunc("GET /api/tree", s.tree)
	s.routes.HandleFunc("GET /api/search", s.search)
	s.routes.HandleFunc("GET /api/meta", s.meta)
	s.routes.HandleFunc("GET /api/content", s.content)
	s.routes.HandleFunc("GET /api/events", s.events)
	s.routes.HandleFunc("GET /api/git/status", s.gitStatus)
	s.routes.HandleFunc("GET /api/git/branches", s.gitBranches)
	s.routes.HandleFunc("GET /api/git/diff", s.gitDiff)
	s.routes.HandleFunc("GET /api/git/log", s.gitLog)
	s.routes.HandleFunc("GET /api/git/commit", s.gitCommit)
	s.routes.HandleFunc("GET /api/git/file-summary", s.gitFileSummary)
	s.routes.HandleFunc("GET /api/git/blame", s.gitBlame)
	s.routes.HandleFunc("GET /api/git/meta", s.gitMeta)
	s.routes.HandleFunc("GET /api/git/content", s.gitContent)
	s.routes.HandleFunc("POST /api/action/reveal", s.action(RevealInFileManager))
	s.routes.HandleFunc("POST /api/action/open", s.action(OpenWithDefaultApp))
	s.routes.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "unknown API endpoint")
	})
	return s, nil
}

func (s *Server) ensureWatcher(refreshGit bool) (*Watcher, error) {
	s.watcherMu.Lock()
	if s.closed {
		s.watcherMu.Unlock()
		return nil, fs.ErrClosed
	}
	if s.watcher != nil {
		w := s.watcher
		s.watcherMu.Unlock()
		return w, nil
	}
	s.watcherMu.Unlock()

	if refreshGit {
		s.refreshGit(context.Background(), false)
	}

	s.watcherMu.Lock()
	defer s.watcherMu.Unlock()
	if s.closed {
		return nil, fs.ErrClosed
	}
	if s.watcher != nil {
		return s.watcher, nil
	}
	repo := s.gitRepo()
	var controlDirs []string
	if repo != nil {
		controlDirs = []string{repo.gitDir, repo.commonDir}
	}
	w, err := newWatcher(s.guard.RootAbs, s.handleRepoChange, controlDirs...)
	if err != nil {
		return nil, err
	}
	if repo != nil {
		if err := w.AddGitWatch(repo.gitDir, repo.commonDir); err != nil {
			warnGitWatch(err)
		}
	}
	s.watcher = w
	return w, nil
}

// SuspendWatcher stops the filesystem watcher when no SSE clients are connected.
func (s *Server) SuspendWatcher() bool {
	s.watcherMu.Lock()
	if s.activeSSE.Load() > 0 || s.watcher == nil {
		s.watcherMu.Unlock()
		return false
	}
	w := s.watcher
	s.watcher = nil
	s.watcherMu.Unlock()
	_ = w.Close()
	return true
}

// Stats returns active SSE subscriber count, watcher state, and last request time.
func (s *Server) Stats() (activeSSE int64, watching bool, lastActivity time.Time) {
	s.watcherMu.Lock()
	watching = s.watcher != nil
	s.watcherMu.Unlock()
	return s.activeSSE.Load(), watching, time.Unix(0, s.lastActivity.Load())
}

func (s *Server) gitRepo() *gitRepo {
	s.gitMu.RLock()
	defer s.gitMu.RUnlock()
	return s.git
}

// HasGit reports whether the workspace is backed by a Git repository.
func (s *Server) HasGit() bool {
	return s.gitRepo() != nil
}

// RefreshGit re-detects Git repository state, updates watcher watches, and notifies SSE clients if changed.
func (s *Server) RefreshGit() bool {
	return s.refreshGit(context.Background(), true) != nil
}

func (s *Server) ensureGit(ctx context.Context) *gitRepo {
	if g := s.gitRepo(); g != nil && g.stillValid() {
		return g
	}
	return s.refreshGit(ctx, true)
}

func (s *Server) refreshGit(ctx context.Context, broadcast bool) *gitRepo {
	return s.syncGitRepo(ctx, false, broadcast)
}

func (s *Server) handleRepoChange(ctx context.Context) {
	s.syncGitRepo(ctx, true, true)
}

func hasDotGit(rootAbs string) bool {
	_, err := os.Lstat(filepath.Join(rootAbs, ".git"))
	return err == nil
}

func (s *Server) syncGitRepo(ctx context.Context, retryInit, broadcast bool) *gitRepo {
	s.gitRefreshMu.Lock()
	defer s.gitRefreshMu.Unlock()

	prev := s.gitRepo()
	next := detectGitRepoContext(ctx, s.guard.RootAbs)
	if retryInit && next == nil && prev == nil && hasDotGit(s.guard.RootAbs) {
		for _, delay := range []time.Duration{100 * time.Millisecond, 200 * time.Millisecond, 400 * time.Millisecond} {
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return prev
			case <-timer.C:
			}
			if next = detectGitRepoContext(ctx, s.guard.RootAbs); next != nil {
				break
			}
			if !hasDotGit(s.guard.RootAbs) {
				break
			}
		}
	}
	if ctx.Err() != nil {
		return prev
	}
	if sameGitRepo(prev, next) {
		return prev
	}

	s.gitMu.Lock()
	s.git = next
	s.gitMu.Unlock()

	s.watcherMu.Lock()
	w := s.watcher
	s.watcherMu.Unlock()
	if w != nil {
		var err error
		if next != nil {
			err = w.SetGitWatch(next.gitDir, next.commonDir)
		} else {
			err = w.SetGitWatch("", "")
		}
		if err != nil && !errors.Is(err, fs.ErrClosed) {
			warnGitWatch(err)
		}
		if broadcast {
			if (prev != nil) != (next != nil) {
				w.Notify("config")
			} else {
				w.Notify("git")
			}
		}
	}
	return next
}

// CloseEvents disconnects active SSE clients so HTTP shutdown can finish.
func (s *Server) CloseEvents() error {
	s.watcherMu.Lock()
	s.closed = true
	w := s.watcher
	s.watcher = nil
	s.watcherMu.Unlock()
	if w == nil {
		return nil
	}
	return w.Close()
}

func (s *Server) Close() error {
	return errors.Join(s.CloseEvents(), s.root.Close())
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.lastActivity.Store(time.Now().UnixNano())
	gitRequest := strings.HasPrefix(r.URL.Path, "/api/git/")
	if gitRequest {
		w.Header().Set("Cache-Control", "no-store")
		if s.ensureGit(r.Context()) == nil {
			writeError(w, http.StatusNotFound, "not a git repository")
			return
		}
	}
	rawRequest := strings.HasPrefix(r.URL.Path, "/api/raw/")
	if (gitRequest || rawRequest) && r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	// Check the original raw path before ServeMux can clean it.
	switch {
	case rawRequest:
		s.raw(w, r)
	case strings.HasPrefix(r.URL.Path, "/api/git/raw/"):
		s.gitRaw(w, r)
	case strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/api":
		s.routes.ServeHTTP(w, r)
	default:
		s.static(w, r)
	}
}

func (s *Server) static(w http.ResponseWriter, r *http.Request) {
	ServeStatic(w, r, s.cfg.WebFS, s.web)
}

// ServeStatic serves embedded static assets with SPA index.html fallback.
func ServeStatic(w http.ResponseWriter, r *http.Request, webFS fs.FS, fileServer http.Handler) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/")
	if fs.ValidPath(name) {
		info, err := fs.Stat(webFS, name)
		if err == nil && !info.IsDir() {
			fileServer.ServeHTTP(w, r)
			return
		}
	}
	index, err := fs.ReadFile(webFS, "index.html")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(index)
}

// IsLoopbackRequest reports whether the request originated from a loopback address.
func IsLoopbackRequest(r *http.Request) bool {
	return isLoopbackRequest(r)
}

func isLoopbackRequest(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	return err == nil && net.ParseIP(host).IsLoopback()
}

// RequireLoopbackSameOrigin enforces loopback origin and same-origin headers for mutations.
func RequireLoopbackSameOrigin(w http.ResponseWriter, r *http.Request) bool {
	return requireLoopbackSameOrigin(w, r)
}

func requireLoopbackSameOrigin(w http.ResponseWriter, r *http.Request) bool {
	if !isLoopbackRequest(r) {
		writeError(w, http.StatusForbidden, "action requires a loopback connection")
		return false
	}
	origin := r.Header.Get("Origin")
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" ||
		(origin != "" && origin != "http://"+r.Host && origin != "https://"+r.Host) {
		writeError(w, http.StatusForbidden, "action requires a same-origin request")
		return false
	}
	return true
}

func (s *Server) config(w http.ResponseWriter, r *http.Request) {
	repo := s.refreshGit(r.Context(), true)
	local := isLoopbackRequest(r)
	data := struct {
		RootName           string `json:"rootName"`
		RootPath           string `json:"rootPath,omitempty"`
		Mode               string `json:"mode"`
		InitialPath        string `json:"initialPath"`
		ShowHidden         bool   `json:"showHidden"`
		ShowHiddenExplicit bool   `json:"showHiddenExplicit,omitempty"`
		IsLocalhost        bool   `json:"isLocalhost"`
		Version            string `json:"version"`
		Git                bool   `json:"git,omitempty"`
		Daemon             bool   `json:"daemon,omitempty"`
		WorkspaceID        string `json:"workspaceId,omitempty"`
	}{
		RootName: s.cfg.RootName, Mode: s.cfg.Mode, InitialPath: s.cfg.InitialPath,
		ShowHidden: s.cfg.ShowHidden, ShowHiddenExplicit: s.cfg.ShowHiddenExplicit,
		IsLocalhost: local, Version: s.cfg.Version, Git: repo != nil,
		Daemon: s.cfg.Daemon, WorkspaceID: s.cfg.WorkspaceID,
	}
	if local {
		data.RootPath = s.cfg.RootAbs
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, data)
}

func (s *Server) settingsResponse(local bool, settings UserSettings) any {
	resp := struct {
		Settings UserSettings `json:"settings"`
		Path     string       `json:"path,omitempty"`
		Writable bool         `json:"writable"`
	}{
		Settings: settings,
		Writable: local,
	}
	repo := s.gitRepo()
	if path := s.settings.Path(); local && (repo == nil || !withinDir(repo.repoRoot, path)) {
		resp.Path = path
	}
	return resp
}

func (s *Server) getSettings(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, s.settingsResponse(isLoopbackRequest(r), s.settings.Get()))
}

func (s *Server) putSettings(w http.ResponseWriter, r *http.Request) {
	if !requireLoopbackSameOrigin(w, r) {
		return
	}
	next := s.settings.Get()
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	if err := decoder.Decode(&next); err != nil || decoder.Decode(new(any)) != io.EOF {
		writeError(w, http.StatusBadRequest, "expected a JSON settings object")
		return
	}
	saved, err := s.settings.Save(next)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not save settings")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, s.settingsResponse(true, saved))
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming unavailable")
		return
	}
	s.activeSSE.Add(1)
	defer func() {
		s.activeSSE.Add(-1)
		s.lastActivity.Store(time.Now().UnixNano())
	}()
	watcher, err := s.ensureWatcher(true)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "watcher unavailable")
		return
	}
	ch, cancel := watcher.Subscribe()
	defer cancel()
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	if _, err := io.WriteString(w, ": connected\n\n"); err != nil {
		return
	}
	flusher.Flush()

	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case event, ok := <-ch:
			if !ok {
				return
			}
			data, err := json.Marshal(event)
			if err != nil {
				return
			}
			if _, err := io.WriteString(w, "data: "+string(data)+"\n\n"); err != nil {
				return
			}
		case <-ticker.C:
			if _, err := io.WriteString(w, ": ping\n\n"); err != nil {
				return
			}
		}
		flusher.Flush()
	}
}

func (s *Server) action(run func(string) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !requireLoopbackSameOrigin(w, r) {
			return
		}
		var body struct {
			Path *string `json:"path"`
		}
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		if err := decoder.Decode(&body); err != nil || body.Path == nil || decoder.Decode(new(any)) != io.EOF {
			writeError(w, http.StatusBadRequest, "expected a JSON object with a path")
			return
		}
		abs, _, err := s.guard.Resolve(*body.Path)
		if err != nil {
			writeFileError(w, err)
			return
		}
		name, err := filepath.Rel(s.cfg.RootAbs, abs)
		if err == nil {
			_, err = s.root.Stat(name)
		}
		if err != nil {
			writeFileError(w, err)
			return
		}
		if err := run(abs); err != nil {
			writeError(w, http.StatusInternalServerError, "desktop action failed")
			return
		}
		writeJSON(w, http.StatusOK, struct {
			OK bool `json:"ok"`
		}{OK: true})
	}
}

// WriteJSON writes a JSON response with status code.
func WriteJSON(w http.ResponseWriter, status int, value any) {
	writeJSON(w, status, value)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// WriteError writes a JSON error payload.
func WriteError(w http.ResponseWriter, status int, message string) {
	writeError(w, status, message)
}

// ListenWithFallback binds the requested port or falls back to nearby/ephemeral ports when !explicit.
func ListenWithFallback(host string, port int, explicit bool) (net.Listener, error) {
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

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, struct {
		Error string `json:"error"`
	}{Error: message})
}

func writeFileError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errInvalidPath):
		writeError(w, http.StatusBadRequest, "invalid path")
	case errors.Is(err, fs.ErrNotExist):
		writeError(w, http.StatusNotFound, "path not found")
	case errors.Is(err, fs.ErrPermission):
		writeError(w, http.StatusForbidden, "permission denied")
	default:
		writeError(w, http.StatusInternalServerError, "could not read path")
	}
}
