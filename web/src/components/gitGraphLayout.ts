import type { GitCommitSummary } from "../types/api";

export const GRAPH_PALETTE_SIZE = 6;

export interface GraphSegment {
  from: number;
  to: number;
  color: number;
}

export interface CommitGraphRow {
  hash: string;
  lane: number;
  color: number;
  isMerge: boolean;
  topSegments: GraphSegment[];
  bottomSegments: GraphSegment[];
}

export interface CommitGraphLayout {
  rows: CommitGraphRow[];
  maxLanes: number;
}

interface LaneSlot {
  expectedHash: string;
  color: number;
}

interface DeferredEdge {
  from: number;
  targetSlot: LaneSlot;
  color: number;
}

function allocSlot(slots: (LaneSlot | null)[], slot: LaneSlot): number {
  const free = slots.indexOf(null);
  if (free !== -1) {
    slots[free] = slot;
    return free;
  }
  slots.push(slot);
  return slots.length - 1;
}

/**
 * Computes a compact, seam-continuous swimlane graph for a topologically ordered
 * commit list (children before parents).
 */
export function buildCommitGraph(commits: readonly GitCommitSummary[]): CommitGraphLayout {
  let lanes: LaneSlot[] = [];
  let nextColor = 0;
  let maxLanes = 0;

  function allocColor(avoid?: number): number {
    let color = nextColor % GRAPH_PALETTE_SIZE;
    nextColor++;
    if (avoid !== undefined && color === avoid) {
      color = nextColor % GRAPH_PALETTE_SIZE;
      nextColor++;
    }
    return color;
  }

  const rows: CommitGraphRow[] = commits.map((commit, index) => {
    const inLanes = lanes;
    const matches: number[] = [];
    for (let k = 0; k < inLanes.length; k++) {
      if (inLanes[k].expectedHash === commit.hash) matches.push(k);
    }

    const topSegments: GraphSegment[] = [];
    let lane: number;
    let color: number;

    if (matches.length === 0) {
      lane = inLanes.length;
      color = lane === 0 && nextColor === 0 ? (nextColor++, 0) : allocColor();
      for (let k = 0; k < inLanes.length; k++) {
        topSegments.push({ from: k, to: k, color: inLanes[k].color });
      }
    } else {
      lane = matches[0];
      color = inLanes[lane].color;
      for (let k = 0; k < inLanes.length; k++) {
        if (k === lane) {
          topSegments.push({ from: k, to: k, color });
        } else if (inLanes[k].expectedHash === commit.hash) {
          topSegments.push({ from: k, to: lane, color: inLanes[k].color });
        } else {
          topSegments.push({ from: k, to: k, color: inLanes[k].color });
        }
      }
    }

    const nextLanes: (LaneSlot | null)[] = inLanes.map((slot) =>
      slot.expectedHash === commit.hash ? null : slot,
    );
    const fromLaneOf = new Map<LaneSlot, number>();
    for (let k = 0; k < nextLanes.length; k++) {
      const slot = nextLanes[k];
      if (slot) fromLaneOf.set(slot, k);
    }

    const deferredEdges: DeferredEdge[] = [];
    const uniqueParents = [...new Set(commit.parents)];
    const nextCommitHash = commits[index + 1]?.hash;

    if (uniqueParents.length > 0) {
      const [firstParent, ...extraParents] = uniqueParents;
      const existingFirst = nextLanes.findIndex((slot) => slot?.expectedHash === firstParent);
      if (existingFirst !== -1 && nextCommitHash !== firstParent) {
        deferredEdges.push({ from: lane, targetSlot: nextLanes[existingFirst]!, color });
      } else {
        const firstSlot: LaneSlot = { expectedHash: firstParent, color };
        while (nextLanes.length <= lane) nextLanes.push(null);
        nextLanes[lane] = firstSlot;
        fromLaneOf.set(firstSlot, lane);
      }

      for (const parent of extraParents) {
        const existing = nextLanes.findIndex((slot) => slot?.expectedHash === parent);
        if (existing !== -1) {
          const targetSlot = nextLanes[existing]!;
          deferredEdges.push({ from: lane, targetSlot, color: targetSlot.color });
        } else {
          const branchSlot: LaneSlot = { expectedHash: parent, color: allocColor(color) };
          allocSlot(nextLanes, branchSlot);
          fromLaneOf.set(branchSlot, lane);
        }
      }
    }

    const compacted: LaneSlot[] = [];
    const slotIndex = new Map<LaneSlot, number>();
    for (const slot of nextLanes) {
      if (!slot) continue;
      slotIndex.set(slot, compacted.length);
      compacted.push(slot);
    }

    const bottomSegments: GraphSegment[] = [];
    for (const slot of compacted) {
      bottomSegments.push({
        from: fromLaneOf.get(slot)!,
        to: slotIndex.get(slot)!,
        color: slot.color,
      });
    }
    for (const edge of deferredEdges) {
      bottomSegments.push({
        from: edge.from,
        to: slotIndex.get(edge.targetSlot)!,
        color: edge.color,
      });
    }

    maxLanes = Math.max(maxLanes, lane + 1, inLanes.length, compacted.length);
    lanes = compacted;

    return {
      hash: commit.hash,
      lane,
      color,
      isMerge: uniqueParents.length > 1,
      topSegments,
      bottomSegments,
    };
  });

  return { rows, maxLanes };
}
