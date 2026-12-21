# fp — Local File Preview

**English** | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/chenlcme/file-preview/actions/workflows/ci.yml/badge.svg)](https://github.com/chenlcme/file-preview/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/chenlcme/file-preview)](https://github.com/chenlcme/file-preview/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

`fp` (`file-preview`) is a fast, zero-dependency, single-binary web workbench for inspecting local files offline with live reload.

> If you are unsatisfied with built-in local file browsing or HTML preview in Agent Desktop apps, `fp` works well as a lightweight, browser-based replacement for inspecting projects, Markdown, diffs, and live HTML pages.

![fp demo](./docs/demo.gif)

---

## Features

- **Zero-dependency single binary**: Go backend (`net/http` + `embed.FS`) with the React UI, KaTeX, Mermaid, Highlight.js, and `pdfjs-dist` bundled inside.
- **Shared daemon & multi-workspace Hub**: Open any folder or focus on a file. `fp` starts or reuses the background daemon, registers the workspace, prints the preview URL (pass `-o` / `--open` to open the browser), and returns immediately once the preview is ready. The Hub at `http://127.0.0.1:8765/` by default lets you switch between workspaces. The CLI finds a fallback port if the default is busy and restarts an incompatible daemon after a version change.
- **Live reload with idle cleanup**: `fsnotify` watches your workspace and `.git` state (`HEAD`, `index`, refs), refreshing active previews, diffs, and status via SSE (`/api/events`) while preserving scroll position. With no connected preview, the watcher suspends after 5 minutes of inactivity and resumes on demand. The daemon exits after 30 minutes of inactivity by default when no previews are connected.
- **Standalone mode**: Use `-f` / `--foreground` to run a single workspace in the foreground. Binding to a non-loopback host such as `-H 0.0.0.0` automatically uses this mode for LAN sharing.
- **Git project support (read-only)**: Automatically detects Git repositories (including subdirectories and worktrees) with zero extra Go dependencies and silent fallback in non-Git folders:
  - Sidebar `Files / Changes / History` tabs with a multi-branch SVG commit graph (`All branches / Branch / File`), plus a bottom status bar with a read-only Branches popover and semantic change breakdown chips (`U`, `+`, `~`, `?`).
  - Multi-level directory and filename status coloring with per-directory change breakdown chips (`U`, `M`, `+`, `D`, `R`) and `.gitignore` dimming.
  - Unified and Split syntax-highlighted Diffs with word-level inline highlighting and hunk navigation (`⌥↑/⌥↓` / `Alt+↑/↓`), Before/After image comparison, and binary size summaries.
  - Source View Git change gutter bars, subtle row tints, click-to-peek inline diff cards, change navigation, and a translucent right-side Code Minimap.
  - Paginated commit history, commit detail view, historical file snapshots reusing all built-in viewers, on-demand line-level Blame, and latest commit info in the Info drawer.
- **Fast navigation**: Resizable & collapsible file tree (left or right edge), breadcrumb dropdown menus to jump between siblings or folders, and `⌘K` / `Ctrl+K` fuzzy file search.
- **Personalization & i18n**: Settings modal (`⌘,` / `Ctrl+,`) saved to `~/.config/fp/settings.json` for Light/Dark/System themes, 4 accents, English/简体中文 UI, font sizes, line numbers, and word wrap.

### Supported Formats

| Category | Formats | Capabilities |
| :--- | :--- | :--- |
| **Markdown** | `.md`, `.markdown`, `.mdx` | GFM tables & tasks, KaTeX math, zoomable Mermaid diagrams, local images & `.md` links, TOC drawer, `Preview / Source` |
| **Code & Text** | `.ts`, `.go`, `.py`, `.rs`, `.sh`, `.log`, `.txt`, etc. | Highlight.js syntax highlighting, line numbers, word wrap, in-file search (`⌘F`), configurable font & tab size |
| **Structured Data** | `.json`, `.jsonl`, `.yaml`, `.yml`, `.toml`, `.xml` | Highlighted `Source` and interactive `Tree` (filter keys/values, expand/collapse all, copy JSONPath/value) |
| **Tables** | `.csv`, `.tsv` | Sticky-header sortable table, row filter, header toggle, pagination, `Table / Source` |
| **HTML** | `.html`, `.htm`, `.xhtml` | Sandboxed `<iframe>` live preview with relative local CSS/JS/assets, `Preview / Source` |
| **Images & SVG** | `.png`, `.jpg`, `.gif`, `.webp`, `.avif`, `.svg`, etc. | Zoom, `Fit / 1:1`, pan, 90° rotate, background switcher, sibling gallery (`←` / `→`), `Preview / Source` for SVG |
| **Audio & Video** | `.mp4`, `.webm`, `.mov`, `.mp3`, `.wav`, `.flac`, etc. | Native player with HTTP `Range` seeking and playback speed (`0.5×`–`2×`) |
| **PDF & Binary** | `.pdf`, any other file | Offline `pdfjs-dist` HiDPI canvas (jump/zoom/print/download); 4 KB Hex + ASCII dump for binary files |

---

## Quick Start

### Install

**macOS / Linux (one-line installer):**

```bash
curl -fsSL https://raw.githubusercontent.com/chenlcme/file-preview/main/install.sh | sh
```

- **Pre-built binaries**: Download archives for `darwin`, `linux`, and `windows` (`amd64` / `arm64`) with `checksums.txt` from [GitHub Releases](https://github.com/chenlcme/file-preview/releases).
- **Build from source** (requires **Go `1.25+`** & **Bun `1.3+`**):

```bash
git clone https://github.com/chenlcme/file-preview.git && cd file-preview
cd web && bun install && cd ..
make build          # outputs ./bin/fp (optional: make install)
```

### Usage

```bash
fp                                     # register the current directory, print the URL, then exit the CLI
fp README.md -o                        # register the workspace, open README.md in your browser, then exit
fp -f . -p 9000 -H 0.0.0.0             # standalone foreground server for LAN sharing
fp . --hide-hidden                     # hide dotfiles and node_modules by default
```

| Flag | Default | Description |
| :--- | :--- | :--- |
| `-p, --port <port>` | `8765` or `$FP_PORT` | Daemon or standalone port. Falls back to another port if no port is specified and the default is busy |
| `-H, --host <host>` | `127.0.0.1` | Listen address. A non-loopback host runs standalone in the foreground |
| `-f, --foreground` | `false` | Run a standalone foreground process |
| `--idle-timeout <duration>` | `30m` or `$FP_IDLE_TIMEOUT` | Daemon idle timeout. Set to `0` to disable automatic exit |
| `-o, --open` | `false` | Open the preview URL in your browser automatically |
| `--show-hidden` / `--hide-hidden` | Show | Show or hide dotfiles and `node_modules` by default |
| `-v, --version` / `-h, --help` | — | Print version or CLI usage and exit |

### Daemon & Workspace Commands

```bash
fp ls
fp close .
fp close --all
fp daemon status
```

| Command | Action |
| :--- | :--- |
| `fp ls` | List registered workspaces and their IDs |
| `fp close [path\|id\|--all]` | Unregister the current workspace by default, a workspace by path or ID, or all workspaces with `--all` |
| `fp daemon start\|stop\|restart\|status` | Start, stop, restart, or check the background daemon |
| `fp daemon logs` | Read daemon logs. Use `-f` to follow them |
| `fp daemon install\|uninstall` | Register or remove the per-user service using macOS `launchd` or Linux `systemd --user`. The installed service runs with idle auto-exit disabled. |

`FP_PORT` sets the port, `FP_IDLE_TIMEOUT` sets the daemon idle timeout, and `FP_HOME` overrides the directory for daemon state, workspace records, logs, and settings (normally `~/.config/fp`).

---

## Shortcuts & Configuration

| Shortcut | Action |
| :--- | :--- |
| `⌘K` / `Ctrl+K` | Fuzzy search files across workspace |
| `⌘,` / `Ctrl+,` | Open Settings (`Appearance`, `Files`, `Viewers`, `Shortcuts`) |
| `[` / `I` | Toggle sidebar / Toggle Info & Markdown TOC drawer |
| `J` / `K` (`↓` / `↑`), `←` / `→` | Open next/prev sibling file, or switch sibling images |
| `⌘F` / `Ctrl+F`, `Esc` | Find in source / Close modal, dropdown, or drawer |

- **Local settings persistence**: Preferences save atomically to `~/.config/fp/settings.json` on the host (`localStorage` fallback for remote LAN visitors).
- **Security**: The daemon only listens on loopback, and `/_daemon/*` requires bearer-token authentication. The browser cannot mount arbitrary paths. `DELETE /api/workspaces/<id>` requires a loopback same-origin request. File and Git APIs are strictly read-only and enforce `PathGuard` + `os.Root` containment (including subdirectory scoping), HTML/SVG previews and historical snapshots use `Content-Security-Policy: sandbox`, and desktop actions + `PUT /api/settings` allow loopback same-origin requests only (`403` otherwise).

---

## Development

```text
.
├── .github/workflows/ # CI & cross-platform Release workflows
├── cmd/fp/            # CLI entrypoint and mode selection
├── docs/demo.gif      # Animated feature showcase
├── internal/          # HTTP server, PathGuard, fsnotify SSE watcher, settings store, embed.FS
│   └── daemon/        # Daemon management, multi-workspace router, IPC, service registration
├── web/               # React 19 + TypeScript + Vite + Tailwind CSS v4 frontend
├── install.sh         # macOS / Linux installer script
├── LICENSE            # MIT License
└── Makefile           # build-web, build, test, install, uninstall
```

```bash
make test
cd web && bun run typecheck && bun test
```
