import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent, RefObject } from "react";
import { useI18n } from "../../lib/i18n";
import { useSettings } from "../../lib/settings";
import type { SourceChangeMap } from "./sourceChanges";

interface CodeMinimapProps {
  lines: readonly string[];
  changes: SourceChangeMap;
  matchLines?: ReadonlySet<number>;
  bodyRef: RefObject<HTMLDivElement | null>;
}

const MINIMAP_WIDTH = 82;
const NATURAL_LINE_STEP = 2.5;
const TOOLBAR_OFFSET = 38;
const MAX_LINE_CHARS = 88;

interface ViewportRect {
  top: number;
  height: number;
  visible: boolean;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

export function CodeMinimap({ lines, changes, matchLines, bodyRef }: CodeMinimapProps) {
  const { t } = useI18n();
  const { settings } = useSettings();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [canvasHeight, setCanvasHeight] = useState(0);
  const [viewport, setViewport] = useState<ViewportRect>({ top: 0, height: 0, visible: false });
  const [dragging, setDragging] = useState(false);

  const lineCount = Math.max(1, lines.length);
  const contentHeight = canvasHeight > 0 ? Math.min(canvasHeight, lineCount * NATURAL_LINE_STEP) : 0;

  const updateViewport = useCallback(() => {
    const container = containerRef.current;
    const codeEl = bodyRef.current;
    if (!container || !codeEl || contentHeight <= 0) return;
    const scrollEl = container.closest<HTMLElement>(".main-scroll");
    if (!scrollEl) return;

    const codeHeight = codeEl.scrollHeight;
    if (codeHeight <= 0) {
      setViewport({ top: 0, height: 0, visible: false });
      return;
    }
    const scrollRect = scrollEl.getBoundingClientRect();
    const codeRect = codeEl.getBoundingClientRect();
    const codeTop = codeRect.top - scrollRect.top + scrollEl.scrollTop;
    const visibleTop = scrollEl.scrollTop + TOOLBAR_OFFSET;
    const visibleBottom = scrollEl.scrollTop + scrollEl.clientHeight;

    const startFrac = clamp((visibleTop - codeTop) / codeHeight, 0, 1);
    const endFrac = clamp((visibleBottom - codeTop) / codeHeight, 0, 1);
    const rawHeight = (endFrac - startFrac) * contentHeight;
    const height = Math.min(contentHeight, Math.max(18, rawHeight));
    const maxTop = Math.max(0, contentHeight - height);
    const top = clamp(startFrac * contentHeight, 0, maxTop);
    setViewport({ top, height, visible: rawHeight < contentHeight - 1 || lineCount > 0 });
  }, [bodyRef, contentHeight, lineCount]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const observer = new ResizeObserver((entries) => {
      const h = Math.round(entries[0]?.contentRect.height ?? 0);
      if (h > 0) setCanvasHeight(h);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    const codeEl = bodyRef.current;
    if (!container) return;
    const scrollEl = container.closest<HTMLElement>(".main-scroll");
    if (!scrollEl) return;

    updateViewport();
    let raf = 0;
    const schedule = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        updateViewport();
      });
    };
    scrollEl.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    const resizeObs = codeEl ? new ResizeObserver(schedule) : undefined;
    if (codeEl && resizeObs) resizeObs.observe(codeEl);

    return () => {
      scrollEl.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      resizeObs?.disconnect();
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [bodyRef, updateViewport]);

  // Draw miniature code lines, Git change stripes, and search match markers.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || canvasHeight <= 0 || contentHeight <= 0) return;

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(MINIMAP_WIDTH * dpr);
      canvas.height = Math.round(canvasHeight * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, MINIMAP_WIDTH, canvasHeight);

      const style = getComputedStyle(document.documentElement);
      const fg = style.getPropertyValue("--foreground").trim() || "#262923";
      const gitAdd = style.getPropertyValue("--git-added").trim() || "#1f7a4c";
      const gitMod = style.getPropertyValue("--git-modified").trim() || "#b45309";
      const gitDel = style.getPropertyValue("--git-deleted").trim() || "#be3a4c";
      const accent = style.getPropertyValue("--accent").trim() || "#3e6a58";

      const lineStep = contentHeight / lineCount;
      const barH = Math.max(1, Math.min(1.6, lineStep * 0.65));
      const padLeft = 7;
      const padRight = 9;
      const drawW = MINIMAP_WIDTH - padLeft - padRight;
      const charW = drawW / MAX_LINE_CHARS;

      // 1. Sampled miniature code bars (cap draw iterations for huge files).
      const sampleStride = Math.max(1, Math.floor(lineCount / Math.max(1, Math.floor(contentHeight * 1.25))));
      for (let i = 0; i < lines.length; i += sampleStride) {
        const text = lines[i];
        if (!text) continue;
        const y = i * lineStep;
        const change = changes.lineKind.get(i + 1);
        ctx.fillStyle = change?.kind === "add" ? gitAdd : change?.kind === "mod" ? gitMod : fg;
        ctx.globalAlpha = change ? 0.5 : 0.24;

        let col = 0;
        let runStart = -1;
        const limit = Math.min(text.length, MAX_LINE_CHARS);
        for (let c = 0; c < limit && col < MAX_LINE_CHARS; c++) {
          const ch = text[c];
          if (ch === "\t") {
            if (runStart !== -1) {
              ctx.fillRect(padLeft + runStart * charW, y, Math.max(1.5, (col - runStart) * charW), barH);
              runStart = -1;
            }
            col += 2;
          } else if (ch === " ") {
            if (runStart !== -1) {
              ctx.fillRect(padLeft + runStart * charW, y, Math.max(1.5, (col - runStart) * charW), barH);
              runStart = -1;
            }
            col += 1;
          } else {
            if (runStart === -1) runStart = col;
            col += 1;
          }
        }
        if (runStart !== -1) {
          ctx.fillRect(padLeft + runStart * charW, y, Math.max(1.5, (col - runStart) * charW), barH);
        }
      }

      // 2. Git change overview bands + crisp right-edge ruler ticks (never dropped by sampling).
      for (const block of changes.blocks) {
        const y = (block.startLine - 1) * lineStep;
        const h = block.kind === "del"
          ? 2.5
          : Math.max(2.5, (block.endLine - block.startLine + 1) * lineStep);
        const color = block.kind === "add" ? gitAdd : block.kind === "mod" ? gitMod : gitDel;

        if (block.kind !== "del") {
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.14;
          ctx.fillRect(0, y, MINIMAP_WIDTH - 4, h);
        }
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.9;
        ctx.fillRect(MINIMAP_WIDTH - 4, block.kind === "del" ? Math.max(0, y + lineStep - 1) : y, 4, h);
      }

      // 3. Search match ticks along the inner right gutter.
      if (matchLines && matchLines.size > 0) {
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.85;
        for (const lineIdx of matchLines) {
          const y = lineIdx * lineStep;
          ctx.fillRect(MINIMAP_WIDTH - 7, y, 2.5, Math.max(2, lineStep));
        }
      }

      ctx.globalAlpha = 1;
    };

    draw();
    const themeObs = new MutationObserver(draw);
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-accent"] });
    return () => themeObs.disconnect();
  }, [canvasHeight, changes, contentHeight, lineCount, lines, matchLines, settings.accent, settings.theme]);

  const scrollToClientY = useCallback((clientY: number) => {
    const container = containerRef.current;
    const codeEl = bodyRef.current;
    if (!container || !codeEl || contentHeight <= 0) return;
    const scrollEl = container.closest<HTMLElement>(".main-scroll");
    if (!scrollEl) return;

    const rect = container.getBoundingClientRect();
    const relY = clamp(clientY - rect.top, 0, contentHeight);
    const frac = relY / contentHeight;

    const scrollRect = scrollEl.getBoundingClientRect();
    const codeRect = codeEl.getBoundingClientRect();
    const codeTop = codeRect.top - scrollRect.top + scrollEl.scrollTop;
    const codeHeight = codeEl.scrollHeight;
    const visibleH = Math.max(1, scrollEl.clientHeight - TOOLBAR_OFFSET);
    const target = codeTop - TOOLBAR_OFFSET + frac * codeHeight - visibleH / 2;
    scrollEl.scrollTop = Math.max(0, target);
  }, [bodyRef, contentHeight]);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    scrollToClientY(event.clientY);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    scrollToClientY(event.clientY);
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDragging(false);
  }

  return (
    <div
      ref={containerRef}
      className={`fp-minimap ${dragging ? "is-dragging" : ""}`}
      data-no-print="true"
      role="presentation"
      aria-label={t("code.minimap")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDragging(false)}
    >
      <canvas ref={canvasRef} className="fp-minimap-canvas" />
      {viewport.visible && (
        <div
          className="fp-minimap-slider"
          style={{ transform: `translateY(${viewport.top}px)`, height: `${viewport.height}px` }}
        />
      )}
    </div>
  );
}
