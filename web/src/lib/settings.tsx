import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { fetchSettings, saveSettings } from "./api";
import { readPreference, writePreference } from "./storage";
import type { UserSettings } from "../types/api";

const storageKey = "fp-user-settings";

export const defaultSettings: UserSettings = {
  language: "auto",
  theme: "system",
  accent: "sage",
  sidebarPosition: "left",
  showStatusBar: true,
  showHidden: true,
  ignoreNoiseDirs: false,
  collapseSidebarOnFile: true,
  markdownWidth: "full",
  markdownFontSize: 15,
  codeFontSize: 13,
  codeWordWrap: false,
  codeLineNumbers: true,
  codeTabSize: 4,
  defaultDataMode: "source",
  liveReload: true,
};

function normalizeSettings(partial: Partial<UserSettings> | null | undefined): UserSettings {
  const s = { ...defaultSettings, ...partial };
  if (!["auto", "zh-CN", "en"].includes(s.language)) s.language = defaultSettings.language;
  if (!["light", "dark", "system"].includes(s.theme)) s.theme = defaultSettings.theme;
  if (!["sage", "graphite", "blue", "amber"].includes(s.accent)) s.accent = defaultSettings.accent;
  if (!["left", "right"].includes(s.sidebarPosition)) s.sidebarPosition = defaultSettings.sidebarPosition;
  if (!["full", "comfortable", "wide"].includes(s.markdownWidth)) s.markdownWidth = defaultSettings.markdownWidth;
  if (![14, 15, 16, 18].includes(s.markdownFontSize)) s.markdownFontSize = defaultSettings.markdownFontSize;
  if (![12, 13, 14, 15].includes(s.codeFontSize)) s.codeFontSize = defaultSettings.codeFontSize;
  if (s.codeTabSize !== 2 && s.codeTabSize !== 4) s.codeTabSize = defaultSettings.codeTabSize;
  if (s.defaultDataMode !== "source" && s.defaultDataMode !== "tree") s.defaultDataMode = defaultSettings.defaultDataMode;
  return s;
}

function readLocalSettings(): UserSettings {
  const raw = readPreference(storageKey);
  if (!raw) return defaultSettings;
  try {
    return normalizeSettings(JSON.parse(raw) as Partial<UserSettings>);
  } catch {
    return defaultSettings;
  }
}

interface SettingsContextValue {
  settings: UserSettings;
  settingsPath: string;
  writable: boolean;
  loaded: boolean;
  updateSettings: (patch: Partial<UserSettings>) => void;
  resetSettings: () => void;
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<UserSettings>(readLocalSettings);
  const [settingsPath, setSettingsPath] = useState("");
  const [writable, setWritable] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const saveTimer = useRef<number | undefined>(undefined);
  const latestRef = useRef(settings);
  latestRef.current = settings;

  useEffect(() => {
    const controller = new AbortController();
    fetchSettings(controller.signal)
      .then((res) => {
        setWritable(res.writable);
        setSettingsPath(res.path ?? "");
        const next = res.writable ? normalizeSettings(res.settings) : readLocalSettings();
        setSettings(next);
        if (res.writable) writePreference(storageKey, JSON.stringify(next));
        setLoaded(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded(true);
      });
    return () => controller.abort();
  }, []);

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.accent = settings.accent;
    root.style.setProperty("--fp-md-font-size", `${settings.markdownFontSize}px`);
    root.style.setProperty(
      "--fp-md-max-width",
      settings.markdownWidth === "full" ? "100%" : settings.markdownWidth === "wide" ? "110ch" : "82ch",
    );
    root.style.setProperty("--fp-md-margin", settings.markdownWidth === "full" ? "0" : "auto");
    root.style.setProperty("--fp-code-font-size", `${settings.codeFontSize}px`);
    root.style.setProperty("--fp-code-tab-size", String(settings.codeTabSize));
    root.style.setProperty("--fp-statusbar-h", settings.showStatusBar ? "28px" : "0px");
  }, [settings]);

  const persist = useCallback((next: UserSettings, canWrite: boolean) => {
    writePreference(storageKey, JSON.stringify(next));
    if (!canWrite) return;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void saveSettings(next).then((res) => {
        setSettings((current) => {
          // Only sync normalized response if no newer local change happened in-flight.
          return current === next ? normalizeSettings(res.settings) : current;
        });
      }).catch(() => {});
    }, 120);
  }, []);

  const updateSettings = useCallback((patch: Partial<UserSettings>) => {
    setSettings((previous) => {
      const next = normalizeSettings({ ...previous, ...patch });
      latestRef.current = next;
      persist(next, writable);
      return next;
    });
  }, [persist, writable]);

  const resetSettings = useCallback(() => {
    const next = { ...defaultSettings };
    latestRef.current = next;
    setSettings(next);
    writePreference(storageKey, JSON.stringify(next));
    window.clearTimeout(saveTimer.current);
    if (writable) {
      void saveSettings(next).catch(() => {});
    }
  }, [writable]);

  useEffect(() => () => window.clearTimeout(saveTimer.current), []);

  return (
    <SettingsContext.Provider value={{ settings, settingsPath, writable, loaded, updateSettings, resetSettings }}>
      {children}
    </SettingsContext.Provider>
  );
}

export function useSettings() {
  const ctx = useContext(SettingsContext);
  if (!ctx) throw new Error("useSettings must be used within SettingsProvider");
  return ctx;
}
