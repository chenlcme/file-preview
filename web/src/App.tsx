import { AlertCircle, Check, Files, FolderOpen, History, LoaderCircle, Search } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CommandPalette } from "./components/CommandPalette";
import { GitHistoryPane } from "./components/GitHistoryPane";
import type { HistoryScope } from "./components/GitHistoryPane";
import { InfoDrawer } from "./components/InfoDrawer";
import type { ImageDimensions } from "./components/InfoDrawer";
import { SettingsModal } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { TopBar } from "./components/TopBar";
import { WorkspaceHub } from "./components/WorkspaceHub";
import { CommitDetailView } from "./components/viewers/CommitDetailView";
import { DiffViewer } from "./components/viewers/DiffViewer";
import { ViewerHost } from "./components/viewers/ViewerHost";
import { fetchConfig, fetchGitStatus, fetchMeta, fetchTree, getWorkspaceId, triggerAction, useLiveReload } from "./lib/api";
import { defaultViewerMode, fullGitHash, shortGitRef } from "./lib/fileTypes";
import { useI18n } from "./lib/i18n";
import { useSettings } from "./lib/settings";
import { useResource } from "./lib/useResource";
import type { AppConfig, DiffScope, GitChangeEntry, GitStatus, SidebarTab, TocHeading, ViewerMode, WatchEvent } from "./types/api";

type Selection =
  | { path: string; view: "auto" | "file" }
  | { path: string; view: "diff"; scope: "unstaged" | "staged"; oldPath?: string }
  | { path: string; view: "commit"; commitRef: string }
  | { path: string; view: "snapshot"; gitRef: string };

const noHeadings: readonly TocHeading[] = [];

function readSelection(config: AppConfig): Selection {
  const query = new URLSearchParams(window.location.search);
  const view = query.get("view");
  const commitRef = query.get("commit");
  const gitRef = query.get("ref");
  if (config.git && commitRef) return { view: "commit", commitRef, path: query.get("path") ?? "" };
  const path = query.get("path") ?? (config.mode === "file" ? config.initialPath : "");
  if (config.git && path && gitRef) return { path, view: "snapshot", gitRef };
  if (config.git && path && view === "diff") {
    return { path, view, scope: query.get("scope") === "staged" ? "staged" : "unstaged", oldPath: query.get("oldPath") || undefined };
  }
  return { path, view: view === "file" ? "file" : "auto" };
}

function changesForPath(status: GitStatus | undefined, path: string) {
  if (!status || !Object.hasOwn(status.fileStatus, path)) return {};
  const matches = (entry: GitChangeEntry) => entry.path === path;
  return {
    staged: status.staged.find(matches),
    unstaged: status.unstaged.find(matches) ?? status.untracked.find(matches) ?? status.conflicted.find(matches),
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

function Workspace({ config, onSwitchWorkspace, onRefreshConfig }: {
  config: AppConfig;
  onSwitchWorkspace: (id: string | null) => void;
  onRefreshConfig: () => void;
}) {
  const { settings, updateSettings, loaded: settingsLoaded } = useSettings();
  const { t } = useI18n();
  const [selection, setSelection] = useState(() => readSelection(config));
  const [sidebarOpen, setSidebarOpen] = useState(() => config.mode === "file" ? !settings.collapseSidebarOnFile : true);
  const [sidebarTouched, setSidebarTouched] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>(selection.view === "commit" ? "history" : "files");
  const [historyScope, setHistoryScope] = useState<HistoryScope>("all");
  const [infoOpen, setInfoOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [cliHidden, setCliHidden] = useState<boolean | undefined>(() =>
    config.showHiddenExplicit ? config.showHidden : undefined,
  );
  const [treeRevision, setTreeRevision] = useState(0);
  const [fileRevision, setFileRevision] = useState(() => Date.now());
  const [gitRevision, setGitRevision] = useState(0);
  const [gitHistoryRevision, setGitHistoryRevision] = useState(0);
  const [modeChoice, setModeChoice] = useState<{ path: string; mode: ViewerMode }>();
  const [copyText, setCopyText] = useState<{ key: string; text?: string }>();
  const [outline, setOutline] = useState<{ key: string; headings: readonly TocHeading[] }>();
  const [dimensions, setDimensions] = useState<{ key: string; revision: number; size: ImageDimensions }>();
  const [truncatedState, setTruncatedState] = useState<{ key: string; truncated: boolean }>();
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

  const loadGitStatus = useCallback((signal: AbortSignal) => fetchGitStatus(signal), [gitRevision]);
  const git = useResource(config.git ? "git-status" : null, loadGitStatus);
  const diffSelection = config.git && selection.view === "diff" ? selection : undefined;
  const commitSelection = config.git && selection.view === "commit" ? selection : undefined;
  const gitRef = config.git && selection.view === "snapshot" ? selection.gitRef : undefined;
  const previewRevision = gitRef ? (fullGitHash.test(gitRef) ? 0 : gitRevision) : fileRevision;
  const selectedChanges = useMemo(() => changesForPath(git.data, selection.path), [git.data, selection.path]);
  const deleted = (selectedChanges.unstaged ?? selectedChanges.staged)?.status === "D";
  const skipMeta = commitSelection || (diffSelection && (deleted || (!git.data && git.pending)));
  const loadMeta = useCallback(
    (signal: AbortSignal) => fetchMeta(selection.path, hidden, signal, gitRef),
    [selection.path, hidden, gitRef, previewRevision],
  );
  const meta = useResource(skipMeta ? null : JSON.stringify([selection.path, hidden, gitRef ?? ""]), loadMeta);
  const selectedMeta = meta.data;
  const directoryContext = selectedMeta?.isDir ?? !selection.path;
  const requestedReadme = !diffSelection && selectedMeta?.isDir ? selectedMeta.readmePath : "";
  const loadReadme = useCallback(
    (signal: AbortSignal) => fetchMeta(requestedReadme || "", hidden, signal),
    [requestedReadme, hidden, fileRevision],
  );
  const readme = useResource(requestedReadme ? JSON.stringify([requestedReadme, hidden]) : null, loadReadme);
  const fileMeta = selectedMeta && !selectedMeta.isDir ? selectedMeta : readme.data;
  const filePath = fileMeta?.path;
  const fileKey = filePath === undefined ? undefined : JSON.stringify([filePath, gitRef ?? ""]);
  const changes = filePath && filePath !== selection.path ? changesForPath(git.data, filePath) : selectedChanges;
  const hasGitDiff = !gitRef && Boolean(diffSelection || (filePath && git.data && Object.hasOwn(git.data.fileStatus, filePath)));
  const activeMeta = fileMeta ?? selectedMeta;
  const contextualPath = activeMeta?.path || selectedMeta?.path || selection.path;
  const directoryPath = selectedMeta && !gitRef ? (selectedMeta.isDir ? selectedMeta.path : parentPath(selectedMeta.path)) : null;

  const defaultModeForKind = fileMeta?.kind === "data"
    ? settings.defaultDataMode
    : fileMeta?.kind
      ? defaultViewerMode(fileMeta.kind)
      : "source";
  const viewerMode = diffSelection ? "diff" : (modeChoice?.path === filePath ? modeChoice?.mode : undefined) ?? defaultModeForKind;

  const loadTree = useCallback(
    (signal: AbortSignal) => fetchTree(directoryPath ?? "", hidden, signal, ignoreNoise),
    [directoryPath, hidden, ignoreNoise, treeRevision],
  );
  const directory = useResource(
    directoryPath === null ? null : JSON.stringify([directoryPath, hidden, ignoreNoise]),
    loadTree,
  );

  const navigate = useCallback((next: Selection, anchor = "", replace = false) => {
    setPaletteOpen(false);
    const url = new URL(window.location.href);
    for (const key of ["path", "view", "scope", "oldPath", "commit", "ref"]) url.searchParams.delete(key);
    if (next.view === "commit") {
      url.searchParams.set("commit", next.commitRef);
      if (next.path) url.searchParams.set("path", next.path);
    } else {
      url.searchParams.set("path", next.path);
      if (next.view === "snapshot") url.searchParams.set("ref", next.gitRef);
      else url.searchParams.set("view", next.view);
      if (next.view === "diff") {
        url.searchParams.set("scope", next.scope);
        if (next.oldPath) url.searchParams.set("oldPath", next.oldPath);
      }
    }
    url.hash = anchor;
    if (url.href === window.location.href) return;
    if (replace) window.history.replaceState(null, "", url);
    else window.history.pushState(null, "", url);
    setModeChoice(undefined);
    setSelection(next);
  }, []);
  const onSelect = useCallback((path: string, anchor?: string) => navigate({ path, view: "auto" }, anchor), [navigate]);
  const navigateViewer = useCallback((path: string, anchor?: string) => {
    if (gitRef && path) navigate({ path, view: "snapshot", gitRef }, anchor);
    else onSelect(path, anchor);
  }, [gitRef, navigate, onSelect]);
  const selectCommit = useCallback((commitRef: string, path = "") => navigate({ view: "commit", commitRef, path }), [navigate]);
  const openFileCommit = useCallback((hash: string) => selectCommit(hash, contextualPath), [contextualPath, selectCommit]);
  const openSnapshot = useCallback((path: string, ref: string) => navigate({ view: "snapshot", path, gitRef: ref }), [navigate]);

  function openGitTab(tab: SidebarTab) {
    setSidebarTouched(true);
    setSidebarOpen(true);
    setSidebarTab(tab);
  }

  function viewFileHistory(path: string) {
    if (selection.path !== path) onSelect(path);
    setHistoryScope("file");
    openGitTab("history");
  }

  function openDiff(entry: Pick<GitChangeEntry, "path" | "oldPath">, scope: DiffScope) {
    if (config.git && (scope === "unstaged" || scope === "staged")) {
      navigate({ path: entry.path, view: "diff", scope, oldPath: entry.oldPath });
    }
  }

  function changeMode(mode: ViewerMode) {
    if (filePath === undefined) return;
    if (mode === "diff") {
      if (!diffSelection && hasGitDiff) {
        openDiff(changes.unstaged ?? changes.staged ?? { path: filePath }, changes.unstaged ? "unstaged" : "staged");
      }
    } else {
      if (diffSelection) navigate({ path: filePath, view: "file" });
      setModeChoice({ path: filePath, mode });
    }
  }

  const scrollTarget = commitSelection?.commitRef ?? selection;
  useLayoutEffect(() => {
    savedScroll.current = null;
    mainScrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [scrollTarget]);

  useEffect(() => {
    if (config.git) return;
    setSidebarTab("files");
    if (selection.view === "diff" || selection.view === "commit" || selection.view === "snapshot") {
      navigate({ path: selection.path, view: "auto" }, "", true);
    }
  }, [config.git, navigate, selection.path, selection.view]);

  const onWatch = useCallback((event: WatchEvent) => {
    if (event.type === "config") {
      onRefreshConfig();
      setTreeRevision((revision) => revision + 1);
      setGitRevision((revision) => revision + 1);
      setGitHistoryRevision((revision) => revision + 1);
      return;
    }
    if (config.git) setGitRevision((revision) => revision + 1);
    if (event.type === "git") {
      if (config.git) setGitHistoryRevision((revision) => revision + 1);
      return;
    }
    setTreeRevision((revision) => revision + 1);
    if (selection.view === "commit" || selection.view === "snapshot") return;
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
      if (selection.view !== "diff" && !savedScroll.current) {
        savedScroll.current = { selection, top: mainScrollRef.current?.scrollTop ?? 0 };
      }
      if (refreshFile) setFileRevision((revision) => revision + 1);
    }
  }, [config.git, directoryContext, fileMeta?.kind, filePath, onRefreshConfig, requestedReadme, selection]);
  const onReconnect = useCallback(() => {
    onRefreshConfig();
    setTreeRevision((revision) => revision + 1);
    setGitRevision((revision) => revision + 1);
    setGitHistoryRevision((revision) => revision + 1);
  }, [onRefreshConfig]);
  const liveStatus = useLiveReload(onWatch, settings.liveReload, onReconnect);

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
    if (fileKey !== undefined) setCopyText({ key: fileKey, text });
  }, [fileKey]);

  const updateOutline = useCallback((headings: readonly TocHeading[]) => {
    if (fileKey !== undefined) setOutline({ key: fileKey, headings });
  }, [fileKey]);

  const updateDimensions = useCallback((size: ImageDimensions) => {
    if (fileKey !== undefined) setDimensions({ key: fileKey, revision: previewRevision, size });
  }, [fileKey, previewRevision]);

  const updateTruncated = useCallback((truncated: boolean) => {
    if (fileKey !== undefined) setTruncatedState({ key: fileKey, truncated });
  }, [fileKey]);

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
      } else if (key === "i" && !commitSelection) {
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
          navigate({ path: target.path, view: "file" });
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [commitSelection, directory.data, fileMeta?.kind, filePath, navigate, paletteOpen, settingsOpen]);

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
    if (!activeMeta || gitRef) return;
    try {
      await triggerAction(action, activeMeta.path);
      setToast({ message: action === "reveal" ? t("toast.revealed") : t("toast.opened"), failed: false });
    } catch (error) {
      setToast({ message: error instanceof Error ? error.message : t("toast.desktopActionFailed"), failed: true });
    }
  }

  const currentText = !diffSelection && copyText?.key === fileKey ? copyText?.text : undefined;
  const currentHeadings = !diffSelection && outline?.key === fileKey ? outline?.headings ?? noHeadings : noHeadings;
  const currentDimensions = dimensions?.key === fileKey && dimensions?.revision === previewRevision &&
    !diffSelection && viewerMode !== "source" ? dimensions.size : undefined;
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
        gitStatus={git.data}
        gitStatusError={git.error}
        activeTab={sidebarTab}
        onTabChange={setSidebarTab}
        selectedDiff={diffSelection}
        onSelectDiff={openDiff}
        historyPane={<GitHistoryPane selectedPath={selection.path}
          activeFileIsDir={selectedMeta?.isDir ?? (meta.pending && !diffSelection && !gitRef)}
          selectedCommitHash={commitSelection?.commitRef ?? gitRef} gitRevision={gitHistoryRevision}
          scope={historyScope} onScopeChange={setHistoryScope} onSelectCommit={selectCommit} />}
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
          onSwitchWorkspace={onSwitchWorkspace}
          contextPath={contextualPath}
          activeMeta={activeMeta}
          gitRef={gitRef}
          commitRef={commitSelection?.commitRef}
          gitStatus={config.git && !gitRef && !commitSelection ? git.data : undefined}
          viewerMode={viewerMode}
          hasGitDiff={hasGitDiff}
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
          onModeChange={changeMode}
          onCopyContent={() => { if (currentText !== undefined) void copy(currentText, t("toast.contentCopied")); }}
          onCopyPath={() => void copy((config.isLocalhost ? activeMeta?.absPath : undefined) ??
            (activeMeta?.path || contextualPath || "."), t("toast.pathCopied"))}
          onAction={(action) => void runAction(action)}
        />
        <div className="workspace-body">
          <main ref={mainScrollRef} className="main-scroll">
            {gitRef && <div className="git-snapshot-banner">
              <History size={16} aria-hidden />
              <strong>{t("git.snapshot.banner")}</strong><code title={gitRef}>{shortGitRef(gitRef)}</code>
              <div className="git-snapshot-actions" data-no-print="true">
                {gitRef !== "INDEX" && <button className="fp-button" type="button"
                  onClick={() => selectCommit(gitRef, selection.path)}>{t("git.snapshot.viewCommit")}</button>}
                <button className="fp-button" type="button" onClick={() => onSelect(selection.path)}>{t("git.snapshot.back")}</button>
              </div>
            </div>}
            {commitSelection ? (
              <CommitDetailView commitRef={commitSelection.commitRef} initialFilePath={commitSelection.path}
                revision={fullGitHash.test(commitSelection.commitRef) ? 0 : gitHistoryRevision}
                onSelectCommit={openFileCommit} onSelectFile={(path) => navigate({ ...commitSelection, path }, "", true)}
                onOpenSnapshot={openSnapshot} onCopy={copy} />
            ) : diffSelection ? (
              <DiffViewer path={diffSelection.path} scope={diffSelection.scope} revision={gitRevision}
                oldPath={diffSelection.oldPath ?? changes[diffSelection.scope]?.oldPath}
                hasStaged={Boolean(changes.staged)} hasUnstaged={Boolean(changes.unstaged)}
                onScopeChange={(scope) => { if (changes[scope]) openDiff(changes[scope], scope); }}
                onOpenFile={deleted ? undefined : onSelect} />
            ) : (
              <>
                {error && <p className="main-message" role="alert">{error}</p>}
                {!error && (!selectedMeta || (readme.pending && !fileMeta)) && (
                  <p className="main-message" role="status">{t("app.loadingPreview")}</p>
                )}
                {!error && fileMeta && (
                  <ViewerHost key={fileKey} meta={fileMeta} mode={viewerMode} revision={previewRevision}
                    gitRef={gitRef} gitEnabled={config.git} gitRevision={gitRef ? previewRevision : gitRevision}
                    hasGitDiff={hasGitDiff} gitOldPath={changes.unstaged?.oldPath ?? changes.staged?.oldPath}
                    onOpenDiff={hasGitDiff ? () => changeMode("diff") : undefined}
                    onOpenCommit={openFileCommit}
                    isLocalhost={config.isLocalhost} onNavigate={navigateViewer} onCopy={copy}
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
              </>
            )}
          </main>
          <InfoDrawer
            open={infoOpen && !commitSelection} meta={activeMeta} localhost={config.isLocalhost} headings={currentHeadings}
            gitEnabled={config.git} gitRevision={gitRevision} gitRef={gitRef} onOpenCommit={openFileCommit}
            gitStatus={git.data && Object.hasOwn(git.data.fileStatus, contextualPath) ? git.data.fileStatus[contextualPath] : undefined}
            onViewFileHistory={viewFileHistory}
            dimensions={currentDimensions} scrollRef={mainScrollRef} onClose={() => setInfoOpen(false)}
          />
        </div>
        {settings.showStatusBar && (
          <StatusBar
            liveStatus={liveStatus}
            onToggleLiveReload={() => updateSettings({ liveReload: !settings.liveReload })}
            gitStatus={git.data}
            gitRevision={gitRevision}
            fileGitStatus={config.git && !gitRef && filePath && git.data && Object.hasOwn(git.data.fileStatus, filePath)
              ? git.data.fileStatus[filePath]
              : undefined}
            onOpenGitTab={openGitTab}
            onSelectCommit={selectCommit}
            onOpenFileDiff={hasGitDiff ? () => changeMode("diff") : undefined}
            onCopyPath={() => void copy((config.isLocalhost ? activeMeta?.absPath : undefined) ??
              (activeMeta?.path || contextualPath || "."), t("toast.pathCopied"))}
            meta={activeMeta}
            dimensions={currentDimensions}
            truncated={!diffSelection && fileKey !== undefined && truncatedState?.key === fileKey ? truncatedState.truncated : false}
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
  const [configRevision, setConfigRevision] = useState(0);
  const [routeWorkspaceId, setRouteWorkspaceId] = useState(() => getWorkspaceId(window.location.pathname));
  useEffect(() => {
    const onPopState = () => setRouteWorkspaceId(getWorkspaceId(window.location.pathname));
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const navigateWorkspace = useCallback((id: string | null) => {
    if (id === getWorkspaceId()) return;
    window.history.pushState(null, "", id ? `/w/${id}/` : "/");
    setRouteWorkspaceId(id);
  }, []);

  const refreshConfig = useCallback(() => setConfigRevision((value) => value + 1), []);

  const load = useCallback((signal: AbortSignal) => {
    void configRevision;
    return fetchConfig(signal, routeWorkspaceId ? `/w/${routeWorkspaceId}/` : "/");
  }, [routeWorkspaceId, configRevision]);
  const config = useResource(JSON.stringify(["config", routeWorkspaceId ?? "root", attempt]), load);

  useLayoutEffect(() => {
    document.title = routeWorkspaceId && config.data && config.data.mode !== "hub"
      ? `${config.data.rootName} — fp` : t("app.title");
  }, [config.data, routeWorkspaceId, t]);

  const effectiveConfig = useMemo(() => {
    if (!config.data || config.data.mode === "hub") return config.data;
    const query = new URLSearchParams(window.location.search);
    const hidden = query.get("hidden");
    return {
      ...config.data,
      workspaceId: config.data.workspaceId ?? routeWorkspaceId ?? undefined,
      mode: query.get("mode") === "file" ? "file" as const : config.data.mode,
      ...(hidden === "0" || hidden === "1" ? { showHidden: hidden === "1", showHiddenExplicit: true } : {}),
    };
  }, [config.data, routeWorkspaceId]);

  if (effectiveConfig?.mode === "hub") {
    return <WorkspaceHub version={effectiveConfig.version} isLocalhost={effectiveConfig.isLocalhost}
      onOpenWorkspace={navigateWorkspace} />;
  }
  if (effectiveConfig) return <Workspace key={routeWorkspaceId ?? "standalone"}
    config={effectiveConfig} onSwitchWorkspace={navigateWorkspace} onRefreshConfig={refreshConfig} />;

  return (
    <main className="startup">
      <span className="workspace-icon"><Files size={20} /></span>
      {config.error ? (
        <>
          <h1>{t("app.loadErrorTitle")}</h1>
          <p role="alert">{config.error}</p>
          <div className="hub-startup-actions">
            <button type="button" onClick={() => setAttempt((value) => value + 1)}>{t("app.tryAgain")}</button>
            {routeWorkspaceId !== null && <button type="button" onClick={() => navigateWorkspace(null)}>
              {t("workspaces.back")}
            </button>}
          </div>
        </>
      ) : <p role="status"><LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" /> {t("app.loadingWorkspace")}</p>}
    </main>
  );
}
