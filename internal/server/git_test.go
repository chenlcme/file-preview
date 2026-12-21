package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"testing"
	"testing/fstest"
	"time"
)

// Only fixtures write Git state, and only within the test's temporary repo.
func fixtureCommand(t *testing.T, dir string, args ...string) ([]byte, error) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "core.quotepath=false", "-c", "core.hooksPath=" + os.DevNull, "-C", dir}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_OPTIONAL_LOCKS=0", "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1",
		"GIT_AUTHOR_DATE=2025-02-03T04:05:06Z", "GIT_COMMITTER_DATE=2025-02-03T04:05:06Z")
	return cmd.CombinedOutput()
}

func fixtureGit(t *testing.T, repo string, args ...string) string {
	t.Helper()
	out, err := fixtureCommand(t, repo, args...)
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func fixtureRepo(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	repo := t.TempDir()
	fixtureGit(t, repo, "init", "-q", "-b", "main")
	fixtureGit(t, repo, "config", "--local", "user.name", "Test Author")
	fixtureGit(t, repo, "config", "--local", "user.email", "author@example.org")
	return repo
}

func fixtureCommit(t *testing.T, repo, message string) string {
	t.Helper()
	fixtureGit(t, repo, "add", "-A", "--", ".")
	fixtureGit(t, repo, "commit", "-qm", message)
	return fixtureGit(t, repo, "rev-parse", "HEAD")
}

func gitTestServer(t *testing.T, cfg Config) *Server {
	t.Helper()
	cfg.WebFS = fstest.MapFS{}
	if cfg.SettingsPath == "" {
		cfg.SettingsPath = filepath.Join(t.TempDir(), "settings.json")
	}
	s, err := NewServer(cfg)
	if errors.Is(err, syscall.EMFILE) || errors.Is(err, syscall.ENOSPC) {
		t.Skipf("watch limit: %v", err)
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Error(err)
		}
	})
	return s
}

func gitURL(endpoint string, params ...string) string {
	q := url.Values{}
	for i := 0; i < len(params); i += 2 {
		q.Set(params[i], params[i+1])
	}
	return "/api/git/" + endpoint + "?" + q.Encode()
}

func gitRequest(t *testing.T, s *Server, target string, status int) *httptest.ResponseRecorder {
	t.Helper()
	return serveRequest(t, s, httptest.NewRequest(http.MethodGet, target, nil), status)
}

func TestGitUnavailable(t *testing.T) {
	check := func(t *testing.T, s *Server) {
		t.Helper()
		if s.git != nil {
			t.Fatal("detected an unavailable repository")
		}
		if _, ok := getJSON[map[string]any](t, s, "/api/config")["git"]; ok {
			t.Error("non-Git config contains git")
		}
		for _, route := range []string{"status", "diff", "log", "commit", "file-summary", "blame", "meta", "content", "raw/HEAD/a", "unknown"} {
			w := gitRequest(t, s, "/api/git/"+route, 404)
			if w.Body.String() != "{\"error\":\"not a git repository\"}\n" {
				t.Errorf("%s: %s", route, w.Body)
			}
		}
	}
	t.Run("directory", func(t *testing.T) { check(t, newTestServer(t, Config{}, nil)) })
	t.Run("missing binary", func(t *testing.T) {
		repo := fixtureRepo(t)
		t.Setenv("PATH", t.TempDir())
		check(t, gitTestServer(t, Config{RootAbs: repo}))
	})
}

func TestGitUnborn(t *testing.T) {
	repo := fixtureRepo(t)
	writeFixture(t, repo, "first.txt", "one\ntwo\n")
	writeFixture(t, repo, "first.png", "\x89PNG")
	fixtureGit(t, repo, "add", "--", "first.txt", "first.png")
	s := gitTestServer(t, Config{RootAbs: repo})
	config := getJSON[map[string]any](t, s, "/api/config")
	if config["git"] != true || config["rootPath"] != s.cfg.RootAbs {
		t.Fatalf("loopback Git config = %v", config)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/config", nil)
	request.RemoteAddr = "192.168.1.50:12345"
	w := serveRequest(t, s, request, http.StatusOK)
	var remoteConfig map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &remoteConfig); err != nil {
		t.Fatal(err)
	}
	if remoteConfig["git"] != true || remoteConfig["isLocalhost"] != false || remoteConfig["rootPath"] != nil {
		t.Fatalf("LAN Git config = %v", remoteConfig)
	}

	st := getJSON[GitStatusResponse](t, s, gitURL("status"))
	if !st.Unborn || st.Branch != "main" || st.Detached || st.Head != "" || st.Counts.Staged != 2 || st.Counts.Total != 2 ||
		st.Unstaged == nil || st.Untracked == nil || st.Conflicted == nil || st.Ignored == nil || st.DirStatus == nil {
		t.Errorf("unborn status = %+v", st)
	}
	log := getJSON[GitLogResponse](t, s, gitURL("log"))
	if log.Commits == nil || len(log.Commits) != 0 || log.HasMore {
		t.Errorf("unborn log = %+v", log)
	}
	d := getJSON[GitDiffResponse](t, s, gitURL("diff", "path", "first.txt", "scope", "staged"))
	if d.Status != "A" || d.Additions != 2 || len(d.Hunks) != 1 || d.Hunks[0].OldLines != 0 || d.Hunks[0].NewStart != 1 {
		t.Errorf("unborn staged diff = %+v", d)
	}
	image := getJSON[GitDiffResponse](t, s, gitURL("diff", "path", "first.png", "scope", "staged"))
	if !image.IsImage || !image.IsBinary || image.Status != "A" || image.OldRef != "" || image.NewRef != "INDEX" || image.NewSize != 4 {
		t.Errorf("unborn image = %+v", image)
	}
	summary := getJSON[GitFileSummary](t, s, gitURL("file-summary", "path", "first.txt"))
	if summary.Path != "first.txt" || summary.Status != "A" || summary.Commit != nil {
		t.Errorf("unborn file summary = %+v", summary)
	}
	gitRequest(t, s, gitURL("meta", "ref", "HEAD", "path", "first.txt"), 404)
	blame := getJSON[GitBlameResponse](t, s, gitURL("blame", "path", "first.txt"))
	if !blame.Supported || len(blame.Lines) != 2 || blame.Lines[0] != blame.Lines[1] || !blame.Commits[blame.Lines[0]].Uncommitted {
		t.Errorf("unborn blame = %+v", blame)
	}
}

func TestGitStatusChangesAndIgnores(t *testing.T) {
	repo := fixtureRepo(t)
	for name, content := range map[string]string{
		".gitignore": "*.tmp\nignored/\n", "dir/deep/mixed": "base\n", "deleted": "gone\n", "before name": "rename me\n",
	} {
		writeFixture(t, repo, name, content)
	}
	head := fixtureCommit(t, repo, "base")
	writeFixture(t, repo, "dir/deep/mixed", "staged\n")
	writeFixture(t, repo, "added", "A")
	fixtureGit(t, repo, "add", "--", "added", "dir/deep/mixed")
	writeFixture(t, repo, "dir/deep/mixed", "working\n")
	if err := os.Remove(filepath.Join(repo, "deleted")); err != nil {
		t.Fatal(err)
	}
	fixtureGit(t, repo, "mv", "--", "before name", "renamed 你好")
	for _, name := range []string{"dir/new", "plain/a.tmp", "ignored/sub/x", "file.tmp"} {
		writeFixture(t, repo, name, "x")
	}
	s := gitTestServer(t, Config{RootAbs: repo})
	st := getJSON[GitStatusResponse](t, s, gitURL("status"))
	if st.Head == "" || !strings.HasPrefix(head, st.Head) || st.Branch != "main" || st.Unborn || st.Detached {
		t.Errorf("branch data: %+v", st)
	}
	want := map[string]string{"added": "A", "dir/deep/mixed": "M", "deleted": "D", "renamed 你好": "R", "dir/new": "?"}
	if !reflect.DeepEqual(st.FileStatus, want) || !reflect.DeepEqual(st.DirStatus, map[string]string{"dir": "M", "dir/deep": "M"}) ||
		st.Counts.Staged != 3 || st.Counts.Unstaged != 2 || st.Counts.Untracked != 1 || st.Counts.Total != 5 {
		t.Errorf("status = %+v", st)
	}
	var rename, mixed GitChangeEntry
	for _, e := range st.Staged {
		if e.Status == "R" {
			rename = e
		}
		if e.Path == "dir/deep/mixed" {
			mixed = e
		}
	}
	if rename.Path != "renamed 你好" || rename.OldPath != "before name" || mixed.IndexCode != "M" || mixed.WorkCode != "M" {
		t.Errorf("changes = %+v", st.Staged)
	}
	for _, name := range []string{"file.tmp", "ignored", "plain/a.tmp"} {
		if !slices.Contains(st.Ignored, name) {
			t.Errorf("ignored %v omits %q", st.Ignored, name)
		}
	}
	if slices.Contains(st.Ignored, "plain") {
		t.Errorf("non-ignored directory included: %v", st.Ignored)
	}
	writeFixture(t, repo, "ignored/sub/nested/x", "hidden")
	s = gitTestServer(t, Config{RootAbs: filepath.Join(repo, "ignored", "sub")})
	st = getJSON[GitStatusResponse](t, s, gitURL("status"))
	if !slices.Contains(st.Ignored, "nested") || !slices.Contains(st.Ignored, "x") || len(st.FileStatus) != 0 || len(st.DirStatus) != 0 {
		t.Errorf("ignored workspace = %+v", st)
	}
	if err := os.MkdirAll(filepath.Join(repo, "empty-test", "ignored"), 0o755); err != nil {
		t.Fatal(err)
	}
	s = gitTestServer(t, Config{RootAbs: filepath.Join(repo, "empty-test")})
	st = getJSON[GitStatusResponse](t, s, gitURL("status"))
	if !slices.Equal(st.Ignored, []string{"ignored"}) || len(st.DirStatus) != 0 {
		t.Errorf("empty ignored directory = %+v", st)
	}
}

func TestGitDirectoryStatusPriority(t *testing.T) {
	for _, tc := range []struct{ first, second, want string }{
		{"M", "U", "U"},
		{"D", "M", "M"},
		{"A", "M", "M"},
		{"R", "D", "D"},
		{"C", "D", "D"},
		{"A", "R", "R"},
		{"A", "C", "C"},
		{"?", "A", "A"},
		{"?", "?", "?"},
	} {
		t.Run(tc.first+tc.second, func(t *testing.T) {
			for _, codes := range [][2]string{{tc.first, tc.second}, {tc.second, tc.first}} {
				s := GitStatusResponse{FileStatus: map[string]string{}, DirStatus: map[string]string{}}
				s.addChange(&s.Staged, GitChangeEntry{Path: "dir/nested/first"}, codes[0])
				s.addChange(&s.Unstaged, GitChangeEntry{Path: "dir/nested/second"}, codes[1])
				for _, dir := range []string{"dir", "dir/nested"} {
					if got := s.DirStatus[dir]; got != tc.want {
						t.Errorf("changes %v: dirStatus[%q] = %q, want %q", codes, dir, got, tc.want)
					}
				}
			}
		})
	}
}

func TestGitDivergenceDetachedAndConflict(t *testing.T) {
	repo := fixtureRepo(t)
	writeFixture(t, repo, "src/conflict", "base\n")
	fixtureCommit(t, repo, "base")
	fixtureGit(t, repo, "switch", "-qc", "other")
	writeFixture(t, repo, "src/conflict", "other\n")
	fixtureCommit(t, repo, "other")
	fixtureGit(t, repo, "switch", "-q", "main")
	writeFixture(t, repo, "src/conflict", "main\n")
	head := fixtureCommit(t, repo, "main")
	fixtureGit(t, repo, "branch", "--set-upstream-to=other", "main")
	s := gitTestServer(t, Config{RootAbs: repo})
	st := getJSON[GitStatusResponse](t, s, gitURL("status"))
	if st.Upstream != "other" || st.Ahead != 1 || st.Behind != 1 {
		t.Errorf("upstream = %+v", st)
	}
	fixtureGit(t, repo, "switch", "-q", "--detach", "HEAD")
	st = getJSON[GitStatusResponse](t, s, gitURL("status"))
	if !st.Detached || st.Branch != "" || !strings.HasPrefix(head, st.Head) || st.Head == "" {
		t.Errorf("detached = %+v", st)
	}
	fixtureGit(t, repo, "switch", "-q", "main")
	if out, err := fixtureCommand(t, repo, "merge", "--no-edit", "other"); !gitExitCode(err, 1) {
		t.Fatalf("expected conflicting merge: %s %v", out, err)
	}
	writeFixture(t, repo, "src/new", "new")
	st = getJSON[GitStatusResponse](t, s, gitURL("status"))
	if st.Counts.Conflicted != 1 || st.Counts.Total != 2 || st.FileStatus["src/conflict"] != "U" || st.DirStatus["src"] != "U" ||
		len(st.Conflicted) != 1 || st.Conflicted[0].IndexCode != "U" || st.Conflicted[0].WorkCode != "U" {
		t.Errorf("conflict = %+v", st)
	}
	writeFixture(t, repo, "src/conflict", "resolved\n")
	fixtureCommit(t, repo, "merge")
	merge := getJSON[GitCommitResponse](t, s, gitURL("commit", "ref", "HEAD"))
	patch := getJSON[GitDiffResponse](t, s, gitURL("diff", "path", "src/conflict", "scope", "commit", "ref", "HEAD"))
	if len(merge.Commit.Parents) != 2 || merge.Stats.Files != 2 || patch.Additions != 1 || patch.Deletions != 1 ||
		len(patch.Hunks) != 1 || patch.Hunks[0].Lines[0].Content != "main" {
		t.Errorf("merge first parent: %+v, %+v", merge, patch)
	}
}

func TestGitScopedHistoryAndPaths(t *testing.T) {
	repo := fixtureRepo(t)
	const sub = "space[1]"
	oddName := "-notes\twith space"
	if runtime.GOOS == "windows" {
		oddName = "-notes with space"
	}
	for name, data := range map[string]string{sub + "/" + oddName: "one\n", sub + "/b.txt": "two\n", "space1/leak": "sibling\n", "outside.txt": "outside\n"} {
		writeFixture(t, repo, name, data)
	}
	base := fixtureCommit(t, repo, "first")
	writeFixture(t, repo, "outside.txt", "outside only\n")
	outside := fixtureCommit(t, repo, "outside only")
	fixtureGit(t, repo, "mv", "--", sub+"/b.txt", sub+"/renamed.txt")
	writeFixture(t, repo, sub+"/"+oddName, "one\nadded\n")
	writeFixture(t, repo, "outside.txt", "not included\n")
	head := fixtureCommit(t, repo, "mixed\n\nfirst paragraph\n\nsecond paragraph")
	s := gitTestServer(t, Config{RootAbs: filepath.Join(repo, sub), Mode: "file", InitialPath: oddName})
	canonical, err := filepath.EvalSymlinks(repo)
	if err != nil {
		t.Fatal(err)
	}
	if s.git == nil || s.git.repoRoot != canonical || s.git.subPrefix != sub {
		t.Fatalf("subdirectory detection = %+v", s.git)
	}
	fixtureGit(t, repo, "mv", "--", "outside.txt", sub+"/incoming")
	fixtureGit(t, repo, "mv", "--", sub+"/renamed.txt", "outgoing")
	writeFixture(t, repo, "space1/other", "outside")
	writeFixture(t, repo, sub+"/new", "inside")
	st := getJSON[GitStatusResponse](t, s, gitURL("status"))
	want := map[string]string{"incoming": "A", "renamed.txt": "D", "new": "?"}
	if !reflect.DeepEqual(st.FileStatus, want) {
		t.Errorf("scoped changes = %+v", st)
	}
	for _, e := range st.Staged {
		if e.OldPath != "" {
			t.Errorf("cross-boundary rename: %+v", e)
		}
	}
	log := getJSON[GitLogResponse](t, s, gitURL("log", "limit", "1", "skip", "-1"))
	if len(log.Commits) != 1 || log.Commits[0].Hash != head || !log.HasMore {
		t.Fatalf("first page = %+v", log)
	}
	c := log.Commits[0]
	date, err := time.Parse(time.RFC3339, c.AuthorDate)
	if c.AuthorName != "Test Author" || c.AuthorEmail != "author@example.org" || c.Subject != "mixed" ||
		c.Body != "first paragraph\n\nsecond paragraph" || err != nil || date.UTC().Format(time.RFC3339) != "2025-02-03T04:05:06Z" ||
		!slices.Equal(c.Parents, []string{outside}) || len(c.Refs) == 0 {
		t.Errorf("metadata = %+v", c)
	}
	log = getJSON[GitLogResponse](t, s, gitURL("log", "limit", "1", "skip", "1"))
	if len(log.Commits) != 1 || log.Commits[0].Hash != base || log.HasMore || log.Commits[0].Parents == nil {
		t.Errorf("second page = %+v", log)
	}
	log = getJSON[GitLogResponse](t, s, gitURL("log", "path", "b.txt", "limit", "1000"))
	if len(log.Commits) != 2 || log.HasMore {
		t.Errorf("file log = %+v", log)
	}
	log = getJSON[GitLogResponse](t, s, gitURL("log", "path", "renamed.txt"))
	if len(log.Commits) != 1 || log.Commits[0].Hash != head {
		t.Errorf("log followed rename beyond file path: %+v", log)
	}
	detail := getJSON[GitCommitResponse](t, s, gitURL("commit", "ref", "HEAD"))
	if detail.Commit.Hash != head || detail.Stats.Files != 2 || detail.Stats.Additions != 1 || detail.Stats.Deletions != 0 ||
		!slices.Equal(detail.Files, []GitCommitFile{{Path: oddName, Status: "M", Additions: 1}, {Path: "renamed.txt", OldPath: "b.txt", Status: "R"}}) {
		t.Errorf("scoped detail = %+v", detail)
	}
	detail = getJSON[GitCommitResponse](t, s, gitURL("commit", "ref", outside))
	if detail.Files == nil || detail.Stats.Files != 0 || len(detail.Files) != 0 {
		t.Errorf("outside files = %+v", detail)
	}
	diff := getJSON[GitDiffResponse](t, s, gitURL("diff", "scope", "commit", "ref", head, "path", oddName))
	if diff.Path != oddName || diff.Status != "M" || diff.Additions != 1 {
		t.Errorf("scoped commit patch = %+v", diff)
	}
	content := gitRequest(t, s, gitURL("content", "ref", head, "path", oddName), 200)
	if !strings.Contains(content.Body.String(), `one\nadded\n`) {
		t.Errorf("snapshot = %s", content.Body)
	}
	gitRequest(t, s, gitURL("content", "ref", head, "path", "outside.txt"), 404)
}

func TestGitDiff(t *testing.T) {
	repo := fixtureRepo(t)
	for name, content := range map[string]string{
		"src/text.txt": "before\nstable\n", "src/delete": "obsolete", "src/old name": "identical\n",
		"src/image.png": "\x00P1", "src/binary.dat": "\x00B", "src/huge": "base\n",
	} {
		writeFixture(t, repo, name, content)
	}
	base := fixtureCommit(t, repo, "base")
	writeFixture(t, repo, "src/text.txt", "staged\nstable\n")
	writeFixture(t, repo, "src/image.png", "\x00P222")
	writeFixture(t, repo, "src/binary.dat", "\x00B222")
	fixtureGit(t, repo, "mv", "--", "src/old name", "src/new name")
	fixtureGit(t, repo, "add", "--", "src")
	writeFixture(t, repo, "src/text.txt", "working\nstable\n")
	writeFixture(t, repo, "src/image.png", "\x00P333333")
	writeFixture(t, repo, "src/binary.dat", "\x00B3333")
	writeFixture(t, repo, "src/new.txt", "first\n\n+++literal")
	writeFixture(t, repo, "src/empty.txt", "")
	writeFixture(t, repo, "src/new.bin", "\x00data")
	writeFixture(t, repo, "src/new.svg", "<svg/>")
	writeFixture(t, repo, "src/huge", strings.Repeat("z", gitDiffLimit+10))
	writeFixture(t, repo, "src/large untracked", strings.Repeat("x", gitDiffLimit+1))
	if err := os.Remove(filepath.Join(repo, "src/delete")); err != nil {
		t.Fatal(err)
	}
	s := gitTestServer(t, Config{RootAbs: filepath.Join(repo, "src")})
	diff := func(name, scope, ref, oldPath string) GitDiffResponse {
		t.Helper()
		return getJSON[GitDiffResponse](t, s, gitURL("diff", "path", name, "scope", scope, "ref", ref, "oldPath", oldPath))
	}
	for _, tc := range []struct{ scope, ref, old, new string }{
		{"unstaged", "", "staged", "working"}, {"staged", "", "before", "staged"},
	} {
		d := diff("text.txt", tc.scope, tc.ref, "")
		if d.Status != "M" || d.Scope != tc.scope || d.Additions != 1 || d.Deletions != 1 || d.IsBinary || d.Truncated || len(d.Hunks) != 1 {
			t.Fatalf("%s text diff = %+v", tc.scope, d)
		}
		h := d.Hunks[0]
		want := []GitDiffLine{{Type: "delete", OldLine: 1, Content: tc.old}, {Type: "add", NewLine: 1, Content: tc.new}, {Type: "context", OldLine: 2, NewLine: 2, Content: "stable"}}
		if h.OldStart != 1 || h.NewStart != 1 || h.OldLines != 2 || h.NewLines != 2 || !slices.Equal(h.Lines, want) {
			t.Errorf("hunk = %+v", h)
		}
	}
	d := diff("new.txt", "", "", "")
	if d.Status != "?" || d.Scope != "unstaged" || d.Additions != 3 || len(d.Hunks) != 1 || d.Hunks[0].Header != "@@ -0,0 +1,3 @@" ||
		!slices.Equal(d.Hunks[0].Lines, []GitDiffLine{{Type: "add", NewLine: 1, Content: "first"}, {Type: "add", NewLine: 2}, {Type: "add", NewLine: 3, Content: "+++literal"}}) {
		t.Errorf("synthetic hunk = %+v", d)
	}
	d = diff("delete", "unstaged", "", "")
	if d.Status != "D" || d.Deletions != 1 || d.Additions != 0 || d.Hunks[0].Lines[0].Content != "obsolete" {
		t.Errorf("deletion = %+v", d)
	}
	d = diff("empty.txt", "", "", "")
	if d.Status != "?" || d.Additions != 0 || len(d.Hunks) != 1 || d.Hunks[0].Lines == nil {
		t.Errorf("empty untracked file = %+v", d)
	}
	d = diff("new name", "staged", "", "old name")
	if d.Status != "R" || d.OldPath != "old name" || d.Hunks == nil || d.Additions+d.Deletions != 0 {
		t.Errorf("rename = %+v", d)
	}
	for _, tc := range []struct {
		name, scope, ref, status, oldRef, newRef string
		oldSize, newSize                         int64
		image                                    bool
	}{
		{"image.png", "unstaged", "", "M", "INDEX", "", 5, 8, true},
		{"image.png", "staged", "", "M", "HEAD", "INDEX", 3, 5, true},
		{"image.png", "commit", base, "A", "", base, 0, 3, true},
		{"new.svg", "unstaged", "", "?", "", "", 0, 6, true},
		{"binary.dat", "staged", "", "M", "HEAD", "INDEX", 2, 5, false},
		{"binary.dat", "unstaged", "", "M", "INDEX", "", 5, 6, false},
		{"new.bin", "unstaged", "", "?", "", "", 0, 5, false},
	} {
		d := diff(tc.name, tc.scope, tc.ref, "")
		if !d.IsBinary || d.IsImage != tc.image || d.Hunks == nil || len(d.Hunks) != 0 || d.Status != tc.status ||
			d.OldRef != tc.oldRef || d.NewRef != tc.newRef || d.OldSize != tc.oldSize || d.NewSize != tc.newSize {
			t.Errorf("%+v: %+v", tc, d)
		}
	}
	for _, name := range []string{"huge", "large untracked"} {
		d := diff(name, "unstaged", "", "")
		if !d.Truncated || d.IsBinary || len(d.Hunks) != 1 || d.Additions != 1 {
			t.Errorf("%s: truncated=%t, hunks=%d, adds=%d", name, d.Truncated, len(d.Hunks), d.Additions)
		}
	}
	// Commit the prepared index, keeping the distinct working versions.
	fixtureGit(t, repo, "commit", "-qm", "updates")
	d = diff("text.txt", "commit", "HEAD", "")
	if d.Ref != "HEAD" || d.Additions != 1 || d.Deletions != 1 || d.Hunks[0].Lines[1].Content != "staged" {
		t.Errorf("commit patch = %+v", d)
	}
	d = diff("new name", "commit", "HEAD", "old name")
	if d.Status != "R" || d.OldPath != "old name" || len(d.Hunks) != 0 {
		t.Errorf("commit rename = %+v", d)
	}
	d = diff("image.png", "commit", "HEAD", "")
	if d.OldRef != "HEAD^" || d.NewRef != "HEAD" || d.OldSize != 3 || d.NewSize != 5 {
		t.Errorf("commit image = %+v", d)
	}
	detail := getJSON[GitCommitResponse](t, s, gitURL("commit", "ref", "HEAD"))
	binaryStats := false
	for _, f := range detail.Files {
		if f.Path == "binary.dat" {
			binaryStats = f.IsBinary && f.Additions == 0 && f.Deletions == 0
		}
	}
	if !binaryStats || detail.Stats.Files != 4 || detail.Stats.Additions != 1 || detail.Stats.Deletions != 1 {
		t.Errorf("binary stats = %+v", detail)
	}
	if err := os.Remove(filepath.Join(repo, "src/image.png")); err != nil {
		t.Fatal(err)
	}
	for _, scope := range []string{"unstaged", "staged", "commit"} {
		oldRef, ref := "INDEX", ""
		switch scope {
		case "staged":
			fixtureGit(t, repo, "add", "--", "src/image.png")
			oldRef = "HEAD"
		case "commit":
			fixtureGit(t, repo, "commit", "-qm", "delete image")
			oldRef, ref = "HEAD^", "HEAD"
		}
		d := diff("image.png", scope, ref, "")
		if d.Status != "D" || d.OldRef != oldRef || d.NewRef != "" || d.OldSize != 5 || d.NewSize != 0 {
			t.Errorf("%s deleted image = %+v", scope, d)
		}
	}
	fixtureGit(t, repo, "mv", "--", "src/binary.dat", "src/moved.png")
	d = diff("moved.png", "staged", "", "binary.dat")
	if d.Status != "R" || d.OldPath != "binary.dat" || d.OldSize != 5 || d.NewSize != 5 || d.OldRef != "HEAD" || d.NewRef != "INDEX" {
		t.Errorf("staged image rename = %+v", d)
	}
	fixtureGit(t, repo, "commit", "-qm", "rename image")
	d = diff("moved.png", "commit", "HEAD", "binary.dat")
	if d.Status != "R" || d.OldPath != "binary.dat" || d.OldSize != 5 || d.NewSize != 5 || d.OldRef != "HEAD^" || d.NewRef != "HEAD" {
		t.Errorf("commit image rename = %+v", d)
	}
}

func TestGitSummaryAndBlame(t *testing.T) {
	repo := fixtureRepo(t)
	writeFixture(t, repo, "sub/file", "first\nsecond\nthird\n")
	writeFixture(t, repo, "sub/binary", "\x00bin")
	writeFixture(t, repo, "sub/long", strings.Repeat("a", gitDiffLimit+1))
	writeFixture(t, repo, "sub/many", strings.Repeat("\n", blameLineLimit+1))
	base := fixtureCommit(t, repo, "first version")
	writeFixture(t, repo, "sub/file", "first\nnew second\nthird\n")
	head := fixtureCommit(t, repo, "edit")
	writeFixture(t, repo, "sub/file", "first\nnew second\nworking\n")
	writeFixture(t, repo, "sub/new", "untracked")
	s := gitTestServer(t, Config{RootAbs: filepath.Join(repo, "sub")})
	summary := getJSON[GitFileSummary](t, s, gitURL("file-summary", "path", "file"))
	if summary.Status != "M" || summary.Path != "file" || summary.Commit == nil || summary.Commit.Hash != head || summary.Commit.Subject != "edit" {
		t.Fatalf("summary = %+v", summary)
	}
	summary = getJSON[GitFileSummary](t, s, gitURL("file-summary", "path", "new"))
	if summary.Status != "?" || summary.Commit != nil {
		t.Errorf("untracked summary = %+v", summary)
	}
	for _, ref := range []string{"", "HEAD"} {
		b := getJSON[GitBlameResponse](t, s, gitURL("blame", "path", "file", "ref", ref))
		if !b.Supported || b.Reason != "" || len(b.Lines) != 3 || b.Lines[0] != base || b.Lines[1] != head {
			t.Fatalf("blame %q = %+v", ref, b)
		}
		c := b.Commits[base]
		if c.AuthorName != "Test Author" || c.AuthorDate != "2025-02-03T04:05:06Z" || c.Summary != "first version" || c.Uncommitted || !strings.HasPrefix(base, c.ShortHash) {
			t.Errorf("blame commit = %+v", c)
		}
		last := b.Commits[b.Lines[2]]
		if ref == "" && (!last.Uncommitted || last.Hash != strings.Repeat("0", 40)) || ref != "" && last.Hash != base {
			t.Errorf("blame last = %+v", last)
		}
	}
	for _, tc := range []struct{ path, ref, reason string }{
		{"new", "", "untracked"}, {"binary", "", "binary"}, {"binary", base, "binary"},
		{"long", "", "too_large"}, {"long", "HEAD", "too_large"}, {"many", "", "too_large"}, {"many", head, "too_large"},
	} {
		b := getJSON[GitBlameResponse](t, s, gitURL("blame", "path", tc.path, "ref", tc.ref))
		if b.Supported || b.Reason != tc.reason || b.Lines == nil || len(b.Lines) != 0 || b.Commits == nil || len(b.Commits) != 0 {
			t.Errorf("%+v: %+v", tc, b)
		}
	}
}

func TestGitSnapshots(t *testing.T) {
	repo := fixtureRepo(t)
	unusual := "sub/name with tab\tand\nnewline"
	if runtime.GOOS == "windows" {
		unusual = "sub/name with spaces"
	}
	writeFixture(t, repo, unusual, "ñ水\nlast")
	writeFixture(t, repo, "sub/index.html", "<!doctype html>\n")
	writeFixture(t, repo, "sub/logo.svg", "<svg/>")
	writeFixture(t, repo, "sub/binary.dat", "A\x00B")
	head := fixtureCommit(t, repo, "snapshot")
	fixtureGit(t, repo, "branch", "feature/topic", head)
	writeFixture(t, repo, unusual, "staged snapshot\n")
	fixtureGit(t, repo, "add", "--", unusual)
	writeFixture(t, repo, unusual, "worktree snapshot\n")
	s := gitTestServer(t, Config{RootAbs: filepath.Join(repo, "sub")})
	name := strings.TrimPrefix(unusual, "sub/")
	for _, ref := range []string{"HEAD", head, "INDEX", "feature/topic"} {
		want := "ñ水\nlast"
		lines := 2
		if ref == "INDEX" {
			want, lines = "staged snapshot\n", 1
		}
		meta := getJSON[fileMeta](t, s, gitURL("meta", "path", name, "ref", ref))
		if meta.AbsPath != "" || meta.Path != name || meta.Name != name || meta.Kind != "text" || meta.IsBinary || meta.IsDir ||
			meta.Size != int64(len(want)) || meta.ModTime.IsZero() != (ref == "INDEX") || meta.LineCount != lines || meta.SiblingImages == nil || meta.ReadmePath != "" {
			t.Errorf("%s meta = %+v", ref, meta)
		}
		if ref != "INDEX" && meta.ModTime.Format(time.RFC3339) != "2025-02-03T04:05:06Z" {
			t.Errorf("commit time = %s", meta.ModTime)
		}
		type fileContent struct {
			Path, Content, MimeType string
			Size                    int64
			Truncated, IsBinary     bool
		}
		content := getJSON[fileContent](t, s, gitURL("content", "path", name, "ref", ref, "maxBytes", "3"))
		prefix := "ñ"
		if ref == "INDEX" {
			prefix = "sta"
		}
		if content.Content != prefix || content.Path != name || !content.Truncated || content.Size != meta.Size || content.IsBinary || content.MimeType != meta.MIMEType {
			t.Errorf("%s content = %+v", ref, content)
		}
		w := gitRequest(t, s, "/api/git/raw/"+url.PathEscape(ref)+"/"+url.PathEscape(name), 200)
		if w.Body.String() != want || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s raw = %q %v", ref, w.Body, w.Header())
		}
	}
	content := getJSON[map[string]any](t, s, gitURL("content", "ref", "INDEX", "path", "binary.dat", "mode", "hex"))
	if content["isBinary"] != true || !strings.Contains(content["content"].(string), "41 00 42") {
		t.Errorf("hex = %v", content)
	}
	for _, tc := range []struct{ file, dest string }{{"index.html", "document"}, {"index.html", "iframe"}, {"logo.svg", "iframe"}} {
		read := func(base string) http.Header {
			t.Helper()
			r := httptest.NewRequest(http.MethodGet, base+tc.file+"?download=1", nil)
			r.Header.Set("Sec-Fetch-Dest", tc.dest)
			return serveRequest(t, s, r, 200).Header()
		}
		want, got := read("/api/raw/"), read("/api/git/raw/HEAD/")
		for _, header := range []string{"Content-Security-Policy", "X-Content-Type-Options", "Content-Type", "Content-Disposition", "Vary"} {
			if got.Get(header) != want.Get(header) {
				t.Errorf("%s %s: %s = %q want %q", tc.file, tc.dest, header, got.Get(header), want.Get(header))
			}
		}
	}
	r := httptest.NewRequest(http.MethodGet, "/api/git/raw/INDEX/index.html", nil)
	r.Header.Set("Range", "bytes=0-2")
	w := serveRequest(t, s, r, 206)
	if w.Body.String() != "<!d" || w.Header().Get("Content-Range") != "bytes 0-2/16" {
		t.Errorf("Git Range = %s, %v", w.Body, w.Header())
	}
	w = serveRequest(t, s, httptest.NewRequest(http.MethodHead, "/api/git/raw/HEAD/logo.svg", nil), 200)
	if w.Body.Len() != 0 || w.Header().Get("Content-Length") != "6" {
		t.Errorf("Git HEAD = %q, %v", w.Body, w.Header())
	}
	serveRequest(t, s, httptest.NewRequest(http.MethodPost, "/api/git/raw/HEAD/logo.svg", nil), 405)
	serveRequest(t, s, httptest.NewRequest(http.MethodPost, "/api/git/status", nil), 405)
}

func TestGitValidationAndIsolation(t *testing.T) {
	repo := fixtureRepo(t)
	for _, p := range []string{"sub/file", "sub/dir/child", "outside.txt"} {
		writeFixture(t, repo, p, p+"\n")
	}
	fixtureCommit(t, repo, "test")
	s := gitTestServer(t, Config{RootAbs: filepath.Join(repo, "sub")})
	badRequest := func(target string, status int) {
		t.Helper()
		w := gitRequest(t, s, target, status)
		if strings.Contains(w.Body.String(), s.git.repoRoot) || strings.Contains(w.Body.String(), s.git.gitDir) ||
			!strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") {
			t.Errorf("unexpected error for %s: %s", target, w.Body)
		}
	}
	for _, p := range []string{"../outside.txt", "foo/../file", "..\\outside", "/absolute", "C:\\outside", "d:/outside", "x\x00y", "%2e%2e/outside", "%2foutside", "./C:relative"} {
		for _, endpoint := range []string{"log", "diff", "file-summary", "blame", "meta", "content"} {
			badRequest(gitURL(endpoint, "ref", "HEAD", "path", p), 400)
		}
		badRequest(gitURL("diff", "scope", "staged", "path", "file", "oldPath", p), 400)
		badRequest("/api/git/raw/HEAD/"+url.PathEscape(p), 400)
	}
	for _, ref := range []string{"--exec", "../", "a..b", "bad@{1}", "a:b", "ref name", "\x00", strings.Repeat("a", 129), "HEAD^{}"} {
		for _, endpoint := range []string{"diff", "commit", "blame", "meta", "content"} {
			badRequest(gitURL(endpoint, "scope", "commit", "path", "file", "ref", ref), 400)
		}
		badRequest("/api/git/raw/"+url.PathEscape(ref)+"/file", 400)
	}
	for _, endpoint := range []string{"diff", "blame", "commit"} {
		badRequest(gitURL(endpoint, "path", "file", "ref", "INDEX", "scope", "commit"), 400)
	}
	badRequest(gitURL("diff", "path", "file", "scope", "other"), 400)
	badRequest(gitURL("diff", "scope", "commit", "path", "file"), 400)
	badRequest(gitURL("meta", "ref", "HEAD", "path", "dir"), 404)
	badRequest(gitURL("diff", "scope", "commit", "ref", "HEAD", "path", "dir"), 404)
	badRequest(gitURL("diff", "scope", "staged", "path", "missing"), 404)
	badRequest(gitURL("log", "skip", "NaN"), 400)
	badRequest(gitURL("content", "ref", "HEAD", "path", "file", "maxBytes", "-1"), 400)
	badRequest(gitURL("content", "ref", "HEAD", "path", "file", "mode", "unknown"), 400)
	badRequest(gitURL("meta", "path", "file", "ref", "missing"), 404)
	log := getJSON[GitLogResponse](t, s, gitURL("log", "path", ":(top)outside.txt"))
	if len(log.Commits) != 0 {
		t.Errorf("pathspec selected an outside file: %+v", log)
	}
	log = getJSON[GitLogResponse](t, s, gitURL("log", "path", "*"))
	if len(log.Commits) != 0 {
		t.Errorf("wildcard path selected other files: %+v", log)
	}
	if err := os.Symlink(filepath.Join(repo, "outside.txt"), filepath.Join(repo, "sub", "link")); err == nil {
		badRequest(gitURL("diff", "path", "link"), 400)
	}
}

func TestGitWorktreeAndReadOnlyIndex(t *testing.T) {
	repo := fixtureRepo(t)
	writeFixture(t, repo, "sub/file", "original\n")
	fixtureCommit(t, repo, "base")
	wt := filepath.Join(t.TempDir(), "worktree")
	fixtureGit(t, repo, "worktree", "add", "-qb", "second", wt, "HEAD")
	writeFixture(t, wt, "sub/file", "independent index\n")
	fixtureGit(t, wt, "add", "--", "sub/file")
	// Launch through a symlink with ambient Git variables pointing elsewhere.
	launch := filepath.Join(t.TempDir(), "launch")
	if err := os.Symlink(filepath.Join(wt, "sub"), launch); err != nil {
		launch = filepath.Join(wt, "sub")
	}
	t.Setenv("GIT_DIR", filepath.Join(repo, ".git"))
	t.Setenv("GIT_WORK_TREE", repo)
	t.Setenv("GIT_INDEX_FILE", filepath.Join(repo, ".git", "index"))
	t.Setenv("GIT_OPTIONAL_LOCKS", "1")
	s := gitTestServer(t, Config{RootAbs: launch})
	canonical, err := filepath.EvalSymlinks(filepath.Join(repo, ".git"))
	if err != nil {
		t.Fatal(err)
	}
	if s.git == nil || s.git.gitDir == s.git.commonDir || s.git.commonDir != canonical || s.git.subPrefix != "sub" {
		t.Fatalf("worktree detection = %+v", s.git)
	}
	index := filepath.Join(s.git.gitDir, "index")
	before, err := os.ReadFile(index)
	if err != nil {
		t.Fatal(err)
	}
	old := time.Unix(1000000000, 0)
	if err := os.Chtimes(index, old, old); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(filepath.Join(wt, "sub", "file"), old, old); err != nil {
		t.Fatal(err)
	}
	st := getJSON[GitStatusResponse](t, s, gitURL("status"))
	if st.Branch != "second" || st.Counts.Staged != 1 || st.FileStatus["file"] != "M" {
		t.Errorf("worktree status = %+v", st)
	}
	if w := gitRequest(t, s, "/api/git/raw/INDEX/file", 200); w.Body.String() != "independent index\n" {
		t.Errorf("worktree blob = %q", w.Body)
	}
	for _, endpoint := range []string{"log", "commit", "diff", "blame", "file-summary", "meta", "content"} {
		gitRequest(t, s, gitURL(endpoint, "ref", "HEAD", "path", "file", "scope", "staged"), 200)
	}
	after, err := os.ReadFile(index)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(index)
	if err != nil || !bytes.Equal(before, after) || !info.ModTime().Equal(old) {
		t.Fatalf("index changed on read: %v", err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := s.git.Status(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("canceled status = %v", err)
	}
}

func TestGitWatcherSSE(t *testing.T) {
	repo := fixtureRepo(t)
	writeFixture(t, repo, "sub/file", "initial\n")
	fixtureCommit(t, repo, "initial")
	wt := filepath.Join(t.TempDir(), "worktree")
	fixtureGit(t, repo, "worktree", "add", "-qb", "second", wt, "HEAD")
	s := gitTestServer(t, Config{RootAbs: filepath.Join(wt, "sub")})
	git := s.gitRepo()
	refs := filepath.Join(git.commonDir, "refs")
	watches := s.watcher.watcher.WatchList()
	for _, dir := range []string{git.gitDir, filepath.Join(refs, "heads"), filepath.Join(refs, "tags")} {
		if !slices.Contains(watches, dir) {
			err := s.watcher.AddGitWatch(git.gitDir, git.commonDir)
			if errors.Is(err, syscall.ENOSPC) || errors.Is(err, syscall.EMFILE) {
				t.Skipf("watch limit: %v", err)
			}
			t.Fatalf("missing watch on %s: %v", dir, watches)
		}
	}
	for _, dir := range watches {
		for _, root := range []string{git.gitDir, git.commonDir} {
			if strings.HasPrefix(dir, filepath.Join(root, "objects")) || strings.HasPrefix(dir, filepath.Join(root, "logs")) {
				t.Fatalf("unexpected Git watch: %s", dir)
			}
		}
	}
	api := httptest.NewServer(s)
	defer api.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, api.URL+"/api/events", nil)
	if err != nil {
		t.Fatal(err)
	}
	res, err := api.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	events := make(chan Event, 16)
	streamErr := make(chan error, 1)
	go func() {
		scanner := bufio.NewScanner(res.Body)
		for scanner.Scan() {
			data, ok := strings.CutPrefix(scanner.Text(), "data: ")
			if !ok {
				continue
			}
			var event Event
			if err := json.Unmarshal([]byte(data), &event); err != nil {
				streamErr <- err
				return
			}
			select {
			case events <- event:
			case <-ctx.Done():
				return
			}
		}
		streamErr <- scanner.Err()
	}()
	expect := func() {
		t.Helper()
		select {
		case e := <-events:
			if e.Type != "git" || e.Path != "" || e.IsDir || e.TS <= 0 {
				t.Fatalf("Git SSE event = %+v", e)
			}
		case err := <-streamErr:
			t.Fatalf("stream ended: %v", err)
		case <-ctx.Done():
			t.Fatal("timed out waiting for Git event")
		}
	}
	quiet := func() {
		t.Helper()
		select {
		case e := <-events:
			t.Fatalf("unexpected SSE event: %+v", e)
		case err := <-streamErr:
			t.Fatalf("stream ended: %v", err)
		case <-time.After(3 * eventDebounce):
		}
	}
	writeFixture(t, git.gitDir, "unrelated", "noise")
	writeFixture(t, git.commonDir, "logs/watcher-test", "noise")
	writeFixture(t, git.commonDir, "objects/watcher-test", "noise")
	quiet()
	fixtureGit(t, repo, "branch", "feature/team/one", "HEAD")
	expect()
	quiet()
	fixtureGit(t, repo, "branch", "feature/team/two", "HEAD")
	expect()
	fixtureGit(t, repo, "tag", "releases/v1", "HEAD")
	expect()
	// A file outside the workspace only causes an index event in this worktree.
	writeFixture(t, wt, "other", "stage me")
	fixtureGit(t, wt, "add", "--", "other")
	expect()
	quiet()
	if _, err := os.Stat(filepath.Join(git.gitDir, "index.lock")); !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("index.lock: %v", err)
	}
}

func TestGitLargeSnapshot(t *testing.T) {
	repo := fixtureRepo(t)
	file, err := os.Create(filepath.Join(repo, "big.mp4"))
	if err != nil {
		t.Fatal(err)
	}
	if err := file.Truncate(rawBlobLimit + 1); err != nil {
		file.Close()
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	fixtureGit(t, repo, "add", "--", "big.mp4")
	s := gitTestServer(t, Config{RootAbs: repo})
	meta := getJSON[fileMeta](t, s, gitURL("meta", "ref", "INDEX", "path", "big.mp4"))
	if meta.Kind != "video" || !meta.IsBinary || meta.Size != rawBlobLimit+1 {
		t.Errorf("large meta = %+v", meta)
	}
	preview := getJSON[map[string]any](t, s, gitURL("content", "ref", "INDEX", "path", "big.mp4", "mode", "hex", "maxBytes", "1"))
	if preview["truncated"] != true || preview["isBinary"] != true || !strings.Contains(preview["content"].(string), "00 ") {
		t.Errorf("bounded hex = %+v", preview)
	}
	gitRequest(t, s, "/api/git/raw/INDEX/big.mp4", http.StatusRequestEntityTooLarge)
}

func TestGitWatcherControlDirectories(t *testing.T) {
	repo := fixtureRepo(t)
	admin := filepath.Join(repo, "admin")
	fixtureGit(t, repo, "init", "-q", "--separate-git-dir", admin)
	admin, err := filepath.EvalSymlinks(admin)
	if err != nil {
		t.Fatal(err)
	}
	s := gitTestServer(t, Config{RootAbs: repo, SettingsPath: filepath.Join(filepath.Dir(admin), "settings.json")})
	status := getJSON[GitStatusResponse](t, s, gitURL("status"))
	if status.Counts.Total != 0 {
		t.Fatalf("reported repository metadata: %v", status.FileStatus)
	}
	watches := s.watcher.watcher.WatchList()
	if !slices.Contains(watches, admin) || slices.Contains(watches, filepath.Join(admin, "objects")) || slices.Contains(watches, filepath.Join(admin, "logs")) {
		t.Fatalf("control directory watches = %v", watches)
	}
	if _, ok := getJSON[map[string]any](t, s, "/api/settings")["path"]; ok {
		t.Error("exposed an absolute settings path inside the repository")
	}
	gitRequest(t, s, gitURL("diff", "path", ".git"), 400)
	gitRequest(t, s, gitURL("diff", "path", "admin/HEAD"), 400)
	events, cancel := s.watcher.Subscribe()
	defer cancel()
	writeFixture(t, admin, "unrelated", "noise")
	writeFixture(t, admin, "objects/watcher-test", "noise")
	writeFixture(t, admin, "logs/watcher-test", "noise")
	writeFixture(t, admin, "ORIG_HEAD", "")
	writeFixture(t, admin, "FETCH_HEAD", "")
	select {
	case e := <-events:
		if e.Type != "git" || e.IsDir || e.Path != "" {
			t.Fatalf("unexpected control file event: %+v", e)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("missing Git event")
	}
	select {
	case e := <-events:
		t.Errorf("unexpected second event: %+v", e)
	case <-time.After(3 * eventDebounce):
	}
}

func TestGitDynamicInitAndRemove(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	dir := t.TempDir()
	writeFixture(t, dir, "hello.txt", "initial\n")
	s := gitTestServer(t, Config{RootAbs: dir})
	if s.HasGit() {
		t.Fatal("plain directory reported git before init")
	}
	if _, ok := getJSON[map[string]any](t, s, "/api/config")["git"]; ok {
		t.Fatal("non-Git config contained git")
	}
	gitRequest(t, s, gitURL("status"), http.StatusNotFound)

	events, cancel := s.watcher.Subscribe()
	defer cancel()
	waitForEvent := func(wantType string) {
		t.Helper()
		deadline := time.After(5 * time.Second)
		for {
			select {
			case e, ok := <-events:
				if !ok {
					t.Fatalf("event stream closed waiting for %q", wantType)
				}
				if e.Type == wantType {
					return
				}
			case <-deadline:
				t.Fatalf("timed out waiting for %q event", wantType)
			}
		}
	}

	fixtureGit(t, dir, "init", "-q", "-b", "main")
	fixtureGit(t, dir, "config", "--local", "user.name", "Test Author")
	fixtureGit(t, dir, "config", "--local", "user.email", "author@example.org")
	waitForEvent("config")

	if !s.HasGit() {
		t.Fatal("server did not recognize newly initialized git repository")
	}
	if cfg := getJSON[map[string]any](t, s, "/api/config"); cfg["git"] != true {
		t.Fatalf("config after git init = %v", cfg)
	}
	st := getJSON[GitStatusResponse](t, s, gitURL("status"))
	if !st.Unborn || st.Branch != "main" || st.FileStatus["hello.txt"] != "?" {
		t.Fatalf("status after git init = %+v", st)
	}

	// Verify Git watches were attached dynamically without restarting the server.
	fixtureCommit(t, dir, "initial commit")
	waitForEvent("git")
	st = getJSON[GitStatusResponse](t, s, gitURL("status"))
	if st.Unborn || st.Counts.Total != 0 {
		t.Fatalf("status after commit = %+v", st)
	}

	// Empty commit on an existing branch only updates the branch ref (not index)
	// and should still emit a git event and appear in root log.
	emptyHash := fixtureGit(t, dir, "commit", "--allow-empty", "-qm", "empty follow-up")
	_ = emptyHash
	waitForEvent("git")
	log := getJSON[GitLogResponse](t, s, gitURL("log"))
	if len(log.Commits) != 2 || log.Commits[0].Subject != "empty follow-up" || log.Commits[1].Subject != "initial commit" {
		t.Fatalf("log after empty commit = %+v", log)
	}

	// Removing .git should cleanly degrade back to a plain directory.
	if err := os.RemoveAll(filepath.Join(dir, ".git")); err != nil {
		t.Fatal(err)
	}
	waitForEvent("config")
	if s.HasGit() {
		t.Fatal("server still reported git after .git removal")
	}
	if _, ok := getJSON[map[string]any](t, s, "/api/config")["git"]; ok {
		t.Fatal("config still contained git after .git removal")
	}
	gitRequest(t, s, gitURL("status"), http.StatusNotFound)
}

func TestGitRefreshOnConfigAndParentInit(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git unavailable")
	}
	parent := t.TempDir()
	sub := filepath.Join(parent, "sub")
	writeFixture(t, sub, "doc.md", "# hi\n")
	s := gitTestServer(t, Config{RootAbs: sub, LazyWatch: true})
	if s.HasGit() {
		t.Fatal("plain subdirectory reported git before init")
	}
	if _, ok := getJSON[map[string]any](t, s, "/api/config")["git"]; ok {
		t.Fatal("config contained git before init")
	}

	fixtureGit(t, parent, "init", "-q", "-b", "main")
	if cfg := getJSON[map[string]any](t, s, "/api/config"); cfg["git"] != true {
		t.Fatalf("config after parent git init = %v", cfg)
	}
	st := getJSON[GitStatusResponse](t, s, gitURL("status"))
	if !st.Unborn || st.FileStatus["doc.md"] != "?" {
		t.Fatalf("status after parent git init = %+v", st)
	}

	// Direct /api/git/* request after .git removal should re-validate and return 404.
	if err := os.RemoveAll(filepath.Join(parent, ".git")); err != nil {
		t.Fatal(err)
	}
	gitRequest(t, s, gitURL("status"), http.StatusNotFound)
	if s.HasGit() {
		t.Fatal("server still reported git after parent .git removal")
	}
}

func TestGitLogAllBranches(t *testing.T) {
	repo := fixtureRepo(t)
	s := gitTestServer(t, Config{RootAbs: repo})
	// Unborn repo with all=1 returns empty cleanly.
	unborn := getJSON[GitLogResponse](t, s, gitURL("log", "all", "1"))
	if len(unborn.Commits) != 0 || unborn.HasMore {
		t.Fatalf("unborn all-branch log = %+v", unborn)
	}

	writeFixture(t, repo, "a.txt", "base\n")
	base := fixtureCommit(t, repo, "base")
	fixtureGit(t, repo, "switch", "-qc", "feature")
	writeFixture(t, repo, "feature.txt", "feat\n")
	feat := fixtureCommit(t, repo, "feature work")
	fixtureGit(t, repo, "switch", "-q", "main")
	writeFixture(t, repo, "a.txt", "main\n")
	mainHead := fixtureCommit(t, repo, "main work")

	// Stash commits should be excluded from all-branch history.
	writeFixture(t, repo, "a.txt", "stashed\n")
	fixtureGit(t, repo, "stash", "push", "-q", "-m", "wip stash")

	branchOnly := getJSON[GitLogResponse](t, s, gitURL("log"))
	if len(branchOnly.Commits) != 2 || branchOnly.Commits[0].Hash != mainHead || branchOnly.Commits[1].Hash != base {
		t.Fatalf("branch-only log = %+v", branchOnly)
	}

	all := getJSON[GitLogResponse](t, s, gitURL("log", "all", "1"))
	hashes := make([]string, len(all.Commits))
	for i, c := range all.Commits {
		hashes[i] = c.Hash
	}
	if len(all.Commits) != 3 || !slices.Contains(hashes, mainHead) || !slices.Contains(hashes, feat) || hashes[2] != base {
		t.Fatalf("all-branch log = %+v", all)
	}
}

func TestGitDiffHeadScope(t *testing.T) {
	repo := fixtureRepo(t)
	s := gitTestServer(t, Config{RootAbs: repo})

	// Unborn repo with a staged file should report all lines as added under scope=head.
	writeFixture(t, repo, "a.txt", "line1\nline2\n")
	fixtureGit(t, repo, "add", "--", "a.txt")
	unborn := getJSON[GitDiffResponse](t, s, gitURL("diff", "path", "a.txt", "scope", "head"))
	if unborn.Status != "A" || unborn.Additions != 2 || len(unborn.Hunks) != 1 {
		t.Fatalf("unborn head diff = %+v", unborn)
	}

	fixtureCommit(t, repo, "initial")
	// Clean committed file returns empty hunks without error.
	clean := getJSON[GitDiffResponse](t, s, gitURL("diff", "path", "a.txt", "scope", "head"))
	if clean.Scope != "head" || len(clean.Hunks) != 0 || clean.Additions != 0 || clean.Deletions != 0 {
		t.Fatalf("clean head diff = %+v", clean)
	}

	// Stage one change and leave a second change unstaged; scope=head combines both.
	writeFixture(t, repo, "a.txt", "line1-staged\nline2\n")
	fixtureGit(t, repo, "add", "--", "a.txt")
	writeFixture(t, repo, "a.txt", "line1-staged\nline2-unstaged\nline3-added\n")
	headDiff := getJSON[GitDiffResponse](t, s, gitURL("diff", "path", "a.txt", "scope", "head"))
	if headDiff.Scope != "head" || headDiff.Status != "M" || headDiff.Additions != 3 || headDiff.Deletions != 2 || len(headDiff.Hunks) != 1 {
		t.Fatalf("combined head diff = %+v", headDiff)
	}

	// Untracked file under scope=head reports all lines as added.
	writeFixture(t, repo, "new.txt", "hello\n")
	untracked := getJSON[GitDiffResponse](t, s, gitURL("diff", "path", "new.txt", "scope", "head"))
	if untracked.Status != "?" || untracked.Additions != 1 {
		t.Fatalf("untracked head diff = %+v", untracked)
	}
}

func TestGitBranches(t *testing.T) {
	repo := fixtureRepo(t)
	s := gitTestServer(t, Config{RootAbs: repo})

	// Unborn repo has no branches yet.
	empty := getJSON[GitBranchesResponse](t, s, gitURL("branches"))
	if len(empty.Local) != 0 || len(empty.Remote) != 0 {
		t.Fatalf("unborn branches = %+v", empty)
	}

	writeFixture(t, repo, "a.txt", "base\n")
	base := fixtureCommit(t, repo, "base commit")
	fixtureGit(t, repo, "switch", "-qc", "feat/ui")
	writeFixture(t, repo, "b.txt", "ui\n")
	featHash := fixtureCommit(t, repo, "ui work")
	fixtureGit(t, repo, "switch", "-q", "main")
	fixtureGit(t, repo, "branch", "--set-upstream-to=feat/ui", "main")
	// Add a simulated remote branch and symbolic origin/HEAD to verify filtering.
	fixtureGit(t, repo, "update-ref", "refs/remotes/origin/main", base)
	fixtureGit(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")

	got := getJSON[GitBranchesResponse](t, s, gitURL("branches"))
	if len(got.Local) != 2 || len(got.Remote) != 1 {
		t.Fatalf("branches = %+v", got)
	}
	if got.Local[0].Name != "main" || !got.Local[0].Current || got.Local[0].Behind != 1 || got.Local[0].Upstream != "feat/ui" {
		t.Fatalf("current branch = %+v", got.Local[0])
	}
	if got.Local[1].Name != "feat/ui" || got.Local[1].Current || got.Local[1].Hash != featHash || got.Local[1].Subject != "ui work" {
		t.Fatalf("other local branch = %+v", got.Local[1])
	}
	if got.Remote[0].Name != "origin/main" || !got.Remote[0].Remote || got.Remote[0].Hash != base {
		t.Fatalf("remote branch = %+v", got.Remote[0])
	}
}
