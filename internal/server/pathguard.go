package server

import (
	"errors"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
)

var errInvalidPath = errors.New("invalid path")

// PathGuard resolves paths relative to a canonical filesystem root.
type PathGuard struct {
	RootAbs string
}

func NewPathGuard(root string) (*PathGuard, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	resolved, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return nil, err
	}
	return &PathGuard{RootAbs: resolved}, nil
}

func invalidRelativePath(rel string) bool {
	rel = strings.ReplaceAll(rel, "\\", "/")
	if strings.ContainsRune(rel, 0) || strings.HasPrefix(rel, "/") ||
		filepath.VolumeName(filepath.FromSlash(rel)) != "" {
		return true
	}
	for part := range strings.SplitSeq(rel, "/") {
		if part == ".." {
			return true
		}
	}
	return false
}

// Resolve returns the canonical absolute path and the cleaned, slash-separated
// relative path as supplied by the caller. The target itself may not exist yet.
func (g *PathGuard) Resolve(rel string) (absPath string, cleanRel string, err error) {
	if invalidRelativePath(rel) {
		return "", "", errInvalidPath
	}
	// Query parameters and URL.Path are already decoded by net/http. Also
	// reject encoded traversal for callers that pass an escaped path directly.
	if decoded, err := url.PathUnescape(rel); err == nil && invalidRelativePath(decoded) {
		return "", "", errInvalidPath
	}
	cleanRel = path.Clean(filepath.ToSlash(rel))
	if invalidRelativePath(cleanRel) {
		return "", "", errInvalidPath
	}
	if cleanRel == "." {
		return g.RootAbs, "", nil
	}

	candidate := filepath.Join(g.RootAbs, filepath.FromSlash(cleanRel))
	for ancestor := candidate; ; ancestor = filepath.Dir(ancestor) {
		resolved, err := filepath.EvalSymlinks(ancestor)
		if err == nil {
			relative, err := filepath.Rel(g.RootAbs, resolved)
			if err != nil || !filepath.IsLocal(relative) {
				return "", "", errInvalidPath
			}
			suffix, err := filepath.Rel(ancestor, candidate)
			if err != nil {
				return "", "", err
			}
			return filepath.Join(resolved, suffix), cleanRel, nil
		}
		if !errors.Is(err, fs.ErrNotExist) || ancestor == g.RootAbs {
			return "", "", err
		}
		// A dangling symlink cannot be verified by walking up past it.
		if _, err := os.Lstat(ancestor); !errors.Is(err, fs.ErrNotExist) {
			if err != nil {
				return "", "", err
			}
			return "", "", errInvalidPath
		}
	}
}

func IsHiddenName(name string) bool {
	return name == "node_modules" ||
		(strings.HasPrefix(name, ".") && name != "." && name != "..")
}

func IsNoiseDirName(name string) bool {
	return name == ".git" || name == "node_modules"
}
