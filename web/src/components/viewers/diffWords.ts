import type { GitDiffLine } from "../../types/api";

export interface TextRange {
  start: number;
  end: number;
}

export interface InlineDiffResult {
  oldRanges: TextRange[];
  newRanges: TextRange[];
}

interface Token {
  text: string;
  start: number;
  end: number;
}

const MAX_LINE_LENGTH = 2000;
const MAX_DP_CELLS = 60_000;
const MIN_SIMILARITY = 0.25;

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(/[A-Za-z0-9_$]+|\s+|./gu)) {
    const start = match.index;
    tokens.push({ text: match[0], start, end: start + match[0].length });
  }
  return tokens;
}

function mergeRanges(ranges: TextRange[]): TextRange[] {
  if (ranges.length <= 1) return ranges;
  const merged: TextRange[] = [{ ...ranges[0] }];
  for (let i = 1; i < ranges.length; i++) {
    const last = merged[merged.length - 1];
    if (ranges[i].start <= last.end) {
      last.end = Math.max(last.end, ranges[i].end);
    } else {
      merged.push({ ...ranges[i] });
    }
  }
  return merged;
}

function nonWsLength(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (!/\s/.test(text[i])) count++;
  }
  return count;
}

/**
 * Computes word/token-level changed character ranges between two lines.
 * Returns empty ranges when lines are identical, too long, or too dissimilar
 * (avoiding noisy fragmented highlights on wholly rewritten lines).
 */
export function computeInlineDiff(oldText: string, newText: string): InlineDiffResult {
  if (!oldText || !newText || oldText === newText) {
    return { oldRanges: [], newRanges: [] };
  }
  if (oldText.length > MAX_LINE_LENGTH || newText.length > MAX_LINE_LENGTH) {
    return { oldRanges: [], newRanges: [] };
  }

  const oldTokens = tokenize(oldText);
  const newTokens = tokenize(newText);

  let prefix = 0;
  while (
    prefix < oldTokens.length &&
    prefix < newTokens.length &&
    oldTokens[prefix].text === newTokens[prefix].text
  ) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < oldTokens.length - prefix &&
    suffix < newTokens.length - prefix &&
    oldTokens[oldTokens.length - 1 - suffix].text === newTokens[newTokens.length - 1 - suffix].text
  ) {
    suffix++;
  }

  const oldMid = oldTokens.slice(prefix, oldTokens.length - suffix);
  const newMid = newTokens.slice(prefix, newTokens.length - suffix);

  let unchangedNonWs = 0;
  for (let i = 0; i < prefix; i++) unchangedNonWs += nonWsLength(oldTokens[i].text);
  for (let i = 0; i < suffix; i++) unchangedNonWs += nonWsLength(oldTokens[oldTokens.length - 1 - i].text);

  const oldRanges: TextRange[] = [];
  const newRanges: TextRange[] = [];

  if (oldMid.length === 0 || newMid.length === 0 || oldMid.length * newMid.length > MAX_DP_CELLS) {
    if (oldMid.length > 0) {
      oldRanges.push({ start: oldMid[0].start, end: oldMid[oldMid.length - 1].end });
    }
    if (newMid.length > 0) {
      newRanges.push({ start: newMid[0].start, end: newMid[newMid.length - 1].end });
    }
  } else {
    const m = oldMid.length;
    const n = newMid.length;
    const width = n + 1;
    const dp = new Uint16Array((m + 1) * width);

    for (let i = m - 1; i >= 0; i--) {
      const a = oldMid[i].text;
      const row = i * width;
      const nextRow = (i + 1) * width;
      for (let j = n - 1; j >= 0; j--) {
        if (a === newMid[j].text) {
          dp[row + j] = dp[nextRow + j + 1] + 1;
        } else {
          const down = dp[nextRow + j];
          const right = dp[row + j + 1];
          dp[row + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldMid[i].text === newMid[j].text) {
        unchangedNonWs += nonWsLength(oldMid[i].text);
        i++;
        j++;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        oldRanges.push({ start: oldMid[i].start, end: oldMid[i].end });
        i++;
      } else {
        newRanges.push({ start: newMid[j].start, end: newMid[j].end });
        j++;
      }
    }
    while (i < m) {
      oldRanges.push({ start: oldMid[i].start, end: oldMid[i].end });
      i++;
    }
    while (j < n) {
      newRanges.push({ start: newMid[j].start, end: newMid[j].end });
      j++;
    }
  }

  const maxNonWs = Math.max(nonWsLength(oldText), nonWsLength(newText));
  if (maxNonWs > 0 && unchangedNonWs / maxNonWs < MIN_SIMILARITY) {
    return { oldRanges: [], newRanges: [] };
  }

  return {
    oldRanges: mergeRanges(oldRanges),
    newRanges: mergeRanges(newRanges),
  };
}

/**
 * Pairs contiguous delete/add runs inside a hunk and computes word-level diff
 * ranges for each paired line. Works identically for Unified and Split layouts.
 */
export function computeHunkInlineDiffs(lines: readonly GitDiffLine[]): Map<GitDiffLine, TextRange[]> {
  const result = new Map<GitDiffLine, TextRange[]>();
  for (let index = 0; index < lines.length;) {
    if (lines[index].type !== "delete") {
      index++;
      continue;
    }
    const delStart = index;
    while (index < lines.length && lines[index].type === "delete") index++;
    const addStart = index;
    while (index < lines.length && lines[index].type === "add") index++;
    const pairCount = Math.min(addStart - delStart, index - addStart);
    for (let offset = 0; offset < pairCount; offset++) {
      const oldLine = lines[delStart + offset];
      const newLine = lines[addStart + offset];
      const { oldRanges, newRanges } = computeInlineDiff(oldLine.content, newLine.content);
      if (oldRanges.length > 0) result.set(oldLine, oldRanges);
      if (newRanges.length > 0) result.set(newLine, newRanges);
    }
  }
  return result;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function entityPlainLength(entity: string): number {
  if (entity.startsWith("&#x") || entity.startsWith("&#X")) {
    const code = Number.parseInt(entity.slice(3, -1), 16);
    return Number.isFinite(code) && code > 0xffff ? 2 : 1;
  }
  if (entity.startsWith("&#")) {
    const code = Number.parseInt(entity.slice(2, -1), 10);
    return Number.isFinite(code) && code > 0xffff ? 2 : 1;
  }
  return 1;
}

/**
 * Wraps character ranges in `<mark class="...">` inside Highlight.js HTML without
 * splitting or breaking any existing `<span>` tags.
 */
export function applyInlineDiffHtml(html: string, ranges: readonly TextRange[], className: string): string {
  if (!ranges.length) return html;
  let out = "";
  let plainPos = 0;
  let rangeIdx = 0;
  let inMark = false;

  const openMark = () => {
    if (!inMark) {
      out += `<mark class="${className}">`;
      inMark = true;
    }
  };
  const closeMark = () => {
    if (inMark) {
      out += "</mark>";
      inMark = false;
    }
  };

  for (let i = 0; i < html.length;) {
    if (html[i] === "<") {
      closeMark();
      const close = html.indexOf(">", i);
      if (close === -1) {
        out += html.slice(i);
        break;
      }
      out += html.slice(i, close + 1);
      i = close + 1;
      continue;
    }

    let unit: string;
    let unitLen: number;
    if (html[i] === "&") {
      const semi = html.indexOf(";", i + 1);
      if (semi !== -1 && semi - i <= 12 && /^&(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z]+);$/.test(html.slice(i, semi + 1))) {
        unit = html.slice(i, semi + 1);
        unitLen = entityPlainLength(unit);
        i = semi + 1;
      } else {
        unit = "&";
        unitLen = 1;
        i++;
      }
    } else {
      unit = html[i];
      unitLen = 1;
      i++;
    }

    while (rangeIdx < ranges.length && ranges[rangeIdx].end <= plainPos) {
      rangeIdx++;
    }
    const active = rangeIdx < ranges.length && plainPos >= ranges[rangeIdx].start && plainPos < ranges[rangeIdx].end;
    if (active) openMark();
    else closeMark();

    out += unit;
    plainPos += unitLen;
  }

  closeMark();
  return out;
}

/**
 * Renders plain text with inline diff `<mark>` highlights (when syntax highlighting is absent).
 */
export function applyInlineDiffPlain(text: string, ranges: readonly TextRange[], className: string): string {
  if (!ranges.length) return escapeHtml(text);
  let out = "";
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) out += escapeHtml(text.slice(cursor, range.start));
    out += `<mark class="${className}">${escapeHtml(text.slice(range.start, range.end))}</mark>`;
    cursor = range.end;
  }
  if (cursor < text.length) out += escapeHtml(text.slice(cursor));
  return out;
}
