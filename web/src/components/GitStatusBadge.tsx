import { useI18n } from "../lib/i18n";
import type { MessageKey } from "../lib/i18n";
import type { FileEntry, GitStatus } from "../types/api";

export interface DirGitCounts {
  conflicted: number;
  modified: number;
  added: number;
  deleted: number;
  renamed: number;
}

export interface DirGitSummary {
  primary: string;
  counts: DirGitCounts;
}

const statuses: Record<string, { bucket?: keyof DirGitCounts; priority: number; label: MessageKey }> = {
  U: { bucket: "conflicted", priority: 6, label: "git.status.conflicted" },
  M: { bucket: "modified", priority: 5, label: "git.status.modified" },
  D: { bucket: "deleted", priority: 4, label: "git.status.deleted" },
  R: { bucket: "renamed", priority: 3, label: "git.status.renamed" },
  C: { bucket: "renamed", priority: 3, label: "git.status.copied" },
  A: { bucket: "added", priority: 2, label: "git.status.added" },
  "?": { bucket: "added", priority: 1, label: "git.status.untracked" },
  "!": { priority: 0, label: "git.status.ignored" },
};

const dirBadges = [
  ["conflicted", "U"], ["modified", "M"], ["added", "+"], ["deleted", "D"], ["renamed", "R"],
] as const;

export function isGitIgnoredPath(entryPath: string, ignored: readonly string[]): boolean {
  return ignored.some((item) => entryPath === item || entryPath.startsWith(`${item}/`));
}

export function gitStatusToneClass(status?: string): string {
  if (status === "!") return "git-tone-muted";
  const bucket = status && statuses[status]?.bucket;
  return bucket ? `git-tone-${bucket}` : "";
}

export function buildDirSummaries(status?: GitStatus): Record<string, DirGitSummary> {
  const summaries: Record<string, DirGitSummary> = Object.create(null);
  if (!status) return summaries;

  function countChange(dir: string, code: string) {
    const info = statuses[code];
    if (!info?.bucket) return;
    const summary = summaries[dir] ??= {
      primary: code,
      counts: { conflicted: 0, modified: 0, added: 0, deleted: 0, renamed: 0 },
    };
    summary.counts[info.bucket]++;
    if (info.priority > statuses[summary.primary].priority) summary.primary = code;
  }

  function countAncestors(path: string, code: string, destination?: string) {
    for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1)) {
      const dir = path.slice(0, slash);
      // A rename has already been counted in ancestors shared with its destination.
      if (destination?.startsWith(`${dir}/`)) break;
      countChange(dir, code);
    }
  }

  const renameSources = new Map<string, string>();
  for (const entry of [...status.staged, ...status.unstaged]) {
    if (entry.status === "R" && entry.oldPath) renameSources.set(entry.path, entry.oldPath);
  }
  for (const [path, code] of Object.entries(status.fileStatus)) {
    if (isGitIgnoredPath(path, status.ignored)) continue;
    countAncestors(path, code);
    const source = renameSources.get(path);
    if (source && !isGitIgnoredPath(source, status.ignored)) countAncestors(source, "R", path);
  }
  for (const [dir, code] of Object.entries(status.dirStatus)) {
    if (!summaries[dir] && !isGitIgnoredPath(dir, status.ignored)) countChange(dir, code);
  }
  return summaries;
}

export function getEntryGitStatus(
  { path, isDir }: Pick<FileEntry, "path" | "isDir">,
  status: GitStatus | undefined,
  summaries: Record<string, DirGitSummary>,
) {
  const ignored = !!status && isGitIgnoredPath(path, status.ignored);
  const summary = isDir && !ignored ? summaries[path] : undefined;
  const fileStatus = !isDir && !ignored && status && Object.hasOwn(status.fileStatus, path)
    ? status.fileStatus[path] : undefined;
  return { ignored, summary, fileStatus, toneClass: gitStatusToneClass(summary?.primary ?? fileStatus) };
}

export function GitStatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  const label = t(statuses[status]?.label ?? "git.status.changed");
  return <span className={`git-status-badge ${gitStatusToneClass(status)}`}
    role="img" aria-label={label} title={label}>{status}</span>;
}

export function GitDirBadges({ summary }: { summary: DirGitSummary }) {
  const { t } = useI18n();
  const badges = dirBadges.filter(([bucket]) => summary.counts[bucket] > 0);
  const tooltip = badges.map(([bucket]) => t(`git.dir.${bucket}`, { count: summary.counts[bucket] }))
    .join(t("git.dir.separator"));
  return <span className="tree-dir-badges" role="img" aria-label={tooltip} title={tooltip}>
    {badges.map(([bucket, symbol]) => <span key={bucket} className={`git-dir-chip git-tone-${bucket}`}>
      {symbol}{summary.counts[bucket]}
    </span>)}
  </span>;
}
