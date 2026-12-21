package server

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
)

func writeGitError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, errGitRef), errors.Is(err, errGitScope):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, errInvalidPath), errors.Is(err, fs.ErrNotExist), errors.Is(err, fs.ErrPermission):
		writeFileError(w, err)
	case errors.Is(err, errGitLimit):
		writeError(w, http.StatusRequestEntityTooLarge, "git output too large")
	case errors.Is(err, context.DeadlineExceeded):
		writeError(w, http.StatusGatewayTimeout, "git read timed out")
	default:
		writeError(w, http.StatusInternalServerError, "could not read git repository")
	}
}

func writeGitJSON(w http.ResponseWriter, value any, err error) {
	if err != nil {
		writeGitError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, value)
}

func (s *Server) requireGit(w http.ResponseWriter) *gitRepo {
	g := s.gitRepo()
	if g == nil {
		writeError(w, http.StatusNotFound, "not a git repository")
	}
	return g
}

func (s *Server) gitStatus(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	result, err := g.Status(r.Context())
	writeGitJSON(w, result, err)
}

func (s *Server) gitBranches(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	result, err := g.Branches(r.Context())
	writeGitJSON(w, result, err)
}

func (s *Server) gitDiff(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	q := r.URL.Query()
	result, err := g.Diff(r.Context(), s, q.Get("path"), q.Get("scope"), q.Get("ref"), q.Get("oldPath"))
	writeGitJSON(w, result, err)
}

func (s *Server) gitLog(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	q := r.URL.Query()
	var limit, skip int
	var err error
	if q.Get("limit") != "" {
		limit, err = strconv.Atoi(q.Get("limit"))
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
	}
	if q.Get("skip") != "" {
		skip, err = strconv.Atoi(q.Get("skip"))
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid skip")
			return
		}
	}
	allBranches := q.Get("all") == "1" || q.Get("all") == "true"
	result, err := g.Log(r.Context(), q.Get("path"), limit, skip, allBranches)
	writeGitJSON(w, result, err)
}

func (s *Server) gitCommit(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	result, err := g.Commit(r.Context(), r.URL.Query().Get("ref"))
	writeGitJSON(w, result, err)
}

func (s *Server) gitFileSummary(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	result, err := g.FileSummary(r.Context(), r.URL.Query().Get("path"))
	writeGitJSON(w, result, err)
}

func (s *Server) gitBlame(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	q := r.URL.Query()
	result, err := g.Blame(r.Context(), s, q.Get("path"), q.Get("ref"))
	writeGitJSON(w, result, err)
}

func (s *Server) gitMeta(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	q := r.URL.Query()
	b, err := g.snapshot(r.Context(), q.Get("ref"), q.Get("path"))
	if err != nil {
		writeGitError(w, err)
		return
	}
	ext := strings.ToLower(path.Ext(b.path))
	data, err := g.blobPrefix(r.Context(), b.gitBlob, metaReadLimit(b.size, fileTypes[ext].kind))
	if err != nil {
		writeGitError(w, err)
		return
	}
	kind := classify(ext, data[:min(len(data), sniffBytes)])
	meta := fileMeta{fileEntry: fileEntry{
		Name: path.Base(b.path), Path: b.path, Size: b.size, ModTime: b.modTime,
		Ext: ext, Kind: kind.kind, MIMEType: kind.mimeType,
	}, SiblingImages: []string{}}
	meta.measure(data)
	writeJSON(w, http.StatusOK, meta)
}

func (s *Server) gitContent(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	maxBytes, ok := contentLimit(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	b, err := g.ReadBlob(r.Context(), q.Get("ref"), q.Get("path"), int64(max(maxBytes, sniffBytes)))
	if err != nil {
		writeGitError(w, err)
		return
	}
	writeContent(w, r, b.path, b.size, b.data[:min(len(b.data), sniffBytes)], b.data[:min(len(b.data), maxBytes)], b.size > int64(maxBytes))
}

const rawBlobLimit = 64 << 20

func (s *Server) gitRaw(w http.ResponseWriter, r *http.Request) {
	g := s.requireGit(w)
	if g == nil {
		return
	}
	// Split before unescaping: a branch such as feature/topic occupies one
	// escaped URL segment. Validate the decoded file path just like a query.
	rawRef, rawPath, ok := strings.Cut(strings.TrimPrefix(r.URL.EscapedPath(), "/api/git/raw/"), "/")
	if !ok {
		writeGitError(w, errInvalidPath)
		return
	}
	ref, err := url.PathUnescape(rawRef)
	if err != nil || validateGitRef(ref, true) != nil {
		writeGitError(w, errGitRef)
		return
	}
	rel, err := url.PathUnescape(rawPath)
	if err != nil {
		writeGitError(w, errInvalidPath)
		return
	}
	b, err := g.snapshot(r.Context(), ref, rel)
	if err != nil {
		writeGitError(w, err)
		return
	}
	if b.size > rawBlobLimit {
		writeGitError(w, errGitLimit)
		return
	}
	data, err := g.blobPrefix(r.Context(), b.gitBlob, b.size)
	if err != nil {
		writeGitError(w, err)
		return
	}
	serveRaw(w, r, b.path, data[:min(len(data), sniffBytes)], b.modTime, bytes.NewReader(data))
}
