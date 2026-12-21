import { ArrowUpRight, ChevronDown, ChevronUp, GitCommitHorizontal, Map as MapIcon, WrapText, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchGitBlame, fetchGitDiff } from "../../lib/api";
import { detectHljsLanguage, formatDateTime, formatRelativeTime } from "../../lib/fileTypes";
import { useI18n } from "../../lib/i18n";
import { useSettings } from "../../lib/settings";
import { readPreference, writePreference } from "../../lib/storage";
import { useResource } from "../../lib/useResource";
import type { TocHeading } from "../../types/api";
import { CodeMinimap } from "./CodeMinimap";
import { applyInlineDiffHtml, applyInlineDiffPlain, computeInlineDiff } from "./diffWords";
import type { TextRange } from "./diffWords";
import { highlight, highlightedLines } from "./highlight";
import { TruncationNotice, ViewerSearch, isEditing } from "./shared";
import type { TextViewerProps } from "./shared";
import { buildSourceChanges } from "./sourceChanges";
import type { SourceChangeBlock } from "./sourceChanges";

export interface SourceHeading extends TocHeading {
  line: number;
}

const minimapKey = "fp-code-minimap";

function markedCode(line: string, matches?: RegExpMatchArray[]) {
  let offset = 0;
  const parts = matches?.map((match) => {
    const start = match.index ?? 0;
    const before = line.slice(offset, start);
    offset = start + match[0].length;
    return <span key={start}>{before}<mark>{match[0]}</mark></span>;
  });
  return <code>{parts}{line.slice(offset)}</code>;
}

function highlightBlock(lines: readonly string[], language: string): string[] | undefined {
  if (!lines.length || language === "plaintext") return undefined;
  const source = lines.join("\n");
  if (!source || source.length > 50_000) return undefined;
  return highlightedLines(highlight(source, language).html);
}

function renderPeekCode(text: string, html: string | undefined, ranges: readonly TextRange[], wordClass: string) {
  if (!ranges.length) {
    return html === undefined ? <code>{text}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />;
  }
  const merged = html === undefined
    ? applyInlineDiffPlain(text, ranges, wordClass)
    : applyInlineDiffHtml(html, ranges, wordClass);
  return <code dangerouslySetInnerHTML={{ __html: merged }} />;
}

function InlineChangePeek({ block, language, onClose, onOpenDiff }: {
  block: SourceChangeBlock;
  language: string;
  onClose: () => void;
  onOpenDiff?: () => void;
}) {
  const { t } = useI18n();
  const titleKey = block.kind === "del"
    ? "code.git.peekDeleted"
    : block.kind === "mod"
      ? "code.git.peekModified"
      : "code.git.peekAdded";

  const { removedHtml, addedHtml, removedRanges, addedRanges } = useMemo(() => {
    const rHtml = highlightBlock(block.removedLines, language);
    const aHtml = highlightBlock(block.addedLines, language);
    const pairCount = Math.min(block.removedLines.length, block.addedLines.length);
    const rRanges: TextRange[][] = block.removedLines.map(() => []);
    const aRanges: TextRange[][] = block.addedLines.map(() => []);
    for (let i = 0; i < pairCount; i++) {
      const { oldRanges, newRanges } = computeInlineDiff(block.removedLines[i], block.addedLines[i]);
      rRanges[i] = oldRanges;
      aRanges[i] = newRanges;
    }
    return { removedHtml: rHtml, addedHtml: aHtml, removedRanges: rRanges, addedRanges: aRanges };
  }, [block.addedLines, block.removedLines, language]);

  return (
    <div className={`fp-code-peek is-${block.kind}`} role="region" aria-label={t(titleKey, { index: block.id + 1 })}>
      <div className="fp-code-peek-header">
        <span className="fp-code-peek-title">
          <span>{t(titleKey, { index: block.id + 1, count: block.removedLines.length || block.addedLines.length })}</span>
          <span className="fp-code-peek-stats">
            {block.addedLines.length > 0 && <span className="diff-additions">+{block.addedLines.length}</span>}
            {block.removedLines.length > 0 && <span className="diff-deletions">-{block.removedLines.length}</span>}
          </span>
        </span>
        <div className="fp-code-peek-actions">
          {onOpenDiff && (
            <button type="button" className="fp-code-peek-btn" onClick={onOpenDiff}>
              <ArrowUpRight size={12} aria-hidden /> {t("code.git.openFullDiff")}
            </button>
          )}
          <button type="button" className="fp-code-peek-btn" aria-label={t("code.git.closePeek")} onClick={onClose}>
            <X size={13} aria-hidden />
          </button>
        </div>
      </div>
      <div className="fp-code-peek-lines hljs">
        {block.removedLines.map((text, idx) => (
          <div key={`del-${idx}`} className="fp-code-peek-line diff-delete">
            <span className="diff-number">{block.oldStartLine !== undefined ? block.oldStartLine + idx : ""}</span>
            <span className="diff-number" />
            <span className="diff-sign" aria-hidden>-</span>
            {renderPeekCode(text, removedHtml?.[idx], removedRanges[idx], "diff-word-del")}
          </div>
        ))}
        {block.addedLines.map((text, idx) => (
          <div key={`add-${idx}`} className="fp-code-peek-line diff-add">
            <span className="diff-number" />
            <span className="diff-number">{block.startLine + idx}</span>
            <span className="diff-sign" aria-hidden>+</span>
            {renderPeekCode(text, addedHtml?.[idx], addedRanges[idx], "diff-word-add")}
          </div>
        ))}
      </div>
    </div>
  );
}

export function CodeViewer({ content, meta, language, headings, ...controls }: TextViewerProps & {
  language?: string;
  headings?: readonly SourceHeading[];
}) {
  const { settings } = useSettings();
  const { locale, t } = useI18n();
  const [wrap, setWrap] = useState(settings.codeWordWrap);
  const [minimapOpen, setMinimapOpen] = useState(() => readPreference(minimapKey) !== "0");
  const [query, setQuery] = useState("");
  const [blameOpen, setBlameOpen] = useState(false);
  const [activeChange, setActiveChange] = useState(0);
  const [peekBlockId, setPeekBlockId] = useState<number | null>(null);

  const { gitEnabled, gitRef, hasGitDiff, gitOldPath, onOpenCommit, onOpenDiff } = controls;
  const canBlame = gitEnabled && gitRef !== "INDEX";
  const blameRevision = controls.gitRevision ?? controls.revision;
  const loadBlame = useCallback((signal: AbortSignal) => {
    void blameRevision;
    return fetchGitBlame(meta.path, { ref: gitRef, signal });
  }, [meta.path, gitRef, blameRevision]);
  const { data: blame, error: blameError, pending: blamePending } = useResource(
    blameOpen && canBlame ? JSON.stringify(["blame", meta.path, gitRef ?? ""]) : null, loadBlame,
  );

  const trackChanges = Boolean(gitEnabled && !gitRef && hasGitDiff);
  const diffRevision = controls.gitRevision ?? controls.revision;
  const loadHeadDiff = useCallback((signal: AbortSignal) => {
    void diffRevision;
    return fetchGitDiff(meta.path, { scope: "head", oldPath: gitOldPath, signal });
  }, [meta.path, gitOldPath, diffRevision]);
  const { data: headDiff } = useResource(
    trackChanges ? JSON.stringify(["head-diff", meta.path, gitOldPath ?? ""]) : null,
    loadHeadDiff,
  );
  const changes = useMemo(() => buildSourceChanges(trackChanges ? headDiff : undefined), [headDiff, trackChanges]);
  const changeCount = changes.blocks.length;
  const safeActiveChange = changeCount > 0 ? Math.min(activeChange, changeCount - 1) : 0;
  const activePeekId = peekBlockId !== null && peekBlockId < changeCount ? peekBlockId : null;

  const blameCells = useMemo(() => {
    if (!blame?.supported) return;
    return new Map(Object.values(blame.commits).map((commit) => {
      const title = `${commit.shortHash} · ${commit.summary}\n${commit.authorName} · ${formatDateTime(commit.authorDate, locale)}`;
      const className = `fp-blame-cell${commit.uncommitted ? " is-uncommitted" : ""}`;
      const label = commit.uncommitted ? t("git.blame.uncommitted") : <>
        <span className="fp-blame-hash">{commit.shortHash}</span>
        <span className="fp-blame-author truncate">{commit.authorName}</span>
        <time dateTime={commit.authorDate}>{formatRelativeTime(commit.authorDate, locale)}</time>
      </>;
      function cell(first: boolean) {
        return !commit.uncommitted && onOpenCommit
          ? <button type="button" className={className} title={title} aria-label={title} tabIndex={first ? 0 : -1}
              onClick={() => onOpenCommit(commit.hash)}>{first && label}</button>
          : <span className={className} title={title}>{first && label}</span>;
      }
      return [commit.hash, { first: cell(true), continued: cell(false) }];
    }));
  }, [blame, locale, onOpenCommit, t]);

  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setWrap(settings.codeWordWrap);
  }, [settings.codeWordWrap]);

  const showLineNumbers = settings.codeLineNumbers;
  const source = content.content.replace(/\r\n?/g, "\n");
  const sourceLines = useMemo(() => (source ? source.split("\n") : []), [source]);
  const detected = language ?? detectHljsLanguage(meta.path, meta.ext);
  const syntax = useMemo(() => {
    const result = highlight(source, detected);
    return { language: result.language, lines: highlightedLines(result.html) };
  }, [source, detected]);
  const anchorIds = useMemo(() => new Map(headings?.map(({ line, id }) => [line, id])), [headings]);
  const matches = useMemo(() => {
    if (!query) return { lines: new Map<number, RegExpMatchArray[]>(), count: 0 };
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    const lines = new Map<number, RegExpMatchArray[]>();
    let count = 0;
    sourceLines.forEach((line, index) => {
      const found = [...line.matchAll(pattern)];
      if (found.length) lines.set(index, found);
      count += found.length;
    });
    return { lines, count };
  }, [sourceLines, query]);
  const matchLineSet = useMemo(() => new Set(matches.lines.keys()), [matches.lines]);

  const jumpToChange = useCallback((nextIndex: number) => {
    if (changeCount === 0) return;
    const clamped = ((nextIndex % changeCount) + changeCount) % changeCount;
    setActiveChange(clamped);
    const targetLine = changes.blocks[clamped].startLine - 1;
    bodyRef.current?.querySelector<HTMLElement>(`[data-code-line="${targetLine}"]`)
      ?.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
  }, [changeCount, changes.blocks]);

  const togglePeek = useCallback((blockId: number) => {
    setActiveChange(blockId);
    setPeekBlockId((current) => (current === blockId ? null : blockId));
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        if (document.querySelector("dialog[open]") || (isEditing(event.target) && event.target !== searchRef.current)) return;
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (event.key === "Escape" && activePeekId !== null && !isEditing(event.target)) {
        event.preventDefault();
        setPeekBlockId(null);
        return;
      }
      if (changeCount > 0 && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && !isEditing(event.target)) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          jumpToChange(safeActiveChange + 1);
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          jumpToChange(safeActiveChange - 1);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activePeekId, changeCount, jumpToChange, safeActiveChange]);

  const nativeHighlight = typeof Highlight !== "undefined" && Boolean(CSS.highlights);
  const fallbackMatches = !nativeHighlight && query ? matches.lines : undefined;
  const hasChanges = changeCount > 0;

  const rows = useMemo(() => {
    const plain = fallbackMatches ? sourceLines : undefined;
    const activePeek = activePeekId !== null ? changes.blocks[activePeekId] : undefined;

    return syntax.lines.map((html, index) => {
      const lineNum = index + 1;
      const hash = blame?.lines[index];
      const first = Boolean(hash && hash !== blame?.lines[index - 1]);
      const cell = hash && blameCells?.get(hash);
      const lineChange = changes.lineKind.get(lineNum);
      const delAfterId = changes.deleteAfter.get(lineNum);
      const delBeforeId = changes.deleteBefore.get(lineNum);

      const lineClass = [
        "fp-code-line",
        first && index > 0 ? "is-blame-start" : "",
        lineChange ? `is-git-${lineChange.kind}` : "",
      ].filter(Boolean).join(" ");

      const gutterIndicators = (
        <>
          {lineChange && (
            <button
              type="button"
              className={`fp-git-bar is-${lineChange.kind}`}
              title={t(lineChange.kind === "add" ? "code.git.gutterAdd" : "code.git.gutterMod")}
              aria-label={t(lineChange.kind === "add" ? "code.git.gutterAdd" : "code.git.gutterMod")}
              aria-expanded={activePeekId === lineChange.blockId}
              onClick={() => togglePeek(lineChange.blockId)}
            />
          )}
          {delBeforeId !== undefined && (
            <button
              type="button"
              className="fp-git-del is-before"
              title={t("code.git.gutterDel")}
              aria-label={t("code.git.gutterDel")}
              aria-expanded={activePeekId === delBeforeId}
              onClick={() => togglePeek(delBeforeId)}
            />
          )}
          {delAfterId !== undefined && (
            <button
              type="button"
              className="fp-git-del is-after"
              title={t("code.git.gutterDel")}
              aria-label={t("code.git.gutterDel")}
              aria-expanded={activePeekId === delAfterId}
              onClick={() => togglePeek(delAfterId)}
            />
          )}
        </>
      );

      const showPeekBefore = activePeek?.beforeFirstLine && lineNum === 1;
      const showPeekAfter = activePeek && !activePeek.beforeFirstLine && activePeek.endLine === lineNum;

      return (
        <Fragment key={index}>
          {showPeekBefore && (
            <InlineChangePeek block={activePeek} language={syntax.language} onClose={() => setPeekBlockId(null)} onOpenDiff={onOpenDiff} />
          )}
          <div className={lineClass} id={anchorIds.get(lineNum)} data-code-line={index}>
            {blameCells && (cell ? (first ? cell.first : cell.continued) : <span className="fp-blame-cell" aria-hidden />)}
            {showLineNumbers ? (
              <span className="fp-line-number select-none">
                <span aria-hidden>{lineNum}</span>
                {gutterIndicators}
              </span>
            ) : hasChanges ? (
              <span className="fp-gutter-slim select-none">{gutterIndicators}</span>
            ) : null}
            {/* Native find ranges are relative to the last child of each line. */}
            {plain ? markedCode(plain[index], fallbackMatches?.get(index)) : <code dangerouslySetInnerHTML={{ __html: html }} />}
          </div>
          {showPeekAfter && (
            <InlineChangePeek block={activePeek} language={syntax.language} onClose={() => setPeekBlockId(null)} onOpenDiff={onOpenDiff} />
          )}
        </Fragment>
      );
    });
  }, [activePeekId, anchorIds, blame, blameCells, changes, fallbackMatches, hasChanges, onOpenDiff, showLineNumbers, sourceLines, syntax, t, togglePeek]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !matches.count || typeof Highlight === "undefined" || !CSS.highlights) return;
    const lineNodes = body.querySelectorAll<HTMLElement>("[data-code-line]");
    const results = new Highlight();
    for (const [line, found] of matches.lines) {
      const codeEl = lineNodes[line]?.lastElementChild;
      if (!codeEl) continue;
      const code: Element = codeEl;
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      let offset = 0;
      function locate(index: number): [Node, number] {
        while (node && offset + (node.textContent?.length ?? 0) < index) {
          offset += node.textContent?.length ?? 0;
          node = walker.nextNode();
        }
        return [node ?? code, index - offset];
      }
      for (const match of found) {
        const start = match.index ?? 0;
        const range = new Range();
        range.setStart(...locate(start));
        range.setEnd(...locate(start + match[0].length));
        results.add(range);
      }
    }
    CSS.highlights.set("fp-code-find", results);
    return () => { CSS.highlights.delete("fp-code-find"); };
  }, [matches, rows]);

  const reason = blame?.reason;
  const altKey = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌥" : "Alt+";

  return <section className="fp-panel fp-code" aria-label={t("code.label")}>
    <div className="fp-toolbar" data-no-print="true">
      <ViewerSearch ref={searchRef} aria-label={t("code.findLabel")} placeholder={t("code.findPlaceholder")} value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.stopPropagation();
            setQuery("");
          }
          if (event.key === "Enter" && matches.count) {
            const index = matches.lines.keys().next().value ?? 0;
            bodyRef.current?.querySelector<HTMLElement>(`[data-code-line="${index}"]`)?.scrollIntoView({ block: "center" });
          }
        }} />
      {query && <span className="fp-stat" role="status">
        {t(matches.count === 1 ? "code.matchOne" : "code.matchMany", { count: matches.count.toLocaleString(locale) })}
      </span>}
      <span className="fp-spacer" />
      {hasChanges && (
        <div className="diff-hunk-nav" role="group" aria-label={t("code.git.changeNav")}>
          <button
            type="button"
            className="diff-hunk-btn"
            disabled={changeCount <= 1}
            title={t("code.git.prevChange", { shortcut: `${altKey}↑` })}
            aria-label={t("code.git.prevChange", { shortcut: `${altKey}↑` })}
            onClick={() => jumpToChange(safeActiveChange - 1)}
          >
            <ChevronUp size={14} aria-hidden />
          </button>
          <span className="diff-hunk-count" aria-live="polite">
            {safeActiveChange + 1} / {changeCount}
          </span>
          <button
            type="button"
            className="diff-hunk-btn"
            disabled={changeCount <= 1}
            title={t("code.git.nextChange", { shortcut: `${altKey}↓` })}
            aria-label={t("code.git.nextChange", { shortcut: `${altKey}↓` })}
            onClick={() => jumpToChange(safeActiveChange + 1)}
          >
            <ChevronDown size={14} aria-hidden />
          </button>
        </div>
      )}
      {gitEnabled && <button className="fp-button" type="button" aria-pressed={blameOpen && canBlame}
        disabled={!canBlame} title={canBlame ? undefined : t("git.blame.index")} onClick={() => setBlameOpen(!blameOpen)}>
        <GitCommitHorizontal size={14} aria-hidden /> {t("git.blame.toggle")}
      </button>}
      <button
        className="fp-button"
        type="button"
        aria-pressed={minimapOpen}
        title={t("code.minimap")}
        onClick={() => {
          const next = !minimapOpen;
          setMinimapOpen(next);
          writePreference(minimapKey, next ? "1" : "0");
        }}
      >
        <MapIcon size={14} aria-hidden /> {t("code.minimap")}
      </button>
      <button className="fp-button" type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
        <WrapText size={14} aria-hidden /> {t("code.wrap")}
      </button>
    </div>
    {content.truncated && <TruncationNotice meta={meta} {...controls} />}
    {blamePending && !blame && <p className="fp-notice" role="status">{t("git.blame.loading")}</p>}
    {blameError && <p className="fp-notice fp-error" role="alert">{blameError}</p>}
    {blame?.supported === false && <p className="fp-notice" role="status">
      {t(reason === "binary" || reason === "too_large" || reason === "untracked" ? `git.blame.${reason}` : "git.blame.unsupported")}
    </p>}
    {source ? (
      <div className="fp-code-stage">
        <div className="fp-overflow">
          <div
            className={[
              "fp-code-body hljs",
              wrap ? "fp-code-wrap" : "",
              showLineNumbers ? "" : "fp-code-no-numbers",
              !showLineNumbers && hasChanges ? "fp-code-slim-gutter" : "",
              blameCells ? "fp-code-blame" : "",
              minimapOpen ? "has-minimap" : "",
            ].filter(Boolean).join(" ")}
            ref={bodyRef}
          >
            {rows}
          </div>
        </div>
        {minimapOpen && (
          <CodeMinimap lines={sourceLines} changes={changes} matchLines={matchLineSet} bodyRef={bodyRef} />
        )}
      </div>
    ) : <p className="main-message">{t("viewer.emptyFile")}</p>}
  </section>;
}
