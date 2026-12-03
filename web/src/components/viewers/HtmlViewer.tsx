import { useLayoutEffect, useState } from "react";
import { rawFileUrl } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { FileContent, ViewerMode } from "../../types/api";
import { CodeViewer } from "./CodeViewer";
import type { ViewerControls } from "./shared";

export function HtmlViewer({ mode, content, pending, error, onSettled, ...props }: ViewerControls & {
  mode: ViewerMode;
  content?: FileContent;
  pending: boolean;
  error?: string;
  onSettled: () => void;
}) {
  const { t } = useI18n();
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const url = rawFileUrl(props.meta.path, { rev: props.revision, gitRef: props.gitRef });

  useLayoutEffect(() => {
    if ((mode === "preview" || !pending) && (mode === "source" || loadedUrl === url)) onSettled();
  }, [mode, pending, loadedUrl, url, onSettled]);

  if (mode === "source") {
    return content ? <CodeViewer {...props} mode={mode} content={content} language="xml" />
      : <p className="main-message" role={error ? "alert" : "status"}>{error ?? t("viewer.loadingSource")}</p>;
  }

  return (
    <section className="fp-html" aria-label="HTML viewer">
      <iframe
        className="fp-html-frame"
        key={url}
        title={props.meta.name}
        src={url}
        sandbox="allow-scripts allow-forms allow-popups"
        onLoad={() => setLoadedUrl(url)}
      />
    </section>
  );
}
