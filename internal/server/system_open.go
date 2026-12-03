package server

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func RevealInFileManager(absPath string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", "-R", absPath).Run()
	case "windows":
		return exec.Command("explorer", "/select,"+absPath).Run()
	case "linux":
		info, err := os.Stat(absPath)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			absPath = filepath.Dir(absPath)
		}
		return exec.Command("xdg-open", absPath).Run()
	default:
		return fmt.Errorf("file manager is unsupported on %s", runtime.GOOS)
	}
}

func OpenWithDefaultApp(absPath string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", absPath).Run()
	case "linux":
		return exec.Command("xdg-open", absPath).Run()
	case "windows":
		// Delayed expansion keeps path characters out of cmd's shell parsing.
		cmd := exec.Command("cmd", "/d", "/v:on", "/c", "start", "", "!FP_OPEN_PATH!")
		cmd.Env = append(os.Environ(), `FP_OPEN_PATH="`+absPath+`"`)
		return cmd.Run()
	default:
		return fmt.Errorf("default application is unsupported on %s", runtime.GOOS)
	}
}
