import {
  ClipboardCopy, Download, ExternalLink, FolderOpen, Info, Link2,
  Monitor, Moon, PanelLeftOpen, PanelRightOpen, Printer, Settings, Sun,
} from "lucide-react";
import type { ReactNode } from "react";
import { rawFileUrl } from "../lib/api";
import { getAvailableModes } from "../lib/fileTypes";
import { useI18n } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import type { AppConfig, FileMeta, GitStatus, ThemeMode, ViewerMode } from "../types/api";
import { BreadcrumbNav } from "./BreadcrumbNav";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

interface TopBarProps {
  onSwitchWorkspace?: (id: string | null) => void;
  config: AppConfig;
  contextPath: string;
  activeMeta?: FileMeta;
  viewerMode?: ViewerMode;
  hasGitDiff?: boolean;
  gitRef?: string;
  commitRef?: string;
  gitStatus?: GitStatus;
  sidebarOpen: boolean;
  sidebarPosition: "left" | "right";
  infoOpen: boolean;
  settingsOpen: boolean;
  hidden: boolean;
  ignoreNoise: boolean;
  treeRevision: number;
  copyable: boolean;
  onSelect: (path: string) => void;
  onToggleSidebar: () => void;
  onToggleInfo: () => void;
  onOpenSettings: () => void;
  onModeChange: (mode: ViewerMode) => void;
  onCopyContent: () => void;
  onCopyPath: () => void;
  onAction: (action: "reveal" | "open") => void;
}

function IconButton({
  label, onClick, pressed, controls, children,
}: {
  label: string;
  onClick: () => void;
  pressed?: boolean;
  controls?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" className="icon-button" title={label} aria-label={label}
      aria-pressed={pressed} aria-controls={controls} onClick={onClick}>
      {children}
    </button>
  );
}

const themeModes: ThemeMode[] = ["light", "dark", "system"];
const themeIcons = { light: Sun, dark: Moon, system: Monitor };

export function TopBar(props: TopBarProps) {
  const { mode, setMode } = useTheme();
  const { t } = useI18n();
  const ThemeIcon = themeIcons[mode];
  const nextTheme = themeModes[(themeModes.indexOf(mode) + 1) % themeModes.length];
  const modes = props.activeMeta?.kind ? [...getAvailableModes(props.activeMeta.kind)] : [];
  if (props.hasGitDiff && !props.gitRef) modes.push({ id: "diff", label: "Diff" });
  const modKey = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl";
  const themeLabel = t(`topbar.theme.${mode}`);
  const nextThemeLabel = t(`topbar.theme.${nextTheme}`);

  return (
    <header className="topbar" data-no-print="true">
      <div className="topbar-location">
        {!props.sidebarOpen && props.sidebarPosition === "left" && (
          <IconButton label={t("sidebar.expand")} pressed={false}
            controls="fp-sidebar" onClick={props.onToggleSidebar}>
            <PanelLeftOpen size={17} />
          </IconButton>
        )}
        {props.config.daemon && props.onSwitchWorkspace && (
          <WorkspaceSwitcher currentWorkspaceId={props.config.workspaceId} isLocalhost={props.config.isLocalhost}
            onSwitchWorkspace={props.onSwitchWorkspace} />
        )}
        <BreadcrumbNav
          config={props.config}
          contextPath={props.commitRef ? "" : props.contextPath}
          commitRef={props.commitRef}
          gitStatus={props.gitStatus}
          activeMeta={props.activeMeta}
          isDiff={props.viewerMode === "diff"}
          hidden={props.hidden}
          ignoreNoise={props.ignoreNoise}
          treeRevision={props.treeRevision}
          onSelect={props.onSelect}
        />
      </div>
      <div className="topbar-actions">
        {modes.length > 1 && (
          <div className="segmented viewer-modes" role="group" aria-label={t("topbar.viewerMode")}>
            {modes.map(({ id }) => (
              <button key={id} type="button" aria-pressed={props.viewerMode === id} onClick={() => props.onModeChange(id)}>
                {t(`mode.${id}`)}
              </button>
            ))}
          </div>
        )}
        <div className="action-group">
          <IconButton label={t("topbar.themeSwitch", { current: themeLabel, next: nextThemeLabel })} onClick={() => setMode(nextTheme)}>
            <ThemeIcon size={16} />
          </IconButton>
          {!props.commitRef && <IconButton label={t("topbar.info")} pressed={props.infoOpen} controls="fp-info" onClick={props.onToggleInfo}>
            <Info size={16} />
          </IconButton>}
          <IconButton label={t("topbar.settings", { mod: modKey })} pressed={props.settingsOpen} onClick={props.onOpenSettings}>
            <Settings size={16} />
          </IconButton>
        </div>
        <div className="action-group file-actions">
          {props.copyable && (
            <IconButton label={t("topbar.copyContent")} onClick={props.onCopyContent}><ClipboardCopy size={16} /></IconButton>
          )}
          {!props.commitRef && <IconButton label={t("topbar.copyPath")} onClick={props.onCopyPath}><Link2 size={17} /></IconButton>}
          {props.activeMeta && !props.activeMeta.isDir && (
            <a className="icon-button" href={rawFileUrl(props.activeMeta.path, { download: true, gitRef: props.gitRef })}
              title={t("topbar.download")} aria-label={t("topbar.download")}><Download size={16} /></a>
          )}
          <IconButton label={t("topbar.print")} onClick={() => window.print()}><Printer size={16} /></IconButton>
          {props.config.isLocalhost && props.activeMeta && !props.gitRef && (
            <>
              <IconButton label={t("topbar.reveal")} onClick={() => props.onAction("reveal")}><FolderOpen size={17} /></IconButton>
              <IconButton label={t("topbar.open")} onClick={() => props.onAction("open")}><ExternalLink size={16} /></IconButton>
            </>
          )}
        </div>
        {!props.sidebarOpen && props.sidebarPosition === "right" && (
          <div className="action-group sidebar-expand-right">
            <IconButton label={t("sidebar.expand")} pressed={false}
              controls="fp-sidebar" onClick={props.onToggleSidebar}>
              <PanelRightOpen size={17} />
            </IconButton>
          </div>
        )}
      </div>
    </header>
  );
}
