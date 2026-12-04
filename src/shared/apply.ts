import { APPLY } from "./config.ts";
import { getApplicationState } from "./status.ts";
import { applyBlockers, type DiscoveredText, type ReviewRecord } from "./types.ts";

export interface ApplyPlan {
  ready: boolean;
  /** Why it cannot be applied. Empty when ready. */
  reasons: string[];
  /** Applies, but the user should know. */
  warnings: string[];
}

/**
 * Single source of truth for "can this be applied?" — used by the UI to enable buttons
 * and again in the sandbox on fresh node data right before writing.
 */
export function planApply(d: DiscoveredText, opts: { flattenMixed?: boolean } = {}): ApplyPlan {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const r = d.record;
  if (!r || r.proposedCopy === "") reasons.push("No proposed copy.");
  else if (r.proposedCopy === d.text) reasons.push("The design already shows the proposed copy.");
  if (r?.syncState === "conflict") reasons.push("The design changed since review. Resolve the conflict first.");
  for (const b of applyBlockers(d.flags)) {
    if (b === "locked") reasons.push("Layer is locked.");
    if (b === "missing_font") reasons.push("A font used by this text is missing.");
    if (b === "bound_to_variable") reasons.push("Text is bound to a variable.");
  }
  if (d.flags.mixedFonts && !opts.flattenMixed) reasons.push("Mixed styles. Applying would flatten the formatting.");
  if (d.flags.mixedFonts && opts.flattenMixed) warnings.push("Formatting will be flattened to a single style.");
  if (d.flags.hidden) warnings.push("Layer is hidden.");
  if (d.flags.insideInstance) warnings.push("Inside a component instance: this creates an override.");
  if (r && r.proposedCopy.length > d.text.length * APPLY.lengthWarnRatio && d.text.length > 0) {
    warnings.push(`New copy is longer (${d.text.length} → ${r.proposedCopy.length} characters). Check it still fits.`);
  }
  return { ready: reasons.length === 0, reasons, warnings };
}

/** Batch apply takes Approved items with a proposal that is not applied yet; blocked ones are shown, not applied. */
export const isBatchCandidate = (d: DiscoveredText): boolean =>
  d.record?.status === "approved" && (d.record.proposedCopy ?? "") !== "" && getApplicationState(d.record) === "not_applied";

export function markApplied(r: ReviewRecord, previousText: string, appliedText: string, now: string, reviewer: string): ReviewRecord {
  return {
    ...r,
    baselineCopy: appliedText,
    revertCopy: previousText,
    // Applying records WHICH proposal is in the design; the review status stays Approved (applying a proposal implies acceptance).
    status: "approved",
    appliedCopy: appliedText,
    followUp: false,
    syncState: "ok",
    dismissedCopy: null,
    reviewer: reviewer || r.reviewer,
    updatedAt: now,
  };
}

/** Revert is only safe while the layer still shows exactly what we applied. */
export function canRevert(r: ReviewRecord | undefined, current: string): { ok: boolean; reason?: string } {
  if (!r || getApplicationState(r) !== "applied" || r.revertCopy === null) return { ok: false, reason: "No applied change to revert." };
  if (current !== r.baselineCopy) return { ok: false, reason: "The design changed after this was applied. Resolve the conflict instead." };
  return { ok: true };
}

export function markReverted(r: ReviewRecord, now: string, reviewer: string): ReviewRecord {
  return {
    ...r,
    baselineCopy: r.revertCopy ?? r.baselineCopy,
    revertCopy: null,
    status: r.proposedCopy !== "" ? "proposed" : "not_reviewed", // the proposal is kept for another look; it is no longer in the design
    appliedCopy: null,
    syncState: "ok",
    dismissedCopy: null,
    reviewer: reviewer || r.reviewer,
    updatedAt: now,
  };
}
