import { useCallback, useMemo, useState } from "react";
import { fetchGitLog } from "../lib/api";
import { formatRelativeTime } from "../lib/fileTypes";
import { useI18n } from "../lib/i18n";
import { useResource } from "../lib/useResource";
import type { GitCommitSummary } from "../types/api";
import { GitRefBadges } from "./GitRefBadges";

export type HistoryScope = "all" | "file";

interface GitHistoryPaneProps {
  selectedPath: string;
  activeFileIsDir?: boolean;
  selectedCommitHash?: string;
  gitRevision: number;
  scope: HistoryScope;
  onScopeChange: (scope: HistoryScope) => void;
  onSelectCommit: (hash: string, filePath?: string) => void;
}

function CommitList({ path, selectedCommitHash, onSelectCommit }: {
  path?: string;
} & Pick<GitHistoryPaneProps, "selectedCommitHash" | "onSelectCommit">) {
  const { locale, t } = useI18n();
  const [previous, setPrevious] = useState<{ commits: GitCommitSummary[]; skip: number }>({ commits: [], skip: 0 });
  const [attempt, setAttempt] = useState(0);
  const load = useCallback((signal: AbortSignal) => fetchGitLog({ path, limit: 50, skip: previous.skip, signal }),
    [path, previous.skip, attempt]);
  const { data, pending, error } = useResource(String(previous.skip), load);
  const commits = useMemo(() => {
    if (!data) return previous.commits;
    const seen = new Set(previous.commits.map((commit) => commit.hash));
    return previous.commits.concat(data.commits.filter((commit) => !seen.has(commit.hash)));
  }, [previous.commits, data]);

  return <>
    <ul className="git-history-list">
      {commits.map((commit) => {
        const selected = commit.hash === selectedCommitHash || commit.shortHash === selectedCommitHash;
        return <li key={commit.hash}>
          <button type="button" className="git-history-row" aria-current={selected ? "page" : undefined}
            onClick={() => onSelectCommit(commit.hash, path)}>
            <strong className="git-history-subject" title={commit.subject}>{commit.subject}</strong>
            <span className="git-history-refs">
              <code>{commit.shortHash}</code><GitRefBadges refs={commit.refs} />
            </span>
            <span className="git-history-byline">
              <span className="truncate">{commit.authorName}</span><span aria-hidden>·</span>
              <time dateTime={commit.authorDate}>{formatRelativeTime(commit.authorDate, locale)}</time>
            </span>
          </button>
        </li>;
      })}
    </ul>
    {pending && <p className="git-pane-message" role="status">{t("git.history.loading")}</p>}
    {error && <div className="git-pane-message fp-error" role="alert">
      {error}<button type="button" className="fp-button" onClick={() => setAttempt((value) => value + 1)}>{t("app.tryAgain")}</button>
    </div>}
    {data && !commits.length && <p className="git-pane-message">{t("git.history.empty")}</p>}
    {data?.hasMore && <button type="button" className="fp-button git-history-more" disabled={pending}
      onClick={() => setPrevious({ commits, skip: previous.skip + data.commits.length })}>{t("git.history.more")}</button>}
  </>;
}

export function GitHistoryPane({ selectedPath, activeFileIsDir, selectedCommitHash, gitRevision,
  scope, onScopeChange, onSelectCommit }: GitHistoryPaneProps) {
  const { t } = useI18n();
  const targetPath = scope === "file" && !activeFileIsDir ? selectedPath : undefined;
  return <div className="git-history-pane">
    <div className="segmented git-history-scope" role="group" aria-label={t("git.history.scope")}>
      {(["all", "file"] as const).map((value) => <button type="button" key={value}
        aria-pressed={value === scope} onClick={() => onScopeChange(value)}>{t(`git.history.${value}`)}</button>)}
    </div>
    {scope === "file" && !targetPath ? <p className="git-pane-message">{t("git.history.selectFile")}</p> :
      <CommitList key={JSON.stringify([scope, targetPath, gitRevision])} path={targetPath}
        selectedCommitHash={selectedCommitHash} onSelectCommit={onSelectCommit} />}
  </div>;
}
