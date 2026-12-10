package server

import (
	"context"
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/fsnotify/fsnotify"
)

const eventDebounce = 120 * time.Millisecond

type Event struct {
	Type  string `json:"type"`
	Path  string `json:"path"`
	IsDir bool   `json:"isDir"`
	TS    int64  `json:"ts"`
}

// Watcher maintains recursive directory watches and fans changes out to SSE clients.
type Watcher struct {
	root         string
	watcher      *fsnotify.Watcher
	dirs         map[string]struct{}
	done         chan struct{}
	ctx          context.Context
	cancel       context.CancelFunc
	onRepoChange func(context.Context)
	repoNotify   chan struct{}
	repoDone     chan struct{}
	gitRequests  chan gitWatchRequest
	gitDirs      map[string]gitWatchKind // owned by run, including registration
	controlDirs  []string

	mu      sync.Mutex
	clients map[chan Event]struct{}
	closed  bool
}

type gitWatchKind uint8

const (
	gitControl gitWatchKind = iota + 1
	gitCommon
	gitRefsParent
	gitRefs
	gitReftable
)

type gitWatchRequest struct {
	gitDir, commonDir string
	result            chan error
}

func NewWatcher(root string, controlDirs ...string) (*Watcher, error) {
	return newWatcher(root, nil, controlDirs...)
}

func newWatcher(root string, onRepoChange func(context.Context), controlDirs ...string) (*Watcher, error) {
	notify, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	w := &Watcher{
		root: root, watcher: notify, dirs: make(map[string]struct{}), controlDirs: controlDirs,
		done: make(chan struct{}), ctx: ctx, cancel: cancel, onRepoChange: onRepoChange,
		repoNotify: make(chan struct{}, 1), repoDone: make(chan struct{}),
		clients:     make(map[chan Event]struct{}),
		gitRequests: make(chan gitWatchRequest), gitDirs: make(map[string]gitWatchKind),
	}
	if err := w.addTree(root); err != nil {
		cancel()
		_ = notify.Close()
		return nil, err
	}
	if onRepoChange != nil {
		go w.runRepoWorker()
	} else {
		close(w.repoDone)
	}
	go w.run()
	return w, nil
}

func (w *Watcher) runRepoWorker() {
	defer close(w.repoDone)
	for {
		select {
		case <-w.ctx.Done():
			return
		case <-w.repoNotify:
			w.onRepoChange(w.ctx)
		}
	}
}

func (w *Watcher) AddGitWatch(gitDir, commonDir string) error {
	return w.SetGitWatch(gitDir, commonDir)
}

func (w *Watcher) SetGitWatch(gitDir, commonDir string) error {
	req := gitWatchRequest{gitDir, commonDir, make(chan error, 1)}
	select {
	case w.gitRequests <- req:
		select {
		case err := <-req.result:
			return err
		case <-w.done:
			return fs.ErrClosed
		}
	case <-w.done:
		return fs.ErrClosed
	}
}

func (w *Watcher) Notify(kind string) {
	w.broadcast(Event{Type: kind, TS: time.Now().UnixMilli()})
}

func (w *Watcher) watchGitDir(dir string, kind gitWatchKind) error {
	err := w.watcher.Add(dir)
	// kqueue also opens directory entries. A ref's temporary lock can vanish
	// during registration even while the directory itself is still present.
	if errors.Is(err, fs.ErrNotExist) {
		if info, statErr := os.Lstat(dir); statErr == nil && info.IsDir() {
			err = w.watcher.Add(dir)
		}
	}
	if err != nil {
		return err
	}
	w.gitDirs[dir] = kind
	return nil
}

func warnGitWatch(err error) {
	var cause syscall.Errno
	if errors.As(err, &cause) {
		log.Printf("fp: could not watch all Git references: %v", cause)
	} else {
		log.Print("fp: could not watch all Git references")
	}
}

func (w *Watcher) watchRefs(root string) error {
	return filepath.WalkDir(root, func(name string, entry fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil || !entry.IsDir() {
			return err
		}
		err = w.watchGitDir(name, gitRefs)
		if errors.Is(err, fs.ErrNotExist) {
			if _, statErr := os.Lstat(name); errors.Is(statErr, fs.ErrNotExist) {
				return filepath.SkipDir
			}
		}
		return err
	})
}

func (w *Watcher) registerGit(req gitWatchRequest) error {
	for dir := range w.gitDirs {
		if _, kept := w.dirs[dir]; !kept {
			_ = w.watcher.Remove(dir)
		}
		delete(w.gitDirs, dir)
	}
	if req.gitDir == "" {
		w.controlDirs = nil
		return nil
	}
	w.controlDirs = []string{req.gitDir, req.commonDir}
	for _, dir := range w.controlDirs {
		w.removeTree(dir)
	}
	err := w.watchGitDir(req.gitDir, gitControl)
	if req.commonDir != req.gitDir {
		err = errors.Join(err, w.watchGitDir(req.commonDir, gitCommon))
	}
	refs := filepath.Join(req.commonDir, "refs")
	// Keep the parent watch so a pruned heads/tags directory can reappear.
	err = errors.Join(err, w.watchGitDir(refs, gitRefsParent),
		w.watchRefs(filepath.Join(refs, "heads")), w.watchRefs(filepath.Join(refs, "tags")))
	reftable := filepath.Join(req.commonDir, "reftable")
	if info, statErr := os.Lstat(reftable); statErr == nil && info.IsDir() {
		err = errors.Join(err, w.watchGitDir(reftable, gitReftable))
	}
	return err
}

func (w *Watcher) gitEvent(ev fsnotify.Event) (handled, changed, repoChanged bool) {
	parent := w.gitDirs[filepath.Dir(ev.Name)]
	self := w.gitDirs[ev.Name]
	if parent == 0 && self == 0 {
		// Removals of ref subtrees can leave already-queued child events.
		for _, dir := range w.controlDirs {
			if withinDir(dir, ev.Name) {
				return true, false, false
			}
		}
		return false, false, false
	}
	if ev.Op&(fsnotify.Create|fsnotify.Write|fsnotify.Remove|fsnotify.Rename) == 0 {
		return true, false, false
	}
	if (self == gitControl || self == gitCommon) && (ev.Has(fsnotify.Remove) || ev.Has(fsnotify.Rename)) {
		return true, false, true
	}
	name := filepath.Base(ev.Name)
	switch parent {
	case gitControl:
		if name == "HEAD" && ev.Has(fsnotify.Remove) {
			return true, true, true
		}
		switch name {
		case "HEAD", "index", "MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD", "FETCH_HEAD", "packed-refs", "ORIG_HEAD":
			return true, true, false
		}
	case gitCommon:
		return true, name == "packed-refs", false
	case gitRefsParent, gitRefs:
		if parent == gitRefsParent && name != "heads" && name != "tags" || strings.HasSuffix(name, ".lock") {
			return true, false, false
		}
		if self == gitRefs && (ev.Has(fsnotify.Remove) || ev.Has(fsnotify.Rename)) {
			for dir := range w.gitDirs {
				if dir == ev.Name || strings.HasPrefix(dir, ev.Name+string(filepath.Separator)) {
					_ = w.watcher.Remove(dir)
					delete(w.gitDirs, dir)
				}
			}
		}
		if ev.Has(fsnotify.Create) {
			if info, err := os.Lstat(ev.Name); err == nil && info.IsDir() {
				if err := w.watchRefs(ev.Name); err != nil {
					warnGitWatch(err)
				}
			}
		}
		return true, true, false
	case gitReftable:
		return true, !strings.HasSuffix(name, ".lock"), false
	}
	return true, false, false
}

func (w *Watcher) addTree(root string) error {
	return filepath.WalkDir(root, func(name string, entry fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil || !entry.IsDir() {
			return err
		}
		if name != w.root && (IsNoiseDirName(entry.Name()) || slices.Contains(w.controlDirs, name)) {
			return filepath.SkipDir
		}
		if _, ok := w.dirs[name]; ok {
			return nil
		}
		if err := w.watcher.Add(name); err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return filepath.SkipDir
			}
			return err
		}
		w.dirs[name] = struct{}{}
		return nil
	})
}

func (w *Watcher) removeTree(root string) {
	for name := range w.dirs {
		relative, err := filepath.Rel(root, name)
		if err == nil && filepath.IsLocal(relative) {
			_ = w.watcher.Remove(name)
			delete(w.dirs, name)
		}
	}
}

func (w *Watcher) Subscribe() (<-chan Event, func()) {
	ch := make(chan Event, 64)
	w.mu.Lock()
	if w.closed {
		close(ch)
	} else {
		w.clients[ch] = struct{}{}
	}
	w.mu.Unlock()

	return ch, func() {
		w.mu.Lock()
		defer w.mu.Unlock()
		if _, ok := w.clients[ch]; ok {
			delete(w.clients, ch)
			close(ch)
		}
	}
}

func (w *Watcher) broadcast(event Event) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return
	}
	for client := range w.clients {
		select {
		case client <- event:
		default:
		}
	}
}

func (w *Watcher) run() {
	defer close(w.done)
	defer w.cancel()
	defer func() {
		w.mu.Lock()
		defer w.mu.Unlock()
		w.closed = true
		for client := range w.clients {
			close(client)
			delete(w.clients, client)
		}
	}()

	type eventKey struct{ kind, path string }
	type pendingEvent struct {
		event Event
		due   time.Time
		order uint64
	}
	pending := make(map[eventKey]pendingEvent)
	var order uint64
	var repoCheckDue time.Time
	timer := time.NewTimer(eventDebounce)
	timer.Stop()
	defer timer.Stop()
	var tick <-chan time.Time
	queue := func(kind, path string, isDir bool) {
		if tick == nil {
			timer.Reset(eventDebounce)
			tick = timer.C
		}
		now := time.Now()
		order++
		pending[eventKey{kind, path}] = pendingEvent{
			event: Event{Type: kind, Path: path, IsDir: isDir, TS: now.UnixMilli()},
			due:   now.Add(eventDebounce), order: order,
		}
	}
	scheduleRepoCheck := func() {
		if w.onRepoChange == nil {
			return
		}
		if tick == nil {
			timer.Reset(eventDebounce)
			tick = timer.C
		}
		repoCheckDue = time.Now().Add(eventDebounce)
	}

	events, watchErrors := w.watcher.Events, w.watcher.Errors
	for events != nil || watchErrors != nil {
		select {
		case req := <-w.gitRequests:
			req.result <- w.registerGit(req)
		case ev, ok := <-events:
			if !ok {
				events = nil
				continue
			}
			if handled, changed, repoChanged := w.gitEvent(ev); handled {
				if changed {
					queue("git", "", false)
				}
				if repoChanged {
					scheduleRepoCheck()
				}
				continue
			}
			relative, err := filepath.Rel(w.root, ev.Name)
			if err != nil || !filepath.IsLocal(relative) {
				continue
			}
			if relative == "." {
				relative = ""
			}
			relative = filepath.ToSlash(relative)
			_, isDir := w.dirs[ev.Name]
			if ev.Has(fsnotify.Create) {
				if info, err := os.Lstat(ev.Name); err == nil && info.IsDir() {
					isDir = true
					if err := w.addTree(ev.Name); err != nil {
						log.Printf("fp: watch %q: %v", relative, err)
					}
				}
			}
			if isDir && (ev.Has(fsnotify.Remove) || ev.Has(fsnotify.Rename)) {
				w.removeTree(ev.Name)
			}
			if relative == ".git" && ev.Op&(fsnotify.Create|fsnotify.Write|fsnotify.Remove|fsnotify.Rename) != 0 {
				scheduleRepoCheck()
			}
			for _, op := range []struct {
				flag fsnotify.Op
				kind string
			}{
				{fsnotify.Create, "create"}, {fsnotify.Write, "write"},
				{fsnotify.Remove, "remove"}, {fsnotify.Rename, "rename"},
			} {
				if !ev.Has(op.flag) {
					continue
				}
				queue(op.kind, relative, isDir)
			}
		case err, ok := <-watchErrors:
			if !ok {
				watchErrors = nil
				continue
			}
			log.Printf("fp: filesystem watcher: %v", err)
		case <-tick:
			tick = nil
			now := time.Now()
			var ready []pendingEvent
			var next time.Time
			for key, item := range pending {
				if !item.due.After(now) {
					ready = append(ready, item)
					delete(pending, key)
				} else if next.IsZero() || item.due.Before(next) {
					next = item.due
				}
			}
			sort.Slice(ready, func(i, j int) bool { return ready[i].order < ready[j].order })
			for _, item := range ready {
				w.broadcast(item.event)
			}
			if !repoCheckDue.IsZero() {
				if !repoCheckDue.After(now) {
					repoCheckDue = time.Time{}
					select {
					case w.repoNotify <- struct{}{}:
					default:
					}
				} else if next.IsZero() || repoCheckDue.Before(next) {
					next = repoCheckDue
				}
			}
			if !next.IsZero() {
				timer.Reset(time.Until(next))
				tick = timer.C
			}
		}
	}
}

func (w *Watcher) Close() error {
	err := w.watcher.Close()
	<-w.done
	<-w.repoDone
	return err
}
