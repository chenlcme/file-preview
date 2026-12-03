import { useState } from "react";
import { useI18n } from "../../lib/i18n";
import type { FileContent, ViewerMode } from "../../types/api";
import { CodeViewer } from "./CodeViewer";
import { ImageCanvas } from "./ImageCanvas";
import type { ImageCanvasProps } from "./ImageCanvas";
import type { ViewerControls } from "./shared";

const backgrounds = [
  { value: "checkerboard", labelKey: "svg.bg.checkerboard" },
  { value: "light", labelKey: "svg.bg.light" },
  { value: "dark", labelKey: "svg.bg.dark" },
] as const;

export function SvgViewer({ mode, content, ...props }: ViewerControls & ImageCanvasProps & {
  mode: ViewerMode;
  content?: FileContent;
}) {
  const { t } = useI18n();
  const [background, setBackground] = useState<(typeof backgrounds)[number]["value"]>("checkerboard");
  if (mode === "source" && content) return <CodeViewer {...props} mode={mode} content={content} language="xml" />;

  return <ImageCanvas {...props} background={background}>
    <span className="fp-spacer" />
    <div className="segmented" role="group" aria-label={t("svg.bgGroup")}>
      {backgrounds.map(({ value, labelKey }) => <button key={value} type="button"
        aria-pressed={background === value} onClick={() => setBackground(value)}>{t(labelKey)}</button>)}
    </div>
  </ImageCanvas>;
}
