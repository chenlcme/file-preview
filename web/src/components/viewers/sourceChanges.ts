import type { GitDiff } from "../../types/api";

export type SourceLineChangeKind = "add" | "mod";

export interface SourceChangeBlock {
  id: number;
  kind: "add" | "mod" | "del";
  /** 1-indexed line number to scroll to when jumping to this change. */
  startLine: number;
  /** 1-indexed line number after which inline Peek expands (or 1 when deleted before line 1). */
  endLine: number;
  /** 1-indexed first old line number for removed lines (when present). */
  oldStartLine?: number;
  /** True when deletion happened before line 1 (top of file). */
  beforeFirstLine?: boolean;
  removedLines: string[];
  addedLines: string[];
}

export interface SourceChangeMap {
  blocks: SourceChangeBlock[];
  lineKind: Map<number, { kind: SourceLineChangeKind; blockId: number }>;
  deleteAfter: Map<number, number>;
  deleteBefore: Map<number, number>;
}

const emptyMap: SourceChangeMap = {
  blocks: [],
  lineKind: new Map(),
  deleteAfter: new Map(),
  deleteBefore: new Map(),
};

/**
 * Maps a HEAD-vs-working-tree GitDiff into per-line source gutter annotations
 * and navigable change blocks (add, mod, del) for CodeViewer.
 */
export function buildSourceChanges(diff?: GitDiff): SourceChangeMap {
  if (!diff || diff.isBinary || diff.isImage || !diff.hunks.length) {
    return emptyMap;
  }

  const blocks: SourceChangeBlock[] = [];
  const lineKind = new Map<number, { kind: SourceLineChangeKind; blockId: number }>();
  const deleteAfter = new Map<number, number>();
  const deleteBefore = new Map<number, number>();

  for (const hunk of diff.hunks) {
    const lines = hunk.lines;
    let lastNewLine = Math.max(0, hunk.newStart - 1);

    for (let i = 0; i < lines.length;) {
      const line = lines[i];
      if (line.type === "context") {
        if (line.newLine !== undefined) lastNewLine = line.newLine;
        i++;
        continue;
      }

      const removed: string[] = [];
      let oldStartLine: number | undefined;
      while (i < lines.length && lines[i].type === "delete") {
        if (oldStartLine === undefined && lines[i].oldLine !== undefined) {
          oldStartLine = lines[i].oldLine;
        }
        removed.push(lines[i].content);
        i++;
      }

      const added: { num: number; content: string }[] = [];
      while (i < lines.length && lines[i].type === "add") {
        const num = lines[i].newLine ?? (lastNewLine + 1);
        added.push({ num, content: lines[i].content });
        lastNewLine = num;
        i++;
      }

      const id = blocks.length;
      if (added.length > 0) {
        const kind: SourceLineChangeKind = removed.length > 0 ? "mod" : "add";
        const startLine = added[0].num;
        const endLine = added[added.length - 1].num;
        for (const item of added) {
          lineKind.set(item.num, { kind, blockId: id });
        }
        blocks.push({
          id,
          kind,
          startLine,
          endLine,
          ...(oldStartLine !== undefined ? { oldStartLine } : {}),
          removedLines: removed,
          addedLines: added.map((item) => item.content),
        });
      } else if (removed.length > 0) {
        if (lastNewLine === 0) {
          deleteBefore.set(1, id);
          blocks.push({
            id,
            kind: "del",
            startLine: 1,
            endLine: 1,
            ...(oldStartLine !== undefined ? { oldStartLine } : {}),
            beforeFirstLine: true,
            removedLines: removed,
            addedLines: [],
          });
        } else {
          deleteAfter.set(lastNewLine, id);
          blocks.push({
            id,
            kind: "del",
            startLine: lastNewLine,
            endLine: lastNewLine,
            ...(oldStartLine !== undefined ? { oldStartLine } : {}),
            removedLines: removed,
            addedLines: [],
          });
        }
      }
    }
  }

  return { blocks, lineKind, deleteAfter, deleteBefore };
}
