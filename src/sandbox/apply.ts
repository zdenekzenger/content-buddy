import { APPLY } from "../shared/config.ts";
import { canRevert, markApplied, markReverted, planApply } from "../shared/apply.ts";
import { runBatch } from "../shared/batch.ts";
import { replaceText, type TextEnv, type TextNodeLike } from "../shared/textApply.ts";
import type { ApplyMode, ApplyResult } from "../shared/types.ts";
import { describeNode } from "./describe.ts";
import { loadSettings } from "./settings.ts";
import { loadLedger, saveRecord } from "./store.ts";
import { post, tick, withTimeout } from "./util.ts";

const env: TextEnv = {
  loadFont: (f) => withTimeout(figma.loadFontAsync(f as FontName), APPLY.fontTimeoutMs, "font load"),
  mixed: figma.mixed,
};

let busy = false;

async function getText(nodeId: string): Promise<TextNode | null> {
  const n = await figma.getNodeByIdAsync(nodeId);
  return n && !n.removed && n.type === "TEXT" ? n : null;
}

const fresh = (node: TextNode) => describeNode(node, figma.currentPage.id, loadLedger()).item;

/** Re-validates on fresh node data (never trusts the UI's earlier view), then writes. */
async function applyOne(nodeId: string, flattenMixed: boolean, reviewer: string): Promise<ApplyResult> {
  const node = await getText(nodeId);
  if (!node) return { nodeId, label: nodeId, outcome: "skipped", reasons: ["The layer no longer exists or is not a text layer."], notes: [] };
  const before = fresh(node);
  const label = before.nodeName;
  const plan = planApply(before, { flattenMixed });
  if (!plan.ready || !before.record) return { nodeId, label, outcome: "skipped", reasons: plan.reasons, notes: [], item: before };

  const previous = node.characters;
  const target = before.record.proposedCopy;
  const { notes } = await replaceText(node as unknown as TextNodeLike, target, env); // throws before touching text if a font fails
  const allNotes = [...plan.warnings, ...notes];
  try {
    saveRecord(markApplied(before.record, previous, target, new Date().toISOString(), reviewer), node);
  } catch (e) {
    // The text is already changed; say so rather than pretending nothing happened.
    allNotes.push(`Applied to the design, but the review record could not be saved (${e instanceof Error ? e.message : String(e)}).`);
  }
  return { nodeId, label, outcome: "applied", reasons: [], notes: allNotes, item: fresh(node) };
}

async function revertOne(nodeId: string, reviewer: string): Promise<ApplyResult> {
  const node = await getText(nodeId);
  if (!node) return { nodeId, label: nodeId, outcome: "skipped", reasons: ["The layer no longer exists or is not a text layer."], notes: [] };
  const before = fresh(node);
  const label = before.nodeName;
  const check = canRevert(before.record, node.characters);
  if (!check.ok || !before.record) return { nodeId, label, outcome: "skipped", reasons: [check.reason ?? "Cannot revert."], notes: [], item: before };
  if (before.flags.locked || before.flags.missingFont || before.flags.boundToVariable) {
    return { nodeId, label, outcome: "skipped", reasons: ["This layer can no longer be edited (locked, missing font or variable-bound)."], notes: [], item: before };
  }
  const { notes } = await replaceText(node as unknown as TextNodeLike, before.record.revertCopy ?? "", env);
  saveRecord(markReverted(before.record, new Date().toISOString(), reviewer), node);
  return { nodeId, label, outcome: "applied", reasons: [], notes, item: fresh(node) };
}

/** Wraps every user-triggered write: one at a time, always replies, never leaves the UI waiting. */
export async function runApply(mode: ApplyMode, ids: string[], flattenMixed = false): Promise<void> {
  if (busy) { post({ type: "ERROR", context: "apply", message: "Another apply is still running. Wait for it to finish." }); return; }
  busy = true;
  try {
    const reviewer = (await loadSettings()).reviewerName;
    const capped = ids.slice(0, APPLY.maxBatch);
    const results = await runBatch(capped, {
      worker: (id) => (mode === "revert" ? revertOne(id, reviewer) : applyOne(id, flattenMixed, reviewer)),
      onProgress: (done, total) => { if (mode === "batch") post({ type: "BATCH_PROGRESS", done, total }); },
      yieldFn: tick,
      yieldEvery: APPLY.yieldEvery,
    });
    if (ids.length > capped.length) {
      results.push({ nodeId: "", label: "Batch limit", outcome: "skipped", reasons: [`Only the first ${APPLY.maxBatch} changes were processed. Run the batch again for the rest.`], notes: [] });
    }
    post({ type: "APPLY_RESULTS", mode, results });
  } finally {
    busy = false;
  }
}
