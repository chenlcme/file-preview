package server

import (
	"bytes"
	"context"
	"errors"
	"io"
	"io/fs"
	"math"
	"net/url"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const (
	gitTimeout     = 15 * time.Second
	gitOutputLimit = 16 << 20
	gitDiffLimit   = 2 << 20
)

var (
	errGitRef     = errors.New("invalid git ref")
	errGitScope   = errors.New("invalid diff scope")
	errGitLimit   = errors.New("git output too large")
	errGitData    = errors.New("unexpected git output")
	gitRefPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/^~-]{0,127}$`)
)

type gitRepo struct {
	repoRoot, gitDir, commonDir, subPrefix string
}

func detectGitRepo(rootAbs string) *gitRepo {
	return detectGitRepoContext(context.Background(), rootAbs)
}

func detectGitRepoContext(ctx context.Context, rootAbs string) *gitRepo {
	if _, err := exec.LookPath("git"); err != nil {
		return nil
	}
	rootAbs, err := filepath.EvalSymlinks(rootAbs)
	if err != nil {
		return nil
	}
	g := &gitRepo{repoRoot: rootAbs}
	out, err := g.runGit(ctx, 5*time.Second, 64<<10, "-C", rootAbs, "rev-parse", "--show-toplevel", "--git-dir", "--git-common-dir")
	if err != nil {
		return nil
	}
	names := strings.Split(strings.TrimSuffix(string(out), "\n"), "\n")
	if len(names) != 3 {
		// rev-parse separates results with newlines, also legal in directory names.
		names = nil
		for _, flag := range []string{"--show-toplevel", "--git-dir", "--git-common-dir"} {
			out, err := g.runGit(ctx, 5*time.Second, 64<<10, "-C", rootAbs, "rev-parse", flag)
			if err != nil {
				return nil
			}
			names = append(names, strings.TrimSuffix(string(out), "\n"))
		}
	}
	for i, name := range names {
		if !filepath.IsAbs(name) {
			name = filepath.Join(rootAbs, name)
		}
		names[i], err = filepath.EvalSymlinks(name)
		if err != nil {
			return nil
		}
	}
	g.repoRoot, g.gitDir, g.commonDir = names[0], names[1], names[2]
	rel, err := filepath.Rel(g.repoRoot, rootAbs)
	if err != nil || !filepath.IsLocal(rel) {
		return nil
	}
	if rel != "." {
		g.subPrefix = filepath.ToSlash(rel)
	}
	return g
}

func sameGitRepo(a, b *gitRepo) bool {
	if a == nil || b == nil {
		return a == b
	}
	return a.repoRoot == b.repoRoot &&
		a.gitDir == b.gitDir &&
		a.commonDir == b.commonDir &&
		a.subPrefix == b.subPrefix
}

func (g *gitRepo) stillValid() bool {
	if g == nil {
		return false
	}
	if _, err := os.Stat(g.gitDir); err != nil {
		return false
	}
	if g.commonDir != g.gitDir {
		if _, err := os.Stat(g.commonDir); err != nil {
			return false
		}
	}
	if _, err := os.Stat(filepath.Join(g.repoRoot, ".git")); err != nil {
		return false
	}
	return true
}

func (g *gitRepo) runGit(ctx context.Context, timeout time.Duration, maxBytes int64, args ...string) ([]byte, error) {
	return g.gitOutput(ctx, timeout, maxBytes, nil, args...)
}

// On overflow, return the bounded prefix with errGitLimit. Only consumers of
// partial data (patches and blob previews) may use that prefix.
func (g *gitRepo) gitOutput(ctx context.Context, timeout time.Duration, maxBytes int64, input io.Reader, args ...string) ([]byte, error) {
	if maxBytes < 0 {
		return nil, errGitLimit
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	options := []string{"-c", "core.quotepath=false", "-c", "core.fsmonitor=false", "-c", "color.ui=false", "-c", "diff.suppressBlankEmpty=false", "--literal-pathspecs"}
	cmd := exec.CommandContext(ctx, "git", append(options, args...)...)
	cmd.Dir = g.repoRoot
	// Ambient repository, index and pathspec overrides must not redirect reads.
	for _, env := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(env), "GIT_") {
			cmd.Env = append(cmd.Env, env)
		}
	}
	cmd.Env = append(cmd.Env, "GIT_OPTIONAL_LOCKS=0", "GIT_NO_LAZY_FETCH=1", "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	cmd.Stdin = input
	output, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	data, readErr := io.ReadAll(io.LimitReader(output, min(maxBytes, math.MaxInt64-1)+1))
	if int64(len(data)) > maxBytes {
		cancel()
		_ = output.Close()
		_ = cmd.Wait()
		return data[:maxBytes], errGitLimit
	}
	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if readErr != nil {
		return nil, readErr
	}
	return data, waitErr
}

func (g *gitRepo) read(ctx context.Context, args ...string) ([]byte, error) {
	return g.runGit(ctx, gitTimeout, gitOutputLimit, args...)
}

func gitExitCode(err error, code int) bool {
	var exit *exec.ExitError
	return errors.As(err, &exit) && exit.ExitCode() == code
}

func validateWorkspacePath(rel string) (string, error) {
	invalid := func(p string) bool {
		p = filepath.ToSlash(p)
		return invalidRelativePath(p) || (len(p) >= 2 && p[1] == ':' &&
			(p[0] >= 'a' && p[0] <= 'z' || p[0] >= 'A' && p[0] <= 'Z'))
	}
	if invalid(rel) {
		return "", errInvalidPath
	}
	if decoded, err := url.PathUnescape(rel); err == nil && (invalid(decoded) || invalid(path.Clean(filepath.ToSlash(decoded)))) {
		return "", errInvalidPath
	}
	clean := path.Clean(filepath.ToSlash(rel))
	if clean == "." || invalid(clean) {
		return "", errInvalidPath
	}
	for component := range strings.SplitSeq(clean, "/") {
		if strings.EqualFold(component, ".git") {
			return "", errInvalidPath
		}
	}
	return clean, nil
}

func validateGitRef(ref string, allowIndex bool) error {
	if ref == "INDEX" && !allowIndex || !gitRefPattern.MatchString(ref) || strings.Contains(ref, "..") {
		return errGitRef
	}
	return nil
}

func (g *gitRepo) scope() string {
	if g.subPrefix == "" {
		return "."
	}
	return g.subPrefix
}

func withinDir(dir, name string) bool {
	if dir == "" || name == "" {
		return false
	}
	rel, err := filepath.Rel(dir, name)
	return err == nil && filepath.IsLocal(rel)
}

func (g *gitRepo) isControlPath(name string) bool {
	return withinDir(g.gitDir, name) || withinDir(g.commonDir, name)
}

// Git's NUL-delimited path records are always relative to the repository root.
func (g *gitRepo) toWorkspacePath(name string) (string, bool) {
	if name == "" || g.isControlPath(filepath.Join(g.repoRoot, filepath.FromSlash(name))) {
		return "", false
	}
	if g.subPrefix != "" {
		var ok bool
		name, ok = strings.CutPrefix(name, g.subPrefix+"/")
		if !ok {
			return "", false
		}
	}
	clean, err := validateWorkspacePath(name)
	return clean, err == nil
}

type GitChangeEntry struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"`
	Status    string `json:"status"`
	IndexCode string `json:"indexCode,omitempty"`
	WorkCode  string `json:"workCode,omitempty"`
}

type GitStatusResponse struct {
	Branch     string            `json:"branch"`
	Detached   bool              `json:"detached"`
	Unborn     bool              `json:"unborn,omitempty"`
	Head       string            `json:"head"`
	Upstream   string            `json:"upstream,omitempty"`
	Ahead      int               `json:"ahead"`
	Behind     int               `json:"behind"`
	Staged     []GitChangeEntry  `json:"staged"`
	Unstaged   []GitChangeEntry  `json:"unstaged"`
	Untracked  []GitChangeEntry  `json:"untracked"`
	Conflicted []GitChangeEntry  `json:"conflicted"`
	FileStatus map[string]string `json:"fileStatus"`
	DirStatus  map[string]string `json:"dirStatus"`
	Ignored    []string          `json:"ignored"`
	Counts     struct {
		Staged     int `json:"staged"`
		Unstaged   int `json:"unstaged"`
		Untracked  int `json:"untracked"`
		Conflicted int `json:"conflicted"`
		Total      int `json:"total"`
	} `json:"counts"`
}

func shortHash(oid string) string { return oid[:min(7, len(oid))] }

func (s *GitStatusResponse) branchHeader(record string) {
	key, value, _ := strings.Cut(record, " ")
	switch key {
	case "branch.oid":
		s.Unborn = value == "(initial)"
		if !s.Unborn {
			s.Head = shortHash(value)
		}
	case "branch.head":
		s.Detached = value == "(detached)"
		if !s.Detached {
			s.Branch = value
		}
	case "branch.upstream":
		s.Upstream = value
	case "branch.ab":
		ahead, behind, _ := strings.Cut(value, " ")
		s.Ahead, _ = strconv.Atoi(strings.TrimPrefix(ahead, "+"))
		s.Behind, _ = strconv.Atoi(strings.TrimPrefix(behind, "-"))
	}
}

func statusPriority(s string) int {
	switch s {
	case "U":
		return 6
	case "M":
		return 5
	case "D":
		return 4
	case "R", "C":
		return 3
	case "A":
		return 2
	case "?":
		return 1
	default:
		return 0
	}
}

func (s *GitStatusResponse) addChange(group *[]GitChangeEntry, entry GitChangeEntry, code string) {
	if code == "T" {
		code = "M"
	}
	priority := statusPriority(code)
	if priority == 0 {
		return
	}
	entry.Status = code
	*group = append(*group, entry)
	if priority > statusPriority(s.FileStatus[entry.Path]) {
		s.FileStatus[entry.Path] = code
	}
	names := []string{entry.Path}
	if code == "R" && entry.OldPath != "" {
		names = append(names, entry.OldPath)
	}
	for _, name := range names {
		for dir := path.Dir(name); dir != "."; dir = path.Dir(dir) {
			if priority > statusPriority(s.DirStatus[dir]) {
				s.DirStatus[dir] = code
			}
		}
	}
}

func (g *gitRepo) parseStatus(data []byte) (*GitStatusResponse, error) {
	s := &GitStatusResponse{
		Staged: []GitChangeEntry{}, Unstaged: []GitChangeEntry{}, Untracked: []GitChangeEntry{},
		Conflicted: []GitChangeEntry{}, Ignored: []string{}, FileStatus: map[string]string{}, DirStatus: map[string]string{},
	}
	for rest := string(data); rest != ""; {
		var record string
		record, rest, _ = strings.Cut(rest, "\x00")
		if len(record) < 2 {
			return nil, errGitData
		}
		switch record[0] {
		case '#':
			s.branchHeader(record[2:])
		case '!', '?':
			if name, ok := g.toWorkspacePath(strings.TrimSuffix(record[2:], "/")); ok {
				if record[0] == '!' {
					s.Ignored = append(s.Ignored, name)
				} else {
					s.addChange(&s.Untracked, GitChangeEntry{Path: name}, "?")
				}
			}
		case '1', '2', 'u':
			n := 9
			if record[0] == '2' {
				n = 10
			}
			if record[0] == 'u' {
				n = 11
			}
			fields := strings.SplitN(record, " ", n)
			if len(fields) != n || len(fields[1]) != 2 {
				return nil, errGitData
			}
			entry := GitChangeEntry{IndexCode: fields[1][:1], WorkCode: fields[1][1:]}
			if record[0] == '2' {
				var old string
				old, rest, _ = strings.Cut(rest, "\x00")
				entry.OldPath, _ = g.toWorkspacePath(old)
			}
			name, ok := g.toWorkspacePath(fields[n-1])
			if !ok {
				continue
			}
			entry.Path = name
			if record[0] == 'u' {
				s.addChange(&s.Conflicted, entry, "U")
			} else {
				s.addChange(&s.Staged, entry, entry.IndexCode)
				s.addChange(&s.Unstaged, entry, entry.WorkCode)
			}
		}
	}
	s.Counts.Staged, s.Counts.Unstaged = len(s.Staged), len(s.Unstaged)
	s.Counts.Untracked, s.Counts.Conflicted = len(s.Untracked), len(s.Conflicted)
	s.Counts.Total = len(s.FileStatus)
	return s, nil
}

func (g *gitRepo) status(ctx context.Context, scope string) (*GitStatusResponse, error) {
	out, err := g.read(ctx, "status", "--porcelain=v2", "--branch", "--ahead-behind", "--ignored=traditional", "--untracked-files=all", "-z", "--", scope)
	if err != nil {
		return nil, err
	}
	s, err := g.parseStatus(out)
	if err == nil && s.Unborn && s.Branch == "" {
		out, err = g.read(ctx, "symbolic-ref", "--short", "HEAD")
		s.Branch = strings.TrimSuffix(string(out), "\n")
	}
	return s, err
}

func (g *gitRepo) Status(ctx context.Context) (*GitStatusResponse, error) {
	s, err := g.status(ctx, g.scope())
	if err != nil {
		return nil, err
	}
	// Traditional/all expands ignored directories to leaves. Matching gives
	// their actual directory boundaries, including an ignored workspace root.
	out, err := g.read(ctx, "status", "--porcelain=v2", "--ignored=matching", "--untracked-files=all", "-z", "--", g.scope())
	if err != nil {
		return nil, err
	}
	// Consume rename sources as part of their record, even if named "! ...".
	for rest := string(out); rest != ""; {
		var record string
		record, rest, _ = strings.Cut(rest, "\x00")
		if strings.HasPrefix(record, "2 ") {
			_, rest, _ = strings.Cut(rest, "\x00")
			continue
		}
		dir, ok := strings.CutPrefix(record, "! ")
		if !ok || !strings.HasSuffix(dir, "/") {
			continue
		}
		dir = strings.TrimSuffix(dir, "/")
		if name, ok := g.toWorkspacePath(dir); ok {
			s.Ignored = append(s.Ignored, name)
		} else if dir == g.subPrefix || strings.HasPrefix(g.subPrefix, dir+"/") {
			for _, name := range s.Ignored {
				first, _, _ := strings.Cut(name, "/")
				s.Ignored = append(s.Ignored, first)
			}
		}
	}
	slices.Sort(s.Ignored)
	s.Ignored = slices.Compact(s.Ignored)
	return s, nil
}

type GitBranchInfo struct {
	Name       string `json:"name"`
	Remote     bool   `json:"remote,omitempty"`
	Current    bool   `json:"current,omitempty"`
	Hash       string `json:"hash"`
	ShortHash  string `json:"shortHash"`
	Subject    string `json:"subject"`
	AuthorDate string `json:"authorDate"`
	Upstream   string `json:"upstream,omitempty"`
	Ahead      int    `json:"ahead,omitempty"`
	Behind     int    `json:"behind,omitempty"`
}

type GitBranchesResponse struct {
	Local  []GitBranchInfo `json:"local"`
	Remote []GitBranchInfo `json:"remote"`
}

var (
	aheadTrackPattern  = regexp.MustCompile(`ahead (\d+)`)
	behindTrackPattern = regexp.MustCompile(`behind (\d+)`)
)

func (g *gitRepo) Branches(ctx context.Context) (*GitBranchesResponse, error) {
	const format = "--format=%(HEAD)%1f%(refname)%1f%(refname:short)%1f%(objectname)%1f%(objectname:short=7)%1f%(contents:subject)%1f%(committerdate:iso-strict)%1f%(upstream:short)%1f%(upstream:track)%1f%(symref)%00"
	out, err := g.read(ctx, "for-each-ref", "--sort=-committerdate", format, "refs/heads", "refs/remotes")
	if err != nil {
		return nil, err
	}
	res := &GitBranchesResponse{Local: []GitBranchInfo{}, Remote: []GitBranchInfo{}}
	for record := range strings.SplitSeq(string(out), "\x00") {
		record = strings.TrimPrefix(record, "\n")
		if record == "" {
			continue
		}
		fields := strings.Split(record, "\x1f")
		if len(fields) != 10 {
			return nil, errGitData
		}
		if fields[9] != "" {
			continue // skip symbolic refs such as origin/HEAD
		}
		isRemote := strings.HasPrefix(fields[1], "refs/remotes/")
		info := GitBranchInfo{
			Name:       fields[2],
			Remote:     isRemote,
			Current:    !isRemote && fields[0] == "*",
			Hash:       fields[3],
			ShortHash:  fields[4],
			Subject:    fields[5],
			AuthorDate: fields[6],
			Upstream:   fields[7],
		}
		if track := fields[8]; track != "" {
			if m := aheadTrackPattern.FindStringSubmatch(track); m != nil {
				info.Ahead, _ = strconv.Atoi(m[1])
			}
			if m := behindTrackPattern.FindStringSubmatch(track); m != nil {
				info.Behind, _ = strconv.Atoi(m[1])
			}
		}
		if isRemote {
			res.Remote = append(res.Remote, info)
		} else {
			res.Local = append(res.Local, info)
		}
	}
	// Pin the current branch at the top of local branches.
	for i := 1; i < len(res.Local); i++ {
		if res.Local[i].Current {
			cur := res.Local[i]
			copy(res.Local[1:i+1], res.Local[:i])
			res.Local[0] = cur
			break
		}
	}
	return res, nil
}

func (g *gitRepo) commitID(ctx context.Context, ref string) (string, error) {
	if err := validateGitRef(ref, false); err != nil {
		return "", err
	}
	out, err := g.read(ctx, "rev-parse", "--verify", "--quiet", ref+"^{commit}")
	if gitExitCode(err, 1) {
		return "", fs.ErrNotExist
	}
	return strings.TrimSpace(string(out)), err
}

type gitBlob struct {
	id   string
	size int64
}

// Resolve the object ID and type together. Trees and submodule commits must
// never be pretty-printed as file contents. NUL input preserves unusual names.
func (g *gitRepo) blob(ctx context.Context, ref, relPath string) (gitBlob, error) {
	if err := validateGitRef(ref, true); err != nil {
		return gitBlob{}, err
	}
	rel, err := validateWorkspacePath(relPath)
	if err != nil {
		return gitBlob{}, err
	}
	spec := ref + "^{commit}:"
	if ref == "INDEX" {
		spec = ":0:"
	}
	spec += path.Join(g.subPrefix, rel)
	out, err := g.gitOutput(ctx, gitTimeout, 64<<10, strings.NewReader(spec+"\x00"), "cat-file", "--batch-check", "-z")
	if err != nil {
		return gitBlob{}, err
	}
	fields := strings.Fields(string(out))
	if bytes.HasSuffix(out, []byte(" missing\n")) || len(fields) != 3 || fields[1] != "blob" {
		return gitBlob{}, fs.ErrNotExist
	}
	size, err := strconv.ParseInt(fields[2], 10, 64)
	if err != nil || size < 0 {
		return gitBlob{}, errGitData
	}
	return gitBlob{fields[0], size}, nil
}

func (g *gitRepo) BlobSize(ctx context.Context, ref, relPath string) (int64, error) {
	b, err := g.blob(ctx, ref, relPath)
	return b.size, err
}

func (g *gitRepo) blobPrefix(ctx context.Context, b gitBlob, limit int64) ([]byte, error) {
	data, err := g.runGit(ctx, gitTimeout, limit, "cat-file", "blob", b.id)
	if errors.Is(err, errGitLimit) && b.size > limit {
		return data, nil
	}
	return data, err
}

// The date, size and bytes refer to the same snapshot even if a ref moves.
type gitSnapshot struct {
	gitBlob
	path    string
	modTime time.Time
	data    []byte
}

func (g *gitRepo) snapshot(ctx context.Context, ref, relPath string) (gitSnapshot, error) {
	var snapshot gitSnapshot
	clean, err := validateWorkspacePath(relPath)
	if err != nil {
		return snapshot, err
	}
	snapshot.path = clean
	if ref != "INDEX" {
		if err := validateGitRef(ref, false); err != nil {
			return snapshot, err
		}
		out, err := g.read(ctx, "show", "--no-patch", "--no-notes", "--no-show-signature", "--format=%H%x00%aI", ref+"^{commit}", "--")
		if gitExitCode(err, 128) {
			return snapshot, fs.ErrNotExist
		}
		if err != nil {
			return snapshot, err
		}
		var date string
		ref, date, _ = strings.Cut(strings.TrimSuffix(string(out), "\n"), "\x00")
		snapshot.modTime, err = time.Parse(time.RFC3339, date)
		if err != nil {
			return snapshot, errGitData
		}
	}
	snapshot.gitBlob, err = g.blob(ctx, ref, clean)
	return snapshot, err
}

func (g *gitRepo) ReadBlob(ctx context.Context, ref, relPath string, maxBytes int64) (gitSnapshot, error) {
	snapshot, err := g.snapshot(ctx, ref, relPath)
	if err != nil {
		return snapshot, err
	}
	snapshot.data, err = g.blobPrefix(ctx, snapshot.gitBlob, maxBytes)
	return snapshot, err
}

type GitCommitSummary struct {
	Hash        string   `json:"hash"`
	ShortHash   string   `json:"shortHash"`
	Subject     string   `json:"subject"`
	Body        string   `json:"body"`
	AuthorName  string   `json:"authorName"`
	AuthorEmail string   `json:"authorEmail"`
	AuthorDate  string   `json:"authorDate"`
	Refs        []string `json:"refs"`
	Parents     []string `json:"parents"`
}

type GitLogResponse struct {
	Commits []GitCommitSummary `json:"commits"`
	HasMore bool               `json:"hasMore"`
}

const commitFormat = "--format=%x1e%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%P"

func parseCommit(record string) (GitCommitSummary, error) {
	fields := strings.Split(strings.TrimPrefix(record, "\x1e"), "\x1f")
	if len(fields) != 9 {
		return GitCommitSummary{}, errGitData
	}
	c := GitCommitSummary{
		Hash: fields[0], ShortHash: fields[1], Subject: fields[2], Body: strings.TrimSuffix(fields[3], "\n"),
		AuthorName: fields[4], AuthorEmail: fields[5], AuthorDate: fields[6], Refs: []string{}, Parents: []string{},
	}
	if fields[7] != "" {
		c.Refs = strings.Split(fields[7], ", ")
	}
	if fields[8] != "" {
		c.Parents = strings.Fields(fields[8])
	}
	return c, nil
}

func (g *gitRepo) Log(ctx context.Context, relPath string, limit, skip int, allBranches bool) (*GitLogResponse, error) {
	scope := g.scope()
	if relPath != "" {
		clean, err := validateWorkspacePath(relPath)
		if err != nil {
			return nil, err
		}
		scope = path.Join(g.subPrefix, clean)
		allBranches = false
	}
	if limit <= 0 {
		limit = 50
	}
	limit = min(100, limit)
	result := &GitLogResponse{Commits: []GitCommitSummary{}}
	args := []string{
		"log", "--no-patch", "--no-follow", "--no-notes", "--no-show-signature", "--decorate=short", "--date-order", "-z",
		"--skip=" + strconv.Itoa(max(0, skip)), "--max-count=" + strconv.Itoa(limit+1), "--date=iso-strict", commitFormat,
	}
	if allBranches {
		args = append(args, "--exclude=refs/stash", "--all")
	} else {
		head, err := g.commitID(ctx, "HEAD")
		if errors.Is(err, fs.ErrNotExist) {
			return result, nil
		}
		if err != nil {
			return nil, err
		}
		args = append(args, head)
	}
	if scope != "." {
		args = append(args, "--", scope)
	}
	out, err := g.read(ctx, args...)
	if err != nil {
		if allBranches && gitExitCode(err, 128) {
			if _, headErr := g.commitID(ctx, "HEAD"); errors.Is(headErr, fs.ErrNotExist) {
				return result, nil
			}
		}
		return nil, err
	}
	for record := range strings.SplitSeq(strings.TrimSuffix(string(out), "\x00"), "\x00") {
		if record == "" {
			continue
		}
		if len(result.Commits) == limit {
			result.HasMore = true
			break
		}
		commit, err := parseCommit(record)
		if err != nil {
			return nil, err
		}
		result.Commits = append(result.Commits, commit)
	}
	return result, nil
}

type GitCommitFile struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"`
	Status    string `json:"status"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	IsBinary  bool   `json:"isBinary"`
}

type GitCommitResponse struct {
	Commit GitCommitSummary `json:"commit"`
	Files  []GitCommitFile  `json:"files"`
	Stats  struct {
		Files     int `json:"files"`
		Additions int `json:"additions"`
		Deletions int `json:"deletions"`
	} `json:"stats"`
}

// --name-status -z emits status, source, destination for a rename, unlike
// porcelain v2 which emits the destination first.
func (g *gitRepo) changedFiles(ctx context.Context, command, paths []string) ([]GitCommitFile, error) {
	args := append(slices.Clone(command), "--name-status", "-z")
	out, err := g.read(ctx, append(args, paths...)...)
	if err != nil {
		return nil, err
	}
	files := []GitCommitFile{}
	for rest := string(out); rest != ""; {
		var code, name, old string
		code, rest, _ = strings.Cut(rest, "\x00")
		name, rest, _ = strings.Cut(rest, "\x00")
		if code == "" || name == "" {
			return nil, errGitData
		}
		code = code[:1]
		if code == "R" || code == "C" {
			old = name
			name, rest, _ = strings.Cut(rest, "\x00")
			if name == "" {
				return nil, errGitData
			}
		}
		rel, inside := g.toWorkspacePath(name)
		oldRel, oldInside := g.toWorkspacePath(old)
		switch {
		case !inside && oldInside && code == "R":
			files = append(files, GitCommitFile{Path: oldRel, Status: "D"})
		case inside:
			if old != "" && !oldInside {
				code = "A"
			}
			if code == "T" {
				code = "M"
			}
			files = append(files, GitCommitFile{Path: rel, OldPath: oldRel, Status: code})
		}
	}
	return files, nil
}

func diffTree() []string {
	return []string{"diff-tree", "--root", "--no-commit-id", "-r", "-M", "--diff-merges=first-parent", "--no-relative", "--no-ext-diff", "--no-textconv"}
}

func (g *gitRepo) Commit(ctx context.Context, ref string) (*GitCommitResponse, error) {
	if err := validateGitRef(ref, false); err != nil {
		return nil, err
	}
	out, err := g.read(ctx, "show", "-s", "--no-notes", "--no-show-signature", "--decorate=short", commitFormat, ref+"^{commit}", "--")
	if gitExitCode(err, 128) {
		return nil, fs.ErrNotExist
	}
	if err != nil {
		return nil, err
	}
	commit, err := parseCommit(strings.TrimSuffix(string(out), "\n"))
	if err != nil {
		return nil, err
	}
	paths := []string{commit.Hash, "--", g.scope()}
	files, err := g.changedFiles(ctx, diffTree(), paths)
	if err != nil {
		return nil, err
	}
	args := append(diffTree(), "--numstat", "-z")
	out, err = g.read(ctx, append(args, paths...)...)
	if err != nil {
		return nil, err
	}
	byPath := make(map[string]*GitCommitFile, len(files))
	for i := range files {
		byPath[files[i].Path] = &files[i]
	}
	result := &GitCommitResponse{Commit: commit, Files: files}
	result.Stats.Files = len(files)
	for rest := string(out); rest != ""; {
		var record string
		record, rest, _ = strings.Cut(rest, "\x00")
		fields := strings.SplitN(record, "\t", 3)
		if len(fields) != 3 {
			return nil, errGitData
		}
		name := fields[2]
		if name == "" {
			_, rest, _ = strings.Cut(rest, "\x00") // rename source
			name, rest, _ = strings.Cut(rest, "\x00")
		}
		rel, ok := g.toWorkspacePath(name)
		file := byPath[rel]
		if !ok || file == nil {
			continue
		}
		if fields[0] == "-" || fields[1] == "-" {
			file.IsBinary = true
			continue
		}
		file.Additions, err = strconv.Atoi(fields[0])
		if err != nil {
			return nil, errGitData
		}
		file.Deletions, err = strconv.Atoi(fields[1])
		if err != nil {
			return nil, errGitData
		}
		result.Stats.Additions += file.Additions
		result.Stats.Deletions += file.Deletions
	}
	return result, nil
}

type GitFileCommit struct {
	Hash       string `json:"hash"`
	ShortHash  string `json:"shortHash"`
	Subject    string `json:"subject"`
	AuthorName string `json:"authorName"`
	AuthorDate string `json:"authorDate"`
}

type GitFileSummary struct {
	Path   string         `json:"path"`
	Status string         `json:"status"`
	Commit *GitFileCommit `json:"commit"`
}

func (g *gitRepo) FileSummary(ctx context.Context, relPath string) (*GitFileSummary, error) {
	rel, err := validateWorkspacePath(relPath)
	if err != nil {
		return nil, err
	}
	repoPath := path.Join(g.subPrefix, rel)
	status, err := g.status(ctx, repoPath)
	if err != nil {
		return nil, err
	}
	result := &GitFileSummary{Path: rel, Status: status.FileStatus[rel]}
	if slices.Contains(status.Ignored, rel) {
		result.Status = "!"
	}
	if status.Unborn {
		return result, nil
	}
	out, err := g.read(ctx, "log", "--no-follow", "--no-notes", "--no-show-signature", "-n", "1",
		"--format=%x1e%H%x1f%h%x1f%s%x1f%an%x1f%aI", "--", repoPath)
	if err != nil {
		return nil, err
	}
	if len(out) != 0 {
		fields := strings.Split(strings.TrimSuffix(strings.TrimPrefix(string(out), "\x1e"), "\n"), "\x1f")
		if len(fields) != 5 {
			return nil, errGitData
		}
		result.Commit = &GitFileCommit{fields[0], fields[1], fields[2], fields[3], fields[4]}
	}
	return result, nil
}

type GitDiffLine struct {
	Type    string `json:"type"`
	OldLine int    `json:"oldLine,omitempty"`
	NewLine int    `json:"newLine,omitempty"`
	Content string `json:"content"`
}

type GitDiffHunk struct {
	OldStart int           `json:"oldStart"`
	OldLines int           `json:"oldLines"`
	NewStart int           `json:"newStart"`
	NewLines int           `json:"newLines"`
	Header   string        `json:"header"`
	Lines    []GitDiffLine `json:"lines"`
}

type GitDiffResponse struct {
	Path      string        `json:"path"`
	OldPath   string        `json:"oldPath,omitempty"`
	Scope     string        `json:"scope"`
	Ref       string        `json:"ref,omitempty"`
	Status    string        `json:"status"`
	Additions int           `json:"additions"`
	Deletions int           `json:"deletions"`
	IsBinary  bool          `json:"isBinary"`
	IsImage   bool          `json:"isImage"`
	OldSize   int64         `json:"oldSize,omitempty"`
	NewSize   int64         `json:"newSize,omitempty"`
	OldRef    string        `json:"oldRef,omitempty"`
	NewRef    string        `json:"newRef,omitempty"`
	Truncated bool          `json:"truncated"`
	Hunks     []GitDiffHunk `json:"hunks"`
}

func (g *gitRepo) isTracked(ctx context.Context, repoPath string) (bool, error) {
	_, err := g.read(ctx, "ls-files", "--error-unmatch", "--", repoPath)
	if gitExitCode(err, 1) {
		return false, nil
	}
	return err == nil, err
}

func (s *Server) openWorkspaceFile(g *gitRepo, rel string) (*os.File, fs.FileInfo, error) {
	name, _, err := s.resolve(rel)
	if err != nil {
		return nil, nil, err
	}
	// A working-tree symlink can point at the repository's control files.
	if _, err := validateWorkspacePath(filepath.ToSlash(name)); err != nil {
		return nil, nil, err
	}
	abs := filepath.Join(s.guard.RootAbs, name)
	if g != nil && g.isControlPath(abs) {
		return nil, nil, errInvalidPath
	}
	return s.openFile(name)
}

func (d *GitDiffResponse) untracked(file *os.File, size int64) error {
	d.Status, d.NewSize = "?", size
	if d.IsImage {
		d.IsBinary = true
		return nil
	}
	data, err := io.ReadAll(io.LimitReader(file, gitDiffLimit+1))
	if err != nil {
		return err
	}
	d.Truncated = len(data) > gitDiffLimit
	data, d.IsBinary = textPrefix(data[:min(len(data), gitDiffLimit)], d.Truncated)
	if d.IsBinary {
		return nil
	}
	hunk := GitDiffHunk{NewStart: 1, Lines: []GitDiffLine{}}
	if len(data) > 0 {
		for content := range strings.SplitSeq(strings.TrimSuffix(string(data), "\n"), "\n") {
			d.Additions++
			hunk.Lines = append(hunk.Lines, GitDiffLine{Type: "add", NewLine: d.Additions, Content: content})
		}
	}
	hunk.NewLines = d.Additions
	hunk.Header = "@@ -0,0 +1," + strconv.Itoa(d.Additions) + " @@"
	d.Hunks = append(d.Hunks, hunk)
	return nil
}

var hunkHeader = regexp.MustCompile(`^@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@`)

func hunkCount(n string) int {
	if n == "" {
		return 1
	}
	count, _ := strconv.Atoi(n)
	return count
}

func (d *GitDiffResponse) parsePatch(data []byte) {
	var hunk *GitDiffHunk
	var oldLine, newLine int
	for line := range strings.SplitSeq(string(data), "\n") {
		switch {
		case strings.HasPrefix(line, "diff --git "):
			hunk = nil
		case strings.HasPrefix(line, "@@ "):
			fields := hunkHeader.FindStringSubmatch(line)
			if fields == nil {
				continue
			} // possibly a truncated header
			oldLine, newLine = hunkCount(fields[1]), hunkCount(fields[3])
			d.Hunks = append(d.Hunks, GitDiffHunk{
				OldStart: oldLine, OldLines: hunkCount(fields[2]), NewStart: newLine, NewLines: hunkCount(fields[4]),
				Header: line, Lines: []GitDiffLine{},
			})
			hunk = &d.Hunks[len(d.Hunks)-1]
		case hunk == nil:
			if strings.HasPrefix(line, "Binary files ") || line == "GIT binary patch" {
				d.IsBinary = true
			}
		case len(line) != 0:
			l := GitDiffLine{Content: line[1:]}
			switch line[0] {
			case ' ':
				l.Type, l.OldLine, l.NewLine = "context", oldLine, newLine
				oldLine++
				newLine++
			case '+':
				l.Type, l.NewLine = "add", newLine
				d.Additions++
				newLine++
			case '-':
				l.Type, l.OldLine = "delete", oldLine
				d.Deletions++
				oldLine++
			default:
				continue // includes the no-final-newline marker
			}
			hunk.Lines = append(hunk.Lines, l)
		}
	}
}

func (g *gitRepo) Diff(ctx context.Context, s *Server, relPath, scope, ref, oldRelPath string) (*GitDiffResponse, error) {
	rel, err := validateWorkspacePath(relPath)
	if err != nil {
		return nil, err
	}
	if oldRelPath != "" {
		oldRelPath, err = validateWorkspacePath(oldRelPath)
		if err != nil {
			return nil, err
		}
	}
	if scope == "" {
		scope = "unstaged"
	}
	if ref != "" && scope != "commit" {
		if err := validateGitRef(ref, false); err != nil {
			return nil, err
		}
	}
	d := &GitDiffResponse{Path: rel, Scope: scope, Status: "M", Hunks: []GitDiffHunk{}}
	kind := fileTypes[strings.ToLower(path.Ext(rel))].kind
	d.IsImage = kind == "image" || kind == "svg"
	repoPath := path.Join(g.subPrefix, rel)
	command := []string{"diff", "-M", "--no-relative", "--no-ext-diff", "--no-textconv"}
	var revision, oldRef, newRef string
	var workSize int64
	switch scope {
	case "unstaged":
		tracked, err := g.isTracked(ctx, repoPath)
		if err != nil {
			return nil, err
		}
		file, info, err := s.openWorkspaceFile(g, rel)
		if err != nil && (!tracked || !errors.Is(err, fs.ErrNotExist)) {
			return nil, err
		}
		if file != nil {
			defer file.Close()
			workSize = info.Size()
			if !tracked {
				return d, d.untracked(file, workSize)
			}
		}
		oldRef = "INDEX"
	case "head":
		tracked, err := g.isTracked(ctx, repoPath)
		if err != nil {
			return nil, err
		}
		file, info, err := s.openWorkspaceFile(g, rel)
		if err != nil && (!tracked || !errors.Is(err, fs.ErrNotExist)) {
			return nil, err
		}
		if file != nil {
			defer file.Close()
			workSize = info.Size()
			if !tracked {
				return d, d.untracked(file, workSize)
			}
		}
		revision, err = g.commitID(ctx, "HEAD")
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		if revision == "" {
			if file != nil {
				if err := d.untracked(file, workSize); err != nil {
					return d, err
				}
				d.Status = "A"
			}
			return d, nil
		}
		oldRef = "HEAD"
	case "staged":
		command = append(command, "--cached")
		revision, err = g.commitID(ctx, "HEAD")
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
		if revision != "" {
			oldRef = "HEAD"
		}
		newRef = "INDEX"
	case "commit":
		revision, err = g.commitID(ctx, ref)
		if err != nil {
			return nil, err
		}
		command = diffTree()
		d.Ref, oldRef, newRef = ref, ref+"^", ref
	default:
		return nil, errGitScope
	}
	paths := []string{"--", repoPath}
	if revision != "" {
		paths = append([]string{revision}, paths...)
	}
	if oldRelPath != "" && oldRelPath != rel {
		paths = append(paths, path.Join(g.subPrefix, oldRelPath))
	}
	files, err := g.changedFiles(ctx, command, paths)
	if err != nil {
		return nil, err
	}
	found := false
	for _, f := range files {
		if f.Path == rel {
			d.Status, d.OldPath = f.Status, f.OldPath
			found = true
			break
		}
	}
	// Only request a patch for this exact file and its verified rename source.
	// A directory pathspec or an unrelated oldPath must not combine patches.
	if found && !d.IsImage {
		paths = []string{"--", repoPath}
		if revision != "" {
			paths = append([]string{revision}, paths...)
		}
		if d.OldPath != "" {
			paths = append(paths, path.Join(g.subPrefix, d.OldPath))
		}
		args := append(command, "-p", "-U3", "--no-color", "--submodule=short")
		out, err := g.runGit(ctx, gitTimeout, gitDiffLimit, append(args, paths...)...)
		d.Truncated = errors.Is(err, errGitLimit)
		if err != nil && !d.Truncated {
			return nil, err
		}
		d.parsePatch(out)
	}
	if !found && scope != "unstaged" && scope != "head" {
		source := newRef
		if scope == "commit" {
			source = revision
		}
		if _, err := g.BlobSize(ctx, source, rel); err != nil {
			return nil, err
		}
	}
	if !d.IsImage && !d.IsBinary {
		return d, nil
	}
	d.IsBinary = true
	oldPath := d.OldPath
	if oldPath == "" {
		oldPath = rel
	}
	if d.Status != "A" && oldRef != "" {
		source := oldRef
		if scope == "staged" {
			source = revision
		}
		if scope == "commit" {
			source = revision + "^"
		}
		size, err := g.BlobSize(ctx, source, oldPath)
		if err == nil {
			d.OldRef, d.OldSize = oldRef, size
		} else if !errors.Is(err, fs.ErrNotExist) {
			return nil, err
		}
	}
	if d.Status != "D" {
		if scope == "unstaged" {
			d.NewSize = workSize
		} else {
			source := newRef
			if scope == "commit" {
				source = revision
			}
			size, err := g.BlobSize(ctx, source, rel)
			if err != nil {
				return nil, err
			}
			d.NewRef, d.NewSize = newRef, size
		}
	}
	return d, nil
}

type GitBlameCommit struct {
	Hash        string `json:"hash"`
	ShortHash   string `json:"shortHash"`
	AuthorName  string `json:"authorName"`
	AuthorDate  string `json:"authorDate"`
	Summary     string `json:"summary"`
	Uncommitted bool   `json:"uncommitted"`
}

type GitBlameResponse struct {
	Supported bool                      `json:"supported"`
	Reason    string                    `json:"reason,omitempty"`
	Commits   map[string]GitBlameCommit `json:"commits"`
	Lines     []string                  `json:"lines"`
}

func emptyBlame(reason string) *GitBlameResponse {
	return &GitBlameResponse{Supported: reason == "", Reason: reason, Commits: map[string]GitBlameCommit{}, Lines: []string{}}
}

const blameLineLimit = 20000

func (g *gitRepo) Blame(ctx context.Context, s *Server, relPath, ref string) (*GitBlameResponse, error) {
	rel, err := validateWorkspacePath(relPath)
	if err != nil {
		return nil, err
	}
	repoPath := path.Join(g.subPrefix, rel)
	args := []string{"blame", "--porcelain", "--no-textconv"}
	var data []byte
	var workTime time.Time
	if ref == "" {
		tracked, err := g.isTracked(ctx, repoPath)
		if err != nil {
			return nil, err
		}
		if !tracked {
			return emptyBlame("untracked"), nil
		}
		file, info, err := s.openWorkspaceFile(g, rel)
		if err != nil {
			return nil, err
		}
		defer file.Close()
		workTime = info.ModTime()
		if info.Size() > gitDiffLimit {
			return emptyBlame("too_large"), nil
		}
		data, err = io.ReadAll(io.LimitReader(file, gitDiffLimit+1))
		if err != nil {
			return nil, err
		}
	} else {
		oid, err := g.commitID(ctx, ref)
		if err != nil {
			return nil, err
		}
		blob, err := g.blob(ctx, oid, rel)
		if err != nil {
			return nil, err
		}
		if blob.size > gitDiffLimit {
			return emptyBlame("too_large"), nil
		}
		data, err = g.blobPrefix(ctx, blob, gitDiffLimit)
		if err != nil {
			return nil, err
		}
		args = append(args, oid)
	}
	if len(data) > gitDiffLimit {
		return emptyBlame("too_large"), nil
	}
	if _, binary := textPrefix(data, false); binary {
		return emptyBlame("binary"), nil
	}
	lines := bytes.Count(data, []byte{'\n'})
	if len(data) > 0 && data[len(data)-1] != '\n' {
		lines++
	}
	if lines > blameLineLimit {
		return emptyBlame("too_large"), nil
	}
	var contents io.Reader
	if ref == "" {
		args = append(args, "--contents", "-")
		contents = bytes.NewReader(data)
	}
	out, err := g.gitOutput(ctx, gitTimeout, gitOutputLimit, contents, append(args, "--", repoPath)...)
	if ref == "" && gitExitCode(err, 128) {
		// Without a first commit, Git has no HEAD to use for working-tree blame.
		if _, headErr := g.commitID(ctx, "HEAD"); errors.Is(headErr, fs.ErrNotExist) {
			result := emptyBlame("")
			if lines > 0 {
				hash := strings.Repeat("0", 40)
				result.Commits[hash] = GitBlameCommit{
					Hash: hash, ShortHash: shortHash(hash), AuthorName: "Not Committed Yet",
					AuthorDate: workTime.UTC().Format(time.RFC3339), Summary: "Uncommitted changes", Uncommitted: true,
				}
				result.Lines = slices.Repeat([]string{hash}, lines)
			}
			return result, nil
		}
	}
	if errors.Is(err, errGitLimit) {
		return emptyBlame("too_large"), nil
	}
	if err != nil {
		return nil, err
	}
	result := emptyBlame("")
	var commit GitBlameCommit
	for line := range strings.SplitSeq(strings.TrimSuffix(string(out), "\n"), "\n") {
		if commit.Hash == "" {
			if line == "" {
				continue
			}
			hash, _, _ := strings.Cut(line, " ")
			if len(hash) != 40 && len(hash) != 64 {
				return nil, errGitData
			}
			var known bool
			commit, known = result.Commits[hash]
			if !known {
				commit = GitBlameCommit{Hash: hash, ShortHash: shortHash(hash), Uncommitted: strings.Trim(hash, "0") == ""}
			}
		} else if strings.HasPrefix(line, "\t") {
			result.Lines = append(result.Lines, commit.Hash)
			if len(result.Lines) > blameLineLimit {
				return emptyBlame("too_large"), nil
			}
			result.Commits[commit.Hash] = commit
			commit = GitBlameCommit{}
		} else {
			key, value, _ := strings.Cut(line, " ")
			switch key {
			case "author":
				commit.AuthorName = value
			case "author-time":
				seconds, err := strconv.ParseInt(value, 10, 64)
				if err != nil {
					return nil, errGitData
				}
				commit.AuthorDate = time.Unix(seconds, 0).UTC().Format(time.RFC3339)
			case "summary":
				commit.Summary = value
				if commit.Uncommitted {
					commit.Summary = "Uncommitted changes"
				}
			}
		}
	}
	return result, nil
}
