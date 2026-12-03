import { ChevronLeft, ChevronRight, Download, Minus, Plus, Printer } from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { rawFileUrl } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { PdfNativePreview } from "./PdfNativePreview";
import type { PdfViewerProps } from "./PdfNativePreview";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const supportFiles = import.meta.env.DEV ? "/node_modules/pdfjs-dist/" : `${import.meta.env.BASE_URL}pdfjs/`;

export function PdfViewer(props: PdfViewerProps) {
  const { t } = useI18n();
  const { meta, revision, gitRef, onSettled } = props;
  const url = rawFileUrl(meta.path, { rev: revision, gitRef });
  const [loaded, setLoaded] = useState<{ url: string; doc: PDFDocumentProxy }>();
  const [failure, setFailure] = useState<string>();
  const [requestedPage, setRequestedPage] = useState(1);
  const [draft, setDraft] = useState<string>();
  const [zoom, setZoom] = useState<number>();
  const [effectiveZoom, setEffectiveZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const [pixelRatio, setPixelRatio] = useState(() => window.devicePixelRatio || 1);
  const [rendered, setRendered] = useState<{ url: string; page: number; width: number; zoom?: number; pixelRatio: number }>();
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const doc = loaded?.url === url ? loaded.doc : undefined;
  const page = Math.min(requestedPage, doc?.numPages ?? requestedPage);
  const failed = failure === url;
  const ready = rendered?.url === url && rendered.page === page && rendered.zoom === zoom &&
    rendered.pixelRatio === pixelRatio && (zoom !== undefined || rendered.width === width);

  useEffect(() => {
    let disposed = false;
    const task = pdfjsLib.getDocument({
      url,
      cMapUrl: `${supportFiles}cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${supportFiles}standard_fonts/`,
      wasmUrl: `${supportFiles}wasm/`,
      iccUrl: `${supportFiles}iccs/`,
    });
    task.promise.then(
      (doc) => { if (!disposed) setLoaded({ url, doc }); },
      () => { if (!disposed) setFailure(url); },
    );
    return () => {
      disposed = true;
      void task.destroy().catch(() => undefined);
    };
  }, [url]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      setWidth(Math.max(1, stage.clientWidth - 32));
      setPixelRatio(window.devicePixelRatio || 1);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [failed]);

  const fitWidth = zoom === undefined ? width : 0;
  useEffect(() => {
    if (!doc || (!zoom && !fitWidth) || failed) return;
    let disposed = false;
    let task: RenderTask | undefined;
    async function render() {
      if (!doc) return;
      const pdfPage = await doc.getPage(page);
      if (disposed) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const scale = zoom ?? Math.min(5, fitWidth / base.width);
      const viewport = pdfPage.getViewport({ scale });
      const ratio = Math.min(pixelRatio, Math.sqrt(16_000_000 / (viewport.width * viewport.height)),
        8192 / Math.max(viewport.width, viewport.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio));
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio));
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", `Page ${page} of ${doc.numPages}`);
      task = pdfPage.render({
        canvas, viewport,
        transform: [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0],
      });
      await task.promise;
      if (disposed) return;
      canvasRef.current?.replaceChildren(canvas);
      setEffectiveZoom(scale);
      setRendered({ url, page, zoom, width: fitWidth, pixelRatio });
    }
    void render().catch(() => { if (!disposed) setFailure(url); });
    return () => {
      disposed = true;
      task?.cancel();
    };
  }, [doc, failed, fitWidth, page, pixelRatio, url, zoom]);

  useLayoutEffect(() => {
    if (ready && !failed) onSettled();
  }, [failed, ready, rendered, onSettled]);

  function goToPage(value: number) {
    if (doc && Number.isInteger(value)) setRequestedPage(Math.min(doc.numPages, Math.max(1, value)));
    setDraft(undefined);
  }

  function changeZoom(multiplier: number) {
    setZoom((previous) => Math.max(0.05, Math.min(5, (previous ?? effectiveZoom) * multiplier)));
  }

  return <section className="fp-panel fp-pdf" aria-label={t("pdf.label")}>
    <div className="fp-toolbar" data-no-print="true">
      {!failed && <>
        <button type="button" className="fp-button" aria-label={t("pdf.prevPage")} disabled={!doc || page <= 1}
          onClick={() => goToPage(page - 1)}><ChevronLeft size={16} /></button>
        <label className="fp-page-input">
          <input className="fp-field" type="text" inputMode="numeric" aria-label={t("pdf.pageNumber")} disabled={!doc}
            value={draft ?? String(page)} onChange={(event) => setDraft(event.target.value)}
            onBlur={() => { if (draft !== undefined) goToPage(draft.trim() ? Number(draft) : NaN); }}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") {
                event.stopPropagation();
                setDraft(undefined);
              }
            }} />
          <span className="fp-stat">/ {doc?.numPages ?? "—"}</span>
        </label>
        <button type="button" className="fp-button" aria-label={t("pdf.nextPage")} disabled={!doc || page >= doc.numPages}
          onClick={() => goToPage(page + 1)}><ChevronRight size={16} /></button>
        <span className="fp-divider" aria-hidden />
        <button type="button" className="fp-button" aria-label={t("pdf.zoomOut")} disabled={!doc || effectiveZoom <= 0.05}
          onClick={() => changeZoom(1 / 1.2)}><Minus size={15} /></button>
        <span className="fp-stat fp-zoom-readout">{Math.round(effectiveZoom * 100)}%</span>
        <button type="button" className="fp-button" aria-label={t("pdf.zoomIn")} disabled={!doc || effectiveZoom >= 5}
          onClick={() => changeZoom(1.2)}><Plus size={15} /></button>
        <button type="button" className="fp-button" aria-pressed={zoom === undefined} onClick={() => setZoom(undefined)}>{t("pdf.fitWidth")}</button>
      </>}
      <span className="fp-spacer" />
      <a className="fp-button" href={url} target="_blank" rel="noopener noreferrer" title={t("pdf.printTitle")}><Printer size={14} /> {t("pdf.print")}</a>
      <a className="fp-button" href={rawFileUrl(meta.path, { download: true, gitRef })}><Download size={14} /> {t("topbar.download")}</a>
    </div>
    {failed ? <PdfNativePreview {...props} /> : <div className="fp-pdf-stage" ref={stageRef} aria-busy={!ready}>
      {!rendered && <p className="fp-notice" role="status">{t("pdf.loading")}</p>}
      <div className="fp-pdf-page" ref={canvasRef} />
    </div>}
  </section>;
}
