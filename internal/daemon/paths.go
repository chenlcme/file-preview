package daemon

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
)

// StateDir returns the directory used for daemon state, logs, and settings.
func StateDir() string {
	if fpHome := os.Getenv("FP_HOME"); fpHome != "" {
		return fpHome
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".config", "fp")
	}
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "fp")
	}
	return filepath.Join(os.TempDir(), "fp")
}

func StateFilePath(dir string) string      { return filepath.Join(dir, "daemon.json") }
func LockFilePath(dir string) string       { return filepath.Join(dir, "daemon.lock") }
func LogFilePath(dir string) string        { return filepath.Join(dir, "daemon.log") }
func WorkspacesFilePath(dir string) string { return filepath.Join(dir, "workspaces.json") }

// WorkspaceID computes the deterministic 12-hex-char identifier for a canonical root path.
func WorkspaceID(canonicalRoot string) string {
	sum := sha256.Sum256([]byte(canonicalRoot))
	return hex.EncodeToString(sum[:6])
}

func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "."+filepath.Base(path)+"-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := func() {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
	}
	if err := tmp.Chmod(perm); err != nil {
		cleanup()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		cleanup()
		return err
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		_ = os.Remove(tmpName)
		return err
	}
	return nil
}
