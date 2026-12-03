import { Minus, Plus } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { rawFileUrl } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { FileMeta } from "../../types/api";
import type { ImageDimensions } from "../InfoDrawer";

export interface ImageCanvasProps {
  meta: FileMeta;
  revision: number;
  gitRef?: string;
  onDimensions: (size: ImageDimensions) => void;
  onSettled: () => void;
}

export function ImageCanvas({ meta, revision, gitRef, onDimensions, onSettled, background, rotation = 0, children }: ImageCanvasProps & {
  background: "checkerboard" | "light" | "dark" | "workspace";
  rotation?: number;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const url = rawFileUrl(meta.path, { rev: revision, gitRef });
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number }>(null);
  const zoomAnchor = useRef<{ x: number; y: number; relativeX: number; relativeY: number }>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<{ url: string; size?: ImageDimensions }>();
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState<number>();
  const size = image?.size;
  const rotated = rotation % 180 !== 0;
  const width = (rotated ? size?.height : size?.width) || 1;
  const height = (rotated ? size?.width : size?.height) || 1;
  const fit = area.width && area.height ? Math.min(1, (area.width - 32) / width, (area.height - 32) / height) : 1;
  const scale = zoom ?? Math.max(0.001, fit);
  const canPan = width * scale + 32 > area.width || height * scale + 32 > area.height;
  const failed = image?.url === url && !size;

  useLayoutEffect(() => {
    const element = viewport.current!;
    function measure() {
      setArea({ width: element.clientWidth, height: element.clientHeight });
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (image?.url !== url || !area.width || !area.height) return;
    if (image.size) onDimensions(image.size);
    onSettled();
  }, [area.height, area.width, image, onDimensions, onSettled, url]);

  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    const element = viewport.current;
    const picture = frame.current;
    if (!anchor || !element || !picture) return;
    const bounds = picture.getBoundingClientRect();
    element.scrollLeft += bounds.left + bounds.width * anchor.relativeX - anchor.x;
    element.scrollTop += bounds.top + bounds.height * anchor.relativeY - anchor.y;
    zoomAnchor.current = null;
  }, [scale]);

  function changeZoom(multiplier: number, x?: number, y?: number) {
    const next = Math.min(16, Math.max(0.001, scale * multiplier));
    const bounds = frame.current?.getBoundingClientRect();
    if (next === scale) return;
    if (bounds?.width && bounds.height && x !== undefined && y !== undefined) {
      zoomAnchor.current = { x, y, relativeX: (x - bounds.left) / bounds.width, relativeY: (y - bounds.top) / bounds.height };
    }
    setZoom(next);
  }

  useLayoutEffect(() => {
    const element = viewport.current!;
    function onWheel(event: WheelEvent) {
      if (!size || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      changeZoom(Math.exp(Math.max(-150, Math.min(150, -event.deltaY)) * 0.003), event.clientX, event.clientY);
    }
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [scale, size]);

  return <section className="fp-panel" aria-label={t("image.label")}>
    <div className="fp-toolbar" data-no-print="true">
      <button className="fp-button" type="button" aria-label={t("image.zoomOut")} disabled={!size || scale <= 0.001}
        onClick={() => changeZoom(1 / 1.25)}><Minus size={15} /></button>
      <span className="fp-stat fp-zoom-readout">{size ? `${Number((scale * 100).toPrecision(3))}%` : "—"}</span>
      <button className="fp-button" type="button" aria-label={t("image.zoomIn")} disabled={!size || scale >= 16}
        onClick={() => changeZoom(1.25)}><Plus size={15} /></button>
      <div className="segmented" role="group" aria-label={t("image.sizeGroup")}>
        <button type="button" aria-pressed={zoom === undefined} disabled={!size} onClick={() => setZoom(undefined)}>{t("image.fit")}</button>
        <button type="button" aria-pressed={zoom === 1} disabled={!size} onClick={() => setZoom(1)}>{t("image.actual")}</button>
      </div>
      {children}
    </div>
    <div ref={viewport} className={`fp-image-viewport fp-image-${background} ${background === "checkerboard" ? "fp-checkerboard" : ""} ${canPan && size ? "is-pannable" : ""}`}
      onPointerDown={(event) => {
        if (!canPan || !size || event.button !== 0) return;
        const element = event.currentTarget;
        drag.current = { x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop };
        element.setPointerCapture(event.pointerId);
        element.classList.add("is-dragging");
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        event.currentTarget.scrollLeft = drag.current.left - event.clientX + drag.current.x;
        event.currentTarget.scrollTop = drag.current.top - event.clientY + drag.current.y;
      }}
      onLostPointerCapture={(event) => {
        drag.current = null;
        event.currentTarget.classList.remove("is-dragging");
      }}>
      {failed ? <p className="main-message fp-image-message" role="alert">{t("image.loadError")}</p> : (
        <div className="fp-image-stage" style={{ width: Math.ceil(width * scale) + 32, height: Math.ceil(height * scale) + 32 }}>
          <div className="fp-image-frame" ref={frame} style={{ width: width * scale, height: height * scale }}>
            <img key={url} alt={meta.name} src={url} draggable={false} style={{
              width: (size?.width ?? 1) * scale, height: (size?.height ?? 1) * scale,
              transform: `translate(-50%, -50%) rotate(${rotation}deg)`, visibility: image?.url === url ? undefined : "hidden",
            }}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget;
              setImage({ url, size: { width: naturalWidth, height: naturalHeight } });
            }}
            onError={() => setImage({ url })} />
          </div>
        </div>
      )}
      {!failed && image?.url !== url && <p className="fp-image-message" role="status">{t("image.loading")}</p>}
    </div>
  </section>;
}
