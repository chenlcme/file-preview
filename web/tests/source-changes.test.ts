import { describe, expect, test } from "bun:test";
import { buildSourceChanges } from "../src/components/viewers/sourceChanges";
import type { GitDiff } from "../src/types/api";

function makeDiff(hunks: GitDiff["hunks"]): GitDiff {
  return {
    path: "cmd/fp/main.go",
    scope: "head",
    status: "M",
    additions: 0,
    deletions: 0,
    isBinary: false,
    isImage: false,
    truncated: false,
    hunks,
  };
}

describe("buildSourceChanges", () => {
  test("classifies pure additions, modifications, and pure deletions cleanly", () => {
    const diff = makeDiff([
      {
        oldStart: 1,
        oldLines: 6,
        newStart: 1,
        newLines: 6,
        header: "@@ -1,6 +1,6 @@",
        lines: [
          { type: "context", oldLine: 1, newLine: 1, content: "line 1" },
          { type: "add", newLine: 2, content: "inserted" },
          { type: "context", oldLine: 2, newLine: 3, content: "line 3" },
          { type: "delete", oldLine: 3, content: "old 4" },
          { type: "add", newLine: 4, content: "new 4" },
          { type: "context", oldLine: 4, newLine: 5, content: "line 5" },
          { type: "delete", oldLine: 5, content: "removed 1" },
          { type: "delete", oldLine: 6, content: "removed 2" },
          { type: "context", oldLine: 7, newLine: 6, content: "line 6" },
        ],
      },
    ]);

    const map = buildSourceChanges(diff);
    expect(map.blocks).toHaveLength(3);

    expect(map.blocks[0]).toEqual({
      id: 0, kind: "add", startLine: 2, endLine: 2, removedLines: [], addedLines: ["inserted"],
    });
    expect(map.lineKind.get(2)).toEqual({ kind: "add", blockId: 0 });

    expect(map.blocks[1]).toEqual({
      id: 1, kind: "mod", startLine: 4, endLine: 4, oldStartLine: 3, removedLines: ["old 4"], addedLines: ["new 4"],
    });
    expect(map.lineKind.get(4)).toEqual({ kind: "mod", blockId: 1 });

    expect(map.blocks[2]).toEqual({
      id: 2, kind: "del", startLine: 5, endLine: 5, oldStartLine: 5, removedLines: ["removed 1", "removed 2"], addedLines: [],
    });
    expect(map.deleteAfter.get(5)).toBe(2);
  });

  test("anchors top-of-file deletions before line 1", () => {
    const diff = makeDiff([
      {
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 1,
        header: "@@ -1,2 +1,1 @@",
        lines: [
          { type: "delete", oldLine: 1, content: "top removed" },
          { type: "context", oldLine: 2, newLine: 1, content: "kept" },
        ],
      },
    ]);

    const map = buildSourceChanges(diff);
    expect(map.blocks).toHaveLength(1);
    expect(map.blocks[0]).toEqual({
      id: 0, kind: "del", startLine: 1, endLine: 1, oldStartLine: 1, beforeFirstLine: true, removedLines: ["top removed"], addedLines: [],
    });
    expect(map.deleteBefore.get(1)).toBe(0);
    expect(map.deleteAfter.size).toBe(0);
  });

  test("returns empty map for binary or empty diffs", () => {
    expect(buildSourceChanges(undefined).blocks).toEqual([]);
    expect(buildSourceChanges({ ...makeDiff([]), isBinary: true }).blocks).toEqual([]);
  });
});
