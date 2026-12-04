import { countStatuses, DISPLAY_STATUSES, getDisplayStatus, isBlocked, isVisible, STATUS_LABEL, type DisplayStatus, type StatusContext, type StatusFilter } from "./status.ts";
import { applyBlockers, type DiscoveredText, type ReviewRecord } from "./types.ts";

// Item-level helpers over the shared status model (status.ts). Nothing here defines a status of its own.

export type Bucket = DisplayStatus;
export const BUCKETS: readonly Bucket[] = DISPLAY_STATUSES;
export const BUCKET_LABEL = STATUS_LABEL;
export const DISPLAY_LABEL = STATUS_LABEL;

export const emptyBuckets = (): Record<Bucket, number> => ({ not_reviewed: 0, proposed: 0, approved: 0, applied: 0, attention: 0 });

/** Context the record alone cannot know: can this item actually be written to the design right now? */
export function contextOf(d: DiscoveredText): StatusContext {
  return { blocked: isBlocked(d.record, applyBlockers(d.flags).length) };
}

export const displayState = (d: DiscoveredText): DisplayStatus => getDisplayStatus(d.record, contextOf(d));
export const recordDisplayState = (r: ReviewRecord | null | undefined): DisplayStatus => getDisplayStatus(r);

export function bucketCounts(items: readonly DiscoveredText[]): Record<Bucket, number> {
  const c = emptyBuckets();
  for (const d of items) c[displayState(d)]++;
  return c;
}

export type Filter = StatusFilter;

export const isIssue = (d: DiscoveredText): boolean => displayState(d) === "attention";

export function matchesFilter(d: DiscoveredText, f: Filter): boolean {
  return f === "all" || displayState(d) === f;
}

/** Counts per category (mutually exclusive) plus the total; used by the filter dropdown and summaries. */
export const counts = (items: readonly DiscoveredText[]): Record<Filter, number> => countStatuses(items, displayState);

/** The one visibility rule for the list: status filter + Skip approved (see status.ts#isVisible). */
export const itemVisible = (d: DiscoveredText, f: Filter, skipApproved: boolean): boolean => isVisible(displayState(d), f, skipApproved);

export function matchesQuery(d: DiscoveredText, q: string): boolean {
  if (!q) return true;
  const hay = `${d.text}\n${d.record?.proposedCopy ?? ""}\n${d.nodeName}\n${d.location}`.toLowerCase();
  return hay.includes(q.toLowerCase());
}
