package server

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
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
	WebFS              fs.FS
}

// Server serves previews rooted at one directory and owns its filesystem watcher.
type Server struct {
	cfg      Config
	guard    *PathGuard
	root     *os.Root
	watcher  *Watcher
	git      *gitRepo
	settings *SettingsStore
	web      http.Handler
	routes   *http.ServeMux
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
	s := &Server{
		cfg: cfg, guard: guard, root: root, git: detectGitRepo(guard.RootAbs),
		settings: NewSettingsStore(cfg.SettingsPath),
		web:      http.FileServerFS(cfg.WebFS), routes: http.NewServeMux(),
	}
	var controlDirs []string
	if s.git != nil {
		controlDirs = []string{s.git.gitDir, s.git.commonDir}
	}
	s.watcher, err = NewWatcher(guard.RootAbs, controlDirs...)
	if err != nil {
		_ = root.Close()
		return nil, err
	}
	if s.git != nil {
		if err := s.watcher.AddGitWatch(s.git.gitDir, s.git.commonDir); err != nil {
			warnGitWatch(err)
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

// CloseEvents disconnects active SSE clients so HTTP shutdown can finish.
func (s *Server) CloseEvents() error {
	return s.watcher.Close()
}

func (s *Server) Close() error {
	return errors.Join(s.CloseEvents(), s.root.Close())
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	gitRequest := strings.HasPrefix(r.URL.Path, "/api/git/")
	if gitRequest {
		w.Header().Set("Cache-Control", "no-store")
		if s.git == nil {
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
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/")
	if fs.ValidPath(name) {
		info, err := fs.Stat(s.cfg.WebFS, name)
		if err == nil && !info.IsDir() {
			s.web.ServeHTTP(w, r)
			return
		}
	}
	index, err := fs.ReadFile(s.cfg.WebFS, "index.html")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(index)
}

func isLoopbackRequest(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	return err == nil && net.ParseIP(host).IsLoopback()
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
	}{
		RootName: s.cfg.RootName, Mode: s.cfg.Mode, InitialPath: s.cfg.InitialPath,
		ShowHidden: s.cfg.ShowHidden, ShowHiddenExplicit: s.cfg.ShowHiddenExplicit,
		IsLocalhost: local, Version: s.cfg.Version, Git: s.git != nil,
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
	if path := s.settings.Path(); local && (s.git == nil || !withinDir(s.git.repoRoot, path)) {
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
	ch, cancel := s.watcher.Subscribe()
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

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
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
