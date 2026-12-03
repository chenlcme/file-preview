import { ArrowUpRight, Copy, GitCommitHorizontal } from "lucide-react";
import { useCallback, useState } from "react";
import { fetchGitCommit } from "../../lib/api";
import { formatDateTime } from "../../lib/fileTypes";
import { useI18n } from "../../lib/i18n";
import { useResource } from "../../lib/useResource";
import type { GitCommitDetail } from "../../types/api";
import { GitRefBadges } from "../GitRefBadges";
import { GitStatusBadge } from "../GitStatusBadge";
import { DiffViewer } from "./DiffViewer";

interface CommitDetailViewProps {
  commitRef: string;
  initialFilePath?: string;
  revision: number;
  onSelectCommit: (ref: string) => void;
  onSelectFile?: (path: string) => void;
  onOpenSnapshot: (path: string, ref: string) => void;
  onCopy: (value: string, label: string) => void;
}

function LineStats({ additions, deletions }: { additions: number; deletions: number }) {
  const { locale, t } = useI18n();
  return <span className="git-line-stats">
    <span className="diff-additions" title={t("git.diff.additions")}>+{additions.toLocaleString(locale)}</span>
    <span className="diff-deletions" title={t("git.diff.deletions")}>-{deletions.toLocaleString(locale)}</span>
  </span>;
}

function ChangedFiles({ detail, initialFilePath, onSelectFile, revision, onOpenSnapshot }: {
  detail: GitCommitDetail;
} & Pick<CommitDetailViewProps, "initialFilePath" | "onSelectFile" | "revision" | "onOpenSnapshot">) {
  const { t } = useI18n();
  const [localPath, setLocalPath] = useState(initialFilePath);
  const path = onSelectFile ? initialFilePath : localPath;
  const selected = detail.files.find((file) => file.path === path)
    ?? (path ? detail.files.find((file) => file.oldPath === path) : undefined)
    ?? detail.files[0];
  const selectFile = onSelectFile ?? setLocalPath;

  return <>
    <section className="git-commit-files" aria-label={t("git.commit.files")}>
      <h2>{t("git.commit.files")}</h2>
      <ul>{detail.files.map((file) => {
        const name = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
        return <li key={file.path} className={selected === file ? "is-selected" : undefined}>
          <button type="button" className="git-commit-file" aria-pressed={selected === file}
            onClick={() => selectFile(file.path)} title={name}>
            <GitStatusBadge status={file.status} />
            <span className="git-commit-path">{name}</span>
            {file.isBinary ? <span className="fp-stat">{t("git.commit.binary")}</span> : <LineStats {...file} />}
          </button>
          {file.status !== "D" && <button type="button" className="icon-button" title={t("git.diff.openSnapshot")}
            aria-label={t("git.commit.viewSnapshotFile", { path: file.path })}
            onClick={() => onOpenSnapshot(file.path, detail.commit.hash)}><ArrowUpRight size={15} aria-hidden /></button>}
        </li>;
      })}</ul>
      {!selected && <p className="git-commit-empty">{t("git.commit.empty")}</p>}
    </section>
    {selected && <DiffViewer path={selected.path} oldPath={selected.oldPath} scope="commit" refSha={detail.commit.hash}
      revision={revision} onOpenSnapshot={onOpenSnapshot} />}
  </>;
}

export function CommitDetailView({ commitRef, initialFilePath, revision, onSelectCommit,
  onSelectFile, onOpenSnapshot, onCopy }: CommitDetailViewProps) {
  const { locale, t } = useI18n();
  const load = useCallback((signal: AbortSignal) => fetchGitCommit(commitRef, signal), [commitRef, revision]);
  const { data: detail, error } = useResource(commitRef, load);
  if (error) return <p className="main-message" role="alert">{error}</p>;
  if (!detail) return <p className="main-message" role="status">{t("git.commit.loading")}</p>;
  const { commit, stats } = detail;

  return <article className="git-commit-detail">
    <header className="git-commit-header">
      <h1>{commit.subject}</h1>
      {commit.body && <pre className="git-commit-body">{commit.body}</pre>}
      <div className="git-commit-id">
        <GitCommitHorizontal size={16} aria-hidden /><code>{commit.hash}</code>
        <button type="button" className="icon-button" aria-label={t("git.commit.copyHash")} title={t("git.commit.copyHash")}
          onClick={() => onCopy(commit.hash, t("git.commit.hashCopied"))}><Copy size={14} aria-hidden /></button>
        <GitRefBadges refs={commit.refs} />
      </div>
      <div className="git-commit-author">
        <strong>{commit.authorName}</strong>{commit.authorEmail && <span>&lt;{commit.authorEmail}&gt;</span>}
        <time dateTime={commit.authorDate}>{formatDateTime(commit.authorDate, locale)}</time>
      </div>
      {commit.parents.length > 0 && <div className="git-commit-parents">
        <span>{t(commit.parents.length === 1 ? "git.commit.parent" : "git.commit.parents")}</span>
        {commit.parents.map((hash) => <button key={hash} type="button" className="git-hash-pill" title={hash}
          onClick={() => onSelectCommit(hash)}>{hash.slice(0, 7)}</button>)}
      </div>}
      <p className="git-commit-stats">
        {t(stats.files === 1 ? "git.commit.oneFileChanged" : "git.commit.filesChanged", { count: stats.files.toLocaleString(locale) })}
        <LineStats {...stats} />
      </p>
    </header>
    <ChangedFiles key={JSON.stringify([commit.hash, onSelectFile ? "" : initialFilePath])} detail={detail}
      initialFilePath={initialFilePath} onSelectFile={onSelectFile} revision={revision} onOpenSnapshot={onOpenSnapshot} />
  </article>;
}
