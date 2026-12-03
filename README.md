# fp — Local File Preview

**English** | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/chenlcme/file-preview/actions/workflows/ci.yml/badge.svg)](https://github.com/chenlcme/file-preview/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/chenlcme/file-preview)](https://github.com/chenlcme/file-preview/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

`fp` (`file-preview`) is a fast, zero-dependency, single-binary web workbench for inspecting local files offline with live reload.

![fp demo](./docs/demo.gif)

---

## Features

- **Zero-dependency single binary**: Go backend (`net/http` + `embed.FS`) with the React UI, KaTeX, Mermaid, Highlight.js, and `pdfjs-dist` bundled inside.
- **Instant startup & multi-window ports**: Run `fp` on any folder or single file; defaults to `http://127.0.0.1:8765` and auto-falls back (`8766–8785`) when multiple sessions run concurrently.
- **Live reload**: `fsnotify` watches your workspace and `.git` state (`HEAD`, `index`, refs), refreshing active previews, diffs, and status via SSE (`/api/events`) while preserving scroll position.
- **Git project support (read-only)**: Automatically detects Git repositories (including subdirectories and worktrees) with zero extra Go dependencies and silent fallback in non-Git folders:
  - Sidebar `Files / Changes / History` tabs and a bottom status bar branch + ahead/behind badge.
  - Multi-level directory and filename status coloring with per-directory change breakdown chips (`U`, `M`, `+`, `D`, `R`) and `.gitignore` dimming.
  - Unified and Split syntax-highlighted Diffs (bidirectional from Changes or top bar), Before/After image comparison, and binary size summaries.
  - Paginated workspace/file commit history, commit detail view, historical file snapshots reusing all built-in viewers, on-demand line-level Blame, and latest commit info in the Info drawer.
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
fp                                  # preview current directory at http://127.0.0.1:8765
fp README.md                        # focus on a single file
fp . -p 9000 -H 0.0.0.0 --no-open   # custom port / LAN host / headless
fp . --hide-hidden                  # hide dotfiles and node_modules by default
```

| Flag | Default | Description |
| :--- | :--- | :--- |
| `-p, --port <port>` | `8765` | Listen port (auto-tries `8766–8785`, then a free port if omitted and busy) |
| `-H, --host <host>` | `127.0.0.1` | Host interface (`0.0.0.0` enables LAN access) |
| `--no-open` | `false` | Do not open a browser window automatically |
| `--show-hidden` / `--hide-hidden` | `true` / `false` | Show or hide dotfiles and `node_modules` by default |
| `-v, --version` / `-h, --help` | — | Print version or CLI usage and exit |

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
- **Security**: File and Git APIs are strictly read-only and enforce `PathGuard` + `os.Root` containment (including subdirectory scoping), HTML/SVG previews and historical snapshots use `Content-Security-Policy: sandbox`, and desktop actions + `PUT /api/settings` allow loopback same-origin requests only (`403` otherwise).

---

## Development

```text
.
├── .github/workflows/ # CI & cross-platform Release workflows
├── cmd/fp/            # CLI entrypoint and port fallback logic
├── docs/demo.gif      # Animated feature showcase
├── internal/          # HTTP server, PathGuard, fsnotify SSE watcher, settings store, embed.FS
├── web/               # React 19 + TypeScript + Vite + Tailwind CSS v4 frontend
├── install.sh         # macOS / Linux installer script
├── LICENSE            # MIT License
└── Makefile           # build-web, build, test, install
```

```bash
make test
cd web && bun run typecheck && bun test
```
