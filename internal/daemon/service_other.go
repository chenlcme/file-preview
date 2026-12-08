//go:build !darwin && !linux

package daemon

import (
	"fmt"
	"runtime"
)

func InstallService(ServiceOptions) (string, error) {
	return "", fmt.Errorf("auto-start service registration is not supported on %s", runtime.GOOS)
}

func UninstallService() (string, error) {
	return "", fmt.Errorf("auto-start service registration is not supported on %s", runtime.GOOS)
}

func QueryServiceStatus() ServiceStatus {
	return ServiceStatus{
		Supported: false,
		Platform:  runtime.GOOS,
		Detail:    "auto-start service registration is supported on macOS (launchd) and Linux (systemd --user)",
	}
}
