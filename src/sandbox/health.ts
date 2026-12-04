import { analyzeAncestry, formatLocation, type NodeLike } from "../shared/classify.ts";
import { LEDGER_PREFIX, NS, STAMP_KEY } from "../shared/config.ts";
import { analyzeHealth, type LiveText } from "../shared/health.ts";
import { markPluginSelection } from "./selection.ts";
import { removeMarker } from "./markers.ts";
import { invalidateLedger, loadLedger, readStamp, reloadLedger, saveRecord } from "./store.ts";
import { post, tick, withTimeout } from "./util.ts";

const MAX_NODES = 100_000; // reported as "truncated" when reached
const LOAD_TIMEOUT_MS = 90_000;

const pageOf = (n: BaseNode): PageNode | null => {
  let p: BaseNode | null = n;
  while (p && p.type !== "PAGE") p = p.parent;
  return p as PageNode | null;
};

const locate = (n: TextNode, page: PageNode): string => {
  const a = analyzeAncestry(n as unknown as NodeLike, page.id);
  return formatLocation(page.name, a.path);
};

/** File-wide check of the ledger against the live document. Read-only. */
export async function runHealthCheck(): Promise<void> {
  const ledger = reloadLedger();
  await withTimeout(figma.loadAllPagesAsync(), LOAD_TIMEOUT_MS, "Loading all pages");
  const texts: LiveText[] = [];
  let truncated = false;
  let n = 0;
  outer: for (const page of figma.root.children) {
    for (const node of page.findAllWithCriteria({ types: ["TEXT"] })) {
      try {
        if (texts.length >= MAX_NODES) { truncated = true; break outer; }
        texts.push({ nodeId: node.id, text: node.characters, rid: readStamp(node), location: locate(node, page) });
      } catch { /* a layer removed mid-check is simply not there */ }
      if (++n % 500 === 0) await tick();
    }
  }
  const report = analyzeHealth([...ledger.byId.values()], texts, truncated);
  post({ type: "HEALTH_RESULT", report, corruptKeys: ledger.corrupt.length });
}

async function getText(nodeId: string): Promise<TextNode | null> {
  const n = await figma.getNodeByIdAsync(nodeId);
  return n && !n.removed && n.type === "TEXT" ? n : null;
}

const reply = (action: "relink" | "keep" | "forget", recordId: string, ok: boolean, message: string) =>
  post({ type: "HEALTH_ACTION", action, recordId, ok, message });

/** Point a record at a different layer. The layer must not already belong to another record. */
export async function relink(recordId: string, nodeId: string): Promise<void> {
  const ledger = loadLedger();
  const rec = ledger.byId.get(recordId);
  const node = await getText(nodeId);
  if (!rec) return reply("relink", recordId, false, "That record no longer exists.");
  if (!node) return reply("relink", recordId, false, "That layer no longer exists.");
  const stamp = readStamp(node);
  if (stamp && stamp !== recordId && ledger.byId.has(stamp)) return reply("relink", recordId, false, "That layer already belongs to another review record.");
  saveRecord({ ...rec, nodeId: node.id, syncState: "ok", updatedAt: new Date().toISOString() }, node);
  reply("relink", recordId, true, "Relinked.");
}

/** Duplicate stamps (a copied frame): keep the link on one layer, clear it on the rest. */
export async function keepStamp(recordId: string, keepNodeId: string): Promise<void> {
  const ledger = loadLedger();
  const rec = ledger.byId.get(recordId);
  if (!rec) return reply("keep", recordId, false, "That record no longer exists.");
  await withTimeout(figma.loadAllPagesAsync(), LOAD_TIMEOUT_MS, "Loading all pages");
  let kept: TextNode | null = null;
  const others: TextNode[] = [];
  for (const page of figma.root.children) {
    for (const node of page.findAllWithCriteria({ types: ["TEXT"] })) {
      try {
        if (readStamp(node) !== recordId) continue;
        if (node.id === keepNodeId) kept = node; else others.push(node);
      } catch { /* skip */ }
    }
  }
  if (!kept) return reply("keep", recordId, false, "The layer to keep was not found.");
  for (const o of others) o.setSharedPluginData(NS, STAMP_KEY, "");
  saveRecord({ ...rec, nodeId: kept.id, updatedAt: new Date().toISOString() }, kept);
  reply("keep", recordId, true, `Kept the link on one layer; ${others.length} other${others.length === 1 ? "" : "s"} are now unreviewed copies.`);
}

/** Permanently delete a review record (and its history). The UI asks twice. */
export async function forgetRecord(recordId: string): Promise<void> {
  const ledger = loadLedger();
  if (!ledger.byId.has(recordId)) return reply("forget", recordId, false, "That record no longer exists.");
  figma.root.setSharedPluginData(NS, LEDGER_PREFIX + recordId, "");
  invalidateLedger();
  removeMarker(recordId);
  reply("forget", recordId, true, "Record deleted.");
}

/** Select layers on the canvas (non-destructive "marker"). Only the current page can be selected. */
export async function selectNodes(nodeIds: string[]): Promise<void> {
  const page = figma.currentPage;
  const nodes: SceneNode[] = [];
  let otherPages = 0;
  for (const id of nodeIds.slice(0, 1000)) {
    try {
      const n = await figma.getNodeByIdAsync(id);
      if (!n || n.removed || !("visible" in n)) continue;
      if (pageOf(n)?.id === page.id) nodes.push(n as SceneNode); else otherPages++;
    } catch { /* skip */ }
  }
  if (nodes.length) { markPluginSelection(nodes); page.selection = nodes; figma.viewport.scrollAndZoomIntoView(nodes); }
  post({ type: "SELECTED", count: nodes.length, otherPages });
}
