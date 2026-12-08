package server

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"sync"
)

type UserSettings struct {
	Language              string `json:"language"`
	Theme                 string `json:"theme"`
	Accent                string `json:"accent"`
	SidebarPosition       string `json:"sidebarPosition"`
	ShowStatusBar         bool   `json:"showStatusBar"`
	ShowHidden            bool   `json:"showHidden"`
	IgnoreNoiseDirs       bool   `json:"ignoreNoiseDirs"`
	CollapseSidebarOnFile bool   `json:"collapseSidebarOnFile"`
	MarkdownWidth         string `json:"markdownWidth"`
	MarkdownFontSize      int    `json:"markdownFontSize"`
	CodeFontSize          int    `json:"codeFontSize"`
	CodeWordWrap          bool   `json:"codeWordWrap"`
	CodeLineNumbers       bool   `json:"codeLineNumbers"`
	CodeTabSize           int    `json:"codeTabSize"`
	DefaultDataMode       string `json:"defaultDataMode"`
	LiveReload            bool   `json:"liveReload"`
}

func DefaultSettings() UserSettings {
	return UserSettings{
		Language:              "auto",
		Theme:                 "system",
		Accent:                "sage",
		SidebarPosition:       "left",
		ShowStatusBar:         true,
		ShowHidden:            true,
		IgnoreNoiseDirs:       false,
		CollapseSidebarOnFile: true,
		MarkdownWidth:         "full",
		MarkdownFontSize:      15,
		CodeFontSize:          13,
		CodeWordWrap:          false,
		CodeLineNumbers:       true,
		CodeTabSize:           4,
		DefaultDataMode:       "source",
		LiveReload:            true,
	}
}

func (s UserSettings) Normalize() UserSettings {
	def := DefaultSettings()
	if !slices.Contains([]string{"auto", "zh-CN", "en"}, s.Language) {
		s.Language = def.Language
	}
	if !slices.Contains([]string{"light", "dark", "system"}, s.Theme) {
		s.Theme = def.Theme
	}
	if !slices.Contains([]string{"sage", "graphite", "blue", "amber"}, s.Accent) {
		s.Accent = def.Accent
	}
	if !slices.Contains([]string{"left", "right"}, s.SidebarPosition) {
		s.SidebarPosition = def.SidebarPosition
	}
	if !slices.Contains([]string{"full", "comfortable", "wide"}, s.MarkdownWidth) {
		s.MarkdownWidth = def.MarkdownWidth
	}
	if !slices.Contains([]int{14, 15, 16, 18}, s.MarkdownFontSize) {
		s.MarkdownFontSize = def.MarkdownFontSize
	}
	if !slices.Contains([]int{12, 13, 14, 15}, s.CodeFontSize) {
		s.CodeFontSize = def.CodeFontSize
	}
	if s.CodeTabSize != 2 && s.CodeTabSize != 4 {
		s.CodeTabSize = def.CodeTabSize
	}
	if s.DefaultDataMode != "source" && s.DefaultDataMode != "tree" {
		s.DefaultDataMode = def.DefaultDataMode
	}
	return s
}

func DefaultSettingsPath() string {
	if fpHome := os.Getenv("FP_HOME"); fpHome != "" {
		return filepath.Join(fpHome, "settings.json")
	}
	if home, err := os.UserHomeDir(); err == nil && home != "" {
		return filepath.Join(home, ".config", "fp", "settings.json")
	}
	if dir, err := os.UserConfigDir(); err == nil && dir != "" {
		return filepath.Join(dir, "fp", "settings.json")
	}
	return ""
}

type SettingsStore struct {
	mu      sync.RWMutex
	path    string
	current UserSettings
}

func NewSettingsStore(path string) *SettingsStore {
	if path == "" {
		path = DefaultSettingsPath()
	}
	current := DefaultSettings()
	if path != "" {
		if data, err := os.ReadFile(path); err == nil {
			_ = json.Unmarshal(data, &current)
			current = current.Normalize()
		}
	}
	return &SettingsStore{path: path, current: current}
}

func (s *SettingsStore) Path() string {
	return s.path
}

func (s *SettingsStore) Get() UserSettings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.current
}

func (s *SettingsStore) Save(next UserSettings) (UserSettings, error) {
	normalized := next.Normalize()
	if s.path != "" {
		dir := filepath.Dir(s.path)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return UserSettings{}, err
		}
		data, err := json.MarshalIndent(normalized, "", "  ")
		if err != nil {
			return UserSettings{}, err
		}
		data = append(data, '\n')
		tmp, err := os.CreateTemp(dir, ".settings-*.tmp")
		if err != nil {
			return UserSettings{}, err
		}
		tmpName := tmp.Name()
		if _, err := tmp.Write(data); err != nil {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
			return UserSettings{}, err
		}
		if err := tmp.Close(); err != nil {
			_ = os.Remove(tmpName)
			return UserSettings{}, err
		}
		if err := os.Rename(tmpName, s.path); err != nil {
			_ = os.Remove(tmpName)
			return UserSettings{}, err
		}
	}
	s.mu.Lock()
	s.current = normalized
	s.mu.Unlock()
	return normalized, nil
}
