# Changelog

All notable changes to `fp` (`file-preview`) are documented in this file.

## [0.4.0] - 2026-12-21

### Changed

- Stop opening a browser window automatically by default when running `fp`; add `-o` / `--open` to opt in while keeping `--no-open` as a compatibility flag.

### Added

- Multi-branch SVG Commit History Graph in the History sidebar pane (`--all --date-order` by default with `All branches / Branch / File` scope switcher and detailed two-row commit cards).
- Word-level inline diff highlighting (preserving Highlight.js syntax colors) and hunk navigation (`↑ 1 / N ↓`, `⌥↑` / `⌥↓` or `Alt+↑` / `Alt+↓`, auto-expanding paginated diffs) in Unified and Split diff views.
- Source View Git change indicators (`scope=head` comparing working tree vs `HEAD`): left gutter bars with subtle line tints, deletion markers, click-to-peek inline diff comparison cards, and toolbar change navigation across all source viewers.
- Translucent right-side Code Minimap with HiDPI code silhouette, Git change overview bands, in-file search match ticks, draggable viewport slider, and toolbar toggle.
- Read-only Branches popover (`GET /api/git/branches`) triggered from the bottom status bar branch button, plus semantic Git change breakdown chips (`U`, `+`, `~`, `?`), clickable live-reload toggle, current-file diff shortcut, and click-to-copy relative path.

## [0.3.2] - 2026-12-10

### Fixed

- Dynamically detect `git init` and `.git` removal on already-open workspaces (including parent-directory initialization, live watcher attachment/detachment, SSE `config` notifications, and daemon workspace metadata sync) without requiring close and reopen.
- Fix Git commit history getting stuck refreshing in active workspaces by decoupling history refreshes from working-tree file edits, refreshing `GitHistoryPane` in place with single-flight coalescing instead of unmounting on every event, and preserving paginated history when `HEAD` has not moved.
- Avoid redundant `-- .` pathspec filtering in root `git log` (so empty commits appear and commit walks stay fast), watch `.git/reftable` when present, and refresh Info drawer and Blame panels in place without flashing loading states.

## [0.3.1] - 2026-12-10

### Fixed

- Add `Cache-Control: no-store` to `/api/raw/*` responses so HTML previews (including relative CSS, JS, and media assets) and other raw previews do not serve stale browser-cached content after edits or page refreshes.
- Initialize the frontend file revision counter with `Date.now()` so page refreshes immediately bypass any previously cached `?rev=0` preview URL.

## [0.3.0] - 2026-12-08

### Added

- Shared background daemon (`fp daemon start|stop|restart|status|logs|install|uninstall`) with automatic startup, port fallback, version-mismatch restart, idle auto-shutdown (30m default), and lazy watcher suspension (5m default).
- Multi-workspace Hub (`/`) and in-app Workspace Switcher, plus `fp ls` and `fp close [path|id|--all]` CLI commands for managing registered workspaces.
- Per-user background service installation for macOS (`launchd`) and Linux (`systemd --user`).
- Standalone foreground mode (`-f` / `--foreground`), automatically enabled for non-loopback hosts such as `-H 0.0.0.0`.

### Documentation

- Documented daemon and workspace commands, updated demo GIF for v0.2.0 Git features, and noted Agent Desktop file & HTML preview usage in the READMEs.

## [0.2.0] - 2026-12-03

### Added

- Read-only Git repository support with automatic detection (including subdirectories and worktrees) and silent fallback in non-Git directories.
- Sidebar `Changes` and `History` tabs alongside `Files`, plus a status bar branch and ahead/behind indicator.
- Multi-level directory and file Git status badges (`U`, `M`, `+`, `D`, `R`) with `.gitignore` dimming.
- Unified and Split syntax-highlighted Diff viewer, Before/After image diff comparison, and binary size summaries.
- Paginated workspace and file commit history, commit detail view, historical file snapshots across all built-in viewers, on-demand line-level Blame, and latest commit metadata in the Info drawer.
- Live reload watching for `.git` state (`HEAD`, `index`, and refs).

## [0.1.0] - 2026-12-03

### Added

- Initial release of `fp` (`file-preview`): a zero-dependency single Go binary with an embedded React UI for offline local file preview.
- Built-in viewers for Markdown (GFM, KaTeX, Mermaid, TOC), Code & Text (Highlight.js, in-file search), Structured Data (`JSON`/`JSONL`/`YAML`/`TOML`/`XML` source and tree), CSV/TSV tables, sandboxed HTML live preview, Images & SVG (zoom/pan/rotate/sibling gallery), Audio & Video (`Range` seeking and playback speed), PDF (`pdfjs-dist` HiDPI canvas), and Binary hex dumps.
- Recursive `fsnotify` + SSE live reload with scroll preservation.
- File tree sidebar, breadcrumb navigation, `⌘K` / `Ctrl+K` fuzzy file search, Info drawer, Light/Dark/System themes, accent colors, and English / 简体中文 UI with persisted local settings.
- Strict read-only `PathGuard` + `os.Root` containment and sandboxed HTML/SVG CSP headers.

[0.4.0]: https://github.com/chenlcme/file-preview/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/chenlcme/file-preview/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/chenlcme/file-preview/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/chenlcme/file-preview/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/chenlcme/file-preview/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/chenlcme/file-preview/releases/tag/v0.1.0
