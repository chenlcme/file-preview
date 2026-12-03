import { WrapText } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { detectHljsLanguage } from "../../lib/fileTypes";
import { useI18n } from "../../lib/i18n";
import { useSettings } from "../../lib/settings";
import type { TocHeading } from "../../types/api";
import { highlight, highlightedLines } from "./highlight";
import { TruncationNotice, ViewerSearch, isEditing } from "./shared";
import type { TextViewerProps } from "./shared";

export interface SourceHeading extends TocHeading {
  line: number;
}

export function CodeViewer({ content, meta, language, headings, ...controls }: TextViewerProps & {
  language?: string;
  headings?: readonly SourceHeading[];
}) {
  const { settings } = useSettings();
  const { locale, t } = useI18n();
  const [wrap, setWrap] = useState(settings.codeWordWrap);
  const [query, setQuery] = useState("");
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
  }, [matches, syntax]);

  const nativeHighlight = typeof Highlight !== "undefined" && Boolean(CSS.highlights);
  const rows = useMemo(() => syntax.lines.map((html, index) => (
    <div className="fp-code-line" id={anchorIds.get(index + 1)} key={index}>
      {showLineNumbers && <span className="fp-line-number select-none" aria-hidden>{index + 1}</span>}
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  )), [anchorIds, showLineNumbers, syntax]);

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
      <button className="fp-button" type="button" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
        <WrapText size={14} aria-hidden /> {t("code.wrap")}
      </button>
    </div>
    {content.truncated && <TruncationNotice meta={meta} {...controls} />}
    {source ? <div className="fp-overflow">
      <div className={`fp-code-body hljs ${wrap ? "fp-code-wrap" : ""} ${showLineNumbers ? "" : "fp-code-no-numbers"}`} ref={bodyRef}>
        {nativeHighlight || !query ? rows : source.split("\n").map((line, index) => {
          let offset = 0;
          return <div className="fp-code-line" id={anchorIds.get(index + 1)} key={index}>
            {showLineNumbers && <span className="fp-line-number select-none" aria-hidden>{index + 1}</span>}
            <code>{matches.lines.get(index)?.map((match) => {
              const start = match.index ?? 0;
              const before = line.slice(offset, start);
              offset = start + match[0].length;
              return <span key={start}>{before}<mark>{match[0]}</mark></span>;
            })}{line.slice(offset)}</code>
          </div>;
        })}
      </div>
    </div> : <p className="main-message">{t("viewer.emptyFile")}</p>}
  </section>;
}
