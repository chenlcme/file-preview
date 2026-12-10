package daemon

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/chenlcme/file-preview/internal/server"
	"github.com/chenlcme/file-preview/internal/webembed"
)

const defaultSweepInterval = 30 * time.Second

type RunOptions struct {
	StateDir           string
	Host               string
	Port               int
	PortExplicit       bool
	Version            string
	IdleTimeout        time.Duration
	WatcherIdleTimeout time.Duration
	SweepInterval      time.Duration
	WebFS              fs.FS
}

type StatusResponse struct {
	Service          string          `json:"service"`
	PID              int             `json:"pid"`
	Version          string          `json:"version"`
	Host             string          `json:"host"`
	Port             int             `json:"port"`
	StartedAt        time.Time       `json:"startedAt"`
	UptimeSec        int64           `json:"uptimeSec"`
	IdleTimeout      string          `json:"idleTimeout"`
	ExecPath         string          `json:"execPath,omitempty"`
	ExecModTime      int64           `json:"execModTime,omitempty"`
	WorkspaceCount   int             `json:"workspaceCount"`
	ActiveWorkspaces int             `json:"activeWorkspaces"`
	ActiveSSE        int64           `json:"activeSSE"`
	Workspaces       []WorkspaceInfo `json:"workspaces"`
}

type OpenRequest struct {
	Path               string `json:"path"`
	ShowHidden         bool   `json:"showHidden"`
	ShowHiddenExplicit bool   `json:"showHiddenExplicit"`
}

type OpenResponse struct {
	ID          string `json:"id"`
	RootName    string `json:"rootName"`
	RootPath    string `json:"rootPath"`
	Mode        string `json:"mode"`
	InitialPath string `json:"initialPath,omitempty"`
	URL         string `json:"url"`
}

type CloseRequest struct {
	Target string `json:"target"`
	All    bool   `json:"all"`
}

type Daemon struct {
	state      State
	manager    *Manager
	webFS      fs.FS
	fileServer http.Handler
	shutdown   func()
}

func NewDaemon(state State, manager *Manager, shutdown func()) *Daemon {
	webFS := manager.WebFS()
	return &Daemon{
		state:      state,
		manager:    manager,
		webFS:      webFS,
		fileServer: http.FileServerFS(webFS),
		shutdown:   shutdown,
	}
}

func (d *Daemon) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/_daemon/") {
		d.serveControl(w, r)
		return
	}

	if strings.HasPrefix(r.URL.Path, "/w/") {
		d.serveWorkspace(w, r)
		return
	}

	if r.URL.Path == "/api" || strings.HasPrefix(r.URL.Path, "/api/") {
		d.manager.TouchActivity()
		d.serveGlobalAPI(w, r)
		return
	}

	d.manager.TouchActivity()
	server.ServeStatic(w, r, d.webFS, d.fileServer)
}

func (d *Daemon) authorized(r *http.Request) bool {
	if !server.IsLoopbackRequest(r) {
		return false
	}
	auth := r.Header.Get("Authorization")
	token, ok := strings.CutPrefix(auth, "Bearer ")
	if !ok {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(token), []byte(d.state.Token)) == 1
}

func (d *Daemon) serveControl(w http.ResponseWriter, r *http.Request) {
	if !d.authorized(r) {
		server.WriteError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	w.Header().Set("Cache-Control", "no-store")

	switch r.URL.Path {
	case "/_daemon/status":
		if r.Method != http.MethodGet {
			w.Header().Set("Allow", "GET")
			server.WriteError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		total, active, sse := d.manager.Stats()
		// Deliberately do not reset idle timer when status is polled.
		server.WriteJSON(w, http.StatusOK, StatusResponse{
			Service:          ServiceName,
			PID:              d.state.PID,
			Version:          d.state.Version,
			Host:             d.state.Host,
			Port:             d.state.Port,
			StartedAt:        d.state.StartedAt,
			UptimeSec:        int64(time.Since(d.state.StartedAt).Seconds()),
			IdleTimeout:      d.state.IdleTimeout,
			ExecPath:         d.state.ExecPath,
			ExecModTime:      d.state.ExecModTime,
			WorkspaceCount:   total,
			ActiveWorkspaces: active,
			ActiveSSE:        sse,
			Workspaces:       d.manager.List(true),
		})
	case "/_daemon/open":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			server.WriteError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		var req OpenRequest
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		if err := dec.Decode(&req); err != nil || req.Path == "" || dec.Decode(new(any)) != io.EOF {
			server.WriteError(w, http.StatusBadRequest, "expected JSON with path")
			return
		}
		rec, mode, initialPath, err := d.manager.Open(req.Path)
		if err != nil {
			server.WriteError(w, http.StatusBadRequest, err.Error())
			return
		}
		targetURL := d.workspaceURL(rec.ID, mode, initialPath, req.ShowHidden, req.ShowHiddenExplicit)
		server.WriteJSON(w, http.StatusOK, OpenResponse{
			ID:          rec.ID,
			RootName:    rec.RootName,
			RootPath:    rec.RootAbs,
			Mode:        mode,
			InitialPath: initialPath,
			URL:         targetURL,
		})
	case "/_daemon/close":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			server.WriteError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		var req CloseRequest
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		if err := dec.Decode(&req); err != nil || dec.Decode(new(any)) != io.EOF {
			server.WriteError(w, http.StatusBadRequest, "expected JSON close request")
			return
		}
		var (
			removed int
			err     error
		)
		if req.All {
			removed, err = d.manager.CloseAll()
		} else {
			removed, err = d.manager.CloseWorkspace(req.Target)
		}
		if err != nil {
			server.WriteError(w, http.StatusInternalServerError, err.Error())
			return
		}
		server.WriteJSON(w, http.StatusOK, struct {
			Removed int `json:"removed"`
		}{Removed: removed})
	case "/_daemon/shutdown":
		if r.Method != http.MethodPost {
			w.Header().Set("Allow", "POST")
			server.WriteError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		server.WriteJSON(w, http.StatusOK, struct {
			OK bool `json:"ok"`
		}{OK: true})
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		if d.shutdown != nil {
			d.shutdown()
		}
	default:
		server.WriteError(w, http.StatusNotFound, "unknown daemon endpoint")
	}
}

func (d *Daemon) workspaceURL(id, mode, initialPath string, showHidden, showHiddenExplicit bool) string {
	u := &url.URL{
		Scheme: "http",
		Host:   net.JoinHostPort(BrowserHost(d.state.Host), strconv.Itoa(d.state.Port)),
		Path:   "/w/" + id + "/",
	}
	q := u.Query()
	if mode == "file" && initialPath != "" {
		q.Set("path", initialPath)
		q.Set("mode", "file")
	}
	if showHiddenExplicit {
		if showHidden {
			q.Set("hidden", "1")
		} else {
			q.Set("hidden", "0")
		}
	}
	u.RawQuery = q.Encode()
	return u.String()
}

func (d *Daemon) serveWorkspace(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/w/")
	id, sub, hasSlash := strings.Cut(rest, "/")
	if id == "" || strings.Contains(id, "..") {
		server.WriteError(w, http.StatusNotFound, "workspace not found")
		return
	}
	if !hasSlash {
		target := "/w/" + id + "/"
		if r.URL.RawQuery != "" {
			target += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, target, http.StatusTemporaryRedirect)
		return
	}

	d.manager.TouchActivity()
	subPath := "/" + sub
	if subPath == "/api" || strings.HasPrefix(subPath, "/api/") {
		srv, rec, err := d.manager.GetServer(id)
		if err != nil {
			switch {
			case errors.Is(err, ErrWorkspaceNotFound):
				server.WriteError(w, http.StatusNotFound, "workspace not found")
			case errors.Is(err, ErrWorkspaceMissing):
				server.WriteError(w, http.StatusGone, "workspace directory no longer exists")
			default:
				server.WriteError(w, http.StatusInternalServerError, "could not open workspace")
			}
			return
		}
		r2 := r.Clone(r.Context())
		prefix := "/w/" + id
		r2.URL.Path = strings.TrimPrefix(r.URL.Path, prefix)
		if r2.URL.Path == "" {
			r2.URL.Path = "/"
		}
		if r.URL.RawPath != "" {
			rawRest := strings.TrimPrefix(r.URL.RawPath, prefix)
			if rawRest == "" {
				rawRest = "/"
			}
			r2.URL.RawPath = rawRest
		}
		srv.ServeHTTP(w, r2)
		if hasGit := srv.HasGit(); hasGit != rec.Git {
			d.manager.syncRecordGit(id, hasGit)
		}
		return
	}

	// Non-API routes under /w/<id>/ render the SPA shell.
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	index, err := fs.ReadFile(d.webFS, "index.html")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(index)
}

func (d *Daemon) serveGlobalAPI(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	switch {
	case r.URL.Path == "/api/config":
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			server.WriteError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		server.WriteJSON(w, http.StatusOK, struct {
			RootName    string `json:"rootName"`
			Mode        string `json:"mode"`
			InitialPath string `json:"initialPath"`
			ShowHidden  bool   `json:"showHidden"`
			IsLocalhost bool   `json:"isLocalhost"`
			Version     string `json:"version"`
			Daemon      bool   `json:"daemon"`
		}{
			RootName:    "fp",
			Mode:        "hub",
			ShowHidden:  true,
			IsLocalhost: server.IsLoopbackRequest(r),
			Version:     d.state.Version,
			Daemon:      true,
		})
	case r.URL.Path == "/api/settings":
		d.serveGlobalSettings(w, r)
	case r.URL.Path == "/api/workspaces":
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			server.WriteError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		local := server.IsLoopbackRequest(r)
		server.WriteJSON(w, http.StatusOK, struct {
			Daemon     bool            `json:"daemon"`
			Version    string          `json:"version"`
			Port       int             `json:"port"`
			Workspaces []WorkspaceInfo `json:"workspaces"`
		}{
			Daemon:     true,
			Version:    d.state.Version,
			Port:       d.state.Port,
			Workspaces: d.manager.List(local),
		})
	case strings.HasPrefix(r.URL.Path, "/api/workspaces/"):
		if r.Method != http.MethodDelete {
			w.Header().Set("Allow", "DELETE")
			server.WriteError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}
		if !server.RequireLoopbackSameOrigin(w, r) {
			return
		}
		id := strings.TrimPrefix(r.URL.Path, "/api/workspaces/")
		if id == "" || strings.Contains(id, "/") {
			server.WriteError(w, http.StatusBadRequest, "invalid workspace id")
			return
		}
		removed, err := d.manager.CloseWorkspace(id)
		if err != nil {
			server.WriteError(w, http.StatusInternalServerError, "could not remove workspace")
			return
		}
		if removed == 0 {
			server.WriteError(w, http.StatusNotFound, "workspace not found")
			return
		}
		server.WriteJSON(w, http.StatusOK, struct {
			OK bool `json:"ok"`
		}{OK: true})
	default:
		server.WriteError(w, http.StatusNotFound, "unknown API endpoint")
	}
}

func (d *Daemon) serveGlobalSettings(w http.ResponseWriter, r *http.Request) {
	store := d.manager.Settings()
	buildPayload := func(local bool, s server.UserSettings) any {
		resp := struct {
			Settings server.UserSettings `json:"settings"`
			Path     string              `json:"path,omitempty"`
			Writable bool                `json:"writable"`
		}{
			Settings: s,
			Writable: local,
		}
		if local {
			resp.Path = store.Path()
		}
		return resp
	}
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		server.WriteJSON(w, http.StatusOK, buildPayload(server.IsLoopbackRequest(r), store.Get()))
	case http.MethodPut:
		if !server.RequireLoopbackSameOrigin(w, r) {
			return
		}
		next := store.Get()
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
		if err := dec.Decode(&next); err != nil || dec.Decode(new(any)) != io.EOF {
			server.WriteError(w, http.StatusBadRequest, "expected a JSON settings object")
			return
		}
		saved, err := store.Save(next)
		if err != nil {
			server.WriteError(w, http.StatusInternalServerError, "could not save settings")
			return
		}
		server.WriteJSON(w, http.StatusOK, buildPayload(true, saved))
	default:
		w.Header().Set("Allow", "GET, HEAD, PUT")
		server.WriteError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// RunDaemon starts the background daemon HTTP server and blocks until shutdown.
func RunDaemon(ctx context.Context, opts RunOptions) error {
	if opts.StateDir == "" {
		opts.StateDir = StateDir()
	}
	if opts.Host == "" {
		opts.Host = DefaultHost
	}
	if !IsLoopbackHost(opts.Host) {
		return fmt.Errorf("daemon must listen on a loopback host, got %q", opts.Host)
	}
	if opts.Port == 0 && !opts.PortExplicit {
		opts.Port = DefaultPort
	}
	if opts.WatcherIdleTimeout == 0 {
		opts.WatcherIdleTimeout = DefaultWatcherIdleTimeout
	}
	if opts.SweepInterval <= 0 {
		opts.SweepInterval = defaultSweepInterval
	}
	if opts.WebFS == nil {
		var err error
		opts.WebFS, err = webembed.FS()
		if err != nil {
			return err
		}
	}
	if err := os.MkdirAll(opts.StateDir, 0o755); err != nil {
		return err
	}
	token, err := GenerateToken()
	if err != nil {
		return err
	}
	listener, err := server.ListenWithFallback(opts.Host, opts.Port, opts.PortExplicit)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}
	defer listener.Close()

	bound := listener.Addr().(*net.TCPAddr)
	execPath, execMod := ExecIdentity()
	state := State{
		Service:     ServiceName,
		PID:         os.Getpid(),
		Version:     opts.Version,
		Host:        opts.Host,
		Port:        bound.Port,
		Token:       token,
		ExecPath:    execPath,
		ExecModTime: execMod,
		IdleTimeout: opts.IdleTimeout.String(),
		StartedAt:   time.Now().UTC(),
	}

	ctx, stopSignal := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stopSignal()

	stopCh := make(chan struct{})
	var stopOnce sync.Once
	triggerStop := func() {
		stopOnce.Do(func() { close(stopCh) })
	}

	mgr, err := NewManager(ManagerConfig{
		StateDir:           opts.StateDir,
		Version:            opts.Version,
		Settings:           server.NewSettingsStore(filepathOrEmpty(opts.StateDir, "settings.json")),
		WebFS:              opts.WebFS,
		WatcherIdleTimeout: opts.WatcherIdleTimeout,
		DaemonIdleTimeout:  opts.IdleTimeout,
		OnIdleShutdown: func() {
			log.Printf("fp-daemon: idle timeout reached (%s), shutting down", opts.IdleTimeout)
			triggerStop()
		},
	})
	if err != nil {
		return err
	}
	if err := mgr.Load(); err != nil {
		log.Printf("fp-daemon: load workspaces: %v", err)
	}
	defer mgr.CloseAllServers()

	d := NewDaemon(state, mgr, triggerStop)
	httpServer := &http.Server{
		Handler:           d,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       time.Minute,
	}

	if err := WriteState(opts.StateDir, state); err != nil {
		return fmt.Errorf("write daemon state: %w", err)
	}
	defer func() {
		_ = RemoveState(opts.StateDir, state.Token)
	}()

	served := make(chan error, 1)
	go func() {
		served <- httpServer.Serve(listener)
	}()

	sweeperDone := make(chan struct{})
	go func() {
		defer close(sweeperDone)
		ticker := time.NewTicker(opts.SweepInterval)
		defer ticker.Stop()
		for {
			select {
			case <-stopCh:
				return
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				mgr.Sweep(now)
			}
		}
	}()

	log.Printf("fp-daemon: pid=%d version=%s listening at %s (idle=%s)", state.PID, state.Version, state.BaseURL(), opts.IdleTimeout)

	select {
	case err := <-served:
		triggerStop()
		<-sweeperDone
		return err
	case <-stopCh:
	case <-ctx.Done():
	}

	triggerStop()
	<-sweeperDone
	mgr.CloseAllServers()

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

func filepathOrEmpty(dir, name string) string {
	if dir == "" {
		return ""
	}
	return dir + string(os.PathSeparator) + name
}
