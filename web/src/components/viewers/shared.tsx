import { Copy, Download, ExternalLink, Search } from "lucide-react";
import type { ComponentPropsWithRef } from "react";
import { rawFileUrl } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import type { FileContent, FileMeta, ViewerMode } from "../../types/api";

export interface ViewerControls {
  meta: FileMeta;
  revision: number;
  gitRef?: string;
  gitEnabled?: boolean;
  gitRevision?: number;
  hasGitDiff?: boolean;
  gitOldPath?: string;
  onOpenDiff?: () => void;
  onOpenCommit?: (hash: string) => void;
  isLocalhost: boolean;
  onCopy: (value: string, label: string) => void;
  onAction: (action: "open" | "reveal") => void;
}

export interface TextViewerProps extends ViewerControls {
  content: FileContent;
  mode: ViewerMode;
}

export function CopyButton({ value, onCopy }: Pick<ViewerControls, "onCopy"> & { value: string }) {
  const { t } = useI18n();
  return <button className="fp-button" type="button" onClick={() => onCopy(value, t("toast.contentCopied"))}>
    <Copy size={13} aria-hidden /> {t("viewer.copy")}
  </button>;
}

export function ViewerSearch(props: Omit<ComponentPropsWithRef<"input">, "type">) {
  return <label className="fp-field fp-search">
    <Search size={14} aria-hidden />
    <input {...props} type="search" />
  </label>;
}

export function TruncationNotice({ meta, gitRef, isLocalhost, onAction }:
  Pick<ViewerControls, "meta" | "gitRef" | "isLocalhost" | "onAction">) {
  const { t } = useI18n();
  return <div className="fp-notice" role="status">
    <span>{t(gitRef ? "git.snapshot.truncated" : "viewer.truncated")}</span>
    <a className="fp-button" href={rawFileUrl(meta.path, { download: true, gitRef })}><Download size={13} aria-hidden /> {t("topbar.download")}</a>
    {isLocalhost && !gitRef && <button className="fp-button" type="button" onClick={() => onAction("open")}>
      <ExternalLink size={13} aria-hidden /> {t("viewer.openExternally")}
    </button>}
  </div>;
}

export function isEditing(target: EventTarget | null) {
  return target instanceof HTMLElement &&
    (target.isContentEditable || Boolean(target.closest("input, textarea, select, [role='textbox']")));
}
