package server

import (
	"bytes"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	sniffBytes       = 512
	lineCountMax     = 5 << 20
	defaultTextBytes = 2 << 20
	maxTextBytes     = 32 << 20
	defaultHexBytes  = 4 << 10
	maxHexBytes      = 64 << 10
)

type fileType struct {
	kind     string
	mimeType string
}

var fileTypes = map[string]fileType{
	".md": {"markdown", "text/markdown; charset=utf-8"}, ".markdown": {"markdown", "text/markdown; charset=utf-8"},
	".mdx":  {"markdown", "text/markdown; charset=utf-8"},
	".html": {"html", "text/html; charset=utf-8"}, ".htm": {"html", "text/html; charset=utf-8"},
	".xhtml": {"html", "application/xhtml+xml"},
	".css":   {"code", "text/css; charset=utf-8"},
	".js":    {"code", "text/javascript; charset=utf-8"}, ".mjs": {"code", "text/javascript; charset=utf-8"},
	".cjs":  {"code", "text/javascript; charset=utf-8"},
	".json": {"data", "application/json"}, ".jsonl": {"data", "application/x-ndjson"},
	".ndjson": {"data", "application/x-ndjson"},
	".yml":    {"data", "application/yaml"}, ".yaml": {"data", "application/yaml"},
	".toml": {"data", "application/toml"}, ".xml": {"data", "application/xml"},
	".csv": {"csv", "text/csv; charset=utf-8"}, ".tsv": {"csv", "text/tab-separated-values; charset=utf-8"},
	".svg": {"svg", "image/svg+xml"}, ".svgz": {"svg", "image/svg+xml"},
	".png": {"image", "image/png"}, ".jpeg": {"image", "image/jpeg"}, ".jpg": {"image", "image/jpeg"},
	".gif": {"image", "image/gif"}, ".webp": {"image", "image/webp"}, ".avif": {"image", "image/avif"},
	".bmp": {"image", "image/bmp"}, ".ico": {"image", "image/x-icon"},
	".pdf": {"pdf", "application/pdf"},
	".mp4": {"video", "video/mp4"}, ".webm": {"video", "video/webm"},
	".mov": {"video", "video/quicktime"}, ".m4v": {"video", "video/mp4"},
	".mp3": {"audio", "audio/mpeg"}, ".wav": {"audio", "audio/wav"}, ".ogg": {"audio", "audio/ogg"},
	".opus": {"audio", "audio/ogg"}, ".m4a": {"audio", "audio/mp4"}, ".flac": {"audio", "audio/flac"},
	".log": {"text", "text/plain; charset=utf-8"}, ".txt": {"text", "text/plain; charset=utf-8"},
}

const codeExtensions = " ts tsx jsx sh bash zsh fish go rs py rb php java kt scala c h cpp hpp cs swift sql scss sass less vue svelte lua r pl ps1 bat cmd "

func classify(ext string, sample []byte) fileType {
	if known, ok := fileTypes[ext]; ok {
		return known
	}
	if ext != "" && strings.Contains(codeExtensions, " "+strings.TrimPrefix(ext, ".")+" ") {
		return fileType{"code", "text/plain; charset=utf-8"}
	}
	contentType := mime.TypeByExtension(ext)
	if contentType == "" || contentType == "application/octet-stream" {
		contentType = http.DetectContentType(sample)
	}
	media, _, _ := mime.ParseMediaType(contentType)
	switch {
	case media == "image/svg+xml":
		return fileType{"svg", contentType}
	case strings.HasPrefix(media, "image/"):
		return fileType{"image", contentType}
	case strings.HasPrefix(media, "video/"):
		return fileType{"video", contentType}
	case strings.HasPrefix(media, "audio/"):
		return fileType{"audio", contentType}
	case media == "application/pdf":
		return fileType{"pdf", contentType}
	case media == "text/html" || media == "application/xhtml+xml":
		return fileType{"html", contentType}
	case media == "text/javascript" || media == "application/javascript" || media == "text/css":
		return fileType{"code", contentType}
	case media == "application/json" || media == "text/xml" || strings.HasSuffix(media, "+xml"):
		return fileType{"data", contentType}
	case strings.HasPrefix(media, "text/"):
		return fileType{"text", contentType}
	default:
		return fileType{"binary", contentType}
	}
}

type fileEntry struct {
	Name     string    `json:"name"`
	Path     string    `json:"path"`
	IsDir    bool      `json:"isDir"`
	Size     int64     `json:"size"`
	ModTime  time.Time `json:"modTime"`
	Ext      string    `json:"ext"`
	Kind     string    `json:"kind"`
	MIMEType string    `json:"mimeType"`
}

type fileMeta struct {
	fileEntry
	AbsPath       string   `json:"absPath,omitempty"`
	IsBinary      bool     `json:"isBinary"`
	LineCount     int      `json:"lineCount"`
	SiblingImages []string `json:"siblingImages"`
	ReadmePath    string   `json:"readmePath"`
}

func (s *Server) resolve(rel string) (name, clean string, err error) {
	abs, clean, err := s.guard.Resolve(rel)
	if err != nil {
		return "", "", err
	}
	name, err = filepath.Rel(s.cfg.RootAbs, abs)
	return name, clean, err
}

func (s *Server) openFile(name string) (*os.File, fs.FileInfo, error) {
	info, err := s.root.Stat(name)
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, nil, errInvalidPath
	}
	file, err := s.root.Open(name)
	if err != nil {
		return nil, nil, err
	}
	info, err = file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = file.Close()
		return nil, nil, errors.Join(err, errInvalidPath)
	}
	return file, info, nil
}

func readSample(file *os.File) ([]byte, error) {
	var sample [sniffBytes]byte
	n, err := file.ReadAt(sample[:], 0)
	if errors.Is(err, io.EOF) {
		err = nil
	}
	return sample[:n], err
}

func (s *Server) entry(name, rel string, info fs.FileInfo) (fileEntry, error) {
	entry := fileEntry{
		Name: path.Base(rel), Path: rel, IsDir: info.IsDir(),
		Size: info.Size(), ModTime: info.ModTime().UTC(),
	}
	if rel == "" {
		entry.Name = s.cfg.RootName
	}
	if info.IsDir() {
		entry.MIMEType = "inode/directory"
		return entry, nil
	}
	if !info.Mode().IsRegular() {
		return fileEntry{}, errInvalidPath
	}
	entry.Ext = strings.ToLower(path.Ext(rel))
	kind, known := fileTypes[entry.Ext]
	if !known {
		file, _, err := s.openFile(name)
		if err != nil {
			return fileEntry{}, err
		}
		sample, err := readSample(file)
		_ = file.Close()
		if err != nil {
			return fileEntry{}, err
		}
		kind = classify(entry.Ext, sample)
	}
	entry.Kind, entry.MIMEType = kind.kind, kind.mimeType
	return entry, nil
}

func lessName(a, b string) bool {
	lowerA, lowerB := strings.ToLower(a), strings.ToLower(b)
	if lowerA == lowerB {
		return a < b
	}
	return lowerA < lowerB
}

func (s *Server) showHidden(r *http.Request) bool {
	switch r.URL.Query().Get("hidden") {
	case "1":
		return true
	case "0":
		return false
	default:
		return s.cfg.ShowHidden
	}
}

func (s *Server) tree(w http.ResponseWriter, r *http.Request) {
	name, rel, err := s.resolve(r.URL.Query().Get("path"))
	if err != nil {
		writeFileError(w, err)
		return
	}
	info, err := s.root.Stat(name)
	if err != nil {
		writeFileError(w, err)
		return
	}
	if !info.IsDir() {
		writeFileError(w, errInvalidPath)
		return
	}
	children, err := fs.ReadDir(s.root.FS(), filepath.ToSlash(name))
	if err != nil {
		writeFileError(w, err)
		return
	}
	entries := make([]fileEntry, 0, len(children))
	showHidden := s.showHidden(r)
	ignoreNoise := r.URL.Query().Get("ignoreNoise") == "1"
	for _, child := range children {
		if !showHidden && IsHiddenName(child.Name()) {
			continue
		}
		if ignoreNoise && child.IsDir() && IsNoiseDirName(child.Name()) {
			continue
		}
		name, rel, err := s.resolve(path.Join(rel, child.Name()))
		if err != nil {
			continue
		}
		info, err := s.root.Stat(name)
		if err != nil {
			continue
		}
		if entry, err := s.entry(name, rel, info); err == nil {
			entries = append(entries, entry)
		}
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].IsDir != entries[j].IsDir {
			return entries[i].IsDir
		}
		return lessName(entries[i].Name, entries[j].Name)
	})
	writeJSON(w, http.StatusOK, struct {
		Path    string      `json:"path"`
		Entries []fileEntry `json:"entries"`
	}{rel, entries})
}

func boundedInt(raw string, fallback, max int) (int, error) {
	if raw == "" {
		return fallback, nil
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < 0 {
		return 0, errInvalidPath
	}
	return int(min(n, int64(max))), nil
}

func searchRank(rel, query string) int {
	name := strings.ToLower(path.Base(rel))
	switch {
	case name == query:
		return 0
	case strings.HasPrefix(name, query):
		return 1
	case strings.Contains(name, query):
		return 2
	case strings.Contains(strings.ToLower(rel), query):
		return 3
	default:
		return -1
	}
}

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	params := r.URL.Query()
	query := params.Get("q")
	limit, err := boundedInt(params.Get("limit"), 100, 200)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid limit")
		return
	}
	result := struct {
		Query string      `json:"query"`
		Items []fileEntry `json:"items"`
	}{query, make([]fileEntry, 0, limit)}
	needle := strings.ToLower(strings.TrimSpace(query))
	if needle == "" || limit == 0 {
		writeJSON(w, http.StatusOK, result)
		return
	}

	type match struct {
		path string
		rank int
	}
	var matches []match
	showHidden := s.showHidden(r)
	ignoreNoise := params.Get("ignoreNoise") == "1"
	err = fs.WalkDir(s.root.FS(), ".", func(rel string, d fs.DirEntry, err error) error {
		if ctxErr := r.Context().Err(); ctxErr != nil {
			return ctxErr
		}
		if rel == "." {
			return err
		}
		if err != nil {
			return nil
		}
		if (!showHidden && IsHiddenName(d.Name())) || (ignoreNoise && d.IsDir() && IsNoiseDirName(d.Name())) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if rank := searchRank(rel, needle); rank >= 0 {
			matches = append(matches, match{rel, rank})
		}
		return nil
	})
	if err != nil {
		if r.Context().Err() == nil {
			writeFileError(w, err)
		}
		return
	}
	sort.Slice(matches, func(i, j int) bool {
		if matches[i].rank != matches[j].rank {
			return matches[i].rank < matches[j].rank
		}
		return lessName(matches[i].path, matches[j].path)
	})
	for _, match := range matches {
		if len(result.Items) == limit || r.Context().Err() != nil {
			break
		}
		name, rel, err := s.resolve(match.path)
		if err != nil {
			continue
		}
		info, err := s.root.Stat(name)
		if err != nil {
			continue
		}
		if entry, err := s.entry(name, rel, info); err == nil {
			result.Items = append(result.Items, entry)
		}
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) meta(w http.ResponseWriter, r *http.Request) {
	name, rel, err := s.resolve(r.URL.Query().Get("path"))
	if err != nil {
		writeFileError(w, err)
		return
	}
	info, err := s.root.Stat(name)
	if err != nil {
		writeFileError(w, err)
		return
	}
	entry, err := s.entry(name, rel, info)
	if err != nil {
		writeFileError(w, err)
		return
	}
	result := fileMeta{fileEntry: entry, SiblingImages: []string{}}
	if isLoopbackRequest(r) {
		result.AbsPath = filepath.Join(s.cfg.RootAbs, name)
	}
	if info.IsDir() {
		children, err := fs.ReadDir(s.root.FS(), filepath.ToSlash(name))
		if err != nil {
			writeFileError(w, err)
			return
		}
		for _, child := range children {
			if strings.EqualFold(child.Name(), "README.md") {
				candidate := path.Join(rel, child.Name())
				if s.isRegular(candidate) {
					result.ReadmePath = candidate
					break
				}
			}
		}
	} else {
		file, info, err := s.openFile(name)
		if err != nil {
			writeFileError(w, err)
			return
		}
		defer file.Close()
		data, err := io.ReadAll(io.LimitReader(file, metaReadLimit(info.Size(), entry.Kind)))
		if err != nil {
			writeFileError(w, err)
			return
		}
		result.measure(data)
		result.SiblingImages = s.siblingImages(path.Dir(rel), s.showHidden(r))
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, result)
}

func metaReadLimit(size int64, kind string) int64 {
	if size > lineCountMax || binaryKind(kind) {
		return sniffBytes
	}
	return lineCountMax + 1
}

func binaryKind(kind string) bool {
	switch kind {
	case "image", "video", "audio", "pdf", "binary":
		return true
	}
	return false
}

func (m *fileMeta) measure(data []byte) {
	if binaryKind(m.Kind) {
		m.IsBinary = true
		return
	}
	truncated := int64(len(data)) < m.Size || len(data) > lineCountMax
	_, m.IsBinary = textPrefix(data, truncated)
	if !truncated && !m.IsBinary && len(data) > 0 {
		m.LineCount = bytes.Count(data, []byte{'\n'})
		if data[len(data)-1] != '\n' {
			m.LineCount++
		}
	}
}

func (s *Server) isRegular(rel string) bool {
	name, _, err := s.resolve(rel)
	if err != nil {
		return false
	}
	info, err := s.root.Stat(name)
	return err == nil && info.Mode().IsRegular()
}

func (s *Server) siblingImages(dir string, showHidden bool) []string {
	images := []string{}
	name, _, err := s.resolve(dir)
	if err != nil {
		return images
	}
	children, err := fs.ReadDir(s.root.FS(), filepath.ToSlash(name))
	if err != nil {
		return images
	}
	for _, child := range children {
		if child.IsDir() || (!showHidden && IsHiddenName(child.Name())) {
			continue
		}
		switch strings.ToLower(path.Ext(child.Name())) {
		case ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico":
			candidate := path.Join(dir, child.Name())
			if s.isRegular(candidate) {
				images = append(images, candidate)
			}
		}
	}
	sort.Slice(images, func(i, j int) bool { return lessName(images[i], images[j]) })
	return images
}

// textPrefix permits an incomplete final rune only when a read was truncated.
func textPrefix(data []byte, truncated bool) ([]byte, bool) {
	if bytes.IndexByte(data, 0) >= 0 {
		return data, true
	}
	if utf8.Valid(data) {
		return data, false
	}
	if truncated {
		for i := len(data) - 1; i >= 0 && len(data)-i < utf8.UTFMax; i-- {
			if !utf8.RuneStart(data[i]) {
				continue
			}
			if !utf8.FullRune(data[i:]) && utf8.Valid(data[:i]) {
				return data[:i], false
			}
			break
		}
	}
	return data, true
}

func contentLimit(w http.ResponseWriter, r *http.Request) (int, bool) {
	params := r.URL.Query()
	mode := params.Get("mode")
	fallback, maximum := defaultTextBytes, maxTextBytes
	switch mode {
	case "", "text":
	case "hex":
		fallback, maximum = defaultHexBytes, maxHexBytes
	default:
		writeError(w, http.StatusBadRequest, "invalid content mode")
		return 0, false
	}
	maxBytes, err := boundedInt(params.Get("maxBytes"), fallback, maximum)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid maxBytes")
		return 0, false
	}
	return maxBytes, true
}

func (s *Server) content(w http.ResponseWriter, r *http.Request) {
	maxBytes, ok := contentLimit(w, r)
	if !ok {
		return
	}
	name, rel, err := s.resolve(r.URL.Query().Get("path"))
	if err != nil {
		writeFileError(w, err)
		return
	}
	file, info, err := s.openFile(name)
	if err != nil {
		writeFileError(w, err)
		return
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, int64(maxBytes)+1))
	if err != nil {
		writeFileError(w, err)
		return
	}
	truncated := len(data) > maxBytes
	sample, err := readSample(file)
	if err != nil {
		writeFileError(w, err)
		return
	}
	writeContent(w, r, rel, info.Size(), sample, data[:min(len(data), maxBytes)], truncated)
}

func writeContent(w http.ResponseWriter, r *http.Request, rel string, size int64, sample, data []byte, truncated bool) {
	preview, binary := textPrefix(data, truncated)
	content := string(preview)
	if r.URL.Query().Get("mode") == "hex" {
		content = hex.Dump(data)
	}
	writeJSON(w, http.StatusOK, struct {
		Path      string `json:"path"`
		Content   string `json:"content"`
		Size      int64  `json:"size"`
		Truncated bool   `json:"truncated"`
		MIMEType  string `json:"mimeType"`
		IsBinary  bool   `json:"isBinary"`
	}{rel, content, size, truncated, classify(strings.ToLower(path.Ext(rel)), sample).mimeType, binary})
}

func (s *Server) raw(w http.ResponseWriter, r *http.Request) {
	name, rel, err := s.resolve(strings.TrimPrefix(r.URL.Path, "/api/raw/"))
	if err != nil {
		writeFileError(w, err)
		return
	}
	file, info, err := s.openFile(name)
	if err != nil {
		writeFileError(w, err)
		return
	}
	defer file.Close()
	sample, err := readSample(file)
	if err != nil {
		writeFileError(w, err)
		return
	}
	serveRaw(w, r, rel, sample, info.ModTime(), file)
}

func serveRaw(w http.ResponseWriter, r *http.Request, rel string, sample []byte, modTime time.Time, reader io.ReadSeeker) {
	kind := classify(strings.ToLower(path.Ext(rel)), sample)
	w.Header().Set("Content-Type", kind.mimeType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	switch kind.kind {
	case "html":
		// An iframe's sandbox and the response CSP both apply to the preview.
		w.Header().Add("Vary", "Sec-Fetch-Dest")
		policy := "sandbox allow-scripts"
		if r.Header.Get("Sec-Fetch-Dest") == "iframe" {
			policy += " allow-forms allow-popups"
		}
		w.Header().Set("Content-Security-Policy", policy)
	case "svg":
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts")
	}
	filename := path.Base(rel)
	if r.URL.Query().Get("download") == "1" {
		disposition := mime.FormatMediaType("attachment", map[string]string{"filename": filename})
		if token, ok := strings.CutPrefix(disposition, "attachment; filename="); ok && !strings.HasPrefix(token, `"`) {
			disposition = "attachment; filename=" + strconv.Quote(token)
		}
		w.Header().Set("Content-Disposition", disposition)
	}
	http.ServeContent(w, r, filename, modTime, reader)
}
