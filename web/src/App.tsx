import { AlertCircle, Check, Files, FolderOpen, LoaderCircle, Search } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { InfoDrawer } from "./components/InfoDrawer";
import type { ImageDimensions } from "./components/InfoDrawer";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { TopBar } from "./components/TopBar";
import { ViewerHost } from "./components/viewers/ViewerHost";
import { fetchConfig, fetchMeta, fetchTree, triggerAction, useLiveReload } from "./lib/api";
import { defaultViewerMode } from "./lib/fileTypes";
import { useI18n } from "./lib/i18n";
import { useSettings } from "./lib/settings";
import { useResource } from "./lib/useResource";
import type { AppConfig, TocHeading, ViewerMode, WatchEvent } from "./types/api";

type RouteView = "auto" | "file";

interface Selection {
  path: string;
  view: RouteView;
}

const noHeadings: readonly TocHeading[] = [];

function readSelection(config: AppConfig): Selection {
  const query = new URLSearchParams(window.location.search);
  const view = query.get("view");
  return {
    path: query.get("path") ?? (config.mode === "file" ? config.initialPath : ""),
    view: view === "file" ? "file" : "auto",
  };
}

function parentPath(path: string) {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

function containsPath(directory: string, path: string) {
  return !directory || directory === path || path.startsWith(`${directory}/`);
}

function isTyping(target: EventTarget | null) {
  return target instanceof HTMLElement && (
    target.isContentEditable || Boolean(target.closest("input, textarea, select, [role='textbox']"))
  );
}

function Workspace({ config }: { config: AppConfig }) {
  const { settings, updateSettings, loaded: settingsLoaded } = useSettings();
  const { t } = useI18n();
  const [selection, setSelection] = useState(() => readSelection(config));
  const [sidebarOpen, setSidebarOpen] = useState(() => config.mode === "file" ? !settings.collapseSidebarOnFile : true);
  const [sidebarTouched, setSidebarTouched] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cliHidden, setCliHidden] = useState<boolean | undefined>(() =>
    config.showHiddenExplicit ? config.showHidden : undefined,
  );
  const [treeRevision, setTreeRevision] = useState(0);
  const [fileRevision, setFileRevision] = useState(0);
  const [modeChoice, setModeChoice] = useState<{ path: string; mode: ViewerMode }>();
  const [copyText, setCopyText] = useState<{ path: string; text?: string }>();
  const [outline, setOutline] = useState<{ path: string; headings: readonly TocHeading[] }>();
  const [dimensions, setDimensions] = useState<{ path: string; revision: number; size: ImageDimensions }>();
  const [truncatedState, setTruncatedState] = useState<{ path: string; truncated: boolean }>();
  const [toast, setToast] = useState<{ message: string; failed: boolean }>();
  const mainScrollRef = useRef<HTMLElement>(null);
  const savedScroll = useRef<{ selection: Selection; top: number }>(null);

  const hidden = cliHidden ?? settings.showHidden;
  const ignoreNoise = settings.ignoreNoiseDirs;

  useEffect(() => {
    if (config.mode === "file" && settingsLoaded && !sidebarTouched) {
      setSidebarOpen(!settings.collapseSidebarOnFile);
    }
  }, [config.mode, settings.collapseSidebarOnFile, settingsLoaded, sidebarTouched]);

  useEffect(() => {
    const onPopState = () => {
      setSelection(readSelection(config));
      setModeChoice(undefined);
      setPaletteOpen(false);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [config]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const loadMeta = useCallback(
    (signal: AbortSignal) => fetchMeta(selection.path, hidden, signal),
    [selection.path, hidden, fileRevision],
  );
  const meta = useResource(JSON.stringify([selection.path, hidden]), loadMeta);
  const selectedMeta = meta.data;
  const directoryContext = selectedMeta?.isDir ?? !selection.path;
  const requestedReadme = selectedMeta?.isDir ? selectedMeta.readmePath : "";
  const loadReadme = useCallback(
    (signal: AbortSignal) => fetchMeta(requestedReadme || "", hidden, signal),
    [requestedReadme, hidden, fileRevision],
  );
  const readme = useResource(requestedReadme ? JSON.stringify([requestedReadme, hidden]) : null, loadReadme);
  const fileMeta = selectedMeta && !selectedMeta.isDir ? selectedMeta : readme.data;
  const filePath = fileMeta?.path;
  const activeMeta = fileMeta ?? selectedMeta;
  const contextualPath = activeMeta?.path || selectedMeta?.path || selection.path;
  const directoryPath = selectedMeta ? (selectedMeta.isDir ? selectedMeta.path : parentPath(selectedMeta.path)) : null;

  const defaultModeForKind = fileMeta?.kind === "data"
    ? settings.defaultDataMode
    : fileMeta?.kind
      ? defaultViewerMode(fileMeta.kind)
      : "source";
  const viewerMode = (modeChoice?.path === filePath ? modeChoice?.mode : undefined) ?? defaultModeForKind;

  const loadTree = useCallback(
    (signal: AbortSignal) => fetchTree(directoryPath ?? "", hidden, signal, ignoreNoise),
    [directoryPath, hidden, ignoreNoise, treeRevision],
  );
  const directory = useResource(
    directoryPath === null ? null : JSON.stringify([directoryPath, hidden, ignoreNoise]),
    loadTree,
  );

  const navigate = useCallback((path: string, view: RouteView = "auto", anchor = "") => {
    setPaletteOpen(false);
    if (path === selection.path && view === selection.view) return;
    const url = new URL(window.location.href);
    url.searchParams.set("path", path);
    url.searchParams.set("view", view);
    url.hash = anchor;
    window.history.pushState(null, "", url);
    setModeChoice(undefined);
    setSelection({ path, view });
  }, [selection]);
  const onSelect = useCallback((path: string, anchor?: string) => navigate(path, "auto", anchor), [navigate]);

  useLayoutEffect(() => {
    savedScroll.current = null;
    mainScrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [selection]);

  const onWatch = useCallback((event: WatchEvent) => {
    setTreeRevision((revision) => revision + 1);
    const effectivePath = filePath ?? (requestedReadme || selection.path);
    const affectsActive = event.path === effectivePath || event.path === selection.path ||
      (event.isDir && containsPath(event.path, effectivePath));
    const resourceDirectory = parentPath(effectivePath);
    const affectsResources = (fileMeta?.kind === "markdown" || fileMeta?.kind === "html") &&
      containsPath(resourceDirectory, event.path);
    const affectsReadme = directoryContext &&
      parentPath(event.path) === selection.path && /^readme\.md$/i.test(event.path.split("/").at(-1) ?? "");
    const affectsDirectory = directoryContext && containsPath(selection.path, event.path);
    const refreshFile = affectsActive || affectsResources || affectsReadme;
    if (refreshFile || (filePath === undefined && affectsDirectory)) {
      if (!savedScroll.current) savedScroll.current = { selection, top: mainScrollRef.current?.scrollTop ?? 0 };
      if (refreshFile) setFileRevision((revision) => revision + 1);
    }
  }, [directoryContext, fileMeta?.kind, filePath, requestedReadme, selection]);
  const liveStatus = useLiveReload(onWatch, settings.liveReload);

  const restoreScroll = useCallback(() => {
    const saved = savedScroll.current;
    if (meta.pending || readme.pending || !saved || saved.selection !== selection) return;
    if (mainScrollRef.current) mainScrollRef.current.scrollTop = saved.top;
    savedScroll.current = null;
  }, [meta.pending, readme.pending, selection]);

  useLayoutEffect(() => {
    if (!fileMeta && !directory.pending) restoreScroll();
  }, [directory.pending, fileMeta, restoreScroll, treeRevision]);

  const updateText = useCallback((text?: string) => {
    if (filePath !== undefined) setCopyText({ path: filePath, text });
  }, [filePath]);

  const updateOutline = useCallback((headings: readonly TocHeading[]) => {
    if (filePath !== undefined) setOutline({ path: filePath, headings });
  }, [filePath]);

  const updateDimensions = useCallback((size: ImageDimensions) => {
    if (filePath !== undefined) setDimensions({ path: filePath, revision: fileRevision, size });
  }, [filePath, fileRevision]);

  const updateTruncated = useCallback((truncated: boolean) => {
    if (filePath !== undefined) setTruncatedState({ path: filePath, truncated });
  }, [filePath]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.isComposing || event.defaultPrevented) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === "k") {
        event.preventDefault();
        if (!event.repeat) {
          setSettingsOpen(false);
          setPaletteOpen((open) => !open);
        }
        return;
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === ",") {
        event.preventDefault();
        if (!event.repeat) {
          setPaletteOpen(false);
          setSettingsOpen((open) => !open);
        }
        return;
      }
      if (paletteOpen || settingsOpen) {
        if (event.key === "Escape") {
          event.preventDefault();
          setPaletteOpen(false);
          setSettingsOpen(false);
        }
        return;
      }
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key === "Escape") {
        setInfoOpen(false);
      } else if (key === "[") {
        event.preventDefault();
        if (!event.repeat) {
          setSidebarTouched(true);
          setSidebarOpen((open) => !open);
        }
      } else if (key === "i") {
        event.preventDefault();
        if (!event.repeat) setInfoOpen((open) => !open);
      } else {
        const next = key === "j" || key === "arrowdown";
        const previous = key === "k" || key === "arrowup";
        if (!next && !previous) return;
        if (fileMeta?.kind === "image" && key.startsWith("arrow")) return;
        const files = directory.data?.entries.filter((entry) => !entry.isDir);
        if (!files?.length) return;
        const index = files.findIndex((entry) => entry.path === filePath);
        const target = files[index === -1 ? (next ? 0 : files.length - 1) : index + (next ? 1 : -1)];
        if (target) {
          event.preventDefault();
          navigate(target.path, "file");
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [directory.data, fileMeta?.kind, filePath, navigate, paletteOpen, settingsOpen]);

  async function copy(value: string, message: string) {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(value);
      } else {
        const previousFocus = document.activeElement;
        const field = document.createElement("textarea");
        field.value = value;
        field.readOnly = true;
        field.style.cssText = "position:fixed;inset:0 auto auto -999px";
        document.body.append(field);
        try {
          field.select();
          if (!document.execCommand("copy")) throw new Error("Copy failed");
        } finally {
          field.remove();
          if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
        }
      }
      setToast({ message, failed: false });
    } catch {
      setToast({ message: t("toast.copyFailed"), failed: true });
    }
  }

  async function runAction(action: "reveal" | "open") {
    if (!activeMeta) return;
    try {
      await triggerAction(action, activeMeta.path);
      setToast({ message: action === "reveal" ? t("toast.revealed") : t("toast.opened"), failed: false });
    } catch (error) {
      setToast({ message: error instanceof Error ? error.message : t("toast.desktopActionFailed"), failed: true });
    }
  }

  const currentText = copyText?.path === filePath ? copyText?.text : undefined;
  const currentHeadings = outline?.path === filePath ? outline?.headings ?? noHeadings : noHeadings;
  const currentDimensions = dimensions?.path === filePath && dimensions?.revision === fileRevision &&
    viewerMode !== "source" ? dimensions.size : undefined;
  const error = meta.error ?? readme.error;
  const modKey = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl";

  return (
    <div className={`workbench ${settings.sidebarPosition === "right" ? "is-sidebar-right" : ""}`}>
      <Sidebar
        config={config}
        open={sidebarOpen}
        hidden={hidden}
        ignoreNoise={ignoreNoise}
        position={settings.sidebarPosition}
        selectedPath={contextualPath}
        treeRevision={treeRevision}
        onSelect={onSelect}
        onToggle={() => {
          setSidebarTouched(true);
          setSidebarOpen((open) => !open);
        }}
        onToggleHidden={() => {
          setCliHidden(undefined);
          updateSettings({ showHidden: !hidden });
        }}
        onSearch={() => setPaletteOpen(true)}
      />
      <div className="workspace">
        <TopBar
          config={config}
          contextPath={contextualPath}
          activeMeta={activeMeta}
          viewerMode={viewerMode}
          sidebarOpen={sidebarOpen}
          sidebarPosition={settings.sidebarPosition}
          infoOpen={infoOpen}
          settingsOpen={settingsOpen}
          hidden={hidden}
          ignoreNoise={ignoreNoise}
          treeRevision={treeRevision}
          copyable={currentText !== undefined}
          onSelect={onSelect}
          onToggleSidebar={() => {
            setSidebarTouched(true);
            setSidebarOpen((open) => !open);
          }}
          onToggleInfo={() => setInfoOpen((open) => !open)}
          onOpenSettings={() => setSettingsOpen(true)}
          onModeChange={(mode) => { if (filePath !== undefined) setModeChoice({ path: filePath, mode }); }}
          onCopyContent={() => { if (currentText !== undefined) void copy(currentText, t("toast.contentCopied")); }}
          onCopyPath={() => void copy((config.isLocalhost ? activeMeta?.absPath : undefined) ??
            (activeMeta?.path || contextualPath || "."), t("toast.pathCopied"))}
          onAction={(action) => void runAction(action)}
        />
        <div className="workspace-body">
          <main ref={mainScrollRef} className="main-scroll">
            {error && <p className="main-message" role="alert">{error}</p>}
            {!error && (!selectedMeta || (readme.pending && !fileMeta)) && (
              <p className="main-message" role="status">{t("app.loadingPreview")}</p>
            )}
            {!error && fileMeta && (
              <ViewerHost key={fileMeta.path} meta={fileMeta} mode={viewerMode} revision={fileRevision}
                isLocalhost={config.isLocalhost} onNavigate={onSelect} onCopy={(value, label) => void copy(value, label)}
                onAction={(action) => void runAction(action)} onText={updateText} onToc={updateOutline}
                onDimensions={updateDimensions} onTruncated={updateTruncated} onSettled={restoreScroll} />
            )}
            {!error && selectedMeta?.isDir && !fileMeta && !readme.pending && (
              <div className="empty-state">
                <span className="empty-state-icon" aria-hidden><FolderOpen size={24} strokeWidth={1.6} /></span>
                <p>{t("app.emptyStateHint")}</p>
                <button type="button" className="fp-button" onClick={() => setPaletteOpen(true)}>
                  <Search size={14} aria-hidden /> {t("app.searchFilesKbd")} <kbd>{modKey} K</kbd>
                </button>
              </div>
            )}
          </main>
          <InfoDrawer
            open={infoOpen} meta={activeMeta} localhost={config.isLocalhost} headings={currentHeadings}
            dimensions={currentDimensions} scrollRef={mainScrollRef} onClose={() => setInfoOpen(false)}
          />
        </div>
        {settings.showStatusBar && (
          <StatusBar
            liveStatus={liveStatus}
            meta={activeMeta}
            dimensions={currentDimensions}
            truncated={filePath !== undefined && truncatedState?.path === filePath ? truncatedState.truncated : false}
            infoOpen={infoOpen}
            onToggleInfo={() => setInfoOpen((open) => !open)}
          />
        )}
      </div>
      {paletteOpen && (
        <CommandPalette hidden={hidden} ignoreNoise={ignoreNoise} onClose={() => setPaletteOpen(false)} onSelect={onSelect} />
      )}
      {settingsOpen && <SettingsModal version={config.version} onClose={() => setSettingsOpen(false)} />}
      {toast && (
        <div className="toast" data-no-print="true" role={toast.failed ? "alert" : "status"}>
          {toast.failed ? <AlertCircle size={17} /> : <Check size={17} />}
          {toast.message}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const { t } = useI18n();
  const [attempt, setAttempt] = useState(0);
  const load = useCallback((signal: AbortSignal) => fetchConfig(signal), [attempt]);
  const config = useResource("config", load);

  if (config.data) return <Workspace config={config.data} />;

  return (
    <main className="startup">
      <span className="workspace-icon"><Files size={20} /></span>
      {config.error ? (
        <>
          <h1>{t("app.loadErrorTitle")}</h1>
          <p role="alert">{config.error}</p>
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>{t("app.tryAgain")}</button>
        </>
      ) : <p role="status"><LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" /> {t("app.loadingWorkspace")}</p>}
    </main>
  );
}
