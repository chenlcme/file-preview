import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchGitLog } from "../lib/api";
import { formatDateTime, formatRelativeTime } from "../lib/fileTypes";
import { useI18n } from "../lib/i18n";
import type { GitCommitSummary } from "../types/api";
import { buildCommitGraph, GRAPH_PALETTE_SIZE } from "./gitGraphLayout";
import type { CommitGraphLayout, CommitGraphRow } from "./gitGraphLayout";
import { GitRefBadges } from "./GitRefBadges";

export type HistoryScope = "all" | "branch" | "file";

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

const ROW_HEIGHT = 52;
const ROW_CENTER_Y = ROW_HEIGHT / 2;
const GRAPH_PAD_X = 10;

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

function buildLinearGraph(commits: readonly GitCommitSummary[], hasMore: boolean): CommitGraphLayout {
  return {
    maxLanes: commits.length > 0 ? 1 : 0,
    rows: commits.map((commit, index) => ({
      hash: commit.hash,
      lane: 0,
      color: 0,
      isMerge: false,
      topSegments: index > 0 ? [{ from: 0, to: 0, color: 0 }] : [],
      bottomSegments: index < commits.length - 1 || hasMore ? [{ from: 0, to: 0, color: 0 }] : [],
    })),
  };
}

function laneStroke(color: number): string {
  return `var(--git-graph-${((color % GRAPH_PALETTE_SIZE) + GRAPH_PALETTE_SIZE) % GRAPH_PALETTE_SIZE})`;
}

function CommitGraphSvg({ row, width, laneStep }: {
  row: CommitGraphRow;
  width: number;
  laneStep: number;
}) {
  const laneX = (lane: number) => GRAPH_PAD_X + lane * laneStep;
  const cx = laneX(row.lane);
  const cy = ROW_CENTER_Y;
  const nodeColor = laneStroke(row.color);

  return (
    <svg
      className="git-history-graph"
      width={width}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${width} ${ROW_HEIGHT}`}
      aria-hidden="true"
    >
      {row.topSegments.map((seg, idx) => {
        const x1 = laneX(seg.from);
        const x2 = laneX(seg.to);
        const stroke = laneStroke(seg.color);
        if (seg.from === seg.to) {
          return <line key={`t-${idx}`} x1={x1} y1={0} x2={x2} y2={cy} stroke={stroke} strokeWidth={1.8} />;
        }
        return (
          <path
            key={`t-${idx}`}
            d={`M ${x1} 0 C ${x1} ${cy * 0.65}, ${x2} ${cy * 0.35}, ${x2} ${cy}`}
            fill="none"
            stroke={stroke}
            strokeWidth={1.8}
          />
        );
      })}
      {row.bottomSegments.map((seg, idx) => {
        const x1 = laneX(seg.from);
        const x2 = laneX(seg.to);
        const stroke = laneStroke(seg.color);
        if (seg.from === seg.to) {
          return <line key={`b-${idx}`} x1={x1} y1={cy} x2={x2} y2={ROW_HEIGHT} stroke={stroke} strokeWidth={1.8} />;
        }
        return (
          <path
            key={`b-${idx}`}
            d={`M ${x1} ${cy} C ${x1} ${cy + cy * 0.65}, ${x2} ${cy + cy * 0.35}, ${x2} ${ROW_HEIGHT}`}
            fill="none"
            stroke={stroke}
            strokeWidth={1.8}
          />
        );
      })}
      {row.isMerge ? (
        <circle cx={cx} cy={cy} r={4.2} fill="var(--row-bg, var(--rail))" stroke={nodeColor} strokeWidth={2} />
      ) : (
        <circle cx={cx} cy={cy} r={3.4} fill={nodeColor} stroke="var(--row-bg, var(--rail))" strokeWidth={1.4} />
      )}
    </svg>
  );
}

function CommitList({ path, allBranches, gitRevision, selectedCommitHash, onSelectCommit }: {
  path?: string;
  allBranches: boolean;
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
    fetchGitLog({ path, all: allBranches, limit: 50, skip: 0, signal: controller.signal }).then(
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
  }, [allBranches, path]);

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
  }, [allBranches, path]);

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
    fetchGitLog({ path, all: allBranches, limit: 50, skip, signal: controller.signal }).then(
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

  const graph = useMemo(
    () => (path ? buildLinearGraph(commits, hasMore) : buildCommitGraph(commits)),
    [commits, hasMore, path],
  );
  const laneStep = graph.maxLanes > 6 ? 10 : graph.maxLanes > 4 ? 12 : 14;
  const graphWidth = GRAPH_PAD_X * 2 + Math.max(0, graph.maxLanes - 1) * laneStep;

  return <>
    <ul className="git-history-list">
      {commits.map((commit, index) => {
        const selected = commit.hash === selectedCommitHash || commit.shortHash === selectedCommitHash;
        const graphRow = graph.rows[index];
        const tooltipLines = [
          commit.subject,
          `${commit.shortHash}${commit.refs.length ? ` (${commit.refs.join(", ")})` : ""}`,
          `${commit.authorName} · ${formatDateTime(commit.authorDate, locale)}`,
        ];
        return <li key={commit.hash}>
          <button type="button" className="git-history-row" aria-current={selected ? "page" : undefined}
            title={tooltipLines.join("\n")}
            onClick={() => onSelectCommit(commit.hash, path)}>
            {graphRow && <CommitGraphSvg row={graphRow} width={graphWidth} laneStep={laneStep} />}
            <span className="git-history-content">
              <strong className="git-history-subject truncate">{commit.subject}</strong>
              <span className="git-history-meta">
                <code className="git-history-hash">{commit.shortHash}</code>
                {commit.refs.length > 0 && <span className="git-history-refs"><GitRefBadges refs={commit.refs} /></span>}
                <span className="git-history-byline">
                  {commit.refs.length === 0 && <>
                    <span className="truncate">{commit.authorName}</span>
                    <span aria-hidden>·</span>
                  </>}
                  <time dateTime={commit.authorDate}>{formatRelativeTime(commit.authorDate, locale)}</time>
                </span>
              </span>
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

const scopes: readonly HistoryScope[] = ["all", "branch", "file"];

export function GitHistoryPane({ selectedPath, activeFileIsDir, selectedCommitHash, gitRevision,
  scope, onScopeChange, onSelectCommit }: GitHistoryPaneProps) {
  const { t } = useI18n();
  const targetPath = scope === "file" && !activeFileIsDir ? selectedPath : undefined;
  return <div className="git-history-pane">
    <div className="segmented git-history-scope" role="group" aria-label={t("git.history.scope")}>
      {scopes.map((value) => <button type="button" key={value}
        aria-pressed={value === scope} onClick={() => onScopeChange(value)}>{t(`git.history.${value}`)}</button>)}
    </div>
    {scope === "file" && !targetPath ? <p className="git-pane-message">{t("git.history.selectFile")}</p> :
      <CommitList key={JSON.stringify([scope, targetPath])} path={targetPath} allBranches={scope === "all"}
        gitRevision={gitRevision} selectedCommitHash={selectedCommitHash} onSelectCommit={onSelectCommit} />}
  </div>;
}
