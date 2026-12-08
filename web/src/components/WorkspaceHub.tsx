import { AlertTriangle, FolderGit2, FolderOpen, Monitor, Moon, RefreshCw, Settings, Sun, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { fetchWorkspaces, removeWorkspace } from "../lib/api";
import { useI18n } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import { useResource } from "../lib/useResource";
import type { Locale } from "../types/api";
import { SettingsModal } from "./SettingsModal";

interface WorkspaceHubProps {
  version: string;
  isLocalhost: boolean;
  onOpenWorkspace: (id: string) => void;
}

const themeIcons = { light: Sun, dark: Moon, system: Monitor };
const nextTheme = { light: "dark", dark: "system", system: "light" } as const;
const relativeUnits = [["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]] as const;

function relativeTime(value: string, locale: Locale) {
  const seconds = (Date.parse(value) - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return null;
  const [unit, scale] = relativeUnits.find(([, scale]) => Math.abs(seconds) >= scale) ?? relativeUnits[3];
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(Math.trunc(seconds / scale), unit);
}

export function WorkspaceHub({ version, isLocalhost, onOpenWorkspace }: WorkspaceHubProps) {
  const { t, locale } = useI18n();
  const { mode, setMode } = useTheme();
  const ThemeIcon = themeIcons[mode];
  const themeLabel = t("topbar.themeSwitch", {
    current: t(`topbar.theme.${mode}`), next: t(`topbar.theme.${nextTheme[mode]}`),
  });
  const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  const shortcut = isMac ? "⌘," : "Ctrl+,";
  const settingsLabel = t("topbar.settings", { mod: isMac ? "⌘" : "Ctrl" });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [revision, setRevision] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState(false);
  const load = useCallback((signal: AbortSignal) => fetchWorkspaces(signal), [revision]);
  const { data, pending, error } = useResource("workspace-hub", load);
  const query = filter.trim().toLocaleLowerCase(locale);
  const workspaces = data?.workspaces ?? [];
  const visible = workspaces.filter(({ rootName, rootPath }) =>
    rootName.toLocaleLowerCase(locale).includes(query) || rootPath?.toLocaleLowerCase(locale).includes(query));

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
      if ((event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        if (!event.repeat) setSettingsOpen((open) => !open);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  async function remove(id: string) {
    setRemoving(id);
    setRemoveError(false);
    try {
      await removeWorkspace(id);
      setRevision((value) => value + 1);
    } catch {
      setRemoveError(true);
    } finally {
      setRemoving(null);
    }
  }

  return (
    <div className="hub-page">
      <header className="topbar">
        <div className="hub-brand"><span>fp</span><span className="hub-version">{version}</span></div>
        <div className="topbar-actions">
          <button type="button" className="icon-button" onClick={() => setMode(nextTheme[mode])}
            aria-label={themeLabel} title={themeLabel}>
            <ThemeIcon size={16} aria-hidden />
          </button>
          <button type="button" className="fp-button" title={settingsLabel} aria-label={settingsLabel}
            aria-keyshortcuts="Meta+, Control+," onClick={() => setSettingsOpen(true)}>
            <Settings size={16} aria-hidden /><kbd>{shortcut}</kbd>
          </button>
        </div>
      </header>
      <main className="hub-content">
        <h1>{t("workspaces.title")}</h1>
        <div className="hub-tools">
          <input type="search" className="fp-field" aria-label={t("workspaces.filter")}
            placeholder={t("workspaces.filter")} value={filter} onChange={(event) => setFilter(event.currentTarget.value)} />
          <button type="button" className="fp-button" disabled={pending || removing !== null} onClick={() => {
            setRemoveError(false);
            setRevision((value) => value + 1);
          }}>
            <RefreshCw size={14} aria-hidden />{t("workspaces.refresh")}
          </button>
        </div>
        {removeError && <p className="hub-message" role="alert">{t("workspaces.removeError")}</p>}
        {error && <p className="hub-message" role="alert">{error}</p>}
        {pending && !data && <p className="hub-message" role="status">{t("workspaces.loading")}</p>}
        {data && !error && (visible.length === 0 ? (
          <div className="hub-empty">
            <FolderOpen size={26} aria-hidden />
            <p>{t(workspaces.length ? "workspaces.noMatches" : "workspaces.empty")}</p>
            <p>{t("workspaces.cliHint")} <code>fp /path/to/project</code></p>
          </div>
        ) : (
          <ul className="hub-list" aria-busy={pending}>
            {visible.map((ws) => {
              const FolderIcon = ws.git ? FolderGit2 : FolderOpen;
              const lastAccessed = relativeTime(ws.lastAccessed, locale);
              const status = t(!ws.exists ? "workspaces.missing" : ws.watching ? "workspaces.live" :
                ws.active ? "workspaces.active" : "workspaces.idle");
              const removeLabel = t("workspaces.remove", { name: ws.rootName });
              return (
                <li className="hub-row" key={ws.id}>
                  <button type="button" className="hub-open" disabled={!ws.exists || removing === ws.id}
                    onClick={() => onOpenWorkspace(ws.id)}>
                    <FolderIcon size={21} className="hub-folder" aria-hidden />
                    <span className="hub-label">
                      <strong className="truncate">{ws.rootName}</strong>
                      {ws.rootPath && <span className="hub-path truncate" title={ws.rootPath}>{ws.rootPath}</span>}
                    </span>
                    <span className="hub-details">
                      <span className={ws.exists ? "hub-status" : "hub-status hub-missing"}>
                        {!ws.exists ? <AlertTriangle size={13} aria-hidden /> :
                          ws.watching ? <span className="hub-dot is-live" aria-hidden /> : null}
                        {status}
                      </span>
                      {lastAccessed && <time dateTime={ws.lastAccessed} title={ws.lastAccessed}>{lastAccessed}</time>}
                    </span>
                  </button>
                  {isLocalhost && <button type="button" className="icon-button hub-remove" aria-label={removeLabel}
                    title={removeLabel} disabled={removing !== null || pending} onClick={(event) => {
                      event.stopPropagation();
                      void remove(ws.id);
                    }}>
                    <Trash2 size={15} aria-hidden />
                  </button>}
                </li>
              );
            })}
          </ul>
        ))}
      </main>
      {settingsOpen && <SettingsModal version={version} onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
