import { expect, test } from "bun:test";
import { buildDirSummaries, getEntryGitStatus } from "../src/components/GitStatusBadge";
import type { GitStatus } from "../src/types/api";

const clean: GitStatus = {
  branch: "main", detached: false, head: "", ahead: 0, behind: 0,
  staged: [], unstaged: [], untracked: [], conflicted: [], fileStatus: {}, dirStatus: {}, ignored: [],
  counts: { staged: 0, unstaged: 0, untracked: 0, conflicted: 0, total: 0 },
};
const zero = { conflicted: 0, modified: 0, added: 0, deleted: 0, renamed: 0 };

test("counts each working-tree path at every ancestor, excluding ignored files and directories", () => {
  const status = { ...clean, ignored: ["src/cache", "src/ignored.txt"], fileStatus: {
    "src/ui/new.ts": "?", "src/ui/staged.ts": "A", "src/ui/deep/edit.ts": "M",
    "src/deleted.ts": "D", "src/conflict.ts": "U", "src/cacheable.ts": "M",
    "src/cache/nested/file": "U", "src/ignored.txt": "M", "root.txt": "M",
  }, dirStatus: { "src/cache/nested": "U" } };
  const summaries = buildDirSummaries(status);
  expect(summaries).toEqual({
    src: { primary: "U", counts: { ...zero, conflicted: 1, modified: 2, added: 2, deleted: 1 } },
    "src/ui": { primary: "M", counts: { ...zero, modified: 1, added: 2 } },
    "src/ui/deep": { primary: "M", counts: { ...zero, modified: 1 } },
  });
  expect(getEntryGitStatus({ path: "src/cache/nested", isDir: true }, status, summaries).ignored).toBe(true);
});

test("counts moves at both ends and only once in shared ancestors, keeping copies at the destination", () => {
  const status = { ...clean, fileStatus: {
    "src/to/moved.ts": "R", "src/to/edited.ts": "M", "src/to/copied.ts": "C", "src/from/new.ts": "?",
  }, staged: [
    { path: "src/to/edited.ts", oldPath: "src/from/edited.ts", status: "R" },
    { path: "src/to/copied.ts", oldPath: "src/unchanged/original.ts", status: "C" },
  ], unstaged: [
    { path: "src/to/edited.ts", oldPath: "src/from/edited.ts", status: "M" },
    { path: "src/to/moved.ts", oldPath: "src/from/moved.ts", status: "R" },
  ] };
  expect(buildDirSummaries(status)).toEqual({
    src: { primary: "M", counts: { ...zero, modified: 1, added: 1, renamed: 2 } },
    "src/to": { primary: "M", counts: { ...zero, modified: 1, renamed: 2 } },
    "src/from": { primary: "R", counts: { ...zero, added: 1, renamed: 2 } },
  });
});

test("uses Git's directory fallback and handles names that also exist on Object.prototype", () => {
  const status = { ...clean, fileStatus: { "__proto__/new": "?", "__proto__/staged": "A" },
    dirStatus: { "old/nested": "R", old: "R" } };
  const summaries = buildDirSummaries(status);
  expect(summaries["__proto__"]).toEqual({ primary: "A", counts: { ...zero, added: 2 } });
  expect(summaries.old).toEqual({ primary: "R", counts: { ...zero, renamed: 1 } });
  expect(summaries["old/nested"]).toEqual(summaries.old);
  expect(getEntryGitStatus({ path: "constructor", isDir: false }, status, summaries).fileStatus).toBeUndefined();
  expect(getEntryGitStatus({ path: "toString", isDir: true }, status, summaries).summary).toBeUndefined();
});
