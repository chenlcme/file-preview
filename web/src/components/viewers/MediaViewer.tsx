import { Music2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type { SyntheticEvent } from "react";
import { rawFileUrl } from "../../lib/api";
import { formatBytes } from "../../lib/fileTypes";
import { useI18n } from "../../lib/i18n";
import type { ImageCanvasProps } from "./ImageCanvas";

const speeds = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function MediaViewer({ meta, revision, gitRef, onDimensions, onSettled }: ImageCanvasProps) {
  const { locale, t } = useI18n();
  const [speed, setSpeed] = useState(1);
  const [result, setResult] = useState<{ url: string; failed?: boolean }>();
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const url = rawFileUrl(meta.path, { rev: revision, gitRef });
  const failed = result?.url === url && result.failed;

  useLayoutEffect(() => {
    const media = videoRef.current ?? audioRef.current;
    if (media) media.playbackRate = speed;
  }, [speed, url]);

  useLayoutEffect(() => {
    if (result?.url === url) onSettled();
  }, [result, url, onSettled]);

  function onLoadedMetadata(event: SyntheticEvent<HTMLMediaElement>) {
    const media = event.currentTarget;
    media.playbackRate = speed;
    if (media instanceof HTMLVideoElement && media.videoWidth && media.videoHeight) {
      onDimensions({ width: media.videoWidth, height: media.videoHeight });
    }
    setResult({ url });
  }

  const mediaProps = {
    src: url, controls: true, preload: "metadata" as const, onLoadedMetadata,
    onError: () => setResult({ url, failed: true }),
  };

  return <section className={`fp-panel fp-media ${meta.kind === "audio" ? "fp-audio" : ""}`} aria-label={t("media.player", { kind: meta.kind })}>
    <div className="fp-toolbar" data-no-print="true">
      <span className="fp-badge">{meta.ext.replace(/^\./, "") || meta.kind}</span>
      <span className="fp-spacer" />
      <label className="fp-speed">{t("media.speed")}
        <select className="fp-field" value={speed} aria-label={t("media.speedLabel")} onChange={(event) => setSpeed(Number(event.target.value))}>
          {speeds.map((rate) => <option key={rate} value={rate}>{rate}×</option>)}
        </select>
      </label>
    </div>
    {meta.kind === "video" ? <div className="fp-video-stage">
      <video ref={videoRef} key={url} {...mediaProps} aria-label={meta.name} playsInline />
    </div> : <div className="fp-audio-stage">
      <div className="fp-audio-art"><Music2 size={32} strokeWidth={1.5} aria-hidden /></div>
      <div className="fp-audio-track">
        <strong>{meta.name}</strong>
        <span>{formatBytes(meta.size, locale)}</span>
        <audio ref={audioRef} key={url} {...mediaProps} aria-label={meta.name} />
      </div>
    </div>}
    {failed && <p className="fp-notice fp-error" role="alert">{t("media.playError")}</p>}
  </section>;
}
