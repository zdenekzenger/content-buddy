import type { ReviewRecord, SyncState } from "./types.ts";

// One status model for the whole plugin (SPEC.md §18). Everything the user sees (list badges, filters, counts, the
// editor, canvas markers, summaries, CSV) is derived from a record with the functions below; nothing else defines
// or stores a status.

/** What the reviewer decided. The only editable values. */
export type ReviewStatus = "not_reviewed" | "proposed" | "approved";
/** Whether the CURRENT proposal has been written to the design. Derived, never edited. */
export type ApplicationState = "not_applied" | "applied";
/** Something that needs intervention. Derived, never edited. "follow_up" only comes from migrated legacy records. */
export type IssueState = "none" | "conflict" | "missing_layer" | "blocked" | "follow_up";
/** What the user sees: one value per record, mutually exclusive. */
export type DisplayStatus = "not_reviewed" | "proposed" | "approved" | "applied" | "attention";

export const REVIEW_STATUSES: readonly ReviewStatus[] = ["not_reviewed", "proposed", "approved"];
/** Display order: also the order of filters, legends and summary bars. */
export const DISPLAY_STATUSES: readonly DisplayStatus[] = ["not_reviewed", "proposed", "approved", "applied", "attention"];

export const STATUS_LABEL: Record<DisplayStatus, string> = {
  not_reviewed: "Not reviewed",
  proposed: "Proposed",
  approved: "Approved",
  applied: "Applied",
  attention: "Needs attention",
};
export const REVIEW_LABEL: Record<ReviewStatus, string> = { not_reviewed: "Not reviewed", proposed: "Proposed", approved: "Approved" };
export const APPLICATION_LABEL: Record<ApplicationState, string> = { not_applied: "Not applied", applied: "Applied" };
export const ISSUE_LABEL: Record<IssueState, string> = {
  none: "None",
  conflict: "The design changed outside Content Buddy",
  missing_layer: "The text layer is missing",
  blocked: "Cannot be applied (locked, missing font or variable-bound)",
  follow_up: "Marked for follow-up (legacy)",
};
export const STATUS_MEANING: Record<DisplayStatus, string> = {
  not_reviewed: "content has not been reviewed",
  proposed: "new copy suggested, awaiting approval",
  approved: "new copy accepted, awaiting application",
  applied: "approved copy written to the design",
  attention: "a conflict or other issue needs action",
};

/** Single source of colour: list badges, canvas markers, legend and summaries all read this. */
export const STATUS_COLOR: Record<DisplayStatus, { r: number; g: number; b: number; hex: string }> = {
  not_reviewed: { r: 0.612, g: 0.639, b: 0.686, hex: "#9CA3AF" }, // neutral (no canvas marker)
  proposed: { r: 0.145, g: 0.388, b: 0.922, hex: "#2563EB" },     // blue
  approved: { r: 0.086, g: 0.639, b: 0.29, hex: "#16A34A" },      // green
  applied: { r: 0.486, g: 0.227, b: 0.929, hex: "#7C3AED" },      // purple
  attention: { r: 0.918, g: 0.345, b: 0.047, hex: "#EA580C" },    // orange
};

export const getStatusLabel = (s: DisplayStatus): string => STATUS_LABEL[s];
export const getStatusColor = (s: DisplayStatus): string => STATUS_COLOR[s].hex;

export const getReviewStatus = (r: ReviewRecord | null | undefined): ReviewStatus => r?.status ?? "not_reviewed";

/** Applied means the proposal that is current right now is what the design shows. Editing a proposal makes it not applied again. */
export function getApplicationState(r: ReviewRecord | null | undefined): ApplicationState {
  return r && r.proposedCopy !== "" && r.appliedCopy !== null && r.appliedCopy === r.proposedCopy ? "applied" : "not_applied";
}

export interface StatusContext {
  /** Sync state recomputed against the live text; defaults to the stored one. */
  sync?: SyncState;
  /** The change is approved but cannot be written (locked, missing font, variable-bound). */
  blocked?: boolean;
}

export function getIssueState(r: ReviewRecord | null | undefined, ctx: StatusContext = {}): IssueState {
  if (!r) return "none";
  const sync = ctx.sync ?? r.syncState;
  if (sync === "missing") return "missing_layer";
  if (sync === "conflict") return "conflict";
  if (ctx.blocked) return "blocked";
  if (r.followUp) return "follow_up";
  return "none";
}

/** Needs attention > Applied > Approved > Proposed > Not reviewed. */
export function getDisplayStatus(r: ReviewRecord | null | undefined, ctx: StatusContext = {}): DisplayStatus {
  if (!r) return "not_reviewed";
  if (getIssueState(r, ctx) !== "none") return "attention";
  if (r.status === "approved") return getApplicationState(r) === "applied" ? "applied" : "approved";
  return r.status === "proposed" ? "proposed" : "not_reviewed";
}

/** Blocked only matters once there is something to apply: approved, not yet applied, with a blocker. */
export const isBlocked = (r: ReviewRecord | null | undefined, blockerCount: number): boolean =>
  !!r && blockerCount > 0 && r.status === "approved" && r.proposedCopy !== "" && getApplicationState(r) === "not_applied";

export type StatusFilter = "all" | DisplayStatus;
export const STATUS_FILTERS: readonly StatusFilter[] = ["all", ...DISPLAY_STATUSES];

/** Accepts legacy stored values ("issues", "in_review") so saved preferences keep working. */
export function sanitizeStatusFilter(v: unknown): StatusFilter {
  if (v === "issues") return "attention";
  if (v === "in_review") return "proposed";
  return (STATUS_FILTERS as readonly unknown[]).includes(v) ? (v as StatusFilter) : "all";
}

/**
 * The one visibility rule, used by the Review list AND the canvas markers.
 * An explicit status filter wins over "Skip approved"; with "All items", Skip approved hides approved and applied.
 */
export function isVisible(status: DisplayStatus, filter: StatusFilter, skipApproved: boolean): boolean {
  if (filter !== "all") return status === filter;
  return !(skipApproved && (status === "approved" || status === "applied"));
}

/** Filter counts: exclusive categories plus the total. */
export function countStatuses<T>(items: readonly T[], statusOf: (t: T) => DisplayStatus): Record<StatusFilter, number> {
  const c: Record<StatusFilter, number> = { all: items.length, not_reviewed: 0, proposed: 0, approved: 0, applied: 0, attention: 0 };
  for (const it of items) c[statusOf(it)]++;
  return c;
}
