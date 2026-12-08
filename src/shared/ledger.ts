import { SCHEMA_VERSION } from "./config.ts";
import { parseComponentRef } from "./identity.ts";
import { recordRev } from "./importPlan.ts";
import type { ReviewStatus } from "./status.ts";
import type { ConflictAction, DiscoveredText, RecordPatch, ReviewRecord, SyncState } from "./types.ts";

/** Every status value ever stored. The first three are current; the rest are migrated on read (SPEC.md §18). */
const STORED_STATUSES = ["not_reviewed", "proposed", "approved", "in_review", "applied", "follow_up"];
export const SYNC_STATES: readonly SyncState[] = ["ok", "missing", "conflict", "candidate"];

// No look-alike characters (0/O, 1/l) so ids survive being read aloud or retyped.
const ALPHABET = "23456789abcdefghijkmnpqrstuvwxyz";

/** `rand` returns [0,1); injectable for tests. Math.random is fine: ids are not secrets. */
export function newRecordId(rand: () => number = Math.random): string {
  let s = "cb_";
  for (let i = 0; i < 8; i++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  return s;
}

export function createRecord(
  d: DiscoveredText,
  opts: { id: string; now: string; reviewer: string },
): ReviewRecord {
  return {
    schema: SCHEMA_VERSION,
    id: opts.id,
    nodeId: d.nodeId,
    pageName: d.pageName,
    parentName: d.parentName,
    nodeName: d.nodeName,
    locationPath: d.locationPath,
    originalCopy: d.text,
    baselineCopy: d.text,
    proposedCopy: "",
    revertCopy: null,
    dismissedCopy: null,
    status: "not_reviewed",
    appliedCopy: null,
    followUp: false,
    syncState: "ok",
    notes: "",
    reviewer: opts.reviewer,
    createdAt: opts.now,
    updatedAt: opts.now,
  };
}

const REV_HISTORY = 6;
const str = (v: unknown): v is string => typeof v === "string";
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Legacy statuses to the current model. Idempotent: current records pass through unchanged. Nothing is discarded.
 *  - in_review: Proposed when a proposal exists, otherwise Not reviewed (no proposal is invented).
 *  - applied: Approved + Applied (appliedCopy = the proposal). If the design text no longer matches, the normal
 *    sync check reports a conflict, so a stale "applied" never shows as Applied.
 *  - follow_up: review state kept, `followUp` flag kept (shows as Needs attention).
 *  - schema 1 records with a proposal but no explicit status were shown as Proposed: they become Proposed.
 */
export function migrateReview(schema: number, status: string, proposed: string, applied: unknown, followUp: unknown): { status: ReviewStatus; appliedCopy: string | null; followUp: boolean } {
  let appliedCopy = str(applied) ? applied : null;
  let flag = followUp === true;
  let s: ReviewStatus;
  switch (status) {
    case "approved": s = "approved"; break;
    case "applied": s = "approved"; if (appliedCopy === null && proposed !== "") appliedCopy = proposed; break;
    case "follow_up": flag = true; s = proposed !== "" ? "proposed" : "not_reviewed"; break;
    case "proposed": s = proposed !== "" ? "proposed" : "not_reviewed"; break;
    case "in_review": s = proposed !== "" ? "proposed" : "not_reviewed"; break;
    default: s = schema < 2 && proposed !== "" ? "proposed" : "not_reviewed";
  }
  return { status: s, appliedCopy, followUp: flag };
}

/** Defensive parse of a stored record. Returns null for anything malformed or from a newer schema. */
export function parseRecord(json: string): ReviewRecord | null {
  let o: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(json);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
    o = v as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof o.schema !== "number" || o.schema > SCHEMA_VERSION) return null;
  const path = o.locationPath;
  if (
    !str(o.id) || !str(o.nodeId) || !str(o.originalCopy) || !str(o.baselineCopy) ||
    !str(o.proposedCopy) || !str(o.pageName) || !str(o.parentName) || !str(o.nodeName) ||
    !Array.isArray(path) || !path.every(str) ||
    !STORED_STATUSES.includes(o.status as string) ||
    !SYNC_STATES.includes(o.syncState as SyncState)
  ) return null;
  const { status, appliedCopy, followUp } = migrateReview(o.schema, o.status as string, o.proposedCopy, o.appliedCopy, o.followUp);
  return {
    schema: SCHEMA_VERSION,
    id: o.id,
    nodeId: o.nodeId,
    pageName: o.pageName,
    parentName: o.parentName,
    nodeName: o.nodeName,
    locationPath: path as string[],
    originalCopy: o.originalCopy,
    baselineCopy: o.baselineCopy,
    proposedCopy: o.proposedCopy,
    revertCopy: str(o.revertCopy) ? o.revertCopy : null,
    dismissedCopy: str(o.dismissedCopy) ? o.dismissedCopy : null,
    status,
    appliedCopy,
    followUp,
    ...(isObj(o.proposalSource) && (o.proposalSource.kind === "ai" || o.proposalSource.kind === "rule") && str(o.proposalSource.acceptedBy) && str(o.proposalSource.at) ? { proposalSource: { kind: o.proposalSource.kind as "ai" | "rule", acceptedBy: o.proposalSource.acceptedBy, at: o.proposalSource.at, guidelineVersion: str(o.proposalSource.guidelineVersion) ? o.proposalSource.guidelineVersion : null } } : {}),
    ...(Array.isArray(o.revHistory) ? { revHistory: o.revHistory.filter((h): h is { rev: string; proposedCopy: string; status: string; notes: string } => !!h && str(h.rev) && str(h.proposedCopy) && str(h.status) && str(h.notes)) } : {}),
    ...(str(o.importBatchId) ? { importBatchId: o.importBatchId, importedAt: str(o.importedAt) ? o.importedAt : null, importRow: typeof o.importRow === "number" ? o.importRow : null } : {}),
    ...(parseComponentRef(o.component) ? { component: parseComponentRef(o.component)! } : {}),
    ...(str(o.lastSeenAt) ? { lastSeenAt: o.lastSeenAt } : {}),
    ...(str(o.approvedBy) ? { approvedBy: o.approvedBy } : {}),
    ...(str(o.approvedAt) ? { approvedAt: o.approvedAt } : {}),
    ...(str(o.approvedCopy) ? { approvedCopy: o.approvedCopy } : {}),
    ...(typeof o.approvedRev === "number" && Number.isInteger(o.approvedRev) && o.approvedRev > 0 ? { approvedRev: o.approvedRev } : {}),
    syncState: o.syncState as SyncState,
    notes: str(o.notes) ? o.notes : "",
    reviewer: str(o.reviewer) ? o.reviewer : "",
    createdAt: str(o.createdAt) ? o.createdAt : "",
    updatedAt: str(o.updatedAt) ? o.updatedAt : "",
  };
}

export const serializeRecord = (r: ReviewRecord): string => JSON.stringify(r);

/**
 * Compare the live design text against what the plugin last knew.
 * Not a conflict when the design already shows the proposal, or shows a value the user dismissed.
 */
export function detectSync(r: ReviewRecord, current: string): SyncState {
  if (current === r.baselineCopy) return "ok";
  if (r.proposedCopy !== "" && current === r.proposedCopy) return "ok";
  if (r.dismissedCopy !== null && current === r.dismissedCopy) return "ok";
  return "conflict";
}

type ApprovalFields = Pick<ReviewRecord, "approvedBy" | "approvedAt" | "approvedCopy" | "approvedRev">;

/**
 * Approval bookkeeping for the engineering handoff. `approvedRev` moves only when the approved text differs from the
 * text last approved, so notes edits and approve / un-approve / approve of the same words are not new changes.
 * A record approved before 0.25.0 counts as revision 1 of the copy it holds.
 */
export function nextApproval(r: ReviewRecord, status: ReviewStatus, proposedCopy: string, now: string, reviewer: string): ApprovalFields {
  const wasApproved = r.status === "approved";
  const lastCopy = r.approvedCopy ?? (wasApproved ? r.proposedCopy : undefined);
  const lastRev = r.approvedRev ?? (wasApproved ? 1 : 0);
  if (status !== "approved" || proposedCopy === "") {
    // Withdrawn: who and when go, the last approved text and revision stay for comparison.
    return lastCopy === undefined ? {} : { approvedCopy: lastCopy, approvedRev: lastRev };
  }
  if (wasApproved && proposedCopy === r.proposedCopy) {
    return { ...(r.approvedBy !== undefined ? { approvedBy: r.approvedBy } : {}), ...(r.approvedAt !== undefined ? { approvedAt: r.approvedAt } : {}), approvedCopy: lastCopy ?? proposedCopy, approvedRev: lastRev };
  }
  return { approvedBy: reviewer || r.reviewer, approvedAt: now, approvedCopy: proposedCopy, approvedRev: lastCopy === proposedCopy ? lastRev : lastRev + 1 };
}

/**
 * Apply a reviewer's edit. Status follows the proposal unless the patch sets it explicitly:
 * typing a proposal makes it Proposed, clearing it makes it Not reviewed, and changing an approved proposal sends it
 * back to Proposed (the new wording needs approval). "Proposed" without a proposal is not possible.
 */
export function applyPatch(r: ReviewRecord, p: RecordPatch, now: string, reviewer: string): ReviewRecord {
  const proposedCopy = p.proposedCopy ?? r.proposedCopy;
  let status: ReviewStatus = p.status ?? r.status;
  if (p.status === undefined && proposedCopy !== r.proposedCopy) status = proposedCopy === "" ? "not_reviewed" : "proposed";
  if (status === "proposed" && proposedCopy === "") status = "not_reviewed";
  const reviewChanged = p.status !== undefined || proposedCopy !== r.proposedCopy;
  const notes = p.notes !== undefined ? p.notes : r.notes;
  // Remember the state being replaced: a file exported from it can then be compared against what it held (three-way import).
  let revHistory = r.revHistory;
  if (proposedCopy !== r.proposedCopy || status !== r.status || notes !== r.notes) {
    const rev = recordRev(r);
    if (!revHistory?.some((h) => h.rev === rev)) revHistory = [...(revHistory ?? []), { rev, proposedCopy: r.proposedCopy, status: r.status, notes: r.notes }].slice(-REV_HISTORY);
  }
  // A proposal written any way other than "Use suggestion" no longer comes from a suggestion.
  const { proposalSource: _old, approvedBy: _ab, approvedAt: _aa, approvedCopy: _ac, approvedRev: _ar, ...rest } = r;
  const proposalSource = proposedCopy === "" ? undefined : proposedCopy !== r.proposedCopy
    ? (p.aiSource ? { kind: p.aiSource.kind ?? ("ai" as const), acceptedBy: reviewer || r.reviewer, at: now, guidelineVersion: p.aiSource.guidelineVersion } : undefined)
    : r.proposalSource;
  return {
    ...rest,
    ...(proposalSource ? { proposalSource } : {}),
    ...(revHistory ? { revHistory } : {}),
    ...nextApproval(r, status, proposedCopy, now, reviewer),
    schema: SCHEMA_VERSION,
    proposedCopy,
    status,
    followUp: reviewChanged ? false : r.followUp,
    ...(p.notes !== undefined ? { notes: p.notes } : {}),
    reviewer: reviewer || r.reviewer,
    updatedAt: now,
  };
}

/** See SPEC.md §5b for the meaning of each action. `current` is the live design text. */
export function resolveConflict(r: ReviewRecord, current: string, action: ConflictAction, now: string): ReviewRecord {
  const base = { ...r, syncState: "ok" as SyncState, updatedAt: now };
  switch (action) {
    // In every case the design no longer shows the applied proposal, so it is not Applied any more.
    case "keep_proposal":
      return { ...base, baselineCopy: current, dismissedCopy: null, appliedCopy: null };
    case "keep_design":
      return { ...base, baselineCopy: current, proposedCopy: "", status: "not_reviewed", dismissedCopy: null, appliedCopy: null, followUp: false };
    case "dismiss":
      return { ...base, dismissedCopy: current, appliedCopy: null };
  }
}
