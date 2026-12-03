import { BookOpen, FolderTree, Keyboard, Palette, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/i18n";
import { useSettings } from "../lib/settings";
import type { AccentTheme, LanguageMode, MarkdownWidth, SidebarPosition, ThemeMode } from "../types/api";

type SettingsTab = "appearance" | "files" | "viewers" | "shortcuts";

interface SettingsModalProps {
  version: string;
  onClose: () => void;
}

const tabs: { id: SettingsTab; labelKey: MessageKey; icon: typeof Palette }[] = [
  { id: "appearance", labelKey: "settings.tab.appearance", icon: Palette },
  { id: "files", labelKey: "settings.tab.files", icon: FolderTree },
  { id: "viewers", labelKey: "settings.tab.viewers", icon: BookOpen },
  { id: "shortcuts", labelKey: "settings.tab.shortcuts", icon: Keyboard },
];

const accents: { id: AccentTheme; labelKey: MessageKey; swatch: string }[] = [
  { id: "sage", labelKey: "settings.accent.sage", swatch: "#3e6a58" },
  { id: "graphite", labelKey: "settings.accent.graphite", swatch: "#525866" },
  { id: "blue", labelKey: "settings.accent.blue", swatch: "#3b6fd8" },
  { id: "amber", labelKey: "settings.accent.amber", swatch: "#a16207" },
];

function SettingRow({ label, description, children }: { label: string; description: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-info">
        <div className="settings-row-label">{label}</div>
        <div className="settings-row-desc">{description}</div>
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  );
}

function Switch({ checked, label, onChange }: { checked: boolean; label: string; onChange: (value: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="fp-switch"
      onClick={() => onChange(!checked)}
    >
      <span className="fp-switch-thumb" aria-hidden />
    </button>
  );
}

function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((opt) => (
        <button
          key={String(opt.value)}
          type="button"
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function SettingsModal({ version, onClose }: SettingsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<SettingsTab>("appearance");
  const { settings, settingsPath, writable, updateSettings, resetSettings } = useSettings();
  const { t } = useI18n();
  const modKey = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl";
  const activeTabLabel = t(tabs.find((item) => item.id === tab)?.labelKey ?? "settings.tab.appearance");

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="settings-dialog"
      aria-label={t("settings.title")}
      data-no-print="true"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="settings-panel">
        <aside className="settings-nav" aria-label={t("settings.categories")}>
          <div className="settings-nav-title">{t("settings.title")}</div>
          <div className="settings-nav-list" role="tablist" aria-orientation="vertical">
            {tabs.map(({ id, labelKey, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className="settings-nav-item"
                onClick={() => setTab(id)}
              >
                <Icon size={15} aria-hidden />
                <span>{t(labelKey)}</span>
              </button>
            ))}
          </div>
          <button type="button" className="settings-reset" onClick={resetSettings}>
            <RotateCcw size={13} aria-hidden />
            <span>{t("settings.reset")}</span>
          </button>
        </aside>

        <section className="settings-content" role="tabpanel" aria-label={activeTabLabel}>
          <header className="settings-header">
            <h2>{activeTabLabel}</h2>
            <button type="button" className="icon-button" aria-label={t("settings.close")} onClick={onClose}>
              <X size={16} />
            </button>
          </header>

          <div className="settings-body">
            {tab === "appearance" && (
              <>
                <SettingRow label={t("settings.language.label")} description={t("settings.language.desc")}>
                  <Segmented<LanguageMode>
                    label={t("settings.language.label")}
                    value={settings.language}
                    options={[
                      { value: "auto", label: t("settings.language.auto") },
                      { value: "zh-CN", label: t("settings.language.zhCN") },
                      { value: "en", label: t("settings.language.en") },
                    ]}
                    onChange={(language) => updateSettings({ language })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.theme.label")} description={t("settings.theme.desc")}>
                  <Segmented<ThemeMode>
                    label={t("settings.theme.label")}
                    value={settings.theme}
                    options={[
                      { value: "light", label: t("topbar.theme.light") },
                      { value: "dark", label: t("topbar.theme.dark") },
                      { value: "system", label: t("topbar.theme.system") },
                    ]}
                    onChange={(theme) => updateSettings({ theme })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.accent.label")} description={t("settings.accent.desc")}>
                  <div className="accent-swatches" role="group" aria-label={t("settings.accent.label")}>
                    {accents.map((item) => {
                      const label = t(item.labelKey);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className="accent-swatch"
                          aria-pressed={settings.accent === item.id}
                          title={label}
                          onClick={() => updateSettings({ accent: item.id })}
                        >
                          <span className="accent-dot" style={{ background: item.swatch }} aria-hidden />
                          <span>{label}</span>
                        </button>
                      );
                    })}
                  </div>
                </SettingRow>
                <SettingRow label={t("settings.sidebarPos.label")} description={t("settings.sidebarPos.desc")}>
                  <Segmented<SidebarPosition>
                    label={t("settings.sidebarPos.label")}
                    value={settings.sidebarPosition}
                    options={[
                      { value: "left", label: t("settings.sidebarPos.left") },
                      { value: "right", label: t("settings.sidebarPos.right") },
                    ]}
                    onChange={(sidebarPosition) => updateSettings({ sidebarPosition })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.statusBar.label")} description={t("settings.statusBar.desc")}>
                  <Switch
                    checked={settings.showStatusBar}
                    label={t("settings.statusBar.label")}
                    onChange={(showStatusBar) => updateSettings({ showStatusBar })}
                  />
                </SettingRow>
              </>
            )}

            {tab === "files" && (
              <>
                <SettingRow label={t("settings.showHidden.label")} description={t("settings.showHidden.desc")}>
                  <Switch
                    checked={settings.showHidden}
                    label={t("settings.showHidden.label")}
                    onChange={(showHidden) => updateSettings({ showHidden })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.ignoreNoise.label")} description={t("settings.ignoreNoise.desc")}>
                  <Switch
                    checked={settings.ignoreNoiseDirs}
                    label={t("settings.ignoreNoise.label")}
                    onChange={(ignoreNoiseDirs) => updateSettings({ ignoreNoiseDirs })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.collapseOnFile.label")} description={t("settings.collapseOnFile.desc")}>
                  <Switch
                    checked={settings.collapseSidebarOnFile}
                    label={t("settings.collapseOnFile.label")}
                    onChange={(collapseSidebarOnFile) => updateSettings({ collapseSidebarOnFile })}
                  />
                </SettingRow>
              </>
            )}

            {tab === "viewers" && (
              <>
                <SettingRow label={t("settings.mdWidth.label")} description={t("settings.mdWidth.desc")}>
                  <Segmented<MarkdownWidth>
                    label={t("settings.mdWidth.label")}
                    value={settings.markdownWidth}
                    options={[
                      { value: "full", label: t("settings.mdWidth.full") },
                      { value: "wide", label: t("settings.mdWidth.wide") },
                      { value: "comfortable", label: t("settings.mdWidth.comfortable") },
                    ]}
                    onChange={(markdownWidth) => updateSettings({ markdownWidth })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.mdSize.label")} description={t("settings.mdSize.desc")}>
                  <Segmented<number>
                    label={t("settings.mdSize.label")}
                    value={settings.markdownFontSize}
                    options={[
                      { value: 14, label: "14px" },
                      { value: 15, label: "15px" },
                      { value: 16, label: "16px" },
                      { value: 18, label: "18px" },
                    ]}
                    onChange={(markdownFontSize) => updateSettings({ markdownFontSize })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.codeSize.label")} description={t("settings.codeSize.desc")}>
                  <Segmented<number>
                    label={t("settings.codeSize.label")}
                    value={settings.codeFontSize}
                    options={[
                      { value: 12, label: "12px" },
                      { value: 13, label: "13px" },
                      { value: 14, label: "14px" },
                      { value: 15, label: "15px" },
                    ]}
                    onChange={(codeFontSize) => updateSettings({ codeFontSize })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.wordWrap.label")} description={t("settings.wordWrap.desc")}>
                  <Switch
                    checked={settings.codeWordWrap}
                    label={t("settings.wordWrap.label")}
                    onChange={(codeWordWrap) => updateSettings({ codeWordWrap })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.lineNumbers.label")} description={t("settings.lineNumbers.desc")}>
                  <Switch
                    checked={settings.codeLineNumbers}
                    label={t("settings.lineNumbers.label")}
                    onChange={(codeLineNumbers) => updateSettings({ codeLineNumbers })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.tabSize.label")} description={t("settings.tabSize.desc")}>
                  <Segmented<2 | 4>
                    label={t("settings.tabSize.label")}
                    value={settings.codeTabSize}
                    options={[
                      { value: 2, label: t("settings.tabSpaces", { n: 2 }) },
                      { value: 4, label: t("settings.tabSpaces", { n: 4 }) },
                    ]}
                    onChange={(codeTabSize) => updateSettings({ codeTabSize })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.dataMode.label")} description={t("settings.dataMode.desc")}>
                  <Segmented<"source" | "tree">
                    label={t("settings.dataMode.label")}
                    value={settings.defaultDataMode}
                    options={[
                      { value: "source", label: t("mode.source") },
                      { value: "tree", label: t("mode.tree") },
                    ]}
                    onChange={(defaultDataMode) => updateSettings({ defaultDataMode })}
                  />
                </SettingRow>
                <SettingRow label={t("settings.liveReload.label")} description={t("settings.liveReload.desc")}>
                  <Switch
                    checked={settings.liveReload}
                    label={t("settings.liveReload.label")}
                    onChange={(liveReload) => updateSettings({ liveReload })}
                  />
                </SettingRow>
              </>
            )}

            {tab === "shortcuts" && (
              <div className="shortcuts-pane">
                <dl className="shortcuts-list">
                  <div><dt>{t("settings.shortcut.search")}</dt><dd><kbd>{modKey} K</kbd></dd></div>
                  <div><dt>{t("settings.shortcut.settings")}</dt><dd><kbd>{modKey} ,</kbd></dd></div>
                  <div><dt>{t("settings.shortcut.sidebar")}</dt><dd><kbd>[</kbd></dd></div>
                  <div><dt>{t("settings.shortcut.info")}</dt><dd><kbd>I</kbd></dd></div>
                  <div><dt>{t("settings.shortcut.siblings")}</dt><dd><kbd>J</kbd> <kbd>K</kbd></dd></div>
                  <div><dt>{t("settings.shortcut.find")}</dt><dd><kbd>{modKey} F</kbd></dd></div>
                  <div><dt>{t("settings.shortcut.close")}</dt><dd><kbd>Esc</kbd></dd></div>
                </dl>
                <div className="settings-about">
                  <div><strong>fp</strong> v{version}</div>
                  <div className="settings-about-path">
                    {writable && settingsPath
                      ? t("settings.localConfig", { path: settingsPath })
                      : t("settings.remoteConfig")}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </dialog>
  );
}
