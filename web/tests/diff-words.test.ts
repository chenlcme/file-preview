import { describe, expect, test } from "bun:test";
import {
  applyInlineDiffHtml,
  applyInlineDiffPlain,
  computeHunkInlineDiffs,
  computeInlineDiff,
} from "../src/components/viewers/diffWords";
import type { GitDiffLine } from "../src/types/api";

function sliceRanges(text: string, ranges: readonly { start: number; end: number }[]): string[] {
  return ranges.map((r) => text.slice(r.start, r.end));
}

describe("computeInlineDiff", () => {
  test("highlights only changed identifiers and strings inside a code line", () => {
    const before = '  flags.BoolVar(&opts.noOpen, "no-open", false, "")';
    const after = '  flags.BoolVar(&opts.open, "open", false, "")';
    const { oldRanges, newRanges } = computeInlineDiff(before, after);
    expect(sliceRanges(before, oldRanges)).toEqual(["noOpen", "no-"]);
    expect(sliceRanges(after, newRanges)).toEqual(["open"]);
  });

  test("handles CJK edits at character granularity", () => {
    const before = "显示文件目录树状态";
    const after = "隐藏文件目录树状态";
    const { oldRanges, newRanges } = computeInlineDiff(before, after);
    expect(sliceRanges(before, oldRanges)).toEqual(["显示"]);
    expect(sliceRanges(after, newRanges)).toEqual(["隐藏"]);
  });

  test("suppresses noisy word diff when lines are mostly unrelated", () => {
    const { oldRanges, newRanges } = computeInlineDiff(
      "const alpha = fetchUsers(123);",
      "return renderModal(<Settings />);",
    );
    expect(oldRanges).toEqual([]);
    expect(newRanges).toEqual([]);
  });

  test("returns empty ranges for identical or empty lines", () => {
    expect(computeInlineDiff("same line", "same line")).toEqual({ oldRanges: [], newRanges: [] });
    expect(computeInlineDiff("", "added")).toEqual({ oldRanges: [], newRanges: [] });
  });
});

describe("computeHunkInlineDiffs", () => {
  test("pairs adjacent delete/add lines inside a hunk and skips unpaired lines", () => {
    const del1: GitDiffLine = { type: "delete", oldLine: 10, content: "if !opts.noOpen {" };
    const add1: GitDiffLine = { type: "add", newLine: 10, content: "if opts.open {" };
    const add2: GitDiffLine = { type: "add", newLine: 11, content: "  logOpen()" };
    const ctx: GitDiffLine = { type: "context", oldLine: 11, newLine: 12, content: "}" };

    const map = computeHunkInlineDiffs([del1, add1, add2, ctx]);
    expect(sliceRanges(del1.content, map.get(del1) ?? [])).toEqual(["!", "noOpen"]);
    expect(sliceRanges(add1.content, map.get(add1) ?? [])).toEqual(["open"]);
    expect(map.has(add2)).toBe(false);
    expect(map.has(ctx)).toBe(false);
  });
});

describe("applyInlineDiffHtml & applyInlineDiffPlain", () => {
  test("wraps ranges across syntax-highlight span boundaries and HTML entities without breaking tags", () => {
    const plain = "if !opts.noOpen && a < b {";
    const html = '<span class="hljs-keyword">if</span> !opts.<span class="hljs-property">noOpen</span> &amp;&amp; a &lt; b {';
    const ranges = [
      { start: 3, end: 15 }, // "!opts.noOpen"
      { start: 21, end: 22 }, // "<"
    ];
    const out = applyInlineDiffHtml(html, ranges, "diff-word-del");
    expect(out).toBe(
      '<span class="hljs-keyword">if</span> <mark class="diff-word-del">!opts.</mark>' +
      '<span class="hljs-property"><mark class="diff-word-del">noOpen</mark></span> ' +
      '&amp;&amp; a <mark class="diff-word-del">&lt;</mark> b {',
    );
    expect(plain.slice(21, 22)).toBe("<");
  });

  test("escapes HTML safely in plain-text mode", () => {
    expect(applyInlineDiffPlain("a < b", [{ start: 2, end: 3 }], "diff-word-add"))
      .toBe('a <mark class="diff-word-add">&lt;</mark> b');
  });
});
