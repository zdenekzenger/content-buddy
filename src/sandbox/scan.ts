import { analyzeAncestry, type NodeLike } from "../shared/classify.ts";
import { SCAN } from "../shared/config.ts";
import { scopeLabel } from "../shared/scanScope.ts";
import type { ScanMode, ScanScope } from "../shared/types.ts";
import { userSelectionNodes } from "./selection.ts";
import type { DiscoveredText } from "../shared/types.ts";
import { describeNode } from "./describe.ts";
import { isOwnedNode } from "./markers.ts";
import { readStamp, reloadLedger } from "./store.ts";
import { setSyncPaused, setSyncScope } from "./sync.ts";
import { post, tick } from "./util.ts";

type Candidate = { node: TextNode; rootId: string };

let cancelRequested = false;
export const cancelScan = (): void => { cancelRequested = true; };

/**
 * Find every text layer under the roots. The host call (`findAllWithCriteria`) is synchronous, so a whole page is walked one
 * top-level child at a time with a yield in between: progress is visible, cancel works, and the plugin is not flagged
 * unresponsive on large pages. Returns null when cancelled.
 */
async function collect(roots: readonly (SceneNode | PageNode)[]): Promise<Candidate[] | null> {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  const add = (n: TextNode, rootId: string) => {
    if (!seen.has(n.id) && !isOwnedNode(n)) { seen.add(n.id); out.push({ node: n, rootId }); } // our own marker labels are not microcopy
  };
  let lastReport = 0;
  const step = async (): Promise<boolean> => {
    if (out.length - lastReport >= 200) { lastReport = out.length; post({ type: "SCAN_PROGRESS", phase: "finding", done: 0, total: 0, found: out.length }); }
    await tick();
    return !cancelRequested;
  };
  for (const root of roots) {
    if (root.type === "TEXT") { add(root, root.id); continue; }
    if (root.type === "PAGE") {
      for (const child of root.children) {
        if (child.type === "TEXT") add(child, root.id);
        else if ("findAllWithCriteria" in child) for (const n of child.findAllWithCriteria({ types: ["TEXT"] })) add(n, root.id);
        if (!(await step())) return null;
      }
    } else if ("findAllWithCriteria" in root) {
      for (const n of root.findAllWithCriteria({ types: ["TEXT"] })) add(n, root.id);
      if (!(await step())) return null;
    }
  }
  post({ type: "SCAN_PROGRESS", phase: "finding", done: 0, total: 0, found: out.length });
  return out;
}

/** True when at least one found text layer would be listed (instance text counts only when it is included). */
function hasRelevant(candidates: readonly Candidate[], includeInstanceText: boolean): boolean {
  for (const { node, rootId } of candidates) {
    try {
      if (includeInstanceText || !analyzeAncestry(node as unknown as NodeLike, rootId).insideInstance) return true;
    } catch { /* an odd node is not evidence either way */ }
  }
  return false;
}

export async function runScan(mode: ScanMode, includeInstanceText: boolean): Promise<void> {
  setSyncPaused(true); // changes during a scan are seen by the scan itself
  try { await scanInner(mode, includeInstanceText); } finally { setSyncPaused(false); }
}

async function scanInner(mode: ScanMode, includeInstanceText: boolean): Promise<void> {
  cancelRequested = false;
  const started = Date.now();
  const page = figma.currentPage;
  // Auto: the user's own selection when there is one, otherwise the whole page. Selections the plugin made
  // while navigating are ignored (see selection.ts).
  const sel = mode === "page" ? [] : await userSelectionNodes();
  const scope: ScanScope = mode === "page" ? "page" : mode === "selection" ? "selection" : sel.length > 0 ? "selection" : "page";
  const roots: readonly (SceneNode | PageNode)[] = scope === "selection" ? sel : [page];
  if (roots.length === 0) {
    post({ type: "ERROR", context: "scan", message: "Nothing is selected. Select a frame, section or layers, or scan the current page." });
    return;
  }

  let scanRoots = roots;
  let fellBack = false;
  post({ type: "SCAN_SCOPE", scope, label: scopeLabel(scope, scanRoots.map((r) => r.name), page.name), fellBack });
  let candidates = await collect(scanRoots);
  if (!candidates) { post({ type: "SCAN_CANCELLED" }); return; }
  // Auto prefers the selection but never ends on an empty result: a selection with nothing to review falls back to the page.
  // Selection mode stays strict and reports an empty result as it is.
  if (mode === "auto" && scope === "selection" && !hasRelevant(candidates, includeInstanceText)) {
    scanRoots = [page]; fellBack = true;
    post({ type: "SCAN_SCOPE", scope: "page", label: scopeLabel("page", [], page.name), fellBack });
    candidates = await collect(scanRoots);
    if (!candidates) { post({ type: "SCAN_CANCELLED" }); return; }
  }
  const finalScope: ScanScope = fellBack ? "page" : scope;
  const ledger = reloadLedger(); // a scan starts from what is stored now (teammates may have edited since)
  let batch: DiscoveredText[] = [];
  let delivered = 0;
  let skipped = 0;
  let instanceTextExcluded = 0;
  let truncated = false;
  let cancelled = false;
  let i = 0;
  const listedIds: string[] = [];
  // A record id stamped on two layers in this scan means one was copied. Counted up front so every chunk carries the flag.
  const stampCount = new Map<string, number>();
  for (const { node } of candidates) { try { const rid = readStamp(node); if (rid) stampCount.set(rid, (stampCount.get(rid) ?? 0) + 1); } catch { /* per-node isolation */ } }

  for (const { node, rootId } of candidates) {
    if (cancelRequested) { cancelled = true; break; }
    // Per-node isolation: one odd or just-deleted node must not abort the scan.
    try {
      const { item, insideInstance } = describeNode(node, rootId, ledger);
      if (insideInstance && !includeInstanceText) { instanceTextExcluded++; }
      else if (delivered + batch.length >= SCAN.maxItems) { truncated = true; break; } // a safety ceiling, always reported
      else {
        const rid = readStamp(node);
        if (rid && (stampCount.get(rid) ?? 0) > 1) item.duplicateStamp = true;
        batch.push(item);
        listedIds.push(item.nodeId);
      }
    } catch (e) {
      skipped++;
      console.warn("[ContentBuddy] skipped node", node.id, e);
    }
    if (batch.length >= SCAN.chunkSize) { // stream results so no single message is huge and the UI can show progress
      delivered += batch.length;
      post({ type: "SCAN_CHUNK", items: batch });
      batch = [];
    }
    if (++i % SCAN.yieldEvery === 0) {
      post({ type: "SCAN_PROGRESS", phase: "reading", done: i, total: candidates.length, found: delivered + batch.length });
      await tick();
    }
  }

  setSyncScope({ rootIds: scanRoots.map((r) => r.id), page: finalScope === "page", includeInstanceText }, listedIds); // from here the list is kept current by sync.ts

  // Visible in Figma's plugin console: explains an empty result and records timing for large files.
  console.log(`[ContentBuddy] scan ${finalScope}${fellBack ? " (fell back from selection)" : ""}: roots=${scanRoots.map((r) => `${r.type}:${r.name}`).join(", ")} candidates=${candidates.length} items=${delivered + batch.length} skipped=${skipped} inInstances=${instanceTextExcluded} cancelled=${cancelled} truncated=${truncated} ms=${Date.now() - started}`);
  post({
    type: "SCAN_COMPLETE",
    scope: finalScope,
    ...(fellBack ? { fellBack } : {}),
    items: batch, // the tail; earlier items arrived as SCAN_CHUNK messages
    total: delivered + batch.length,
    candidates: candidates.length,
    cancelled,
    skipped,
    truncated,
    instanceTextExcluded,
    rootNames: finalScope === "selection" ? scanRoots.map((r) => r.name) : [page.name],
    pageName: page.name,
  });
}
