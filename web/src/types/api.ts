export type ViewerKind =
  | "markdown" | "code" | "data" | "csv" | "html" | "image"
  | "svg" | "video" | "audio" | "pdf" | "text" | "binary";

export interface AppConfig {
  rootName: string;
  rootPath?: string;
  mode: "dir" | "file";
  initialPath: string;
  showHidden: boolean;
  showHiddenExplicit?: boolean;
  isLocalhost: boolean;
  version: string;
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
  type: "write" | "create" | "remove" | "rename";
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
export type ViewerMode = "rendered" | "source" | "split" | "tree" | "table" | "preview";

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
