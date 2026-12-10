import { History, PanelRightClose } from "lucide-react";
import { useCallback } from "react";
import type { RefObject } from "react";
import { fetchGitFileSummary } from "../lib/api";
import { formatBytes, formatDateTime, formatRelativeTime } from "../lib/fileTypes";
import { useI18n } from "../lib/i18n";
import { useResource } from "../lib/useResource";
import type { FileMeta, TocHeading } from "../types/api";
import { GitStatusBadge } from "./GitStatusBadge";

export interface ImageDimensions {
  width: number;
  height: number;
}

interface InfoDrawerProps {
  open: boolean;
  meta?: FileMeta;
  gitEnabled?: boolean;
  gitRevision?: number;
  gitStatus?: string;
  gitRef?: string;
  onOpenCommit?: (hash: string) => void;
  onViewFileHistory?: (path: string) => void;
  localhost: boolean;
  headings: readonly TocHeading[];
  dimensions?: ImageDimensions;
  scrollRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}

export function InfoDrawer({ open, meta, localhost, headings, dimensions, scrollRef, onClose,
  gitEnabled, gitRevision, gitStatus, gitRef, onOpenCommit, onViewFileHistory }: InfoDrawerProps) {
  const { locale, t } = useI18n();
  const gitPath = open && gitEnabled && meta && !meta.isDir && !gitRef ? meta.path : "";
  const load = useCallback((signal: AbortSignal) => {
    void gitRevision;
    return fetchGitFileSummary(gitPath, signal);
  }, [gitPath, gitRevision]);
  const { data: summary, error, pending } = useResource(gitPath || null, load);
  const status = summary?.status || gitStatus;
  const commit = summary?.commit;
  const fields: [string, string][] = [];
  if (meta) {
    fields.push([t("info.field.name"), meta.name], [t("info.field.relPath"), meta.path || "."]);
    if (localhost && meta.absPath) fields.push([t("info.field.fullPath"), meta.absPath]);
    if (!meta.isDir) fields.push([t("info.field.size"), formatBytes(meta.size, locale)]);
    fields.push(
      [t("info.field.modified"), formatDateTime(meta.modTime, locale)],
      [t("info.field.mime"), meta.mimeType],
      [t("info.field.kind"), meta.isDir ? t("info.kind.folder") : meta.kind || t("info.kind.file")],
    );
    if (!meta.isDir && !meta.isBinary) fields.push([t("info.field.lines"), meta.lineCount.toLocaleString(locale)]);
    if (dimensions) fields.push([t("info.field.dimensions"), `${dimensions.width} × ${dimensions.height} px`]);
  }

  function goToHeading(id: string) {
    const container = scrollRef.current;
    const heading = document.getElementById(id);
    if (!container || !heading || !container.contains(heading)) return;
    heading.scrollIntoView({
      block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  return (
    <aside id="fp-info" className="info-drawer w-72 xl:w-80" hidden={!open} data-no-print="true" aria-label={t("info.title")}>
      <div className="drawer-header">
        <h2>{t("info.title")}</h2>
        <button type="button" className="icon-button" aria-label={t("info.close")} title={t("info.close")} onClick={onClose}>
          <PanelRightClose size={17} />
        </button>
      </div>
      <div className="drawer-body">
        {headings.length > 0 && (
          <nav className="drawer-section" aria-label={t("info.onThisPage")}>
            <h3>{t("info.onThisPage")}</h3>
            <ul className="outline-list">
              {headings.map((heading) => (
                <li key={heading.id}>
                  <a
                    href={`#${encodeURIComponent(heading.id)}`} title={heading.text}
                    style={{ paddingInlineStart: 8 + 9 * Math.min(heading.level - 1, 4) }}
                    onClick={(event) => { event.preventDefault(); goToHeading(heading.id); }}
                  >{heading.text}</a>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <section className="drawer-section">
          <h3>{t("info.metadata")}</h3>
          {fields.length ? (
            <dl className="metadata-list">
              {fields.map(([label, value]) => (
                <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
              ))}
            </dl>
          ) : <p className="text-sm text-[var(--muted)]">{t("info.empty")}</p>}
        </section>
        {gitPath && <section className="drawer-section git-info">
          <h3>{t("git.info.title")}{status && <GitStatusBadge status={status} />}</h3>
          {pending && !summary && <p className="git-info-meta" role="status">{t("git.info.loading")}</p>}
          {error && <p className="fp-error" role="alert">{error}</p>}
          {commit && <>
            <div className="git-info-meta">
              <button type="button" className="git-hash-pill" title={commit.hash} disabled={!onOpenCommit}
                onClick={() => onOpenCommit?.(commit.hash)}>{commit.shortHash}</button>
              <span>{commit.authorName}</span>
              <time dateTime={commit.authorDate} title={formatDateTime(commit.authorDate, locale)}>
                {formatRelativeTime(commit.authorDate, locale)}
              </time>
            </div>
            <p className="git-info-subject">{commit.subject}</p>
          </>}
          {summary && !commit && <p className="git-info-meta">{t(status === "?" ? "git.status.untracked" : "git.history.empty")}</p>}
          <button type="button" className="fp-button" disabled={!onViewFileHistory} onClick={() => onViewFileHistory?.(gitPath)}>
            <History size={14} aria-hidden />{t("git.info.viewHistory")}
          </button>
        </section>}
      </div>
    </aside>
  );
}
