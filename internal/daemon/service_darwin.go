//go:build darwin

package daemon

import (
	"bytes"
	"encoding/xml"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

const launchdLabel = "io.github.chenlcme.fp"

func LaunchdPlistPath() (string, error) {
	if override := os.Getenv("FP_LAUNCHAGENTS_DIR"); override != "" {
		return filepath.Join(override, launchdLabel+".plist"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "", fmt.Errorf("cannot determine home directory: %w", err)
	}
	return filepath.Join(home, "Library", "LaunchAgents", launchdLabel+".plist"), nil
}

func RenderLaunchdPlist(opts ServiceOptions) (string, error) {
	if opts.ExecPath == "" {
		opts.ExecPath, _ = ExecIdentity()
	}
	if opts.StateDir == "" {
		opts.StateDir = StateDir()
	}
	if opts.Host == "" {
		opts.Host = DefaultHost
	}
	if opts.Port == 0 && !opts.PortExplicit {
		opts.Port = DefaultPort
	}

	args := []string{
		opts.ExecPath,
		"daemon",
		"_run",
		"--idle-timeout", "0",
		"--host", opts.Host,
		"--port", strconv.Itoa(opts.Port),
	}
	if opts.PortExplicit {
		args = append(args, "--port-explicit")
	}

	var b strings.Builder
	b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	b.WriteString(`<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">` + "\n")
	b.WriteString(`<plist version="1.0">` + "\n<dict>\n")
	writePlistKeyVal(&b, "Label", launchdLabel)
	b.WriteString("  <key>ProgramArguments</key>\n  <array>\n")
	for _, arg := range args {
		b.WriteString("    <string>")
		b.WriteString(xmlEscape(arg))
		b.WriteString("</string>\n")
	}
	b.WriteString("  </array>\n")
	b.WriteString("  <key>RunAtLoad</key>\n  <true/>\n")
	b.WriteString("  <key>KeepAlive</key>\n  <dict>\n    <key>SuccessfulExit</key>\n    <false/>\n  </dict>\n")
	logPath := LogFilePath(opts.StateDir)
	writePlistKeyVal(&b, "StandardOutPath", logPath)
	writePlistKeyVal(&b, "StandardErrorPath", logPath)

	pathEnv := os.Getenv("PATH")
	fpHomeEnv := os.Getenv("FP_HOME")
	if pathEnv != "" || fpHomeEnv != "" {
		b.WriteString("  <key>EnvironmentVariables</key>\n  <dict>\n")
		if pathEnv != "" {
			b.WriteString("    <key>PATH</key>\n    <string>" + xmlEscape(pathEnv) + "</string>\n")
		}
		if fpHomeEnv != "" {
			b.WriteString("    <key>FP_HOME</key>\n    <string>" + xmlEscape(fpHomeEnv) + "</string>\n")
		}
		b.WriteString("  </dict>\n")
	}
	b.WriteString("</dict>\n</plist>\n")
	return b.String(), nil
}

func writePlistKeyVal(b *strings.Builder, key, val string) {
	b.WriteString("  <key>" + xmlEscape(key) + "</key>\n")
	b.WriteString("  <string>" + xmlEscape(val) + "</string>\n")
}

func xmlEscape(s string) string {
	var buf bytes.Buffer
	_ = xml.EscapeText(&buf, []byte(s))
	return buf.String()
}

func InstallService(opts ServiceOptions) (string, error) {
	plistPath, err := LaunchdPlistPath()
	if err != nil {
		return "", err
	}
	content, err := RenderLaunchdPlist(opts)
	if err != nil {
		return "", err
	}
	if opts.StateDir == "" {
		opts.StateDir = StateDir()
	}
	if err := os.MkdirAll(opts.StateDir, 0o755); err != nil {
		return "", err
	}
	if err := writeFileAtomic(plistPath, []byte(content), 0o644); err != nil {
		return "", err
	}

	domain := fmt.Sprintf("gui/%d", os.Getuid())
	_ = exec.Command("launchctl", "bootout", domain+"/"+launchdLabel).Run()
	if out, err := exec.Command("launchctl", "bootstrap", domain, plistPath).CombinedOutput(); err != nil {
		return plistPath, fmt.Errorf("launchctl bootstrap: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	return plistPath, nil
}

func UninstallService() (string, error) {
	plistPath, err := LaunchdPlistPath()
	if err != nil {
		return "", err
	}
	domain := fmt.Sprintf("gui/%d", os.Getuid())
	_ = exec.Command("launchctl", "bootout", domain+"/"+launchdLabel).Run()
	if err := os.Remove(plistPath); err != nil && !os.IsNotExist(err) {
		return plistPath, err
	}
	return plistPath, nil
}

func QueryServiceStatus() ServiceStatus {
	plistPath, err := LaunchdPlistPath()
	st := ServiceStatus{
		Supported:  true,
		Platform:   "launchd",
		ConfigPath: plistPath,
	}
	if err != nil {
		st.Detail = err.Error()
		return st
	}
	if _, err := os.Stat(plistPath); err == nil {
		st.Installed = true
	}
	domain := fmt.Sprintf("gui/%d", os.Getuid())
	out, err := exec.Command("launchctl", "print", domain+"/"+launchdLabel).CombinedOutput()
	if err == nil {
		st.Running = strings.Contains(string(out), "state = running")
	}
	return st
}
