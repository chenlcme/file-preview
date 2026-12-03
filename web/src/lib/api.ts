import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  AppConfig, DiffScope, FileContent, FileEntry, FileMeta, GitBlame, GitCommitDetail, GitCommitSummary,
  GitDiff, GitFileSummary, GitStatus, SettingsResponse, UserSettings, WatchEvent,
} from "../types/api";

export type LiveStatus = "connecting" | "live" | "reconnecting" | "paused";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? `Request failed (${response.status})`);
  }
  return response.json() as Promise<T>;
}

const hiddenParam = (hidden: boolean) => hidden ? "1" : "0";

export function fetchConfig(signal?: AbortSignal) {
  return request<AppConfig>("/api/config", { signal });
}

export function fetchSettings(signal?: AbortSignal) {
  return request<SettingsResponse>("/api/settings", { signal });
}

export function saveSettings(settings: UserSettings) {
  return request<SettingsResponse>("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
}

export function fetchTree(path: string, hidden: boolean, signal?: AbortSignal, ignoreNoise = false) {
  const query = new URLSearchParams({ path, hidden: hiddenParam(hidden) });
  if (ignoreNoise) query.set("ignoreNoise", "1");
  return request<{ path: string; entries: FileEntry[] }>(`/api/tree?${query}`, { signal });
}

export function searchFiles(q: string, hidden: boolean, limit = 100, signal?: AbortSignal, ignoreNoise = false) {
  const query = new URLSearchParams({ q, hidden: hiddenParam(hidden), limit: String(limit) });
  if (ignoreNoise) query.set("ignoreNoise", "1");
  return request<{ query: string; items: FileEntry[] }>(`/api/search?${query}`, { signal });
}

export function fetchMeta(path: string, hidden: boolean, signal?: AbortSignal, gitRef?: string) {
  if (gitRef) return request<FileMeta>(`/api/git/meta?${new URLSearchParams({ ref: gitRef, path })}`, { signal });
  const query = new URLSearchParams({ path, hidden: hiddenParam(hidden) });
  return request<FileMeta>(`/api/meta?${query}`, { signal });
}

interface ContentOptions {
  maxBytes?: number;
  mode?: "text" | "hex";
  gitRef?: string;
  signal?: AbortSignal;
}

export function fetchContent(path: string, opts: ContentOptions = {}) {
  const query = new URLSearchParams({
    path,
    maxBytes: String(opts.maxBytes ?? 2_097_152),
    mode: opts.mode ?? "text",
  });
  if (opts.gitRef) query.set("ref", opts.gitRef);
  const endpoint = opts.gitRef ? "/api/git/content" : "/api/content";
  return request<FileContent>(`${endpoint}?${query}`, { signal: opts.signal });
}

export function triggerAction(action: "reveal" | "open", path: string) {
  return request<{ ok: boolean }>(`/api/action/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
}

export function rawFileUrl(path: string, opts: { download?: boolean; rev?: number; gitRef?: string } = {}) {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const query = new URLSearchParams();
  if (opts.download) query.set("download", "1");
  if (opts.rev !== undefined) query.set("rev", String(opts.rev));
  const base = opts.gitRef ? `/api/git/raw/${encodeURIComponent(opts.gitRef)}` : "/api/raw";
  const params = query.toString();
  return `${base}/${encodedPath}${params ? `?${params}` : ""}`;
}

export function fetchGitStatus(signal?: AbortSignal) {
  return request<GitStatus>("/api/git/status", { signal });
}

export function fetchGitDiff(path: string, opts: { scope?: DiffScope; ref?: string; oldPath?: string; signal?: AbortSignal } = {}) {
  const query = new URLSearchParams({ path, scope: opts.scope ?? "unstaged" });
  if (opts.ref) query.set("ref", opts.ref);
  if (opts.oldPath) query.set("oldPath", opts.oldPath);
  return request<GitDiff>(`/api/git/diff?${query}`, { signal: opts.signal });
}

export function fetchGitLog(opts: { path?: string; limit?: number; skip?: number; signal?: AbortSignal } = {}) {
  const query = new URLSearchParams();
  if (opts.path) query.set("path", opts.path);
  if (opts.limit !== undefined) query.set("limit", String(opts.limit));
  if (opts.skip !== undefined) query.set("skip", String(opts.skip));
  return request<{ commits: GitCommitSummary[]; hasMore: boolean }>(`/api/git/log?${query}`, { signal: opts.signal });
}

export function fetchGitCommit(ref: string, signal?: AbortSignal) {
  return request<GitCommitDetail>(`/api/git/commit?${new URLSearchParams({ ref })}`, { signal });
}

export function fetchGitFileSummary(path: string, signal?: AbortSignal) {
  return request<GitFileSummary>(`/api/git/file-summary?${new URLSearchParams({ path })}`, { signal });
}

export function fetchGitBlame(path: string, opts: { ref?: string; signal?: AbortSignal } = {}) {
  const query = new URLSearchParams({ path });
  if (opts.ref) query.set("ref", opts.ref);
  return request<GitBlame>(`/api/git/blame?${query}`, { signal: opts.signal });
}

export function useLiveReload(onEvent: (event: WatchEvent) => void, enabled = true): LiveStatus {
  const [status, setStatus] = useState<LiveStatus>(enabled ? "connecting" : "paused");
  const callback = useRef(onEvent);
  useLayoutEffect(() => { callback.current = onEvent; }, [onEvent]);

  useEffect(() => {
    if (!enabled) {
      setStatus("paused");
      return;
    }
    setStatus("connecting");
    let source: EventSource | undefined;
    let retry: number | undefined;
    let delay = 500;

    function connect() {
      const connection = new EventSource("/api/events");
      source = connection;
      connection.onopen = () => {
        delay = 500;
        setStatus("live");
      };
      connection.onmessage = (message) => {
        let event: WatchEvent | null;
        try {
          event = JSON.parse(message.data) as WatchEvent | null;
        } catch {
          return;
        }
        if (event && typeof event.path === "string" && typeof event.isDir === "boolean" &&
          typeof event.ts === "number" && ["write", "create", "remove", "rename", "git"].includes(event.type)) {
          callback.current(event);
        }
      };
      connection.onerror = () => {
        if (source !== connection) return;
        connection.close();
        source = undefined;
        setStatus("reconnecting");
        retry = window.setTimeout(connect, delay);
        delay = Math.min(delay * 2, 15_000);
      };
    }

    connect();
    return () => {
      source?.close();
      window.clearTimeout(retry);
    };
  }, [enabled]);

  return status;
}
