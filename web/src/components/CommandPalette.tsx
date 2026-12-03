import { ArrowDown, ArrowUp, CornerDownLeft, Search } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { searchFiles } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { useResource } from "../lib/useResource";
import { FileIcon } from "./FileIcon";

interface PaletteProps {
  hidden: boolean;
  ignoreNoise: boolean;
  onClose: () => void;
  onSelect: (path: string) => void;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pieces = escaped ? text.split(new RegExp(`(${escaped})`, "iu")) : [text];
  return pieces.map((piece, index) => index % 2 ? <mark key={index}>{piece}</mark> : piece);
}

export function CommandPalette({ hidden, ignoreNoise, onClose, onSelect }: PaletteProps) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const trimmed = query.trim();
  const ready = Boolean(trimmed) && trimmed === debounced;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    inputRef.current?.focus();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(trimmed), 160);
    return () => window.clearTimeout(timer);
  }, [trimmed]);

  const load = useCallback(
    (signal: AbortSignal) => searchFiles(debounced, hidden, 100, signal, ignoreNoise),
    [debounced, hidden, ignoreNoise],
  );
  const { data, error, pending } = useResource(ready ? JSON.stringify([debounced, hidden, ignoreNoise]) : null, load);
  const items = (data?.items ?? []).filter((entry) => !entry.isDir);
  const highlighted = Math.min(activeIndex, items.length - 1);

  useEffect(() => {
    if (highlighted >= 0) resultsRef.current?.children[highlighted]?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  function handleKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!items.length) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((highlighted + delta + items.length) % items.length);
    }
    if (event.key === "Enter" && highlighted >= 0) {
      event.preventDefault();
      onSelect(items[highlighted].path);
    }
  }

  return (
    <dialog
      ref={dialogRef} className="palette-dialog" aria-label={t("palette.label")} data-no-print="true"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="palette-panel">
        <div className="palette-input">
          <Search size={20} aria-hidden />
          <input
            ref={inputRef} aria-label={t("palette.placeholder")} placeholder={t("palette.placeholder")}
            role="combobox" aria-autocomplete="list" aria-controls="fp-search-results"
            aria-expanded={items.length > 0} aria-activedescendant={highlighted >= 0 ? `fp-search-${highlighted}` : undefined}
            value={query} onKeyDown={handleKeys}
            onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
          />
          <button type="button" className="key-button" aria-label={t("palette.close")} onClick={onClose}><kbd>Esc</kbd></button>
        </div>
        <div className="palette-results">
          {items.length === 0 && (
            <p className="palette-message" role="status">
              {!trimmed ? t("palette.hint")
                : error ?? (!ready || pending ? t("palette.searching") : t("palette.empty"))}
            </p>
          )}
          <ul ref={resultsRef} id="fp-search-results" role="listbox" aria-label={t("palette.resultsLabel")}>
            {items.map((entry, index) => (
              <li
                key={entry.path} id={`fp-search-${index}`} role="option"
                aria-selected={highlighted === index} className="palette-result"
                onMouseMove={() => setActiveIndex(index)} onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(entry.path)}
              >
                <FileIcon entry={entry} size={18} />
                <span className="palette-result-label">
                  <span className="truncate"><Highlight text={entry.name} query={trimmed} /></span>
                  {entry.path !== entry.name && <small className="truncate"><Highlight text={entry.path} query={trimmed} /></small>}
                </span>
                {highlighted === index && <CornerDownLeft size={15} aria-hidden />}
              </li>
            ))}
          </ul>
        </div>
        <div className="palette-footer" aria-hidden>
          <span><kbd><ArrowUp size={11} /></kbd><kbd><ArrowDown size={11} /></kbd> {t("palette.navigate")}</span>
          <span><kbd><CornerDownLeft size={11} /></kbd> {t("palette.open")}</span>
        </div>
      </div>
    </dialog>
  );
}
