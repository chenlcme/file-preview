import { rawFileUrl } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { FileMeta } from "../../types/api";

export interface PdfViewerProps {
  meta: FileMeta;
  revision: number;
  gitRef?: string;
  onSettled: () => void;
}

export function PdfNativePreview({ meta, revision, gitRef, onSettled }: PdfViewerProps) {
  const { t } = useI18n();
  const url = rawFileUrl(meta.path, { rev: revision, gitRef });
  return <section className="fp-panel" aria-label={t("pdf.nativeLabel")}>
    <p className="fp-notice" role="status">{t("pdf.fallbackNotice")}</p>
    <iframe className="fp-pdf-native" key={url} src={url} title={meta.name} onLoad={onSettled} />
  </section>;
}
