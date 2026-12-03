import type { ViewerKind, ViewerMode } from "../types/api";

function activeLocale(locale?: string) {
  return locale || (typeof document !== "undefined" ? document.documentElement.lang : "") || undefined;
}

export const fullGitHash = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

export function shortGitRef(ref: string) {
  return fullGitHash.test(ref) ? ref.slice(0, 7) : ref;
}

function timestamp(iso: string) {
  // Index blobs have no modification time. The server serializes Go's zero time.
  return iso === "0001-01-01T00:00:00Z" ? NaN : Date.parse(iso);
}

export function formatBytes(bytes: number, locale?: string) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const unit = bytes < 1024 ? 0 : Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${new Intl.NumberFormat(activeLocale(locale), { maximumFractionDigits: 1 }).format(bytes / 1024 ** unit)} ${units[unit]}`;
}

export function formatRelativeTime(iso: string, locale?: string) {
  const seconds = (timestamp(iso) - Date.now()) / 1_000;
  if (!Number.isFinite(seconds)) return "—";
  const units = [
    ["year", 31_536_000], ["month", 2_592_000], ["week", 604_800],
    ["day", 86_400], ["hour", 3_600], ["minute", 60], ["second", 1],
  ] as const;
  const [unit, scale] = units.find(([, size]) => Math.abs(seconds) >= size) ?? units[6];
  return new Intl.RelativeTimeFormat(activeLocale(locale), { numeric: "auto" }).format(Math.trunc(seconds / scale), unit);
}

export function formatDateTime(iso: string, locale?: string) {
  const date = timestamp(iso);
  return Number.isFinite(date) ? new Intl.DateTimeFormat(activeLocale(locale), { dateStyle: "medium", timeStyle: "short" }).format(date) : "—";
}

const hljsLanguages: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  go: "go", rs: "rust", py: "python", pyi: "python", rb: "ruby", php: "php",
  sh: "bash", bash: "bash", zsh: "bash", fish: "shell", ps1: "powershell",
  yaml: "yaml", yml: "yaml", toml: "ini", ini: "ini", env: "ini",
  json: "json", jsonl: "json", ndjson: "json", jsonc: "json",
  html: "xml", htm: "xml", xhtml: "xml", xml: "xml", svg: "xml", vue: "xml",
  css: "css", scss: "scss", sass: "scss", less: "less", sql: "sql",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  c: "c", h: "c", cpp: "cpp", hpp: "cpp", cc: "cpp", cs: "csharp",
  java: "java", kt: "kotlin", scala: "scala", swift: "swift",
  lua: "lua", r: "r", pl: "perl", diff: "diff", patch: "diff", gradle: "gradle",
  dockerfile: "dockerfile", mk: "makefile", cmake: "cmake",
};

export function detectHljsLanguage(path: string, ext: string) {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  if (name === "dockerfile" || name.startsWith("dockerfile.") || name === "containerfile") return "dockerfile";
  if (name === "makefile" || name === "gnumakefile") return "makefile";
  if (name === "cmakelists.txt") return "cmake";
  if (name === ".env" || name.startsWith(".env.")) return "ini";
  const extension = (ext || (name.includes(".") ? name.split(".").pop() ?? "" : "")).toLowerCase().replace(/^\./, "");
  return Object.hasOwn(hljsLanguages, extension) ? hljsLanguages[extension] : "plaintext";
}

interface ModeOption {
  id: ViewerMode;
  label: string;
}

const source: ModeOption = { id: "source", label: "Source" };
const rendered: ModeOption = { id: "rendered", label: "Preview" };
const preview: ModeOption = { id: "preview", label: "Preview" };
const modes: Record<ViewerKind, readonly ModeOption[]> = {
  markdown: [rendered, source],
  data: [source, { id: "tree", label: "Tree" }],
  csv: [{ id: "table", label: "Table" }, source],
  html: [preview, source],
  svg: [rendered, source],
  image: [preview],
  audio: [preview],
  video: [preview],
  pdf: [preview],
  binary: [source],
  text: [source],
  code: [source],
};

export function getAvailableModes(kind: ViewerKind) {
  return modes[kind];
}

export function defaultViewerMode(kind: ViewerKind): ViewerMode {
  return getAvailableModes(kind)[0].id;
}
