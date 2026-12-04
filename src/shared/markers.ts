import { getDisplayStatus, isVisible, sanitizeStatusFilter, STATUS_COLOR, STATUS_FILTERS, STATUS_LABEL, STATUS_MEANING, type DisplayStatus, type StatusFilter } from "./status.ts";
import type { ReviewRecord, SyncState } from "./types.ts";

/** What a canvas marker communicates: a display status that has an indicator (Not reviewed has none). SPEC.md §10, §18. */
export type MarkerKind = Exclude<DisplayStatus, "not_reviewed">;
export const MARKER_KINDS: readonly MarkerKind[] = ["proposed", "approved", "applied", "attention"];

export const MARKER_COLOR: Record<MarkerKind, { r: number; g: number; b: number; hex: string }> = {
  proposed: STATUS_COLOR.proposed,
  approved: STATUS_COLOR.approved,
  applied: STATUS_COLOR.applied,
  attention: STATUS_COLOR.attention,
};
export const MARKER_LABEL: Record<MarkerKind, string> = {
  proposed: STATUS_LABEL.proposed,
  approved: STATUS_LABEL.approved,
  applied: STATUS_LABEL.applied,
  attention: STATUS_LABEL.attention,
};

export const MARKER_MEANING: Record<MarkerKind, string> = {
  proposed: STATUS_MEANING.proposed,
  approved: STATUS_MEANING.approved,
  applied: STATUS_MEANING.applied,
  attention: STATUS_MEANING.attention,
};

/** Marker filters are the list's status filters, so the list and the canvas can never disagree. */
export type MarkerFilter = StatusFilter;
export const MARKER_FILTERS: readonly MarkerFilter[] = STATUS_FILTERS;
export const sanitizeMarkerFilter = sanitizeStatusFilter;

/**
 * One marker kind per record, or null for "no marker" (Not reviewed).
 * `live` is the sync state recomputed against the live text, so an applied change that was edited outside Content
 * Buddy turns orange instead of staying purple; `blocked` is an approved change that cannot be written.
 */
export function markerKind(r: ReviewRecord, live: SyncState, blocked = false): MarkerKind | null {
  const s = getDisplayStatus(r, { sync: live, blocked });
  return s === "not_reviewed" ? null : s;
}

/** Same rule as the Review list (status.ts#isVisible), so Skip approved and explicit filters apply to the canvas too. */
export function markerShown(kind: MarkerKind | null, f: MarkerFilter, skipApproved = false): kind is MarkerKind {
  return kind !== null && isVisible(kind, f, skipApproved);
}

export const MARKER_GROUP_NAME = "Content Buddy markers";
/** Cluster node colour when its members have different kinds. */
export const CLUSTER_MIXED_HEX = { r: 0.216, g: 0.255, b: 0.318, hex: "#374151" };
