import { describe, expect, test } from "bun:test";
import { mergeHistoryHead } from "../src/components/GitHistoryPane";
import type { GitCommitSummary } from "../src/types/api";

function makeCommit(hash: string, refs: string[] = []): GitCommitSummary {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    subject: `commit ${hash}`,
    body: "",
    authorName: "Author",
    authorEmail: "author@example.org",
    authorDate: "2026-01-01T00:00:00Z",
    refs,
    parents: [],
  };
}

describe("mergeHistoryHead", () => {
  test("preserves paginated tail commits when HEAD has not moved", () => {
    const c1 = makeCommit("1111111");
    const c2 = makeCommit("2222222");
    const c3 = makeCommit("3333333");
    const refreshedC1 = makeCommit("1111111", ["HEAD -> main", "tag: v1"]);

    const merged = mergeHistoryHead(
      { commits: [c1, c2, c3], hasMore: true },
      { commits: [refreshedC1, c2], hasMore: true },
    );

    expect(merged.commits.map((c) => c.hash)).toEqual(["1111111", "2222222", "3333333"]);
    expect(merged.commits[0].refs).toEqual(["HEAD -> main", "tag: v1"]);
    expect(merged.hasMore).toBe(true);
  });

  test("replaces list when a new commit becomes HEAD", () => {
    const c1 = makeCommit("1111111");
    const c2 = makeCommit("2222222");
    const c3 = makeCommit("3333333");
    const c4 = makeCommit("4444444");

    const merged = mergeHistoryHead(
      { commits: [c2, c3, c4], hasMore: true },
      { commits: [c1, c2], hasMore: false },
    );

    expect(merged.commits.map((c) => c.hash)).toEqual(["1111111", "2222222"]);
    expect(merged.hasMore).toBe(false);
  });
});
