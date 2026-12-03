import { ArrowLeft, Check, ChevronDown, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fetchTree } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { useResource } from "../lib/useResource";
import type { AppConfig, FileEntry, FileMeta } from "../types/api";
import { FileIcon } from "./FileIcon";

interface BreadcrumbNavProps {
  config: AppConfig;
  contextPath: string;
  activeMeta?: FileMeta;
  hidden: boolean;
  ignoreNoise: boolean;
  treeRevision: number;
  onSelect: (path: string) => void;
}

interface OpenMenu {
  key: string;
  browsePath: string;
  left: number;
  top: number;
}

function parentDir(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

export function BreadcrumbNav({
  config,
  contextPath,
  activeMeta,
  hidden,
  ignoreNoise,
  treeRevision,
  onSelect,
}: BreadcrumbNavProps) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const popoverRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const segments = contextPath ? contextPath.split("/") : [];
  const activeFilePath = activeMeta && !activeMeta.isDir ? activeMeta.path : "";
  const isFileLeaf = Boolean(activeFilePath) && segments.length > 0;

  const load = useCallback(
    (signal: AbortSignal) => fetchTree(menu?.browsePath ?? "", hidden, signal, ignoreNoise),
    [menu?.browsePath, hidden, ignoreNoise, treeRevision],
  );
  const { data, error, pending } = useResource(
    menu ? JSON.stringify(["crumb", menu.browsePath, hidden, ignoreNoise]) : null,
    load,
  );
  const entries = data?.entries ?? [];

  useEffect(() => {
    if (!entries.length || !menu) return;
    const matchIndex = entries.findIndex((entry) =>
      entry.path === activeFilePath || (contextPath && (contextPath === entry.path || contextPath.startsWith(`${entry.path}/`))),
    );
    setActiveIndex(matchIndex >= 0 ? matchIndex : 0);
  }, [entries, menu?.browsePath, activeFilePath, contextPath]);

  useEffect(() => {
    if (!menu) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (popoverRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest(`[data-crumb-key="${menu?.key}"]`)) return;
      setMenu(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (!menu) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setMenu(null);
      } else if (event.key === "ArrowDown" && entries.length) {
        event.preventDefault();
        setActiveIndex((i) => (i + 1) % entries.length);
      } else if (event.key === "ArrowUp" && entries.length) {
        event.preventDefault();
        setActiveIndex((i) => (i - 1 + entries.length) % entries.length);
      } else if (event.key === "Backspace" && menu.browsePath) {
        event.preventDefault();
        setMenu({ ...menu, browsePath: parentDir(menu.browsePath) });
      } else if (event.key === "Enter" && entries[activeIndex]) {
        event.preventDefault();
        const chosen = entries[activeIndex];
        if (chosen.isDir) {
          setMenu({ ...menu, browsePath: chosen.path });
        } else {
          setMenu(null);
          onSelect(chosen.path);
        }
      }
    }
    function onResize() {
      setMenu(null);
    }
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [menu, entries, activeIndex, onSelect]);

  useEffect(() => {
    listRef.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function openForSegment(key: string, browsePath: string, button: HTMLButtonElement) {
    if (menu?.key === key) {
      setMenu(null);
      return;
    }
    const rect = button.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - 300);
    setMenu({
      key,
      browsePath,
      left: Math.min(Math.max(8, rect.left), maxLeft),
      top: rect.bottom + 6,
    });
  }

  function pickEntry(entry: FileEntry) {
    if (entry.isDir) {
      setMenu((current) => (current ? { ...current, browsePath: entry.path } : null));
      return;
    }
    setMenu(null);
    onSelect(entry.path);
  }

  return (
    <>
      <nav className="breadcrumbs" aria-label={t("breadcrumb.label")}>
        <button
          className={`crumb crumb-trigger ${menu?.key === "root" ? "is-open" : ""}`}
          type="button"
          data-crumb-key="root"
          title={config.rootName}
          aria-expanded={menu?.key === "root"}
          aria-haspopup="menu"
          onClick={(event) => openForSegment("root", "", event.currentTarget)}
        >
          <span className="truncate">{config.rootName}</span>
          <ChevronDown size={12} className="crumb-caret" aria-hidden />
        </button>

        {segments.map((segment, index) => {
          const segPath = segments.slice(0, index + 1).join("/");
          const isLast = index === segments.length - 1;
          const browsePath = isLast && isFileLeaf ? parentDir(segPath) : segPath;
          const key = `seg:${index}:${segPath}`;
          const open = menu?.key === key;
          return (
            <span className="crumb-group" key={segPath}>
              <ChevronRight size={13} aria-hidden />
              <button
                className={`crumb crumb-trigger ${isLast ? "current-crumb" : ""} ${open ? "is-open" : ""}`}
                type="button"
                data-crumb-key={key}
                title={segPath}
                aria-current={isLast ? "page" : undefined}
                aria-expanded={open}
                aria-haspopup="menu"
                onClick={(event) => openForSegment(key, browsePath, event.currentTarget)}
              >
                <span className="truncate">{segment}</span>
                <ChevronDown size={12} className="crumb-caret" aria-hidden />
              </button>
            </span>
          );
        })}
      </nav>

      {menu && createPortal(
        <div
          ref={popoverRef}
          className="crumb-dropdown"
          role="menu"
          aria-label={t("breadcrumb.menuLabel")}
          style={{ left: menu.left, top: menu.top }}
        >
          <div className="crumb-dropdown-header">
            {menu.browsePath ? (
              <button
                type="button"
                className="crumb-back"
                title={t("breadcrumb.parentFolder")}
                aria-label={t("breadcrumb.parentFolder")}
                onClick={() => setMenu({ ...menu, browsePath: parentDir(menu.browsePath) })}
              >
                <ArrowLeft size={13} aria-hidden />
              </button>
            ) : null}
            <span className="crumb-dropdown-path truncate" title={menu.browsePath || config.rootName}>
              {menu.browsePath || config.rootName}
            </span>
          </div>
          <div className="crumb-dropdown-body">
            {error && <p className="crumb-dropdown-message" role="alert">{error}</p>}
            {!error && pending && !data && <p className="crumb-dropdown-message" role="status">{t("breadcrumb.loading")}</p>}
            {!error && data && entries.length === 0 && (
              <p className="crumb-dropdown-message">{t("breadcrumb.emptyFolder")}</p>
            )}
            <ul ref={listRef} className="crumb-dropdown-list">
              {entries.map((entry, index) => {
                const isActive = entry.path === activeFilePath ||
                  (entry.isDir && Boolean(contextPath) && (contextPath === entry.path || contextPath.startsWith(`${entry.path}/`)));
                return (
                  <li key={entry.path}>
                    <button
                      type="button"
                      role="menuitem"
                      className={`crumb-dropdown-item ${index === activeIndex ? "is-highlighted" : ""} ${isActive ? "is-active" : ""}`}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => pickEntry(entry)}
                    >
                      <FileIcon entry={entry} size={15} />
                      <span className="truncate">{entry.name}</span>
                      {entry.isDir ? (
                        <ChevronRight size={13} className="crumb-item-trailing" aria-hidden />
                      ) : entry.path === activeFilePath ? (
                        <Check size={13} className="crumb-item-trailing" aria-hidden />
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
