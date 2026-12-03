import { Download, ExternalLink, FolderOpen } from "lucide-react";
import { useCallback, useLayoutEffect } from "react";
import { fetchContent, rawFileUrl } from "../../lib/api";
import { formatBytes, formatDateTime } from "../../lib/fileTypes";
import { useI18n } from "../../lib/i18n";
import { useResource } from "../../lib/useResource";
import { FileIcon } from "../FileIcon";
import type { ViewerControls } from "./shared";

export function FallbackViewer({ meta, isLocalhost, onAction, revision, gitRef, onSettled }: ViewerControls & { onSettled: () => void }) {
  const { locale, t } = useI18n();
  const load = useCallback((signal: AbortSignal) => fetchContent(meta.path, { mode: "hex", maxBytes: 4096, signal, gitRef }),
    [meta.path, revision, gitRef]);
  const { data, error, pending } = useResource(JSON.stringify([meta.path, gitRef ?? ""]), load);
  useLayoutEffect(() => { if (!pending) onSettled(); }, [pending, onSettled]);

  return <div className="fp-fallback">
    <section className="fp-panel fp-fallback-card" aria-label={t("fallback.label")}>
      <span className="viewer-emblem"><FileIcon entry={meta} size={27} /></span>
      <h1>{meta.name}</h1>
      <p>{formatBytes(meta.size, locale)} <span aria-hidden>·</span> {meta.mimeType || "application/octet-stream"}</p>
      <p>{t("fallback.modified", { date: formatDateTime(meta.modTime, locale) })}</p>
      <div className="fp-fallback-actions" data-no-print="true">
        <a className="fp-button fp-primary" href={rawFileUrl(meta.path, { download: true, gitRef })}><Download size={14} /> {t("topbar.download")}</a>
        {isLocalhost && !gitRef && <>
          <button className="fp-button" type="button" onClick={() => onAction("open")}><ExternalLink size={14} /> {t("topbar.open")}</button>
          <button className="fp-button" type="button" onClick={() => onAction("reveal")}><FolderOpen size={14} /> {t("topbar.reveal")}</button>
        </>}
      </div>
    </section>
    <section className="fp-panel" aria-label={t("fallback.hexLabel")}>
      <div className="fp-toolbar">
        <strong>{t("fallback.hexTitle")}</strong>
        <span className="fp-spacer" />
        <span className="fp-stat">{data?.truncated ? t("fallback.first4kb") : formatBytes(meta.size, locale)}</span>
      </div>
      {data?.content ? <pre className="fp-hex fp-overflow"><code>{data.content}</code></pre>
        : <p className={`fp-notice ${error ? "fp-error" : ""}`} role={error ? "alert" : "status"}>
          {error ?? (pending ? t("fallback.loadingHex") : t("viewer.emptyFile"))}
        </p>}
    </section>
  </div>;
}
