import { ArrowUpRight, ChevronDown, ChevronUp, FileDigit } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { fetchGitDiff, rawFileUrl } from "../../lib/api";
import { detectHljsLanguage, formatBytes } from "../../lib/fileTypes";
import { useI18n } from "../../lib/i18n";
import { readPreference, writePreference } from "../../lib/storage";
import { useResource } from "../../lib/useResource";
import type { DiffLayout, DiffScope, GitDiff, GitDiffHunk, GitDiffLine } from "../../types/api";
import { GitStatusBadge } from "../GitStatusBadge";
import { applyInlineDiffHtml, applyInlineDiffPlain, computeHunkInlineDiffs } from "./diffWords";
import type { TextRange } from "./diffWords";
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
  const sections: { header: string; lines: GitDiffLine[]; rows: DiffRow[] }[] = [];
  let count = 0;
  for (const hunk of hunks) {
    const rows: DiffRow[] = [];
    for (const row of diffRows(hunk.lines, layout)) {
      if (count === limit) return { sections, hasMore: true };
      if (!rows.length) sections.push({ header: hunk.header, lines: hunk.lines, rows });
      rows.push(row);
      count++;
    }
  }
  return { sections, hasMore: false };
}

function computeHunkStartRows(hunks: GitDiffHunk[], layout: DiffLayout): number[] {
  const starts: number[] = [];
  let total = 0;
  for (const hunk of hunks) {
    starts.push(total);
    for (const _row of diffRows(hunk.lines, layout)) {
      total++;
    }
  }
  return starts;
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

function renderCellHtml(line: GitDiffLine, html: string | undefined, ranges: readonly TextRange[] | undefined): string | undefined {
  if (!ranges?.length) return html;
  const cls = line.type === "add" ? "diff-word-add" : "diff-word-del";
  return html === undefined
    ? applyInlineDiffPlain(line.content, ranges, cls)
    : applyInlineDiffHtml(html, ranges, cls);
}

function DiffCell({ line, side, html, ranges }: {
  line?: GitDiffLine;
  side?: keyof DiffRow;
  html?: string;
  ranges?: readonly TextRange[];
}) {
  if (!line) return <div className="diff-cell diff-placeholder" aria-hidden />;
  const finalHtml = renderCellHtml(line, html, ranges);
  return <div className={`diff-cell diff-${line.type}`}>
    {side !== "after" && <span className="diff-number">{line.oldLine}</span>}
    {side !== "before" && <span className="diff-number">{line.newLine}</span>}
    <span className="diff-sign">{line.type === "add" ? "+" : line.type === "delete" ? "-" : " "}</span>
    {finalHtml === undefined ? <code>{line.content}</code> : <code dangerouslySetInnerHTML={{ __html: finalHtml }} />}
  </div>;
}

function TextHunk({ lines, rows, layout, language }: {
  lines: GitDiffLine[];
  rows: DiffRow[];
  layout: DiffLayout;
  language: string;
}) {
  const before = useMemo(() => highlightSide(rows, "before", language), [rows, language]);
  const after = useMemo(() => highlightSide(rows, "after", language), [rows, language]);
  const inlineDiffs = useMemo(() => computeHunkInlineDiffs(lines), [lines]);

  return rows.map((row, index) => {
    const oldHtml = row.before && before?.get(row.before);
    const newHtml = row.after && after?.get(row.after);
    if (layout === "unified") {
      const line = row.after ?? row.before;
      return <DiffCell key={index} line={line} html={newHtml ?? oldHtml} ranges={line && inlineDiffs.get(line)} />;
    }
    return <div className="diff-pair" key={index}>
      <DiffCell line={row.before} side="before" html={oldHtml} ranges={row.before && inlineDiffs.get(row.before)} />
      <DiffCell line={row.after} side="after" html={newHtml} ranges={row.after && inlineDiffs.get(row.after)} />
    </div>;
  });
}

function TextDiff({ diff, layout, limit, activeHunk, hunkRefs, onSelectHunk, onShowMore }: {
  diff: GitDiff;
  layout: DiffLayout;
  limit: number;
  activeHunk: number;
  hunkRefs: RefObject<(HTMLButtonElement | null)[]>;
  onSelectHunk: (index: number) => void;
  onShowMore: () => void;
}) {
  const { t } = useI18n();
  const { sections, hasMore } = useMemo(() => visibleHunks(diff.hunks, layout, limit), [diff.hunks, layout, limit]);
  const language = detectHljsLanguage(diff.path, "");
  if (!sections.length) return <p className="main-message">{t("git.diff.empty")}</p>;
  return <>
    <div className="fp-overflow"><div className={`diff-lines diff-${layout} hljs`}>
      {sections.map(({ header, lines, rows }, index) => <Fragment key={index}>
        <button
          type="button"
          ref={(el) => { hunkRefs.current[index] = el; }}
          className={`diff-hunk ${index === activeHunk ? "is-active" : ""}`}
          aria-current={index === activeHunk ? "location" : undefined}
          onClick={() => onSelectHunk(index)}
        >
          <span>{header}</span>
          {diff.hunks.length > 1 && <span className="diff-hunk-index">#{index + 1}</span>}
        </button>
        <TextHunk lines={lines} rows={rows} layout={layout} language={language} />
      </Fragment>)}
    </div></div>
    {hasMore && <div className="diff-more"><button className="fp-button" type="button"
      onClick={onShowMore}>{t("git.diff.more")}</button></div>}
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
  const targetKey = JSON.stringify([path, oldPath, scope, refSha]);
  const [hunkState, setHunkState] = useState<{ key: string; active: number; limit: number }>({
    key: targetKey,
    active: 0,
    limit: rowsPerPage,
  });
  const [scrollRequest, setScrollRequest] = useState<{ key: string; index: number; seq: number }>();
  const hunkRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const load = useCallback((signal: AbortSignal) => fetchGitDiff(path, { scope, ref: refSha, oldPath, signal }),
    [path, oldPath, scope, refSha, revision]);
  const { data: diff, error } = useResource(targetKey, load);

  const text = Boolean(diff && !diff.isBinary && !diff.isImage);
  const hunks = diff?.hunks ?? [];
  const hunkCount = text ? hunks.length : 0;
  const hunkStartRows = useMemo(
    () => (text ? computeHunkStartRows(hunks, layout) : []),
    [hunks, layout, text],
  );

  const activeHunk = hunkState.key === targetKey
    ? Math.min(hunkState.active, Math.max(0, hunkCount - 1))
    : 0;
  const limit = hunkState.key === targetKey ? hunkState.limit : rowsPerPage;

  const jumpToHunk = useCallback((nextIndex: number) => {
    if (hunkCount === 0) return;
    const clamped = ((nextIndex % hunkCount) + hunkCount) % hunkCount;
    const neededRow = hunkStartRows[clamped] ?? 0;
    setHunkState((prev) => {
      const currentLimit = prev.key === targetKey ? prev.limit : rowsPerPage;
      const nextLimit = neededRow >= currentLimit ? neededRow + rowsPerPage : currentLimit;
      return { key: targetKey, active: clamped, limit: nextLimit };
    });
    setScrollRequest((prev) => ({ key: targetKey, index: clamped, seq: (prev?.seq ?? 0) + 1 }));
  }, [hunkCount, hunkStartRows, targetKey]);

  useEffect(() => {
    if (!scrollRequest || scrollRequest.key !== targetKey) return;
    const el = hunkRefs.current[scrollRequest.index];
    el?.scrollIntoView({ behavior: "smooth", block: "start", inline: "nearest" });
  }, [scrollRequest, limit, targetKey]);

  useEffect(() => {
    if (!text || hunkCount === 0) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.isComposing || event.defaultPrevented) return;
      if (event.target instanceof HTMLElement && (
        event.target.isContentEditable || Boolean(event.target.closest("input, textarea, select, [role='textbox']"))
      )) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        jumpToHunk(activeHunk + 1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        jumpToHunk(activeHunk - 1);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeHunk, hunkCount, jumpToHunk, text]);

  if (error) return <p className="main-message" role="alert">{error}</p>;
  if (!diff) return <p className="main-message" role="status">{t("git.diff.loading")}</p>;
  const label = diff.oldPath ? `${diff.oldPath} → ${diff.path}` : diff.path;
  const snapshotRef = diff.ref || refSha;
  const altKey = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌥" : "Alt+";

  return <section className="viewer-canvas fp-viewer-canvas fp-panel" aria-label={t("mode.diff")}>
    <div className="fp-toolbar diff-toolbar">
      <GitStatusBadge status={diff.status} /><span className="diff-path truncate" title={label}>{label}</span>
      <span className="diff-additions" title={t("git.diff.additions")}>+{diff.additions}</span>
      <span className="diff-deletions" title={t("git.diff.deletions")}>-{diff.deletions}</span>
      <span className="fp-spacer" />
      {text && hunkCount > 0 && (
        <div className="diff-hunk-nav" role="group" aria-label={t("git.diff.hunkNav")}>
          <button
            type="button"
            className="diff-hunk-btn"
            disabled={hunkCount <= 1}
            title={t("git.diff.prevHunk", { shortcut: `${altKey}↑` })}
            aria-label={t("git.diff.prevHunk", { shortcut: `${altKey}↑` })}
            onClick={() => jumpToHunk(activeHunk - 1)}
          >
            <ChevronUp size={14} aria-hidden />
          </button>
          <span className="diff-hunk-count" aria-live="polite">
            {activeHunk + 1} / {hunkCount}
          </span>
          <button
            type="button"
            className="diff-hunk-btn"
            disabled={hunkCount <= 1}
            title={t("git.diff.nextHunk", { shortcut: `${altKey}↓` })}
            aria-label={t("git.diff.nextHunk", { shortcut: `${altKey}↓` })}
            onClick={() => jumpToHunk(activeHunk + 1)}
          >
            <ChevronDown size={14} aria-hidden />
          </button>
        </div>
      )}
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
    </div> : <TextDiff
      diff={diff}
      layout={layout}
      limit={limit}
      activeHunk={activeHunk}
      hunkRefs={hunkRefs}
      onSelectHunk={(index) => setHunkState((prev) => ({
        key: targetKey,
        active: index,
        limit: prev.key === targetKey ? prev.limit : rowsPerPage,
      }))}
      onShowMore={() => setHunkState((prev) => ({
        key: targetKey,
        active: prev.key === targetKey ? prev.active : 0,
        limit: (prev.key === targetKey ? prev.limit : rowsPerPage) + rowsPerPage,
      }))}
    />}
  </section>;
}
