import { describe, expect, test } from "bun:test";
import { buildCommitGraph } from "../src/components/gitGraphLayout";
import type { CommitGraphLayout } from "../src/components/gitGraphLayout";
import type { GitCommitSummary } from "../src/types/api";

function commit(hash: string, parents: string[] = [], refs: string[] = []): GitCommitSummary {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    subject: `commit ${hash}`,
    body: "",
    authorName: "Author",
    authorEmail: "author@example.org",
    authorDate: "2026-01-01T00:00:00Z",
    refs,
    parents,
  };
}

function assertSeamContinuity(layout: CommitGraphLayout) {
  for (let i = 0; i < layout.rows.length - 1; i++) {
    const bottomTargets = new Set(layout.rows[i].bottomSegments.map((s) => s.to));
    const topSources = new Set(layout.rows[i + 1].topSegments.map((s) => s.from));
    expect(topSources).toEqual(bottomTargets);
  }
}

describe("buildCommitGraph", () => {
  test("renders a linear history on a single lane", () => {
    const layout = buildCommitGraph([
      commit("c3", ["c2"], ["HEAD -> main"]),
      commit("c2", ["c1"]),
      commit("c1", []),
    ]);
    expect(layout.maxLanes).toBe(1);
    expect(layout.rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(layout.rows[0].topSegments).toEqual([]);
    expect(layout.rows[0].bottomSegments).toEqual([{ from: 0, to: 0, color: 0 }]);
    expect(layout.rows[2].bottomSegments).toEqual([]);
    assertSeamContinuity(layout);
  });

  test("forks and converges cleanly around a merge commit", () => {
    const layout = buildCommitGraph([
      commit("m1", ["a1", "b1"], ["HEAD -> main"]),
      commit("b1", ["base"], ["feat/b"]),
      commit("a1", ["base"]),
      commit("base", []),
    ]);
    expect(layout.maxLanes).toBe(2);
    expect(layout.rows[0].isMerge).toBe(true);
    expect(layout.rows[0].lane).toBe(0);
    // Merge commit spawns a second lane with a distinct color for b1.
    const forkSeg = layout.rows[0].bottomSegments.find((s) => s.to === 1);
    expect(forkSeg).toBeDefined();
    expect(forkSeg!.from).toBe(0);
    expect(forkSeg!.color).not.toBe(layout.rows[0].color);
    // b1 sits on lane 1, a1 stays on lane 0, and base converges back to lane 0.
    expect(layout.rows[1].lane).toBe(1);
    expect(layout.rows[2].lane).toBe(0);
    expect(layout.rows[3].lane).toBe(0);
    assertSeamContinuity(layout);
  });

  test("handles multiple unmerged branches, octopus merges, and lane compaction", () => {
    const layout = buildCommitGraph([
      commit("featA", ["m1"], ["feat/a"]),
      commit("m1", ["main1", "b1", "c1"], ["HEAD -> main"]),
      commit("c1", ["base"]),
      commit("b1", ["base"]),
      commit("main1", ["base"]),
      commit("base", ["older"]),
    ]);
    expect(layout.rows[1].isMerge).toBe(true);
    expect(layout.maxLanes).toBeGreaterThanOrEqual(3);
    // Unloaded parent 'older' keeps a continuing line at the bottom of the page.
    expect(layout.rows.at(-1)!.bottomSegments.length).toBe(1);
    assertSeamContinuity(layout);
  });

  test("handles disjoint roots / orphan branch without broken seams", () => {
    const layout = buildCommitGraph([
      commit("orphan", [], ["gh-pages"]),
      commit("main2", ["main1"], ["HEAD -> main"]),
      commit("main1", []),
    ]);
    expect(layout.rows[0].bottomSegments).toEqual([]);
    expect(layout.rows[1].topSegments).toEqual([]);
    expect(layout.rows[1].lane).toBe(0);
    assertSeamContinuity(layout);
  });
});
