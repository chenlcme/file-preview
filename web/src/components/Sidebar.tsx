import { ChevronRight, Eye, EyeOff, FolderOpen, PanelLeftClose, PanelRightClose, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { fetchTree } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { readPreference, writePreference } from "../lib/storage";
import { useResource } from "../lib/useResource";
import type { AppConfig, DiffScope, GitChangeEntry, GitStatus, SidebarTab } from "../types/api";
import { FileIcon } from "./FileIcon";
import { GitChangesPane } from "./GitChangesPane";
import { buildDirSummaries, getEntryGitStatus, GitDirBadges, GitStatusBadge } from "./GitStatusBadge";
import type { DirGitSummary } from "./GitStatusBadge";

const widthKey = "fp-sidebar-width";
const minWidth = 200;
const maxWidth = 460;
const tabs: readonly SidebarTab[] = ["files", "changes", "history"];
const clampWidth = (width: number) => Math.min(maxWidth, Math.max(minWidth, Math.round(width)));

function initialWidth() {
  const saved = Number(readPreference(widthKey));
  return saved > 0 && Number.isFinite(saved) ? clampWidth(saved) : 260;
}

interface SidebarProps {
  config: AppConfig;
  open: boolean;
  hidden: boolean;
  ignoreNoise: boolean;
  position: "left" | "right";
  selectedPath: string;
  treeRevision: number;
  gitStatus?: GitStatus;
  gitStatusError?: string;
  activeTab: SidebarTab;
  onTabChange: (tab: SidebarTab) => void;
  selectedDiff?: { path: string; scope: DiffScope };
  onSelectDiff: (entry: GitChangeEntry, scope: DiffScope) => void;
  historyPane?: ReactNode;
  onSelect: (path: string) => void;
  onToggle: () => void;
  onToggleHidden: () => void;
  onSearch: () => void;
}

interface TreeProps {
  gitStatus?: GitStatus;
  dirSummaries: Record<string, DirGitSummary>;
  hidden: boolean;
  ignoreNoise: boolean;
  selectedPath: string;
  treeRevision: number;
  expanded: ReadonlySet<string>;
  onExpand: (path: string) => void;
  onSelect: (path: string) => void;
}

function TreeBranch({ path, ...props }: TreeProps & { path: string }) {
  const { hidden, ignoreNoise, treeRevision, selectedPath, expanded, onExpand, onSelect, gitStatus, dirSummaries } = props;
  const { t } = useI18n();
  const load = useCallback((signal: AbortSignal) => {
    // treeRevision invalidates this loader for each mounted branch.
    return fetchTree(path, hidden, signal, ignoreNoise);
  }, [path, hidden, ignoreNoise, treeRevision]);
  const { data, error, pending } = useResource(JSON.stringify([path, hidden, ignoreNoise]), load);
  const entries = data?.entries;

  if (error) return <p className="tree-message" role="status">{error}</p>;
  if (!entries) return pending ? <p className="tree-message" role="status">{t("sidebar.loading")}</p> : null;
  if (!entries.length) return <p className="tree-message">{t("sidebar.emptyFolder")}</p>;

  return (
    <ul className={path ? "tree-branch tree-nested" : "tree-branch"}>
      {entries.map((entry) => {
        const open = expanded.has(entry.path);
        const { ignored, summary, fileStatus, toneClass } = getEntryGitStatus(entry, gitStatus, dirSummaries);
        return (
          <li key={entry.path}>
            <div className={`tree-row ${!entry.isDir && entry.path === selectedPath ? "is-selected" : ""} ${ignored ? "is-git-ignored" : ""}`}>
              {entry.isDir ? (
                <button
                  className={`tree-entry tree-folder ${toneClass}`}
                  type="button"
                  title={entry.path}
                  aria-expanded={open}
                  onClick={() => onExpand(entry.path)}
                >
                  <span className="tree-disclosure" aria-hidden>
                    <ChevronRight size={13} className={open ? "rotate-90" : ""} />
                  </span>
                  <FileIcon entry={entry} open={open} />
                  <span className={`tree-name truncate ${toneClass}`}>{entry.name}</span>
                  {summary && <GitDirBadges summary={summary} />}
                </button>
              ) : (
                <>
                  <span className="tree-spacer" />
                  <button
                    className="tree-entry"
                    type="button"
                    title={entry.path}
                    aria-current={entry.path === selectedPath ? "page" : undefined}
                    onClick={() => onSelect(entry.path)}
                  >
                    <FileIcon entry={entry} open={false} />
                    <span className={`tree-name truncate ${toneClass}`}>{entry.name}</span>
                    {fileStatus && <GitStatusBadge status={fileStatus} />}
                  </button>
                </>
              )}
            </div>
            {entry.isDir && open && <TreeBranch {...props} path={entry.path} />}
          </li>
        );
      })}
    </ul>
  );
}

export function Sidebar({
  config,
  open,
  hidden,
  ignoreNoise,
  position,
  selectedPath,
  treeRevision,
  gitStatus,
  gitStatusError,
  activeTab,
  onTabChange,
  selectedDiff,
  onSelectDiff,
  historyPane,
  onSelect,
  onToggle,
  onToggleHidden,
  onSearch,
}: SidebarProps) {
  const { t } = useI18n();
  const [width, setWidth] = useState(initialWidth);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const dirSummaries = useMemo(() => buildDirSummaries(config.git ? gitStatus : undefined), [config.git, gitStatus]);

  useEffect(() => writePreference(widthKey, String(width)), [width]);
  useEffect(() => {
    const segments = selectedPath.split("/");
    if (segments.length < 2) return;
    setExpanded((previous) => {
      const next = new Set(previous);
      for (let index = 1; index < segments.length; index++) {
        next.add(segments.slice(0, index).join("/"));
      }
      return next;
    });
  }, [selectedPath]);

  function toggleFolder(path: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function moveTab(event: KeyboardEvent<HTMLDivElement>) {
    const current = tabs.indexOf(activeTab);
    let next: number;
    switch (event.key) {
      case "ArrowRight": next = (current + 1) % tabs.length; break;
      case "ArrowLeft": next = (current + tabs.length - 1) % tabs.length; break;
      case "Home": next = 0; break;
      case "End": next = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    onTabChange(tabs[next]);
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  function resizeWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Home") setWidth(minWidth);
    else if (event.key === "End") setWidth(maxWidth);
    const delta = event.key === "ArrowRight" ? 12 : -12;
    setWidth((previous) => clampWidth(previous + (position === "right" ? -delta : delta)));
  }

  return (
    <aside id="fp-sidebar" className="sidebar" hidden={!open} style={{ width }} data-no-print="true" aria-label={t("sidebar.label")}>
      <div className="sidebar-header">
        <button className="workspace-button" type="button" title={config.rootPath || config.rootName} onClick={() => onSelect("")}>
          <span className="workspace-icon"><FolderOpen size={16} strokeWidth={1.8} /></span>
          <span className="truncate">{config.rootName}</span>
        </button>
        <div className="sidebar-header-actions">
          <button
            type="button" className="icon-button" aria-pressed={hidden}
            title={hidden ? t("sidebar.hideHidden") : t("sidebar.showHidden")}
            aria-label={hidden ? t("sidebar.hideHidden") : t("sidebar.showHidden")}
            onClick={onToggleHidden}
          >
            {hidden ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
          <button
            type="button" className="icon-button"
            title={t("sidebar.collapse")}
            aria-label={t("sidebar.collapse")}
            aria-controls="fp-sidebar"
            aria-expanded={open}
            onClick={onToggle}
          >
            {position === "right" ? <PanelRightClose size={16} /> : <PanelLeftClose size={16} />}
          </button>
        </div>
      </div>
      {config.git && <div className="segmented sidebar-tabs" role="tablist" aria-label={t("sidebar.label")} onKeyDown={moveTab}>
        {tabs.map((tab) => <button type="button" role="tab" key={tab} id={`fp-tab-${tab}`}
          aria-selected={activeTab === tab} aria-controls="fp-sidebar-panel" tabIndex={activeTab === tab ? 0 : -1}
          onClick={() => onTabChange(tab)}>
          {t(`git.tab.${tab}`)}
          {tab === "changes" && gitStatus && gitStatus.counts.total > 0 && <span className="git-count">{gitStatus.counts.total}</span>}
        </button>)}
      </div>}
      <div className="sidebar-panel" id="fp-sidebar-panel" role={config.git ? "tabpanel" : undefined}
        aria-labelledby={config.git ? `fp-tab-${activeTab}` : undefined}>
        {(!config.git || activeTab === "files") && <>
          <div className="sidebar-controls">
            <button type="button" className="search-trigger" onClick={onSearch}>
              <Search size={15} aria-hidden />
              <span>{t("sidebar.searchFiles")}</span>
              <kbd>{/Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl"} K</kbd>
            </button>
          </div>
          <nav aria-label={t("sidebar.treeLabel")} className="sidebar-tree">
            {open && <TreeBranch
              path="" hidden={hidden} ignoreNoise={ignoreNoise} selectedPath={selectedPath} treeRevision={treeRevision}
              expanded={expanded} onExpand={toggleFolder} onSelect={onSelect} gitStatus={config.git ? gitStatus : undefined}
              dirSummaries={dirSummaries}
            />}
          </nav>
        </>}
        {config.git && activeTab === "changes" && <GitChangesPane status={gitStatus} loading={!gitStatus && !gitStatusError}
          error={gitStatusError} selectedDiff={selectedDiff} onSelectDiff={onSelectDiff} onOpenFile={onSelect} />}
        {config.git && activeTab === "history" && historyPane}
      </div>
      <div
        className="sidebar-resizer" role="separator" aria-label={t("sidebar.resize")}
        aria-orientation="vertical" aria-valuemin={minWidth} aria-valuemax={maxWidth}
        aria-valuenow={width} tabIndex={0} onKeyDown={resizeWithKeyboard}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const rect = event.currentTarget.closest("aside")?.getBoundingClientRect();
          if (!rect) return;
          const next = position === "right" ? rect.right - event.clientX : event.clientX - rect.left;
          setWidth(clampWidth(next));
        }}
      />
    </aside>
  );
}

