//go:build linux

package daemon

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

const systemdUnitName = "fp.service"

func SystemdUnitPath() (string, error) {
	if override := os.Getenv("FP_SYSTEMD_DIR"); override != "" {
		return filepath.Join(override, systemdUnitName), nil
	}
	if xdg := os.Getenv("XDG_CONFIG_HOME"); xdg != "" {
		return filepath.Join(xdg, "systemd", "user", systemdUnitName), nil
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "", fmt.Errorf("cannot determine home directory: %w", err)
	}
	return filepath.Join(home, ".config", "systemd", "user", systemdUnitName), nil
}

func systemdQuote(arg string) string {
	if strings.ContainsAny(arg, " \t\n\"'\\") {
		escaped := strings.ReplaceAll(arg, `\`, `\\`)
		escaped = strings.ReplaceAll(escaped, `"`, `\"`)
		return `"` + escaped + `"`
	}
	return arg
}

func RenderSystemdUnit(opts ServiceOptions) (string, error) {
	if opts.ExecPath == "" {
		opts.ExecPath, _ = ExecIdentity()
	}
	if opts.Host == "" {
		opts.Host = DefaultHost
	}
	if opts.Port == 0 && !opts.PortExplicit {
		opts.Port = DefaultPort
	}

	parts := []string{
		systemdQuote(opts.ExecPath),
		"daemon",
		"_run",
		"--idle-timeout", "0",
		"--host", systemdQuote(opts.Host),
		"--port", strconv.Itoa(opts.Port),
	}
	if opts.PortExplicit {
		parts = append(parts, "--port-explicit")
	}

	var b strings.Builder
	b.WriteString("[Unit]\n")
	b.WriteString("Description=fp local file preview daemon\n")
	b.WriteString("After=network.target\n\n")
	b.WriteString("[Service]\n")
	b.WriteString("Type=simple\n")
	b.WriteString("ExecStart=" + strings.Join(parts, " ") + "\n")
	if fpHome := os.Getenv("FP_HOME"); fpHome != "" {
		b.WriteString("Environment=" + systemdQuote("FP_HOME="+fpHome) + "\n")
	}
	b.WriteString("Restart=on-failure\n")
	b.WriteString("RestartSec=2\n\n")
	b.WriteString("[Install]\n")
	b.WriteString("WantedBy=default.target\n")
	return b.String(), nil
}

func InstallService(opts ServiceOptions) (string, error) {
	unitPath, err := SystemdUnitPath()
	if err != nil {
		return "", err
	}
	content, err := RenderSystemdUnit(opts)
	if err != nil {
		return "", err
	}
	if err := writeFileAtomic(unitPath, []byte(content), 0o644); err != nil {
		return "", err
	}
	if out, err := exec.Command("systemctl", "--user", "daemon-reload").CombinedOutput(); err != nil {
		return unitPath, fmt.Errorf("systemctl --user daemon-reload: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	if out, err := exec.Command("systemctl", "--user", "enable", "--now", systemdUnitName).CombinedOutput(); err != nil {
		return unitPath, fmt.Errorf("systemctl --user enable --now %s: %w (%s)", systemdUnitName, err, strings.TrimSpace(string(out)))
	}
	return unitPath, nil
}

func UninstallService() (string, error) {
	unitPath, err := SystemdUnitPath()
	if err != nil {
		return "", err
	}
	_ = exec.Command("systemctl", "--user", "disable", "--now", systemdUnitName).Run()
	if err := os.Remove(unitPath); err != nil && !os.IsNotExist(err) {
		return unitPath, err
	}
	_ = exec.Command("systemctl", "--user", "daemon-reload").Run()
	return unitPath, nil
}

func QueryServiceStatus() ServiceStatus {
	unitPath, err := SystemdUnitPath()
	st := ServiceStatus{
		Supported:  true,
		Platform:   "systemd --user",
		ConfigPath: unitPath,
	}
	if err != nil {
		st.Detail = err.Error()
		return st
	}
	if _, err := os.Stat(unitPath); err == nil {
		st.Installed = true
	}
	out, err := exec.Command("systemctl", "--user", "is-active", systemdUnitName).CombinedOutput()
	if err == nil && strings.TrimSpace(string(out)) == "active" {
		st.Running = true
	}
	return st
}
