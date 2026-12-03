import { ArrowUpRight, Check, ChevronRight } from "lucide-react";
import { useState } from "react";
import { useI18n } from "../lib/i18n";
import type { DiffScope, GitChangeEntry, GitStatus } from "../types/api";
import { FileIcon } from "./FileIcon";
import { GitStatusBadge, gitStatusToneClass } from "./GitStatusBadge";

interface GitChangesPaneProps {
  status?: GitStatus;
  loading?: boolean;
  error?: string;
  selectedDiff?: { path: string; scope: DiffScope };
  onSelectDiff: (entry: GitChangeEntry, scope: DiffScope) => void;
  onOpenFile: (path: string) => void;
}

function ChangeGroup({ title, entries, scope, selectedDiff, onSelectDiff, onOpenFile }: {
  title: string;
  entries: GitChangeEntry[];
  scope: DiffScope;
} & Pick<GitChangesPaneProps, "selectedDiff" | "onSelectDiff" | "onOpenFile">) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(true);
  if (!entries.length) return null;
  return <section className="git-change-group">
    <h3><button className="git-group-toggle" type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <ChevronRight size={13} aria-hidden className={expanded ? "rotate-90" : ""} />
      {title}<span className="git-count">{entries.length}</span>
    </button></h3>
    {expanded && <ul>{entries.map((entry) => {
      const directory = entry.path.slice(0, entry.path.lastIndexOf("/") + 1);
      const name = entry.path.slice(directory.length);
      const ext = /\.[^.]+$/.exec(name)?.[0] ?? "";
      const selected = selectedDiff?.path === entry.path && selectedDiff.scope === scope;
      return <li key={entry.path} className={`git-change-row ${selected ? "is-selected" : ""}`}>
        <button type="button" className="git-change-entry" aria-current={selected ? "page" : undefined}
          title={entry.oldPath ? `${entry.oldPath} → ${entry.path}` : entry.path} onClick={() => onSelectDiff(entry, scope)}>
          <FileIcon entry={{ kind: "", ext, isDir: false }} size={15} />
          <span className={`git-change-name truncate ${gitStatusToneClass(entry.status)}`}>{name}</span>
          {directory && <span className="git-change-directory truncate">{directory}</span>}
          <GitStatusBadge status={entry.status} />
        </button>
        {entry.status !== "D" && <button type="button" className="icon-button git-change-open"
          title={t("git.changes.openFile", { path: entry.path })} aria-label={t("git.changes.openFile", { path: entry.path })}
          onClick={() => onOpenFile(entry.path)}><ArrowUpRight size={14} aria-hidden /></button>}
      </li>;
    })}</ul>}
  </section>;
}

export function GitChangesPane({ status, loading, error, ...actions }: GitChangesPaneProps) {
  const { t } = useI18n();
  if (error) return <p className="git-pane-message fp-error" role="alert">{error}</p>;
  if (!status) return loading ? <p className="git-pane-message" role="status">{t("git.changes.loading")}</p> : null;
  if (status.counts.total === 0) return <p className="git-pane-message" role="status">
    <Check size={15} aria-hidden />{t("git.changes.clean")}
  </p>;
  return <div className="git-changes">
    <ChangeGroup title={t("git.changes.conflicts")} entries={status.conflicted} scope="unstaged" {...actions} />
    <ChangeGroup title={t("git.changes.staged")} entries={status.staged} scope="staged" {...actions} />
    <ChangeGroup title={t("git.changes.unstaged")} entries={[...status.unstaged, ...status.untracked]} scope="unstaged" {...actions} />
  </div>;
}
