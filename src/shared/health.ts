import type { ReviewRecord, ReviewStatus } from "./types.ts";

/** A live text layer as seen by the file-health check (SPEC.md §9). */
export interface LiveText {
  nodeId: string;
  text: string;
  /** Record id stamped on the node, "" when unstamped. */
  rid: string;
  location: string;
}

export interface Candidate { nodeId: string; text: string; location: string; matches: "baseline" | "proposal" | "original" }
export interface MissingRecord {
  recordId: string;
  originalCopy: string;
  proposedCopy: string;
  status: ReviewStatus;
  lastLocation: string;
  candidates: Candidate[];
}
export interface DuplicateGroup {
  recordId: string;
  originalCopy: string;
  /** The layer that keeps the link by default: the last known node, else the first found. */
  primaryNodeId: string;
  nodes: { nodeId: string; text: string; location: string }[];
}
export interface HealthReport {
  checkedRecords: number;
  linked: number;
  missing: MissingRecord[];
  duplicates: DuplicateGroup[];
  /** Layers stamped with a record id that does not exist in this file's ledger. */
  orphanStamps: number;
  /** The layer scan hit its cap: "missing" may be wrong, so destructive actions stay off. */
  truncated: boolean;
}

export const MAX_CANDIDATES = 5;

export function analyzeHealth(records: readonly ReviewRecord[], texts: readonly LiveText[], truncated = false): HealthReport {
  const byRid = new Map<string, LiveText[]>();
  const byNode = new Map<string, LiveText>();
  for (const t of texts) {
    byNode.set(t.nodeId, t);
    if (t.rid) (byRid.get(t.rid) ?? byRid.set(t.rid, []).get(t.rid)!).push(t);
  }
  const known = new Set(records.map((r) => r.id));
  const missing: MissingRecord[] = [];
  const duplicates: DuplicateGroup[] = [];
  const linkedNodes = new Set<string>();
  let linked = 0;

  const unresolved: ReviewRecord[] = [];
  for (const r of records) {
    const stamped = byRid.get(r.id) ?? [];
    if (stamped.length > 1) {
      const primary = stamped.find((t) => t.nodeId === r.nodeId) ?? stamped[0]!;
      duplicates.push({
        recordId: r.id,
        originalCopy: r.originalCopy,
        primaryNodeId: primary.nodeId,
        nodes: stamped.map((t) => ({ nodeId: t.nodeId, text: t.text, location: t.location })),
      });
      linked++;
      stamped.forEach((t) => linkedNodes.add(t.nodeId));
    } else if (stamped.length === 1) {
      linked++;
      linkedNodes.add(stamped[0]!.nodeId);
    } else {
      // Legacy link by last-known node id: valid only while that layer is unstamped.
      const n = byNode.get(r.nodeId);
      if (n && n.rid === "") { linked++; linkedNodes.add(n.nodeId); } else unresolved.push(r);
    }
  }

  for (const r of unresolved) {
    const candidates: Candidate[] = [];
    const want: [string, Candidate["matches"]][] = [[r.baselineCopy, "baseline"], [r.proposedCopy, "proposal"], [r.originalCopy, "original"]];
    for (const [text, matches] of want) {
      if (text === "") continue;
      for (const t of texts) {
        if (candidates.length >= MAX_CANDIDATES) break;
        if (t.text !== text || linkedNodes.has(t.nodeId) || (t.rid && known.has(t.rid)) || candidates.some((c) => c.nodeId === t.nodeId)) continue;
        candidates.push({ nodeId: t.nodeId, text: t.text, location: t.location, matches });
      }
    }
    missing.push({
      recordId: r.id,
      originalCopy: r.originalCopy,
      proposedCopy: r.proposedCopy,
      status: r.status,
      lastLocation: [r.pageName, ...r.locationPath].join(" › "),
      candidates,
    });
  }

  let orphanStamps = 0;
  for (const [rid, list] of byRid) if (!known.has(rid)) orphanStamps += list.length;
  return { checkedRecords: records.length, linked, missing, duplicates, orphanStamps, truncated };
}
