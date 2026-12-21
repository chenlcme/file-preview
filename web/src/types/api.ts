export type ViewerKind =
  | "markdown" | "code" | "data" | "csv" | "html" | "image"
  | "svg" | "video" | "audio" | "pdf" | "text" | "binary";

export interface AppConfig {
  rootName: string;
  rootPath?: string;
  mode: "dir" | "file" | "hub";
  daemon?: boolean;
  workspaceId?: string;
  initialPath: string;
  showHidden: boolean;
  showHiddenExplicit?: boolean;
  isLocalhost: boolean;
  version: string;
  git?: boolean;
}

export interface WorkspaceInfo {
  id: string;
  rootName: string;
  rootPath?: string;
  url: string;
  git?: boolean;
  exists: boolean;
  active: boolean;
  watching: boolean;
  sseClients: number;
  lastAccessed: string;
}

export interface WorkspacesResponse {
  daemon: boolean;
  version: string;
  port: number;
  workspaces: WorkspaceInfo[];
}

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modTime: string;
  ext: string;
  // The tree and metadata APIs send an empty kind for directories.
  kind: ViewerKind | "";
  mimeType: string;
}

export interface FileMeta extends FileEntry {
  absPath?: string;
  isBinary: boolean;
  lineCount: number;
  siblingImages: string[];
  readmePath: string;
}

export interface FileContent {
  path: string;
  content: string;
  size: number;
  truncated: boolean;
  mimeType: string;
  isBinary: boolean;
}

export interface WatchEvent {
  type: "write" | "create" | "remove" | "rename" | "git" | "config";
  path: string;
  isDir: boolean;
  ts: number;
}

export interface TocHeading {
  id: string;
  text: string;
  level: number;
}

export type LanguageMode = "auto" | "zh-CN" | "en";
export type Locale = "zh-CN" | "en";
export type ThemeMode = "light" | "dark" | "system";
export type AccentTheme = "sage" | "graphite" | "blue" | "amber";
export type SidebarPosition = "left" | "right";
export type MarkdownWidth = "full" | "comfortable" | "wide";
export type ViewerMode = "rendered" | "source" | "split" | "tree" | "table" | "preview" | "diff";
export type SidebarTab = "files" | "changes" | "history";
export type DiffScope = "unstaged" | "staged" | "commit" | "head";
export type DiffLayout = "unified" | "split";

export interface GitChangeEntry {
  path: string;
  oldPath?: string;
  status: string;
  indexCode?: string;
  workCode?: string;
}

export interface GitStatus {
  branch: string;
  detached: boolean;
  unborn?: boolean;
  head: string;
  upstream?: string;
  ahead: number;
  behind: number;
  staged: GitChangeEntry[];
  unstaged: GitChangeEntry[];
  untracked: GitChangeEntry[];
  conflicted: GitChangeEntry[];
  fileStatus: Record<string, string>;
  dirStatus: Record<string, string>;
  ignored: string[];
  counts: { staged: number; unstaged: number; untracked: number; conflicted: number; total: number };
}

export interface GitBranchInfo {
  name: string;
  remote?: boolean;
  current?: boolean;
  hash: string;
  shortHash: string;
  subject: string;
  authorDate: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
}

export interface GitBranchesResponse {
  local: GitBranchInfo[];
  remote: GitBranchInfo[];
}

export interface GitDiffLine {
  type: "context" | "add" | "delete";
  oldLine?: number;
  newLine?: number;
  content: string;
}

export interface GitDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: GitDiffLine[];
}

export interface GitDiff {
  path: string;
  oldPath?: string;
  scope: DiffScope;
  ref?: string;
  status: string;
  additions: number;
  deletions: number;
  isBinary: boolean;
  isImage: boolean;
  oldSize?: number;
  newSize?: number;
  oldRef?: string;
  newRef?: string;
  truncated: boolean;
  hunks: GitDiffHunk[];
}

export interface GitFileCommit {
  hash: string;
  shortHash: string;
  subject: string;
  authorName: string;
  authorDate: string;
}

export interface GitCommitSummary extends GitFileCommit {
  body: string;
  authorEmail: string;
  refs: string[];
  parents: string[];
}

export interface GitCommitFile {
  path: string;
  oldPath?: string;
  status: string;
  additions: number;
  deletions: number;
  isBinary: boolean;
}

export interface GitCommitDetail {
  commit: GitCommitSummary;
  files: GitCommitFile[];
  stats: { files: number; additions: number; deletions: number };
}

export interface GitFileSummary {
  path: string;
  status: string;
  commit: GitFileCommit | null;
}

export interface GitBlameCommit {
  hash: string;
  shortHash: string;
  authorName: string;
  authorDate: string;
  summary: string;
  uncommitted: boolean;
}

export interface GitBlame {
  supported: boolean;
  reason?: string;
  commits: Record<string, GitBlameCommit>;
  lines: string[];
}

export interface UserSettings {
  language: LanguageMode;
  theme: ThemeMode;
  accent: AccentTheme;
  sidebarPosition: SidebarPosition;
  showStatusBar: boolean;
  showHidden: boolean;
  ignoreNoiseDirs: boolean;
  collapseSidebarOnFile: boolean;
  markdownWidth: MarkdownWidth;
  markdownFontSize: number;
  codeFontSize: number;
  codeWordWrap: boolean;
  codeLineNumbers: boolean;
  codeTabSize: 2 | 4;
  defaultDataMode: "source" | "tree";
  liveReload: boolean;
}

export interface SettingsResponse {
  settings: UserSettings;
  path?: string;
  writable: boolean;
}
