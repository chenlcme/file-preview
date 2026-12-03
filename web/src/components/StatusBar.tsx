import type { LiveStatus } from "../lib/api";
import { detectHljsLanguage, formatBytes, formatDateTime, formatRelativeTime } from "../lib/fileTypes";
import { useI18n } from "../lib/i18n";
import type { FileMeta } from "../types/api";
import type { ImageDimensions } from "./InfoDrawer";

interface StatusBarProps {
  liveStatus: LiveStatus;
  meta?: FileMeta;
  dimensions?: ImageDimensions;
  truncated?: boolean;
  infoOpen: boolean;
  onToggleInfo: () => void;
}

export function StatusBar({
  liveStatus,
  meta,
  dimensions,
  truncated,
  infoOpen,
  onToggleInfo,
}: StatusBarProps) {
  const { locale, t } = useI18n();
  const liveLabel = t(`status.${liveStatus}`);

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

  return (
    <footer className="statusbar" data-no-print="true" aria-label={t("status.label")}>
      <div className="statusbar-group">
        <span className={`statusbar-live is-${liveStatus}`} title={t("status.liveTooltip", { status: liveLabel })}>
          <span className="statusbar-dot" aria-hidden />
          <span>{liveLabel}</span>
        </span>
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
          <span className="statusbar-path truncate" title={meta.absPath || meta.path}>
            {meta.path}
          </span>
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
    </footer>
  );
}
