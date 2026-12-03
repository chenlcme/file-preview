export function GitRefBadges({ refs }: { refs: string[] }) {
  return refs.map((ref) => {
    const head = ref === "HEAD" || ref.startsWith("HEAD -> ");
    const kind = head ? "is-head" : ref.startsWith("tag: ") ? "is-tag" : "is-branch";
    return <span key={ref} className={`git-ref-badge ${kind}`} title={ref}>{ref}</span>;
  });
}
