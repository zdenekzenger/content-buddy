import type { ConflictAction, DiscoveredText, RecordPatch } from "../shared/types.ts";
import { SCAN } from "../shared/config.ts";
import { MAX_NOTES, MAX_PROPOSED } from "../shared/importPlan.ts";
import { applyPatch, createRecord, newRecordId, resolveConflict } from "../shared/ledger.ts";
import { describeNode, findRecord } from "./describe.ts";
import { resolveComponentRef } from "./identity.ts";
import { loadLedger, readLastImport, saveRecord, writeLastImport } from "./store.ts";
import { loadSettings } from "./settings.ts";
import { post, tick } from "./util.ts";

async function getText(nodeId: string): Promise<TextNode | null> {
  const n = await figma.getNodeByIdAsync(nodeId);
  return n && !n.removed && n.type === "TEXT" ? n : null;
}

/** Create the record lazily on the first edit; scanning alone never writes. Returns null when the layer is gone. */
async function writePatch(nodeId: string, patch: RecordPatch, reviewerName: string, imp?: { id: string; at: string; line?: number }): Promise<DiscoveredText | null> {
  const node = await getText(nodeId);
  if (!node) return null;
  const component = await resolveComponentRef(node); // the only await after the node check; the rest is synchronous so saves cannot interleave
  if (node.removed) return null;
  const ledger = loadLedger();
  const now = new Date().toISOString();
  const existing = findRecord(node, ledger);
  const here = describeNode(node, figma.currentPage.id, ledger).item;
  // Where the layer is now, so the record never describes a place it left (rename, move, new parent).
  const where = { pageName: here.pageName, parentName: here.parentName, nodeName: here.nodeName, locationPath: here.locationPath, lastSeenAt: now };
  const base = existing
    ? { ...existing, nodeId: node.id, ...where }
    : { ...createRecord(here, { id: newRecordId(), now, reviewer: reviewerName }), lastSeenAt: now };
  const next = applyPatch(component ? { ...base, component } : base, patch, now, reviewerName);
  // Import provenance lives beside the review status, never inside it.
  saveRecord(imp ? { ...next, importBatchId: imp.id, importedAt: imp.at, importRow: imp.line ?? null } : next, node);
  return describeNode(node, figma.currentPage.id, loadLedger()).item;
}

export async function saveRecordPatch(nodeId: string, patch: RecordPatch): Promise<void> {
  const settings = await loadSettings();
  const item = await writePatch(nodeId, patch, settings.reviewerName);
  post(item ? { type: "RECORD_SAVED", item } : { type: "NODE_NOT_FOUND", nodeId });
}

const IMPORT_STATUSES = ["not_reviewed", "proposed", "approved"];

/** Bulk import (CSV). Sequential, yields to the host, and one bad row never aborts the rest. */
export async function importRecords(rows: { nodeId: string; patch: RecordPatch; line?: number }[], batch: { id: string; at: string }): Promise<void> {
  const settings = await loadSettings();
  const items: DiscoveredText[] = [];
  const failed: { nodeId: string; reason: string }[] = [];
  const list = rows.slice(0, SCAN.maxItems);
  for (let i = 0; i < list.length; i++) {
    const { nodeId, patch, line } = list[i]!;
    try {
      // The UI validated already; re-check what could damage data.
      if (patch.status !== undefined && !IMPORT_STATUSES.includes(patch.status)) { failed.push({ nodeId, reason: "Invalid status" }); continue; }
      if ((patch.proposedCopy?.length ?? 0) > MAX_PROPOSED || (patch.notes?.length ?? 0) > MAX_NOTES) { failed.push({ nodeId, reason: "Too long" }); continue; }
      const item = await writePatch(nodeId, patch, settings.reviewerName, line === undefined ? { id: batch.id, at: batch.at } : { id: batch.id, at: batch.at, line });
      if (item) items.push(item); else failed.push({ nodeId, reason: "Layer no longer exists" });
    } catch (e) {
      failed.push({ nodeId, reason: e instanceof Error ? e.message : "Could not save" });
    }
    if (i % 20 === 19) { post({ type: "BATCH_PROGRESS", done: i + 1, total: list.length }); await tick(); }
  }
  for (const r of rows.slice(SCAN.maxItems)) failed.push({ nodeId: r.nodeId, reason: "Over the row limit" });
  if (items.length > 0) {
    // The latest import is whatever batch last saved a record; the count is what is stored with that batch id now.
    let count = 0;
    for (const r of loadLedger().byId.values()) if (r.importBatchId === batch.id) count++;
    const prev = readLastImport();
    writeLastImport({ id: batch.id, at: prev?.id === batch.id ? prev.at : batch.at, count });
    post({ type: "LAST_IMPORT", lastImport: { id: batch.id, at: batch.at, count } });
  }
  post({ type: "IMPORT_DONE", items, failed });
}

export async function resolveNodeConflict(nodeId: string, action: ConflictAction): Promise<void> {
  const node = await getText(nodeId);
  if (!node) { post({ type: "NODE_NOT_FOUND", nodeId }); return; }
  const ledger = loadLedger();
  const existing = findRecord(node, ledger);
  if (!existing) return; // nothing to resolve
  saveRecord(resolveConflict({ ...existing, nodeId: node.id }, node.characters, action, new Date().toISOString()), node);
  post({ type: "RECORD_SAVED", item: describeNode(node, figma.currentPage.id, loadLedger()).item });
}
