import { useCallback, useEffect, useRef, useState } from "react";
import { fetchGitLog } from "../lib/api";
import { formatRelativeTime } from "../lib/fileTypes";
import { useI18n } from "../lib/i18n";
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

interface CommitListState {
  commits: GitCommitSummary[];
  hasMore: boolean;
  loaded: boolean;
  pending: boolean;
  loadingMore: boolean;
  error?: string;
}

const initialListState: CommitListState = {
  commits: [],
  hasMore: false,
  loaded: false,
  pending: true,
  loadingMore: false,
};

export function mergeHistoryHead(
  previous: { commits: GitCommitSummary[]; hasMore: boolean },
  nextHead: { commits: GitCommitSummary[]; hasMore: boolean },
): { commits: GitCommitSummary[]; hasMore: boolean } {
  if (!previous.commits.length || !nextHead.commits.length) {
    return nextHead;
  }
  if (previous.commits[0].hash !== nextHead.commits[0].hash || previous.commits.length <= nextHead.commits.length) {
    return nextHead;
  }
  const seen = new Set(nextHead.commits.map((commit) => commit.hash));
  const preservedTail = previous.commits.filter((commit) => !seen.has(commit.hash));
  return {
    commits: nextHead.commits.concat(preservedTail),
    hasMore: previous.hasMore,
  };
}

function CommitList({ path, gitRevision, selectedCommitHash, onSelectCommit }: {
  path?: string;
  gitRevision: number;
} & Pick<GitHistoryPaneProps, "selectedCommitHash" | "onSelectCommit">) {
  const { locale, t } = useI18n();
  const [state, setState] = useState<CommitListState>(initialListState);
  const [attempt, setAttempt] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const dirtyRef = useRef(false);

  const runHeadFetch = useCallback((controller: AbortController) => {
    inFlightRef.current = true;
    setState((current) => ({ ...current, pending: true, error: current.loaded ? current.error : undefined }));
    fetchGitLog({ path, limit: 50, skip: 0, signal: controller.signal }).then(
      (data) => {
        if (controller.signal.aborted) return;
        setState((current) => {
          const merged = mergeHistoryHead(current, data);
          return {
            ...current,
            commits: merged.commits,
            hasMore: merged.hasMore,
            loaded: true,
            pending: false,
            error: undefined,
          };
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState((current) => ({
          ...current,
          pending: false,
          error: error instanceof Error ? error.message : "Unable to load data",
        }));
      },
    ).finally(() => {
      if (controller.signal.aborted) return;
      inFlightRef.current = false;
      if (dirtyRef.current && controllerRef.current === controller) {
        dirtyRef.current = false;
        runHeadFetch(controller);
      }
    });
  }, [path]);

  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    inFlightRef.current = false;
    dirtyRef.current = false;
    return () => {
      controller.abort();
      if (controllerRef.current === controller) controllerRef.current = null;
      inFlightRef.current = false;
      dirtyRef.current = false;
    };
  }, [path]);

  useEffect(() => {
    void gitRevision;
    void attempt;
    const controller = controllerRef.current;
    if (!controller || controller.signal.aborted) return;
    if (inFlightRef.current) {
      dirtyRef.current = true;
      return;
    }
    runHeadFetch(controller);
  }, [gitRevision, attempt, runHeadFetch]);

  function loadMore() {
    const controller = controllerRef.current;
    if (!controller || controller.signal.aborted || state.loadingMore) return;
    const baseHash = state.commits[0]?.hash ?? "";
    const skip = state.commits.length;
    setState((current) => ({ ...current, loadingMore: true, error: undefined }));
    fetchGitLog({ path, limit: 50, skip, signal: controller.signal }).then(
      (data) => {
        if (controller.signal.aborted) return;
        setState((current) => {
          if ((current.commits[0]?.hash ?? "") !== baseHash) {
            return { ...current, loadingMore: false };
          }
          const seen = new Set(current.commits.map((commit) => commit.hash));
          return {
            ...current,
            commits: current.commits.concat(data.commits.filter((commit) => !seen.has(commit.hash))),
            hasMore: data.hasMore,
            loadingMore: false,
            error: undefined,
          };
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState((current) => ({
          ...current,
          loadingMore: false,
          error: error instanceof Error ? error.message : "Unable to load data",
        }));
      },
    );
  }

  const { commits, hasMore, loaded, pending, loadingMore, error } = state;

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
    {((pending && !loaded) || loadingMore) && <p className="git-pane-message" role="status">{t("git.history.loading")}</p>}
    {error && <div className="git-pane-message fp-error" role="alert">
      {error}<button type="button" className="fp-button" onClick={() => setAttempt((value) => value + 1)}>{t("app.tryAgain")}</button>
    </div>}
    {loaded && !commits.length && !error && <p className="git-pane-message">{t("git.history.empty")}</p>}
    {hasMore && <button type="button" className="fp-button git-history-more" disabled={loadingMore || pending}
      onClick={loadMore}>{t("git.history.more")}</button>}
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
      <CommitList key={JSON.stringify([scope, targetPath])} path={targetPath} gitRevision={gitRevision}
        selectedCommitHash={selectedCommitHash} onSelectCommit={onSelectCommit} />}
  </div>;
}
