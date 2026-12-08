package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"time"
)

const maxLogBytes = 5 << 20

type EnsureOptions struct {
	StateDir            string
	Host                string
	Port                int
	PortExplicit        bool
	IdleTimeout         time.Duration
	IdleTimeoutExplicit bool
	Version             string
	ExecPath            string
	ExecModTime         int64
	LogPath             string
}

var httpClient = &http.Client{Timeout: 3 * time.Second}

func doDaemonRequest(ctx context.Context, st State, method, path string, reqBody, respBody any) error {
	var body io.Reader
	if reqBody != nil {
		raw, err := json.Marshal(reqBody)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, st.BaseURL()+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+st.Token)
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		var errPayload struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(res.Body).Decode(&errPayload)
		if errPayload.Error != "" {
			return fmt.Errorf("daemon %s %s: %s", method, path, errPayload.Error)
		}
		return fmt.Errorf("daemon %s %s: status %d", method, path, res.StatusCode)
	}
	if respBody != nil {
		return json.NewDecoder(res.Body).Decode(respBody)
	}
	return nil
}

func QueryStatus(ctx context.Context, st State) (StatusResponse, error) {
	var out StatusResponse
	err := doDaemonRequest(ctx, st, http.MethodGet, "/_daemon/status", nil, &out)
	if err != nil {
		return StatusResponse{}, err
	}
	if out.Service != ServiceName || out.PID != st.PID {
		return StatusResponse{}, errors.New("unexpected service identity on daemon port")
	}
	return out, nil
}

func OpenWorkspace(ctx context.Context, st State, req OpenRequest) (OpenResponse, error) {
	var out OpenResponse
	err := doDaemonRequest(ctx, st, http.MethodPost, "/_daemon/open", req, &out)
	return out, err
}

func CloseWorkspaceRemote(ctx context.Context, st State, target string, all bool) (int, error) {
	var out struct {
		Removed int `json:"removed"`
	}
	err := doDaemonRequest(ctx, st, http.MethodPost, "/_daemon/close", CloseRequest{Target: target, All: all}, &out)
	return out.Removed, err
}

func ShutdownRemote(ctx context.Context, st State) error {
	return doDaemonRequest(ctx, st, http.MethodPost, "/_daemon/shutdown", nil, nil)
}

// RunningState returns the live State and StatusResponse if a healthy daemon is responding.
func RunningState(ctx context.Context, dir string) (State, StatusResponse, error) {
	st, err := ReadState(dir)
	if err != nil {
		return State{}, StatusResponse{}, err
	}
	status, err := QueryStatus(ctx, st)
	if err != nil {
		return st, StatusResponse{}, err
	}
	return st, status, nil
}

func matchesExpectation(status StatusResponse, opts EnsureOptions) bool {
	if opts.Version != "" && status.Version != opts.Version {
		return false
	}
	if opts.ExecPath != "" && status.ExecPath != "" {
		if status.ExecPath != opts.ExecPath {
			return false
		}
		if opts.ExecModTime != 0 && status.ExecModTime != 0 && status.ExecModTime != opts.ExecModTime {
			return false
		}
	}
	if opts.PortExplicit && status.Port != opts.Port {
		return false
	}
	if opts.IdleTimeoutExplicit && status.IdleTimeout != opts.IdleTimeout.String() {
		return false
	}
	return true
}

// EnsureRunning returns a healthy matching daemon, starting or restarting it if required.
func EnsureRunning(ctx context.Context, opts EnsureOptions) (State, error) {
	if opts.StateDir == "" {
		opts.StateDir = StateDir()
	}
	if opts.Host == "" {
		opts.Host = DefaultHost
	}
	if opts.Port == 0 && !opts.PortExplicit {
		opts.Port = DefaultPort
	}
	if opts.ExecPath == "" {
		opts.ExecPath, opts.ExecModTime = ExecIdentity()
	}
	if opts.LogPath == "" {
		opts.LogPath = LogFilePath(opts.StateDir)
	}

	// Fast path: check without acquiring the startup lock.
	if st, status, err := RunningState(ctx, opts.StateDir); err == nil {
		if matchesExpectation(status, opts) {
			return st, nil
		}
	}

	unlock, err := acquireLock(LockFilePath(opts.StateDir), 5*time.Second)
	if err != nil {
		return State{}, err
	}
	defer unlock()

	// Re-check under lock.
	if st, status, err := RunningState(ctx, opts.StateDir); err == nil {
		if matchesExpectation(status, opts) {
			return st, nil
		}
		// If switching explicit ports, verify the target port is available before stopping the current daemon.
		if opts.PortExplicit && status.Port != opts.Port {
			probe, listenErr := net.Listen("tcp", net.JoinHostPort(opts.Host, strconv.Itoa(opts.Port)))
			if listenErr != nil {
				return State{}, fmt.Errorf("port %d is unavailable: %w", opts.Port, listenErr)
			}
			_ = probe.Close()
		}
		if err := stopState(ctx, opts.StateDir, st); err != nil {
			return State{}, fmt.Errorf("restart daemon: %w", err)
		}
	} else {
		// Clean up any stale state file left by a crashed process.
		if _, readErr := ReadState(opts.StateDir); readErr == nil {
			_ = RemoveState(opts.StateDir, "")
		}
	}

	if err := spawnDaemon(opts); err != nil {
		return State{}, err
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			return State{}, ctx.Err()
		}
		if st, status, err := RunningState(ctx, opts.StateDir); err == nil {
			if !opts.PortExplicit || status.Port == opts.Port {
				return st, nil
			}
		}
		time.Sleep(30 * time.Millisecond)
	}
	return State{}, fmt.Errorf("daemon did not become ready within 5s (check %s)", opts.LogPath)
}

func Stop(ctx context.Context, dir string) (bool, error) {
	if dir == "" {
		dir = StateDir()
	}
	unlock, err := acquireLock(LockFilePath(dir), 5*time.Second)
	if err != nil {
		return false, err
	}
	defer unlock()

	st, err := ReadState(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		_ = os.Remove(StateFilePath(dir))
		return false, nil
	}
	if _, qErr := QueryStatus(ctx, st); qErr != nil {
		if !processAlive(st.PID) {
			_ = RemoveState(dir, st.Token)
			return false, nil
		}
	}
	if err := stopState(ctx, dir, st); err != nil {
		return false, err
	}
	return true, nil
}

func stopState(ctx context.Context, dir string, st State) error {
	_ = ShutdownRemote(ctx, st)
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if !processAlive(st.PID) {
			_ = RemoveState(dir, st.Token)
			return nil
		}
		if _, err := QueryStatus(ctx, st); err != nil && !processAlive(st.PID) {
			_ = RemoveState(dir, st.Token)
			return nil
		}
		time.Sleep(30 * time.Millisecond)
	}
	_ = signalTerminate(st.PID)
	termDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(termDeadline) {
		if !processAlive(st.PID) {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	_ = RemoveState(dir, st.Token)
	return nil
}

func spawnDaemon(opts EnsureOptions) error {
	if err := os.MkdirAll(filepath.Dir(opts.LogPath), 0o755); err != nil {
		return err
	}
	if info, err := os.Stat(opts.LogPath); err == nil && info.Size() > maxLogBytes {
		_ = os.Truncate(opts.LogPath, 0)
	}
	logFile, err := os.OpenFile(opts.LogPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer logFile.Close()

	args := []string{
		"daemon", "_run",
		"--host", opts.Host,
		"--port", strconv.Itoa(opts.Port),
		"--idle-timeout", opts.IdleTimeout.String(),
	}
	if opts.PortExplicit {
		args = append(args, "--port-explicit")
	}

	cmd := exec.Command(opts.ExecPath, args...)
	cmd.Stdin = nil
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	cmd.Env = append(os.Environ(), "FP_HOME="+opts.StateDir)
	detachCmd(cmd)
	return cmd.Start()
}
