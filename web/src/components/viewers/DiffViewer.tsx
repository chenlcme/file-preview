import { ArrowUpRight, FileDigit } from "lucide-react";
import { Fragment, useCallback, useMemo, useState } from "react";
import { fetchGitDiff, rawFileUrl } from "../../lib/api";
import { detectHljsLanguage, formatBytes } from "../../lib/fileTypes";
import { useI18n } from "../../lib/i18n";
import { readPreference, writePreference } from "../../lib/storage";
import { useResource } from "../../lib/useResource";
import type { DiffLayout, DiffScope, GitDiff, GitDiffHunk, GitDiffLine } from "../../types/api";
import { GitStatusBadge } from "../GitStatusBadge";
import { highlight, highlightedLines } from "./highlight";

interface DiffViewerProps {
  path: string;
  oldPath?: string;
  scope: DiffScope;
  refSha?: string;
  revision: number;
  hasStaged?: boolean;
  hasUnstaged?: boolean;
  onScopeChange?: (scope: "staged" | "unstaged") => void;
  onOpenFile?: (path: string) => void;
  onOpenSnapshot?: (path: string, ref: string) => void;
}

interface DiffRow {
  before?: GitDiffLine;
  after?: GitDiffLine;
}

const layoutKey = "fp-diff-layout";
const rowsPerPage = 500;

function* diffRows(lines: GitDiffLine[], layout: DiffLayout): Generator<DiffRow> {
  for (let index = 0; index < lines.length;) {
    const line = lines[index];
    if (layout === "unified" || line.type === "context") {
      yield { before: line.type === "add" ? undefined : line, after: line.type === "delete" ? undefined : line };
      index++;
      continue;
    }
    const oldStart = index;
    while (lines[index]?.type === "delete") index++;
    const newStart = index;
    while (lines[index]?.type === "add") index++;
    const deletions = newStart - oldStart;
    const additions = index - newStart;
    for (let offset = 0; offset < Math.max(deletions, additions); offset++) {
      yield {
        before: offset < deletions ? lines[oldStart + offset] : undefined,
        after: offset < additions ? lines[newStart + offset] : undefined,
      };
    }
  }
}

function visibleHunks(hunks: GitDiffHunk[], layout: DiffLayout, limit: number) {
  const sections: { header: string; rows: DiffRow[] }[] = [];
  let count = 0;
  for (const hunk of hunks) {
    const rows: DiffRow[] = [];
    for (const row of diffRows(hunk.lines, layout)) {
      if (count === limit) return { sections, hasMore: true };
      if (!rows.length) sections.push({ header: hunk.header, rows });
      rows.push(row);
      count++;
    }
  }
  return { sections, hasMore: false };
}

// Highlight each version separately so multiline tokens survive insertions and deletions.
function highlightSide(rows: DiffRow[], side: keyof DiffRow, language: string) {
  if (language === "plaintext") return;
  const lines = rows.map((row) => row[side]).filter((line) => line !== undefined);
  const source = lines.map((line) => line.content).join("\n");
  if (!source || source.length > 50_000) return;
  const html = highlightedLines(highlight(source, language).html);
  return new Map(lines.map((line, index) => [line, html[index]]));
}

function DiffCell({ line, side, html }: { line?: GitDiffLine; side?: keyof DiffRow; html?: string }) {
  if (!line) return <div className="diff-cell diff-placeholder" aria-hidden />;
  return <div className={`diff-cell diff-${line.type}`}>
    {side !== "after" && <span className="diff-number">{line.oldLine}</span>}
    {side !== "before" && <span className="diff-number">{line.newLine}</span>}
    <span className="diff-sign">{line.type === "add" ? "+" : line.type === "delete" ? "-" : " "}</span>
    {html === undefined ? <code>{line.content}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}
  </div>;
}

function TextHunk({ rows, layout, language }: { rows: DiffRow[]; layout: DiffLayout; language: string }) {
  const before = useMemo(() => highlightSide(rows, "before", language), [rows, language]);
  const after = useMemo(() => highlightSide(rows, "after", language), [rows, language]);
  return rows.map((row, index) => {
    const oldHtml = row.before && before?.get(row.before);
    const newHtml = row.after && after?.get(row.after);
    if (layout === "unified") return <DiffCell key={index} line={row.after ?? row.before} html={newHtml ?? oldHtml} />;
    return <div className="diff-pair" key={index}>
      <DiffCell line={row.before} side="before" html={oldHtml} />
      <DiffCell line={row.after} side="after" html={newHtml} />
    </div>;
  });
}

function TextDiff({ diff, layout }: { diff: GitDiff; layout: DiffLayout }) {
  const { t } = useI18n();
  const [limit, setLimit] = useState(rowsPerPage);
  const { sections, hasMore } = useMemo(() => visibleHunks(diff.hunks, layout, limit), [diff.hunks, layout, limit]);
  const language = detectHljsLanguage(diff.path, "");
  if (!sections.length) return <p className="main-message">{t("git.diff.empty")}</p>;
  return <>
    <div className="fp-overflow"><div className={`diff-lines diff-${layout} hljs`}>
      {sections.map(({ header, rows }, index) => <Fragment key={index}>
        <div className="diff-hunk">{header}</div>
        <TextHunk rows={rows} layout={layout} language={language} />
      </Fragment>)}
    </div></div>
    {hasMore && <div className="diff-more"><button className="fp-button" type="button"
      onClick={() => setLimit((current) => current + rowsPerPage)}>{t("git.diff.more")}</button></div>}
  </>;
}

function ImageSide({ label, path, src, size }: { label: string; path: string; src?: string; size?: number }) {
  const { locale, t } = useI18n();
  const [failed, setFailed] = useState<string>();
  return <figure className="diff-image-card">
    <figcaption><strong>{label}</strong>{src && <span>{formatBytes(size ?? 0, locale)}</span>}</figcaption>
    <div className="diff-image-stage fp-checkerboard">
      {src && failed !== src ? <img src={src} alt={`${label} · ${path}`} onError={() => setFailed(src)} /> :
        <span>{t(src ? "image.loadError" : "git.diff.noImage")}</span>}
    </div>
  </figure>;
}

function ImageDiff({ diff, revision }: { diff: GitDiff; revision: number }) {
  const { t } = useI18n();
  const beforePath = diff.oldPath || diff.path;
  const before = diff.status !== "A" && diff.status !== "?" && diff.oldRef
    ? rawFileUrl(beforePath, { rev: revision, gitRef: diff.oldRef }) : undefined;
  const after = diff.status !== "D" && (diff.newRef || diff.scope === "unstaged")
    ? rawFileUrl(diff.path, { rev: revision, gitRef: diff.newRef || undefined }) : undefined;
  return <div className="diff-images">
    <ImageSide label={t("git.diff.before")} path={beforePath} src={before} size={diff.oldSize} />
    <ImageSide label={t("git.diff.after")} path={diff.path} src={after} size={diff.newSize} />
  </div>;
}

export function DiffViewer({ path, oldPath, scope, refSha, revision, hasStaged, hasUnstaged,
  onScopeChange, onOpenFile, onOpenSnapshot }: DiffViewerProps) {
  const { locale, t } = useI18n();
  const [layout, setLayout] = useState<DiffLayout>(() => readPreference(layoutKey) === "split" ? "split" : "unified");
  const load = useCallback((signal: AbortSignal) => fetchGitDiff(path, { scope, ref: refSha, oldPath, signal }),
    [path, oldPath, scope, refSha, revision]);
  const { data: diff, error } = useResource(JSON.stringify([path, oldPath, scope, refSha]), load);
  if (error) return <p className="main-message" role="alert">{error}</p>;
  if (!diff) return <p className="main-message" role="status">{t("git.diff.loading")}</p>;
  const label = diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path;
  const text = !diff.isBinary && !diff.isImage;
  const snapshotRef = diff.ref || refSha;

  return <section className="viewer-canvas fp-viewer-canvas fp-panel" aria-label={t("mode.diff")}>
    <div className="fp-toolbar diff-toolbar">
      <GitStatusBadge status={diff.status} /><span className="diff-path truncate" title={label}>{label}</span>
      <span className="diff-additions" title={t("git.diff.additions")}>+{diff.additions}</span>
      <span className="diff-deletions" title={t("git.diff.deletions")}>-{diff.deletions}</span>
      <span className="fp-spacer" />
      {scope !== "commit" && hasStaged && hasUnstaged && <div className="segmented" role="group" aria-label={t("git.diff.scope")}>
        {(["unstaged", "staged"] as const).map((value) => <button type="button" key={value} aria-pressed={scope === value}
          disabled={!onScopeChange} onClick={() => onScopeChange?.(value)}>{t(`git.diff.${value}`)}</button>)}
      </div>}
      {text && <div className="segmented" role="group" aria-label={t("git.diff.layout")}>
        {(["unified", "split"] as const).map((value) => <button type="button" key={value} aria-pressed={layout === value}
          onClick={() => { setLayout(value); writePreference(layoutKey, value); }}>{t(`git.diff.${value}`)}</button>)}
      </div>}
      {scope === "commit" && diff.status !== "D" && snapshotRef && onOpenSnapshot &&
        <button className="fp-button" type="button" onClick={() => onOpenSnapshot(diff.path, snapshotRef)}>
          <ArrowUpRight size={14} aria-hidden />{t("git.diff.openSnapshot")}
        </button>}
      {scope !== "commit" && diff.status !== "D" && onOpenFile &&
        <button className="fp-button" type="button" onClick={() => onOpenFile(diff.path)}>
          <ArrowUpRight size={14} aria-hidden />{t("git.diff.openFile")}
        </button>}
    </div>
    {diff.truncated && <div className="fp-notice" role="status">{t("git.diff.truncated")}</div>}
    {diff.isImage ? <ImageDiff diff={diff} revision={revision} /> : diff.isBinary ? <div className="diff-binary">
      <FileDigit size={22} aria-hidden />
      <strong>{t("git.diff.binary")}</strong>
      <span>{diff.status === "A" || diff.status === "?" ? "—" : formatBytes(diff.oldSize ?? 0, locale)}
        {" → "}{diff.status === "D" ? "—" : formatBytes(diff.newSize ?? 0, locale)}</span>
    </div> : <TextDiff diff={diff} layout={layout} />}
  </section>;
}
