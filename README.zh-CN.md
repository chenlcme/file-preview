# fp — 本地文件预览工具

[English](./README.md) | **简体中文**

[![CI](https://github.com/chenlcme/file-preview/actions/workflows/ci.yml/badge.svg)](https://github.com/chenlcme/file-preview/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/chenlcme/file-preview)](https://github.com/chenlcme/file-preview/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

`fp`（`file-preview`）是一个启动迅速、零运行时依赖的单二进制本地文件预览工作台，可在浏览器中离线预览各类项目文件并支持实时热更新。

![fp 功能演示](./docs/demo.gif)

---

## 主要功能

- **零依赖单二进制**：Go 后端（`net/http` + `embed.FS`）内置 React 前端与 KaTeX、Mermaid、Highlight.js、`pdfjs-dist` 离线渲染资源。
- **即开即用与多开端口**：支持目录或单文件聚焦启动；默认固定 `http://127.0.0.1:8765`，同时打开多个项目时自动顺延绑定 `8766–8785`。
- **实时热更新**：基于 `fsnotify` 监听工作区与 `.git` 状态（`HEAD`、`index`、分支引用等），通过 SSE（`/api/events`）无感刷新预览、Diff 与仓库状态，尽量保留当前滚动位置。
- **Git 项目只读支持**：自动向上探测 Git 仓库（兼容子目录、单文件与 worktree），零新增 Go 依赖，非 Git 目录静默降级：
  - 侧边栏提供 `文件 / 变更 / 历史` 三段切换，底部状态栏展示当前分支与 ahead/behind 计数。
  - 层层目录图标、目录名、文件名与面包屑均按变更状态语义着色，目录右侧展示分层分类计数徽标（`U` / `M` / `+` / `D` / `R`），`.gitignore` 条目保持灰显。
  - 支持 Unified / Split 语法高亮 Diff（支持变更列表与文件预览双向切换）、图片修改前/后并排对比及二进制体积摘要。
  - 支持工作区/单文件分页提交历史、提交详情、复用全部现有预览器的历史版本快照、按需行级 Blame 以及信息面板最近提交摘要。
- **高效导航交互**：支持左右停靠与拖拽调宽的目录树、顶栏面包屑下拉菜单（快速切换同级文件或下钻子目录）以及 `⌘K` / `Ctrl+K` 全局模糊搜文件。
- **个性化与多语言**：内置设置面板（`⌘,` / `Ctrl+,`）持久保存至 `~/.config/fp/settings.json`，支持浅色/深色/跟随系统、4 套强调色、简体中文/English、字号、行号与自动换行。

### 支持的文件格式

| 类别 | 支持格式 | 预览与交互能力 |
| :--- | :--- | :--- |
| **Markdown** | `.md`, `.markdown`, `.mdx` | GFM 表格与任务列表、KaTeX 数学公式、可缩放 Mermaid 图表、本地相对图片与 `.md` 跳转、大纲抽屉、`预览 / 源码` |
| **代码与文本** | `.ts`, `.go`, `.py`, `.rs`, `.sh`, `.log`, `.txt` 等 | Highlight.js 语法高亮、行号、自动换行、页内查找（`⌘F`）、自定义字号与 Tab 宽度 |
| **结构化数据** | `.json`, `.jsonl`, `.yaml`, `.yml`, `.toml`, `.xml` | 高亮 `源码` 与交互式 `树形` 视图（键值过滤、全部展开/收起、复制 JSONPath 与值） |
| **数据表格** | `.csv`, `.tsv` | 吸顶表头排序、关键词筛选、首行表头开关、大表格分页、`表格 / 源码` |
| **HTML** | `.html`, `.htm`, `.xhtml` | 沙箱 `<iframe>` 实时渲染，原生加载同目录相对 CSS/JS/图片，支持 `预览 / 源码` |
| **图片与 SVG** | `.png`, `.jpg`, `.gif`, `.webp`, `.avif`, `.svg` 等 | 缩放、`适应 / 1:1`、拖拽平移、旋转 90°、背景切换、同目录画廊（`←` / `→`），SVG 支持 `预览 / 源码` |
| **音视频** | `.mp4`, `.webm`, `.mov`, `.mp3`, `.wav`, `.flac` 等 | 原生播放器配合 HTTP `Range` 拖动定位与 `0.5×`–`2×` 倍速播放 |
| **PDF 与二进制** | `.pdf` 及其他任意文件 | 离线 `pdfjs-dist` 高清画布渲染（跳页/缩放/打印/下载）；未知二进制文件展示前 4 KB Hex + ASCII 预览 |

---

## 快速开始

### 安装

**macOS / Linux（一键安装脚本）：**

```bash
curl -fsSL https://raw.githubusercontent.com/chenlcme/file-preview/main/install.sh | sh
```

- **预编译二进制包**：前往 [GitHub Releases](https://github.com/chenlcme/file-preview/releases) 下载 `darwin`、`linux`、`windows`（`amd64` / `arm64`）压缩包与 `checksums.txt`。
- **从源码构建**（需 **Go `1.25+`** 与 **Bun `1.3+`**）：

```bash
git clone https://github.com/chenlcme/file-preview.git && cd file-preview
cd web && bun install && cd ..
make build          # 生成 ./bin/fp（可选执行 make install）
```

### 用法

```bash
fp                                  # 预览当前目录（http://127.0.0.1:8765）
fp README.md                        # 单文件聚焦模式打开
fp . -p 9000 -H 0.0.0.0 --no-open   # 指定端口 / 局域网访问 / 不自动打开浏览器
fp . --hide-hidden                  # 默认隐藏点文件与 node_modules
```

| 参数 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `-p, --port <port>` | `8765` | 监听端口（未指定且被占用时自动顺延尝试 `8766–8785` 再兜底空闲端口） |
| `-H, --host <host>` | `127.0.0.1` | 绑定主机地址（设为 `0.0.0.0` 可供局域网访问） |
| `--no-open` | `false` | 启动服务但不自动打开浏览器 |
| `--show-hidden` / `--hide-hidden` | `true` / `false` | 默认显示或隐藏点文件与 `node_modules` |
| `-v, --version` / `-h, --help` | — | 查看版本号或命令行帮助并退出 |

---

## 快捷键与配置

| 快捷键 | 功能 |
| :--- | :--- |
| `⌘K` / `Ctrl+K` | 全局模糊搜索文件 |
| `⌘,` / `Ctrl+,` | 打开个性化设置（外观、文件浏览、预览、快捷键） |
| `[` / `I` | 收起/展开侧边栏 / 开关信息与 Markdown 大纲面板 |
| `J` / `K`（`↓` / `↑`）、`←` / `→` | 切换上/下一个同级文件，或在图片视图中切换上下张 |
| `⌘F` / `Ctrl+F`、`Esc` | 代码页内查找 / 关闭弹窗、下拉菜单或抽屉 |

- **本地配置持久化**：本机设置原子写入 `~/.config/fp/settings.json`（局域网访客保存于各自浏览器 `localStorage`）。
- **安全机制**：文件与 Git 接口均严格只读并通过 `PathGuard` 与 `os.Root` 拦截路径穿越、越权软链及根目录外访问；HTML/SVG 预览与历史快照强制启用 `Content-Security-Policy: sandbox`；本机桌面操作与配置写入仅限回环同源请求（非本机返回 `403`）。

---

## 开发

```text
.
├── .github/workflows/ # CI 自动测试与跨平台 Release 发布工作流
├── cmd/fp/            # CLI 入口与端口自动顺延逻辑
├── docs/demo.gif      # 功能演示动画
├── internal/          # HTTP 服务、PathGuard 校验、fsnotify SSE、本地配置存储、embed.FS
├── web/               # React 19 + TypeScript + Vite + Tailwind CSS v4 前端
├── install.sh         # macOS / Linux 一键安装脚本
├── LICENSE            # MIT 开源协议
└── Makefile           # build-web、build、test、install
```

```bash
make test
cd web && bun run typecheck && bun test
```
