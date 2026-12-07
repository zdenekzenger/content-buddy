import type { DiscoveredText } from "../shared/types.ts";
import { describeNode } from "./describe.ts";
import { isOwnedNode } from "./markers.ts";
import { loadLedger } from "./store.ts";
import { CANVAS_TEXT_MAX } from "./selection.ts";
import { watchIds } from "./sync.ts";
import { post, tick } from "./util.ts";

/**
 * Describe text layers the user selected on the canvas, so the plugin can list and open them without a scan.
 * Includes text inside component instances: selecting it is an explicit request. One odd node never aborts the rest.
 */
export async function loadNodes(nodeIds: string[]): Promise<void> {
  const ledger = loadLedger();
  const items: DiscoveredText[] = [];
  let i = 0;
  for (const id of nodeIds.slice(0, CANVAS_TEXT_MAX)) {
    try {
      const n = await figma.getNodeByIdAsync(id);
      if (!n || n.removed || n.type !== "TEXT" || isOwnedNode(n)) continue;
      let p: BaseNode | null = n;
      while (p && p.type !== "PAGE") p = p.parent;
      if (p?.id !== figma.currentPage.id) continue;
      items.push(describeNode(n, figma.currentPage.id, ledger).item);
    } catch (e) { console.warn("[ContentBuddy] could not load selected layer", id, e); }
    if (++i % 40 === 0) await tick();
  }
  watchIds(items.map((d) => d.nodeId));
  post({ type: "CANVAS_ITEMS", items, pageName: figma.currentPage.name });
}
