// Data model. See SPEC.md §3.

import type { MockMode } from "./mockService.ts";
import type { ComponentRef } from "./identity.ts";
import type { ReviewStatus, StatusFilter } from "./status.ts";
export type { ReviewStatus } from "./status.ts";

/** What the plugin detects about the link to the design. Computed on refresh, never user-set. */
export type SyncState = "ok" | "missing" | "conflict" | "candidate";

/** The most recent CSV import in this file. "Recently imported" = records with this batch id; no timestamps are compared. */
export interface LastImport { id: string; at: string; count: number }

export interface ReviewRecord {
  schema: number;
  /** Short random id; the identity used in CSV import. Never the Figma node id. */
  id: string;
  /** Last known node id. May go stale (copy to another file, delete/recreate). */
  nodeId: string;
  pageName: string;
  parentName: string;
  nodeName: string;
  /** Names from the page's top-level layer down to the text node's parent. */
  locationPath: string[];
  /** First design copy ever seen. Immutable. */
  originalCopy: string;
  /** Last copy the plugin knows is in the design. */
  baselineCopy: string;
  proposedCopy: string;
  /** Text that was in the design immediately before Apply (revert target). */
  revertCopy: string | null;
  /** Design text the user chose to "Dismiss"; the conflict is hidden while the design still shows it. */
  dismissedCopy: string | null;
  /** Review decision: not_reviewed, proposed or approved. Never "applied" (see appliedCopy). */
  status: ReviewStatus;
  /** The proposal that was last written to the design, or null. Applied = this equals the current proposal. */
  appliedCopy: string | null;
  /** Legacy "needs follow-up" flag, kept so migrated records lose nothing. Cleared on the next review change. */
  followUp: boolean;
  /** Import provenance, separate from the review status: which CSV import last wrote this record (SPEC.md §20). */
  /** Earlier editable states (newest last, capped), so an export made at an older revision can be compared against what it held. */
  revHistory?: { rev: string; proposedCopy: string; status: string; notes: string }[];
  /** Where the current proposal came from, when it was an AI suggestion a person chose to use. Cleared when the proposal changes any other way. */
  proposalSource?: ProposalSource;
  importBatchId?: string | null;
  importedAt?: string | null;
  /** 1-based CSV line the change came from. */
  importRow?: number | null;
  /** The component instance the text sits in and its main component, captured when the record is written (SPEC.md §24). */
  component?: ComponentRef;
  /** Who approved the current approved copy and when (engineering handoff). Empty for records approved before 0.25.0: never invented. */
  approvedBy?: string;
  approvedAt?: string;
  /** The copy that was approved, kept after approval is withdrawn so a re-approval of the same text does not look like a new change. */
  approvedCopy?: string;
  /** Counts the approved copy changes of this record. Moves only when the approved text changes, never for notes. */
  approvedRev?: number;
  /** Last time the plugin saw the layer where `locationPath` says (refreshed on every record write). */
  lastSeenAt?: string;
  syncState: SyncState;
  notes: string;
  reviewer: string;
  createdAt: string; // ISO
  updatedAt: string; // ISO — plugin-tracked; Figma has no node modified time
}

export interface ProposalSource {
  /** "ai": a suggestion from the content review service. "rule": from a local guideline rule. */
  kind: "ai" | "rule";
  acceptedBy: string;
  at: string;
  guidelineVersion: string | null;
}

/** One text layer found by a scan. Not persisted. */
export interface DiscoveredText {
  nodeId: string;
  text: string;
  nodeName: string;
  parentName: string;
  pageName: string;
  locationPath: string[];
  /** Screen-level container for grouping (SPEC.md §12). screenId is "" when there is none (no Locate). */
  screenId: string;
  screenName: string;
  screenContext: string;
  /** Human-readable "Page › Frame › Group". */
  location: string;
  flags: TextFlags;
  /** Present when a ledger record is linked to this node (syncState already recomputed). */
  record?: ReviewRecord;
  /** Another layer in the scan carries the same record stamp: this layer was probably copied. Only set during a scan. */
  duplicateStamp?: boolean;
  /** Set by live sync: the layer was deleted in Figma after it was listed. The item stays so its review is not lost silently. */
  removed?: boolean;
}

export interface TextFlags {
  hidden: boolean;
  locked: boolean;
  insideInstance: boolean;
  missingFont: boolean;
  mixedFonts: boolean;
  boundToVariable: boolean;
}

/** Why a text layer cannot be safely edited (used from Phase 3). */
export type ApplyBlocker = "locked" | "missing_font" | "bound_to_variable";

export function applyBlockers(f: TextFlags): ApplyBlocker[] {
  const out: ApplyBlocker[] = [];
  if (f.locked) out.push("locked");
  if (f.missingFont) out.push("missing_font");
  if (f.boundToVariable) out.push("bound_to_variable");
  return out;
}


export type ScanScope = "selection" | "page";
/** What the user asks for; "auto" resolves to selection or page at scan time. */
export type ScanMode = "auto" | "selection" | "page";

export interface Settings {
  reviewerName: string;
  includeInstanceText: boolean;
  /** Scan the selection automatically when the plugin opens with something selected. */
  autoScan: boolean;
  /** Select/zoom the layer on the canvas while moving through items. */
  followSelection: boolean;
  /** Open text layers the user selects on the canvas in the Review workspace (canvas → plugin). */
  canvasSelect: boolean;
  /** Canvas indicators (markers) on/off and which kinds to show. */
  showMarkers: boolean;
  markerFilter: StatusFilter;
  /** Hide approved and applied items from the list and the canvas (an explicit status filter overrides it). */
  skipApproved: boolean;
  /** Download a CSV backup automatically after each import. Off by default. */
  backupAfterImport: boolean;
  /** Best effort: try to download a CSV backup when the plugin window unloads. Off by default. */
  backupOnClose: boolean;
  /** Content review service URL. Empty = the built-in test service. No credentials are ever stored here. */
  aiEndpoint: string;
  /** Behaviour of the built-in test service (only used when aiEndpoint is empty). */
  aiMockMode: MockMode;
  /** Show suggestions the service marked low confidence. Off by default. */
  aiShowLow: boolean;
  /** Where suggestions come from: the content review service (AI), or local rules parsed from uploaded guideline Markdown. */
  guidanceSource: GuidanceSource;
}

/** "both": local rules first, then the content review service for items no rule covers. */
export type GuidanceSource = "service" | "rules" | "both";

/** Per-user position and view state, restored when the plugin reopens. */
export interface UiState {
  lastNodeId: string | null;
  scope: ScanMode;
  /** Navigation column share of the two-column layout, percent. */
  colSplit: number;
}

/** Fields a reviewer can edit. Applying is not a patch: only the Apply action sets appliedCopy. */
export interface RecordPatch {
  proposedCopy?: string;
  status?: ReviewStatus;
  notes?: string;
  /** Set only by "Use suggestion": the proposal text came from an AI suggestion. */
  aiSource?: { guidelineVersion: string | null; kind?: "ai" | "rule" };
}

export type ConflictAction = "keep_proposal" | "keep_design" | "dismiss";

export type ApplyOutcome = "applied" | "skipped" | "failed";

export interface ApplyResult {
  nodeId: string;
  /** Layer name at the time of the attempt, for the summary. */
  label: string;
  outcome: ApplyOutcome;
  /** Why it was skipped or failed. */
  reasons: string[];
  /** Non-blocking observations (layout change, truncation risk, record save problem). */
  notes: string[];
  /** Fresh item after the attempt, when the node still exists. */
  item?: DiscoveredText;
}

export type ApplyMode = "apply" | "batch" | "revert";
