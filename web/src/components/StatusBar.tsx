import { Check, GitBranch, Globe, History, Search } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fetchGitBranches } from "../lib/api";
import type { LiveStatus } from "../lib/api";
import { detectHljsLanguage, formatBytes, formatDateTime, formatRelativeTime } from "../lib/fileTypes";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/i18n";
import { useResource } from "../lib/useResource";
import type { FileMeta, GitBranchInfo, GitStatus, SidebarTab } from "../types/api";
import { GitStatusBadge } from "./GitStatusBadge";
import type { ImageDimensions } from "./InfoDrawer";

export type GitStatusChipKey = "conflicted" | "staged" | "unstaged" | "untracked";

export interface GitStatusChip {
  key: GitStatusChipKey;
  symbol: string;
  count: number;
  toneClass: string;
  labelKey: MessageKey;
}

export interface GitStatusSummary {
  branch: string;
  clean: boolean;
  ahead: number;
  behind: number;
  chips: GitStatusChip[];
}

const chipSpecs: readonly {
  key: GitStatusChipKey;
  symbol: string;
  toneClass: string;
  labelKey: MessageKey;
}[] = [
  { key: "conflicted", symbol: "U", toneClass: "git-tone-conflicted", labelKey: "git.sidebar.conflicted" },
  { key: "staged", symbol: "+", toneClass: "git-tone-added", labelKey: "git.sidebar.staged" },
  { key: "unstaged", symbol: "~", toneClass: "git-tone-modified", labelKey: "git.sidebar.unstaged" },
  { key: "untracked", symbol: "?", toneClass: "git-tone-muted", labelKey: "git.sidebar.untracked" },
];

export function summarizeGitStatus(status: GitStatus): GitStatusSummary {
  const branch = (status.detached ? status.head : status.branch) || "HEAD";
  const chips: GitStatusChip[] = [];
  for (const spec of chipSpecs) {
    const count = status.counts[spec.key];
    if (count > 0) chips.push({ ...spec, count });
  }
  const clean = status.counts.total === 0 && chips.length === 0;
  return {
    branch,
    clean,
    ahead: status.ahead,
    behind: status.behind,
    chips,
  };
}

interface BranchPopoverProps {
  anchor: HTMLButtonElement | null;
  gitRevision: number;
  onClose: () => void;
  onSelectCommit?: (hash: string) => void;
  onOpenHistory?: () => void;
}

function BranchPopover({ anchor, gitRevision, onClose, onSelectCommit, onOpenHistory }: BranchPopoverProps) {
  const { locale, t } = useI18n();
  const [filter, setFilter] = useState("");
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 12, bottom: 34 });
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback((signal: AbortSignal) => {
    void gitRevision;
    return fetchGitBranches(signal);
  }, [gitRevision]);
  const { data, error, pending } = useResource("git-branches", load);

  useLayoutEffect(() => {
    if (!anchor) return;
    const update = () => {
      const rect = anchor.getBoundingClientRect();
      const maxLeft = Math.max(8, window.innerWidth - 328);
      setPos({
        left: Math.min(Math.max(8, rect.left), maxLeft),
        bottom: Math.max(32, window.innerHeight - rect.top + 6),
      });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [anchor]);

  useEffect(() => {
    inputRef.current?.focus();
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (panelRef.current?.contains(target) || anchor?.contains(target)) return;
      onClose();
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        anchor?.focus();
      }
    }
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchor, onClose]);

  const needle = filter.trim().toLowerCase();
  const filterBranches = (list: readonly GitBranchInfo[]) =>
    needle ? list.filter((b) => b.name.toLowerCase().includes(needle) || b.subject.toLowerCase().includes(needle)) : list;

  const local = useMemo(() => filterBranches(data?.local ?? []), [data?.local, needle]);
  const remote = useMemo(() => filterBranches(data?.remote ?? []), [data?.remote, needle]);
  const totalCount = (data?.local.length ?? 0) + (data?.remote.length ?? 0);

  function renderBranch(branch: GitBranchInfo) {
    const title = [
      branch.name,
      `${branch.shortHash} · ${branch.subject}`,
      branch.upstream ? `${branch.upstream}${branch.ahead ? ` ↑${branch.ahead}` : ""}${branch.behind ? ` ↓${branch.behind}` : ""}` : "",
      formatDateTime(branch.authorDate, locale),
    ].filter(Boolean).join("\n");

    return (
      <li key={`${branch.remote ? "r" : "l"}:${branch.name}`}>
        <button
          type="button"
          className={`branch-popover-item ${branch.current ? "is-current" : ""}`}
          title={title}
          onClick={() => {
            onSelectCommit?.(branch.hash);
            onClose();
          }}
        >
          <span className="branch-popover-icon" aria-hidden>
            {branch.current ? <Check size={13} /> : branch.remote ? <Globe size={12} /> : <GitBranch size={12} />}
          </span>
          <span className="branch-popover-info">
            <span className="branch-popover-top">
              <strong className="truncate">{branch.name}</strong>
              {branch.ahead ? <span className="branch-popover-sync">↑{branch.ahead}</span> : null}
              {branch.behind ? <span className="branch-popover-sync">↓{branch.behind}</span> : null}
              <time dateTime={branch.authorDate}>{formatRelativeTime(branch.authorDate, locale)}</time>
            </span>
            <span className="branch-popover-sub">
              <code>{branch.shortHash}</code>
              <span className="truncate">{branch.subject}</span>
            </span>
          </span>
        </button>
      </li>
    );
  }

  return (
    <div
      ref={panelRef}
      className="branch-popover"
      role="dialog"
      aria-label={t("git.branches.title")}
      style={{ left: pos.left, bottom: pos.bottom }}
    >
      <div className="branch-popover-header">
        <div className="branch-popover-search">
          <Search size={13} aria-hidden />
          <input
            ref={inputRef}
            type="search"
            value={filter}
            placeholder={t("git.branches.filter")}
            aria-label={t("git.branches.filter")}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
        <span className="branch-popover-badge">{t("git.branches.readOnly")}</span>
      </div>
      <div className="branch-popover-body">
        {error && <p className="branch-popover-msg fp-error" role="alert">{error}</p>}
        {!data && pending && <p className="branch-popover-msg" role="status">{t("git.branches.loading")}</p>}
        {data && totalCount === 0 && <p className="branch-popover-msg">{t("git.branches.empty")}</p>}
        {data && totalCount > 0 && local.length === 0 && remote.length === 0 && (
          <p className="branch-popover-msg">{t("git.branches.noMatch")}</p>
        )}
        {local.length > 0 && (
          <section className="branch-popover-group">
            <h4>{t("git.branches.local")} <span>{local.length}</span></h4>
            <ul>{local.map(renderBranch)}</ul>
          </section>
        )}
        {remote.length > 0 && (
          <section className="branch-popover-group">
            <h4>{t("git.branches.remote")} <span>{remote.length}</span></h4>
            <ul>{remote.map(renderBranch)}</ul>
          </section>
        )}
      </div>
      {onOpenHistory && (
        <div className="branch-popover-footer">
          <button
            type="button"
            className="branch-popover-action"
            onClick={() => {
              onOpenHistory();
              onClose();
            }}
          >
            <History size={13} aria-hidden />
            <span>{t("git.branches.openHistory")}</span>
          </button>
        </div>
      )}
    </div>
  );
}

interface StatusBarProps {
  liveStatus: LiveStatus;
  onToggleLiveReload?: () => void;
  gitStatus?: GitStatus;
  gitRevision?: number;
  fileGitStatus?: string;
  onOpenGitTab?: (tab: SidebarTab) => void;
  onSelectCommit?: (hash: string) => void;
  onOpenFileDiff?: () => void;
  onCopyPath?: () => void;
  meta?: FileMeta;
  dimensions?: ImageDimensions;
  truncated?: boolean;
  infoOpen: boolean;
  onToggleInfo: () => void;
}

export function StatusBar({
  liveStatus,
  onToggleLiveReload,
  gitStatus,
  gitRevision = 0,
  fileGitStatus,
  onOpenGitTab,
  onSelectCommit,
  onOpenFileDiff,
  onCopyPath,
  meta,
  dimensions,
  truncated,
  infoOpen,
  onToggleInfo,
}: StatusBarProps) {
  const { locale, t } = useI18n();
  const [branchesOpen, setBranchesOpen] = useState(false);
  const branchBtnRef = useRef<HTMLButtonElement>(null);
  const liveLabel = t(`status.${liveStatus}`);
  const summary = useMemo(() => (gitStatus ? summarizeGitStatus(gitStatus) : undefined), [gitStatus]);

  useEffect(() => {
    if (!gitStatus) setBranchesOpen(false);
  }, [gitStatus]);

  function formatTypeLabel(item: FileMeta): string {
    if (item.isDir) return t("status.type.workspace");
    const ext = item.ext.replace(/^\./, "").toUpperCase();
    switch (item.kind) {
      case "code":
      case "data": {
        const lang = detectHljsLanguage(item.path, item.ext);
        if (lang && lang !== "plaintext") {
          if (lang === "ini" && ext === "TOML") return "TOML";
          if (lang === "typescript") return "TypeScript";
          if (lang === "javascript") return "JavaScript";
          if (lang === "yaml") return "YAML";
          if (lang === "json") return "JSON";
          if (lang === "markdown") return "Markdown";
          return lang.toUpperCase();
        }
        return ext || t("status.type.code");
      }
      case "markdown":
        return "Markdown";
      case "csv":
        return ext || "CSV";
      case "html":
        return "HTML";
      case "svg":
        return "SVG";
      case "pdf":
        return "PDF";
      case "image":
      case "video":
      case "audio":
        return ext || item.kind.toUpperCase();
      case "text":
        return ext || t("status.type.plainText");
      default:
        return ext || t("status.type.binary");
    }
  }

  const branchTitle = gitStatus && summary ? [
    t(gitStatus.unborn ? "git.status.unborn" : gitStatus.detached ? "git.status.detached" : "git.status.branch", {
      branch: summary.branch,
    }),
    !gitStatus.detached && gitStatus.head ? gitStatus.head : "",
    gitStatus.upstream ?? "",
    summary.ahead > 0 ? t("git.status.ahead", { count: summary.ahead }) : "",
    summary.behind > 0 ? t("git.status.behind", { count: summary.behind }) : "",
    t("git.branches.clickHint"),
  ].filter(Boolean).join(" · ") : "";

  const changesTitle = summary && !summary.clean
    ? summary.chips.map((chip) => t(chip.labelKey, { count: chip.count })).join(t("git.dir.separator"))
    : "";

  return (
    <footer className="statusbar" data-no-print="true" aria-label={t("status.label")}>
      <div className="statusbar-group">
        <button
          type="button"
          className={`statusbar-button statusbar-live is-${liveStatus}`}
          title={t("status.liveToggleTooltip", { status: liveLabel })}
          onClick={onToggleLiveReload}
        >
          <span className="statusbar-dot" aria-hidden />
          <span>{liveLabel}</span>
        </button>
        {gitStatus && summary && (
          <>
            <button
              ref={branchBtnRef}
              type="button"
              className="statusbar-button statusbar-branch"
              aria-expanded={branchesOpen}
              aria-haspopup="dialog"
              title={branchTitle}
              onClick={() => setBranchesOpen((open) => !open)}
            >
              <GitBranch size={13} aria-hidden />
              <span className="truncate">{summary.branch}</span>
              {summary.ahead > 0 && <span className="statusbar-sync">↑{summary.ahead}</span>}
              {summary.behind > 0 && <span className="statusbar-sync">↓{summary.behind}</span>}
            </button>
            {summary.chips.length > 0 && (
              <button
                type="button"
                className="statusbar-button statusbar-git-chips"
                title={changesTitle}
                aria-label={changesTitle}
                onClick={() => onOpenGitTab?.("changes")}
              >
                {summary.chips.map((chip) => (
                  <span key={chip.key} className={`statusbar-git-chip ${chip.toneClass}`}>
                    {chip.symbol}{chip.count}
                  </span>
                ))}
              </button>
            )}
          </>
        )}
        {meta && !meta.isDir && (
          <>
            <span className="statusbar-sep" aria-hidden>·</span>
            <span className="statusbar-strong">{formatTypeLabel(meta)}</span>
            {meta.lineCount > 0 && !meta.isBinary && (
              <>
                <span className="statusbar-sep" aria-hidden>·</span>
                <span>
                  {t(meta.lineCount === 1 ? "status.line" : "status.lines", { count: meta.lineCount.toLocaleString(locale) })}
                </span>
              </>
            )}
            {dimensions && (
              <>
                <span className="statusbar-sep" aria-hidden>·</span>
                <span>{dimensions.width} × {dimensions.height} px</span>
              </>
            )}
            <span className="statusbar-sep" aria-hidden>·</span>
            <span>{formatBytes(meta.size, locale)}</span>
            {truncated && (
              <>
                <span className="statusbar-sep" aria-hidden>·</span>
                <span className="statusbar-warn">{t("status.truncated")}</span>
              </>
            )}
          </>
        )}
      </div>
      {meta && !meta.isDir && (
        <div className="statusbar-group statusbar-right">
          {fileGitStatus && onOpenFileDiff && (
            <button
              type="button"
              className="statusbar-button statusbar-file-git"
              title={t("status.openFileDiff")}
              onClick={onOpenFileDiff}
            >
              <GitStatusBadge status={fileGitStatus} />
            </button>
          )}
          <button
            type="button"
            className="statusbar-button statusbar-path truncate"
            title={t("status.copyPathTooltip", { path: meta.absPath || meta.path })}
            onClick={onCopyPath}
          >
            {meta.path}
          </button>
          <span className="statusbar-sep" aria-hidden>·</span>
          <button
            type="button"
            className="statusbar-button"
            aria-pressed={infoOpen}
            title={t("status.modifiedTooltip", { date: formatDateTime(meta.modTime, locale) })}
            onClick={onToggleInfo}
          >
            {formatRelativeTime(meta.modTime, locale)}
          </button>
        </div>
      )}
      {branchesOpen && gitStatus && (
        <BranchPopover
          anchor={branchBtnRef.current}
          gitRevision={gitRevision}
          onClose={() => setBranchesOpen(false)}
          onSelectCommit={onSelectCommit}
          onOpenHistory={onOpenGitTab ? () => onOpenGitTab("history") : undefined}
        />
      )}
    </footer>
  );
}
