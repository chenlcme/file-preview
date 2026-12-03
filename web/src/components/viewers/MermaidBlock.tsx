import { useEffect, useState } from "react";
import { useI18n } from "../../lib/i18n";
import { useTheme } from "../../lib/theme";
import { CopyButton } from "./shared";
import type { ViewerControls } from "./shared";

let nextId = 0;
let renderQueue = Promise.resolve();

export function MermaidBlock({ source, onCopy }: Pick<ViewerControls, "onCopy"> & { source: string }) {
  const { resolved } = useTheme();
  const { t } = useI18n();
  const [zoom, setZoom] = useState(1);
  const [showSource, setShowSource] = useState(false);
  const [result, setResult] = useState<{ source: string; theme: string; svg?: string; error?: string }>();
  const current = result?.source === source && result.theme === resolved ? result : undefined;

  useEffect(() => {
    let cancelled = false;
    // Mermaid configuration is global, including the theme used during rendering.
    renderQueue = renderQueue.then(async () => {
      if (cancelled) return;
      try {
        const { default: mermaid } = await import("mermaid");
        if (cancelled) return;
        mermaid.initialize({
          startOnLoad: false,
          theme: resolved === "dark" ? "dark" : "default",
          securityLevel: "strict",
          suppressErrorRendering: true,
        });
        const { svg } = await mermaid.render(`fp-mermaid-${++nextId}`, source);
        if (!cancelled) setResult({ source, theme: resolved, svg });
      } catch (error) {
        if (!cancelled) setResult({
          source, theme: resolved,
          error: error instanceof Error ? error.message : "Unable to render diagram.",
        });
      }
    });
    return () => { cancelled = true; };
  }, [source, resolved]);

  return <div className="fp-panel fp-md-block" data-diagram-pending={!current ? "" : undefined}>
    <div className="fp-toolbar" data-no-print="true">
      <span className="fp-badge">Mermaid</span>
      {current?.svg && !showSource && <>
        <button type="button" className="fp-button" aria-label={t("mermaid.zoomOut")} disabled={zoom <= 0.5}
          onClick={() => setZoom(Math.max(0.5, zoom - 0.25))}>−</button>
        <button type="button" className="fp-button" aria-label={t("mermaid.zoomReset")} onClick={() => setZoom(1)}>{zoom * 100}%</button>
        <button type="button" className="fp-button" aria-label={t("mermaid.zoomIn")} disabled={zoom >= 3}
          onClick={() => setZoom(Math.min(3, zoom + 0.25))}>+</button>
      </>}
      <span className="fp-spacer" />
      {current?.svg && <button type="button" className="fp-button" aria-pressed={showSource}
        onClick={() => setShowSource(!showSource)}>{t("mermaid.source")}</button>}
      <CopyButton value={source} onCopy={onCopy} />
    </div>
    {!current && <p className="fp-notice" role="status">{t("mermaid.rendering")}</p>}
    {current?.error && <p className="fp-notice fp-error" role="status">{t("mermaid.error", { error: current.error })}</p>}
    {(current?.error || showSource) && <pre><code>{source}</code></pre>}
    {current?.svg && !showSource && <div className="fp-diagram fp-overflow">
      <div style={{ width: `${zoom * 100}%` }} dangerouslySetInnerHTML={{ __html: current.svg }} />
    </div>}
  </div>;
}
