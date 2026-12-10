import { GitCommitHorizontal, WrapText } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchGitBlame } from "../../lib/api";
import { detectHljsLanguage, formatDateTime, formatRelativeTime } from "../../lib/fileTypes";
import { useI18n } from "../../lib/i18n";
import { useSettings } from "../../lib/settings";
import { useResource } from "../../lib/useResource";
import type { TocHeading } from "../../types/api";
import { highlight, highlightedLines } from "./highlight";
import { TruncationNotice, ViewerSearch, isEditing } from "./shared";
import type { TextViewerProps } from "./shared";

export interface SourceHeading extends TocHeading {
  line: number;
}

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

export function CodeViewer({ content, meta, language, headings, ...controls }: TextViewerProps & {
  language?: string;
  headings?: readonly SourceHeading[];
}) {
  const { settings } = useSettings();
  const { locale, t } = useI18n();
  const [wrap, setWrap] = useState(settings.codeWordWrap);
  const [query, setQuery] = useState("");
  const [blameOpen, setBlameOpen] = useState(false);
  const { gitEnabled, gitRef, onOpenCommit } = controls;
  const canBlame = gitEnabled && gitRef !== "INDEX";
  const blameRevision = controls.gitRevision ?? controls.revision;
  const loadBlame = useCallback((signal: AbortSignal) => {
    void blameRevision;
    return fetchGitBlame(meta.path, { ref: gitRef, signal });
  }, [meta.path, gitRef, blameRevision]);
  const { data: blame, error: blameError, pending: blamePending } = useResource(
    blameOpen && canBlame ? JSON.stringify(["blame", meta.path, gitRef ?? ""]) : null, loadBlame,
  );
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
    source.split("\n").forEach((line, index) => {
      const found = [...line.matchAll(pattern)];
      if (found.length) lines.set(index, found);
      count += found.length;
    });
    return { lines, count };
  }, [source, query]);

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "f" ||
        document.querySelector("dialog[open]") || (isEditing(event.target) && event.target !== searchRef.current)) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    }
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  const nativeHighlight = typeof Highlight !== "undefined" && Boolean(CSS.highlights);
  const fallbackMatches = !nativeHighlight && query ? matches.lines : undefined;
  const rows = useMemo(() => {
    const plain = fallbackMatches && source.split("\n");
    return syntax.lines.map((html, index) => {
      const hash = blame?.lines[index];
      const first = Boolean(hash && hash !== blame?.lines[index - 1]);
      const cell = hash && blameCells?.get(hash);
      return <div className={`fp-code-line${first && index > 0 ? " is-blame-start" : ""}`} id={anchorIds.get(index + 1)} key={index}>
        {blameCells && (cell ? (first ? cell.first : cell.continued) : <span className="fp-blame-cell" aria-hidden />)}
        {showLineNumbers && <span className="fp-line-number select-none" aria-hidden>{index + 1}</span>}
        {/* Native find ranges are relative to the last child of each line. */}
        {plain ? markedCode(plain[index], fallbackMatches?.get(index)) : <code dangerouslySetInnerHTML={{ __html: html }} />}
      </div>;
    });
  }, [anchorIds, blame, blameCells, fallbackMatches, showLineNumbers, source, syntax]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !matches.count || typeof Highlight === "undefined" || !CSS.highlights) return;
    const results = new Highlight();
    for (const [line, found] of matches.lines) {
      const code = body.children[line].lastElementChild!;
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
            bodyRef.current?.children[index].scrollIntoView({ block: "center" });
          }
        }} />
      {query && <span className="fp-stat" role="status">
        {t(matches.count === 1 ? "code.matchOne" : "code.matchMany", { count: matches.count.toLocaleString(locale) })}
      </span>}
      <span className="fp-spacer" />
      {gitEnabled && <button className="fp-button" type="button" aria-pressed={blameOpen && canBlame}
        disabled={!canBlame} title={canBlame ? undefined : t("git.blame.index")} onClick={() => setBlameOpen(!blameOpen)}>
        <GitCommitHorizontal size={14} aria-hidden /> {t("git.blame.toggle")}
      </button>}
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
    {source ? <div className="fp-overflow">
      <div className={`fp-code-body hljs ${wrap ? "fp-code-wrap" : ""} ${showLineNumbers ? "" : "fp-code-no-numbers"} ${blameCells ? "fp-code-blame" : ""}`} ref={bodyRef}>
        {rows}
      </div>
    </div> : <p className="main-message">{t("viewer.emptyFile")}</p>}
  </section>;
}
