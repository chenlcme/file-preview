import { describe, expect, test } from "bun:test";
import { summarizeGitStatus } from "../src/components/StatusBar";
import type { GitStatus } from "../src/types/api";

const baseStatus: GitStatus = {
  branch: "main",
  detached: false,
  head: "f3af064",
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  staged: [],
  unstaged: [],
  untracked: [],
  conflicted: [],
  fileStatus: {},
  dirStatus: {},
  ignored: [],
  counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 },
};

describe("summarizeGitStatus", () => {
  test("reports clean working tree and branch name", () => {
    const summary = summarizeGitStatus(baseStatus);
    expect(summary).toEqual({
      branch: "main",
      clean: true,
      ahead: 0,
      behind: 0,
      chips: [],
    });
  });

  test("falls back to short HEAD hash when detached and to HEAD when unnamed", () => {
    expect(summarizeGitStatus({ ...baseStatus, branch: "", detached: true, head: "abc1234" }).branch)
      .toBe("abc1234");
    expect(summarizeGitStatus({ ...baseStatus, branch: "", detached: false, head: "" }).branch)
      .toBe("HEAD");
  });

  test("orders non-zero change chips and preserves ahead/behind counts", () => {
    const summary = summarizeGitStatus({
      ...baseStatus,
      ahead: 2,
      behind: 1,
      counts: { conflicted: 1, staged: 3, unstaged: 2, untracked: 4, total: 8 },
    });
    expect(summary.clean).toBe(false);
    expect(summary.ahead).toBe(2);
    expect(summary.behind).toBe(1);
    expect(summary.chips.map(({ key, symbol, count }) => ({ key, symbol, count }))).toEqual([
      { key: "conflicted", symbol: "U", count: 1 },
      { key: "staged", symbol: "+", count: 3 },
      { key: "unstaged", symbol: "~", count: 2 },
      { key: "untracked", symbol: "?", count: 4 },
    ]);
  });

  test("omits zero-count buckets", () => {
    const summary = summarizeGitStatus({
      ...baseStatus,
      counts: { conflicted: 0, staged: 0, unstaged: 2, untracked: 1, total: 3 },
    });
    expect(summary.chips.map((chip) => `${chip.symbol}${chip.count}`)).toEqual(["~2", "?1"]);
  });
});
