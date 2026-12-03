import { createContext, useCallback, useContext, useLayoutEffect, useState } from "react";
import type { ReactNode } from "react";
import type { ThemeMode } from "../types/api";
import { useSettings } from "./settings";

const colorQuery = "(prefers-color-scheme: dark)";
const ThemeContext = createContext<{
  mode: ThemeMode;
  resolved: "light" | "dark";
  setMode: (mode: ThemeMode) => void;
} | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { settings, updateSettings } = useSettings();
  const mode = settings.theme;
  const [systemDark, setSystemDark] = useState(() => window.matchMedia(colorQuery).matches);
  const resolved = mode === "system" ? (systemDark ? "dark" : "light") : mode;

  useLayoutEffect(() => {
    if (mode !== "system") return;
    const media = window.matchMedia(colorQuery);
    const sync = () => setSystemDark(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, [mode]);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", resolved === "dark");
  }, [resolved]);

  const setMode = useCallback((next: ThemeMode) => {
    updateSettings({ theme: next });
  }, [updateSettings]);

  return <ThemeContext.Provider value={{ mode, resolved, setMode }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme must be used within ThemeProvider");
  return context;
}
