package server

import (
	"errors"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sort"
	"sync"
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
	root    string
	watcher *fsnotify.Watcher
	dirs    map[string]struct{}
	done    chan struct{}

	mu      sync.Mutex
	clients map[chan Event]struct{}
	closed  bool
}

func NewWatcher(root string) (*Watcher, error) {
	notify, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	w := &Watcher{
		root: root, watcher: notify, dirs: make(map[string]struct{}),
		done: make(chan struct{}), clients: make(map[chan Event]struct{}),
	}
	if err := w.addTree(root); err != nil {
		_ = notify.Close()
		return nil, err
	}
	go w.run()
	return w, nil
}

func (w *Watcher) addTree(root string) error {
	return filepath.WalkDir(root, func(name string, entry fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil || !entry.IsDir() {
			return err
		}
		if name != w.root && (entry.Name() == ".git" || entry.Name() == "node_modules") {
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
	for client := range w.clients {
		select {
		case client <- event:
		default:
		}
	}
}

func (w *Watcher) run() {
	defer close(w.done)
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
	timer := time.NewTimer(eventDebounce)
	timer.Stop()
	defer timer.Stop()
	var tick <-chan time.Time

	events, watchErrors := w.watcher.Events, w.watcher.Errors
	for events != nil || watchErrors != nil {
		select {
		case ev, ok := <-events:
			if !ok {
				events = nil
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
			now := time.Now()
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
				if tick == nil {
					timer.Reset(eventDebounce)
					tick = timer.C
				}
				order++
				pending[eventKey{op.kind, relative}] = pendingEvent{
					event: Event{Type: op.kind, Path: relative, IsDir: isDir, TS: now.UnixMilli()},
					due:   now.Add(eventDebounce),
					order: order,
				}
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
	return err
}
