import { ChevronLeft, ChevronRight, Grid2X2, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useI18n } from "../../lib/i18n";
import { ImageCanvas } from "./ImageCanvas";
import type { ImageCanvasProps } from "./ImageCanvas";
import { isEditing } from "./shared";

export function ImageViewer({ onNavigate, ...props }: ImageCanvasProps & { onNavigate: (path: string) => void }) {
  const { t } = useI18n();
  const [rotation, setRotation] = useState(0);
  const [checkerboard, setCheckerboard] = useState(false);
  const images = props.meta.siblingImages ?? [];
  const index = images.indexOf(props.meta.path);
  const previous = index > 0 ? images[index - 1] : undefined;
  const next = index >= 0 ? images[index + 1] : undefined;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        isEditing(event.target) || document.querySelector("dialog[open]")) return;
      const path = event.key === "ArrowLeft" ? previous : event.key === "ArrowRight" ? next : undefined;
      if (path === undefined) return;
      event.preventDefault();
      onNavigate(path);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [next, previous, onNavigate]);

  return <ImageCanvas {...props} rotation={rotation} background={checkerboard ? "checkerboard" : "workspace"}>
    <button className="fp-button" type="button" title={t("image.rotate")} aria-label={t("image.rotate")}
      onClick={() => setRotation((current) => (current + 90) % 360)}><RotateCw size={15} /></button>
    <button className="fp-button" type="button" title={t("image.checkerboard")} aria-label={t("image.checkerboard")}
      aria-pressed={checkerboard} onClick={() => setCheckerboard(!checkerboard)}><Grid2X2 size={15} /></button>
    {index >= 0 && <>
      <span className="fp-spacer" />
      <button className="fp-button" type="button" aria-label={t("image.prev")} disabled={previous === undefined}
        onClick={() => { if (previous !== undefined) onNavigate(previous); }}><ChevronLeft size={16} /></button>
      <span className="fp-stat">{index + 1} / {images.length}</span>
      <button className="fp-button" type="button" aria-label={t("image.next")} disabled={next === undefined}
        onClick={() => { if (next !== undefined) onNavigate(next); }}><ChevronRight size={16} /></button>
    </>}
  </ImageCanvas>;
}
