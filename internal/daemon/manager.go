package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/chenlcme/file-preview/internal/server"
	"github.com/chenlcme/file-preview/internal/webembed"
)

const maxWorkspaces = 50

var (
	ErrWorkspaceNotFound = errors.New("workspace not found")
	ErrWorkspaceMissing  = errors.New("workspace directory no longer exists")
)

type WorkspaceRecord struct {
	ID           string    `json:"id"`
	RootAbs      string    `json:"rootAbs"`
	RootName     string    `json:"rootName"`
	Git          bool      `json:"git,omitempty"`
	LastAccessed time.Time `json:"lastAccessed"`
	CreatedAt    time.Time `json:"createdAt"`
}

type WorkspaceInfo struct {
	ID           string    `json:"id"`
	RootName     string    `json:"rootName"`
	RootPath     string    `json:"rootPath,omitempty"`
	URL          string    `json:"url"`
	Git          bool      `json:"git,omitempty"`
	Exists       bool      `json:"exists"`
	Active       bool      `json:"active"`
	Watching     bool      `json:"watching"`
	SSEClients   int64     `json:"sseClients"`
	LastAccessed time.Time `json:"lastAccessed"`
}

type ManagerConfig struct {
	StateDir           string
	Version            string
	Settings           *server.SettingsStore
	WebFS              fs.FS
	WatcherIdleTimeout time.Duration
	DaemonIdleTimeout  time.Duration
	OnIdleShutdown     func()
}

// Manager tracks registered workspaces and manages lazy per-workspace Servers.
type Manager struct {
	mu                 sync.Mutex
	stateDir           string
	version            string
	settings           *server.SettingsStore
	webFS              fs.FS
	watcherIdleTimeout time.Duration
	daemonIdleTimeout  time.Duration
	onIdleShutdown     func()
	idleOnce           sync.Once
	lastActivity       atomic.Int64

	records map[string]WorkspaceRecord
	servers map[string]*server.Server
}

func NewManager(cfg ManagerConfig) (*Manager, error) {
	webFS := cfg.WebFS
	if webFS == nil {
		var err error
		webFS, err = webembed.FS()
		if err != nil {
			return nil, err
		}
	}
	settings := cfg.Settings
	if settings == nil {
		settingsPath := ""
		if cfg.StateDir != "" {
			settingsPath = filepath.Join(cfg.StateDir, "settings.json")
		}
		settings = server.NewSettingsStore(settingsPath)
	}
	m := &Manager{
		stateDir:           cfg.StateDir,
		version:            cfg.Version,
		settings:           settings,
		webFS:              webFS,
		watcherIdleTimeout: cfg.WatcherIdleTimeout,
		daemonIdleTimeout:  cfg.DaemonIdleTimeout,
		onIdleShutdown:     cfg.OnIdleShutdown,
		records:            make(map[string]WorkspaceRecord),
		servers:            make(map[string]*server.Server),
	}
	m.lastActivity.Store(time.Now().UnixNano())
	return m, nil
}

func (m *Manager) Settings() *server.SettingsStore {
	return m.settings
}

func (m *Manager) WebFS() fs.FS {
	return m.webFS
}

func (m *Manager) TouchActivity() {
	m.lastActivity.Store(time.Now().UnixNano())
}

// Load reads persisted workspace records from workspaces.json.
func (m *Manager) Load() error {
	if m.stateDir == "" {
		return nil
	}
	data, err := os.ReadFile(WorkspacesFilePath(m.stateDir))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	var list []WorkspaceRecord
	if err := json.Unmarshal(data, &list); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, rec := range list {
		if rec.ID == "" || rec.RootAbs == "" {
			continue
		}
		if rec.RootName == "" {
			rec.RootName = filepath.Base(rec.RootAbs)
		}
		m.records[rec.ID] = rec
	}
	return nil
}

// LoadRecordsOnly reads workspace records from disk without instantiating a daemon.
func LoadRecordsOnly(stateDir string) ([]WorkspaceRecord, error) {
	data, err := os.ReadFile(WorkspacesFilePath(stateDir))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var list []WorkspaceRecord
	if err := json.Unmarshal(data, &list); err != nil {
		return nil, err
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].LastAccessed.After(list[j].LastAccessed)
	})
	return list, nil
}

// SaveRecordsOnly writes workspace records to disk when no daemon is running.
func SaveRecordsOnly(stateDir string, list []WorkspaceRecord) error {
	sort.Slice(list, func(i, j int) bool {
		return list[i].LastAccessed.After(list[j].LastAccessed)
	})
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return writeFileAtomic(WorkspacesFilePath(stateDir), data, 0o600)
}

func (m *Manager) saveLocked() error {
	if m.stateDir == "" {
		return nil
	}
	list := make([]WorkspaceRecord, 0, len(m.records))
	for _, rec := range m.records {
		list = append(list, rec)
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].LastAccessed.After(list[j].LastAccessed)
	})
	data, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return writeFileAtomic(WorkspacesFilePath(m.stateDir), data, 0o600)
}

// ResolveTarget canonicalizes a file or directory path into its workspace root and focus metadata.
func ResolveTarget(targetPath string) (rootAbs, rootName, mode, initialPath string, err error) {
	abs, err := filepath.Abs(targetPath)
	if err != nil {
		return "", "", "", "", err
	}
	info, err := os.Stat(abs)
	if err != nil {
		return "", "", "", "", err
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return "", "", "", "", err
	}
	if info.Mode().IsRegular() {
		rootAbs = filepath.Dir(resolved)
		rootName = filepath.Base(rootAbs)
		return rootAbs, rootName, "file", filepath.Base(resolved), nil
	}
	if info.IsDir() {
		return resolved, filepath.Base(resolved), "dir", "", nil
	}
	return "", "", "", "", fmt.Errorf("%q is neither a directory nor a regular file", targetPath)
}

func (m *Manager) newServerForRecord(rec WorkspaceRecord) (*server.Server, error) {
	info, err := os.Stat(rec.RootAbs)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, ErrWorkspaceMissing
		}
		return nil, err
	}
	if !info.IsDir() {
		return nil, ErrWorkspaceMissing
	}
	return server.NewServer(server.Config{
		RootAbs:     rec.RootAbs,
		RootName:    rec.RootName,
		Mode:        "dir",
		ShowHidden:  true,
		Version:     m.version,
		Settings:    m.settings,
		WebFS:       m.webFS,
		LazyWatch:   true,
		Daemon:      true,
		WorkspaceID: rec.ID,
	})
}

// Open registers or refreshes a workspace for targetPath and validates it is servable.
func (m *Manager) Open(targetPath string) (rec WorkspaceRecord, mode string, initialPath string, err error) {
	m.TouchActivity()
	rootAbs, rootName, mode, initialPath, err := ResolveTarget(targetPath)
	if err != nil {
		return WorkspaceRecord{}, "", "", err
	}

	now := time.Now().UTC()
	var evicted []*server.Server

	m.mu.Lock()
	var existing *WorkspaceRecord
	for id, r := range m.records {
		if r.RootAbs == rootAbs {
			copyRec := r
			existing = &copyRec
			_ = id
			break
		}
	}
	if existing != nil {
		rec = *existing
		rec.RootName = rootName
		rec.LastAccessed = now
	} else {
		baseID := WorkspaceID(rootAbs)
		id := baseID
		for suffix := 2; ; suffix++ {
			other, taken := m.records[id]
			if !taken || other.RootAbs == rootAbs {
				break
			}
			id = baseID + "-" + strconv.Itoa(suffix)
		}
		rec = WorkspaceRecord{
			ID:           id,
			RootAbs:      rootAbs,
			RootName:     rootName,
			LastAccessed: now,
			CreatedAt:    now,
		}
	}
	m.records[rec.ID] = rec

	if len(m.records) > maxWorkspaces {
		all := make([]WorkspaceRecord, 0, len(m.records))
		for _, r := range m.records {
			all = append(all, r)
		}
		sort.Slice(all, func(i, j int) bool {
			return all[i].LastAccessed.After(all[j].LastAccessed)
		})
		for _, stale := range all[maxWorkspaces:] {
			delete(m.records, stale.ID)
			if srv := m.servers[stale.ID]; srv != nil {
				delete(m.servers, stale.ID)
				evicted = append(evicted, srv)
			}
		}
	}
	saveErr := m.saveLocked()
	m.mu.Unlock()

	for _, srv := range evicted {
		_ = srv.Close()
	}
	if saveErr != nil {
		return WorkspaceRecord{}, "", "", saveErr
	}

	srv, loadedRec, err := m.GetServer(rec.ID)
	if err != nil {
		return WorkspaceRecord{}, "", "", err
	}
	if hasGit := srv.RefreshGit(); loadedRec.Git != hasGit {
		m.touchRecord(rec.ID, hasGit)
		loadedRec.Git = hasGit
	}
	return loadedRec, mode, initialPath, nil
}

// GetServer returns the active Server for a workspace ID, lazily creating it if needed.
func (m *Manager) GetServer(id string) (*server.Server, WorkspaceRecord, error) {
	m.mu.Lock()
	rec, ok := m.records[id]
	srv := m.servers[id]
	m.mu.Unlock()
	if !ok {
		return nil, WorkspaceRecord{}, ErrWorkspaceNotFound
	}

	if srv != nil {
		if _, err := os.Stat(rec.RootAbs); err != nil {
			m.mu.Lock()
			if current := m.servers[id]; current == srv {
				delete(m.servers, id)
			}
			m.mu.Unlock()
			_ = srv.Close()
			return nil, rec, ErrWorkspaceMissing
		}
		m.touchRecord(id, srv.HasGit())
		m.mu.Lock()
		rec = m.records[id]
		m.mu.Unlock()
		return srv, rec, nil
	}

	created, err := m.newServerForRecord(rec)
	if err != nil {
		return nil, rec, err
	}

	m.mu.Lock()
	if existing := m.servers[id]; existing != nil {
		m.mu.Unlock()
		_ = created.Close()
		return existing, rec, nil
	}
	if _, stillExists := m.records[id]; !stillExists {
		m.mu.Unlock()
		_ = created.Close()
		return nil, WorkspaceRecord{}, ErrWorkspaceNotFound
	}
	m.servers[id] = created
	rec = m.records[id]
	rec.Git = created.HasGit()
	rec.LastAccessed = time.Now().UTC()
	m.records[id] = rec
	_ = m.saveLocked()
	m.mu.Unlock()

	return created, rec, nil
}

func (m *Manager) touchRecord(id string, hasGit bool) {
	now := time.Now().UTC()
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.records[id]
	if !ok {
		return
	}
	dirty := rec.Git != hasGit || now.Sub(rec.LastAccessed) > 15*time.Second
	rec.Git = hasGit
	rec.LastAccessed = now
	m.records[id] = rec
	if dirty {
		_ = m.saveLocked()
	}
}

func (m *Manager) syncRecordGit(id string, hasGit bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.records[id]
	if !ok || rec.Git == hasGit {
		return
	}
	rec.Git = hasGit
	m.records[id] = rec
	_ = m.saveLocked()
}

// CloseWorkspace unregisters a workspace matched by ID or filesystem path.
func (m *Manager) CloseWorkspace(target string) (int, error) {
	m.TouchActivity()
	canonical := ""
	if target != "" {
		if abs, err := filepath.Abs(target); err == nil {
			if resolved, err := filepath.EvalSymlinks(abs); err == nil {
				if info, err := os.Stat(resolved); err == nil && info.Mode().IsRegular() {
					canonical = filepath.Dir(resolved)
				} else {
					canonical = resolved
				}
			} else {
				canonical = abs
			}
		}
	}

	var toClose []*server.Server
	removed := 0

	m.mu.Lock()
	if rec, ok := m.records[target]; ok {
		delete(m.records, rec.ID)
		removed++
		if srv := m.servers[rec.ID]; srv != nil {
			delete(m.servers, rec.ID)
			toClose = append(toClose, srv)
		}
	} else if canonical != "" {
		for id, rec := range m.records {
			if rec.RootAbs == canonical {
				delete(m.records, id)
				removed++
				if srv := m.servers[id]; srv != nil {
					delete(m.servers, id)
					toClose = append(toClose, srv)
				}
			}
		}
	}
	var err error
	if removed > 0 {
		err = m.saveLocked()
	}
	m.mu.Unlock()

	for _, srv := range toClose {
		_ = srv.Close()
	}
	return removed, err
}

// CloseAll removes every registered workspace and closes all active servers.
func (m *Manager) CloseAll() (int, error) {
	m.TouchActivity()
	m.mu.Lock()
	removed := len(m.records)
	toClose := make([]*server.Server, 0, len(m.servers))
	for id, srv := range m.servers {
		toClose = append(toClose, srv)
		delete(m.servers, id)
	}
	clear(m.records)
	err := m.saveLocked()
	m.mu.Unlock()

	for _, srv := range toClose {
		_ = srv.Close()
	}
	return removed, err
}

func (m *Manager) List(local bool) []WorkspaceInfo {
	m.mu.Lock()
	records := make([]WorkspaceRecord, 0, len(m.records))
	servers := make(map[string]*server.Server, len(m.servers))
	for _, rec := range m.records {
		records = append(records, rec)
	}
	for id, srv := range m.servers {
		servers[id] = srv
	}
	m.mu.Unlock()

	sort.Slice(records, func(i, j int) bool {
		return records[i].LastAccessed.After(records[j].LastAccessed)
	})

	out := make([]WorkspaceInfo, 0, len(records))
	for _, rec := range records {
		info := WorkspaceInfo{
			ID:           rec.ID,
			RootName:     rec.RootName,
			URL:          "/w/" + rec.ID + "/",
			Git:          rec.Git,
			LastAccessed: rec.LastAccessed,
		}
		if local {
			info.RootPath = rec.RootAbs
		}
		if st, err := os.Stat(rec.RootAbs); err == nil && st.IsDir() {
			info.Exists = true
		}
		if srv := servers[rec.ID]; srv != nil {
			sse, watching, _ := srv.Stats()
			info.Active = true
			info.Watching = watching
			info.SSEClients = sse
			info.Git = srv.RefreshGit()
			if rec.Git != info.Git {
				m.syncRecordGit(rec.ID, info.Git)
			}
		}
		out = append(out, info)
	}
	return out
}

func (m *Manager) Stats() (totalWorkspaces, activeWorkspaces int, totalSSE int64) {
	m.mu.Lock()
	totalWorkspaces = len(m.records)
	servers := make([]*server.Server, 0, len(m.servers))
	for _, srv := range m.servers {
		servers = append(servers, srv)
	}
	m.mu.Unlock()

	activeWorkspaces = len(servers)
	for _, srv := range servers {
		sse, _, _ := srv.Stats()
		totalSSE += sse
	}
	return totalWorkspaces, activeWorkspaces, totalSSE
}

// Sweep suspends idle watchers, evicts deeply idle servers, and triggers daemon idle shutdown.
func (m *Manager) Sweep(now time.Time) {
	type item struct {
		id  string
		srv *server.Server
	}
	m.mu.Lock()
	items := make([]item, 0, len(m.servers))
	for id, srv := range m.servers {
		items = append(items, item{id: id, srv: srv})
	}
	m.mu.Unlock()

	var totalSSE int64
	latestActivity := time.Unix(0, m.lastActivity.Load())
	var toEvict []item

	for _, it := range items {
		sse, _, srvActivity := it.srv.Stats()
		totalSSE += sse
		if srvActivity.After(latestActivity) {
			latestActivity = srvActivity
		}
		if sse > 0 || m.watcherIdleTimeout <= 0 {
			continue
		}
		idle := now.Sub(srvActivity)
		if idle >= 2*m.watcherIdleTimeout {
			toEvict = append(toEvict, it)
		} else if idle >= m.watcherIdleTimeout {
			it.srv.SuspendWatcher()
		}
	}

	if len(toEvict) > 0 {
		var closeList []*server.Server
		m.mu.Lock()
		for _, it := range toEvict {
			if current := m.servers[it.id]; current == it.srv {
				sse, _, srvActivity := it.srv.Stats()
				if sse == 0 && now.Sub(srvActivity) >= 2*m.watcherIdleTimeout {
					delete(m.servers, it.id)
					closeList = append(closeList, it.srv)
				}
			}
		}
		m.mu.Unlock()
		for _, srv := range closeList {
			_ = srv.Close()
		}
	}

	if totalSSE == 0 && m.daemonIdleTimeout > 0 && now.Sub(latestActivity) >= m.daemonIdleTimeout {
		if m.onIdleShutdown != nil {
			m.idleOnce.Do(m.onIdleShutdown)
		}
	}
}

func (m *Manager) CloseAllServers() {
	m.mu.Lock()
	toClose := make([]*server.Server, 0, len(m.servers))
	for id, srv := range m.servers {
		toClose = append(toClose, srv)
		delete(m.servers, id)
	}
	m.mu.Unlock()
	for _, srv := range toClose {
		_ = srv.Close()
	}
}
