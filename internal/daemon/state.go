package daemon

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

const (
	ServiceName               = "fp-daemon"
	DefaultHost               = "127.0.0.1"
	DefaultPort               = 8765
	DefaultIdleTimeout        = 30 * time.Minute
	DefaultWatcherIdleTimeout = 5 * time.Minute
)

// State describes the currently running daemon instance persisted to daemon.json.
type State struct {
	Service     string    `json:"service"`
	PID         int       `json:"pid"`
	Version     string    `json:"version"`
	Host        string    `json:"host"`
	Port        int       `json:"port"`
	Token       string    `json:"token"`
	ExecPath    string    `json:"execPath,omitempty"`
	ExecModTime int64     `json:"execModTime,omitempty"`
	IdleTimeout string    `json:"idleTimeout"`
	StartedAt   time.Time `json:"startedAt"`
}

func (s State) BaseURL() string {
	return "http://" + net.JoinHostPort(BrowserHost(s.Host), strconv.Itoa(s.Port))
}

// BrowserHost normalizes wildcard bind hosts for local browser navigation.
func BrowserHost(host string) string {
	switch host {
	case "", "0.0.0.0":
		return "127.0.0.1"
	case "::":
		return "::1"
	default:
		return host
	}
}

// IsLoopbackHost reports whether a configured listen host targets loopback.
func IsLoopbackHost(host string) bool {
	if host == "" || host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// GenerateToken returns a 256-bit random hex bearer token.
func GenerateToken() (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw[:]), nil
}

// ExecIdentity returns the resolved path and mtime (UnixNano) of the current executable.
func ExecIdentity() (string, int64) {
	exe, err := os.Executable()
	if err != nil {
		return "", 0
	}
	if resolved, err := filepath.EvalSymlinks(exe); err == nil {
		exe = resolved
	}
	info, err := os.Stat(exe)
	if err != nil {
		return exe, 0
	}
	return exe, info.ModTime().UnixNano()
}

func ReadState(dir string) (State, error) {
	data, err := os.ReadFile(StateFilePath(dir))
	if err != nil {
		return State{}, err
	}
	var st State
	if err := json.Unmarshal(data, &st); err != nil {
		return State{}, err
	}
	if st.Service != ServiceName || st.PID <= 0 || st.Port <= 0 || st.Token == "" {
		return State{}, errors.New("invalid daemon state")
	}
	return st, nil
}

func WriteState(dir string, st State) error {
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return writeFileAtomic(StateFilePath(dir), data, 0o600)
}

// RemoveState deletes daemon.json only when its token matches expectedToken (or expectedToken is empty).
func RemoveState(dir, expectedToken string) error {
	path := StateFilePath(dir)
	if expectedToken != "" {
		current, err := ReadState(dir)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		if current.Token != expectedToken {
			return nil
		}
	}
	err := os.Remove(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
