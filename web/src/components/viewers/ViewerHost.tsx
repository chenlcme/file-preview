import { lazy, Suspense, useCallback, useLayoutEffect } from "react";
import { fetchContent } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { useResource } from "../../lib/useResource";
import type { TocHeading, ViewerMode } from "../../types/api";
import type { ImageDimensions } from "../InfoDrawer";
import { CodeViewer } from "./CodeViewer";
import { CsvViewer } from "./CsvViewer";
import { DataTreeViewer } from "./DataTreeViewer";
import { FallbackViewer } from "./FallbackViewer";
import { HtmlViewer } from "./HtmlViewer";
import { ImageViewer } from "./ImageViewer";
import { MediaViewer } from "./MediaViewer";
import { PdfNativePreview } from "./PdfNativePreview";
import { SvgViewer } from "./SvgViewer";
import type { ViewerControls } from "./shared";

const MarkdownViewer = lazy(() => import("./MarkdownViewer").then(({ MarkdownViewer }) => ({ default: MarkdownViewer })));
const PdfViewer = lazy(() => import("./PdfViewer").then(
  ({ PdfViewer }) => ({ default: PdfViewer }),
  () => ({ default: PdfNativePreview }),
));

interface ViewerHostProps extends ViewerControls {
  mode: ViewerMode;
  onNavigate: (path: string, anchor?: string) => void;
  onText: (text?: string) => void;
  onToc: (headings: readonly TocHeading[]) => void;
  onDimensions: (dimensions: ImageDimensions) => void;
  onTruncated?: (truncated: boolean) => void;
  onSettled: () => void;
}

const noHeadings: readonly TocHeading[] = [];
const rawViewers = new Set(["image", "svg", "video", "audio", "pdf"]);

export function ViewerHost({ mode, onNavigate, onText, onToc, onDimensions, onTruncated, onSettled, ...controls }: ViewerHostProps) {
  const { t } = useI18n();
  const { meta, revision, gitRef } = controls;
  const raw = rawViewers.has(meta.kind);
  const fallback = !meta.kind || meta.kind === "binary" || (meta.isBinary && !raw);
  const load = useCallback((signal: AbortSignal) => fetchContent(meta.path, { signal, gitRef }), [meta.path, gitRef, revision]);
  // Retain textual HTML and SVG for the global Copy command while showing their raw previews.
  const needsText = !fallback && !meta.isBinary && (!raw || meta.kind === "svg");
  const { data, error, pending } = useResource(needsText ? JSON.stringify([meta.path, gitRef ?? ""]) : null, load);
  const unexpectedBinary = data?.isBinary === true;
  const content = unexpectedBinary ? undefined : data;
  const useFallback = fallback || (unexpectedBinary && !raw);
  const markdown = meta.kind === "markdown" && !useFallback && Boolean(content);
  const external = !useFallback && (meta.kind === "html" || meta.kind === "image" || meta.kind === "pdf" ||
    meta.kind === "audio" || meta.kind === "video" || (meta.kind === "svg" && mode !== "source"));
  const settleText = useCallback(() => { if (!pending) onSettled(); }, [pending, onSettled]);

  useLayoutEffect(() => {
    onText(content?.content);
    onTruncated?.(Boolean(content?.truncated));
  }, [content, onText, onTruncated]);
  useLayoutEffect(() => { if (!markdown) onToc(noHeadings); }, [markdown, onToc]);
  useLayoutEffect(() => {
    if (!pending && !useFallback && !markdown && !external) onSettled();
  }, [external, markdown, pending, revision, useFallback, onSettled]);

  function renderViewer() {
    if (useFallback) return <FallbackViewer {...controls} onSettled={onSettled} />;
    switch (meta.kind) {
      case "image":
        return <ImageViewer meta={meta} revision={revision} gitRef={gitRef} onDimensions={onDimensions} onNavigate={onNavigate} onSettled={onSettled} />;
      case "video": case "audio":
        return <MediaViewer meta={meta} revision={revision} gitRef={gitRef} onDimensions={onDimensions} onSettled={onSettled} />;
      case "pdf":
        return <Suspense fallback={<p className="main-message" role="status">{t("viewer.loadingPdf")}</p>}>
          <PdfViewer meta={meta} revision={revision} gitRef={gitRef} onSettled={onSettled} />
        </Suspense>;
      case "html":
        return <HtmlViewer {...controls} mode={mode} content={content} error={error} pending={pending} onSettled={onSettled} />;
      case "svg":
        if (mode !== "source" || content) {
          return <SvgViewer {...controls} mode={mode} content={content} onDimensions={onDimensions} onSettled={onSettled} />;
        }
        break;
    }
    if (error) return <p className="main-message" role="alert">{error}</p>;
    if (!content) return <p className="main-message" role="status">{pending ? t("viewer.loading") : t("viewer.sourceUnavailable")}</p>;

    const props = { ...controls, mode, content };
    switch (meta.kind) {
      case "markdown":
        return <Suspense fallback={<p className="main-message" role="status">{t("viewer.loadingMarkdown")}</p>}>
          <MarkdownViewer {...props} onNavigate={onNavigate} onToc={onToc} onSettled={settleText} />
        </Suspense>;
      case "data": return <DataTreeViewer {...props} />;
      case "csv": return <CsvViewer {...props} />;
      case "text": case "code": return <CodeViewer {...props} />;
      default: return null;
    }
  }

  return <div className="viewer-canvas fp-viewer-canvas">{renderViewer()}</div>;
}
