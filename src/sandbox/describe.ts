import { analyzeAncestry, buildFlags, formatLocation, type NodeLike } from "../shared/classify.ts";
import { detectSync } from "../shared/ledger.ts";
import type { DiscoveredText } from "../shared/types.ts";
import type { Ledger } from "./store.ts";
import { readStamp } from "./store.ts";

/** Link a text node to its ledger record (stamp first, then last-known node id). */
export function findRecord(node: SceneNode, ledger: Ledger) {
  const stamp = readStamp(node);
  return (stamp && ledger.byId.get(stamp)) || ledger.byNodeId.get(node.id);
}

export function describeNode(node: TextNode, rootId: string, ledger: Ledger): { item: DiscoveredText; insideInstance: boolean } {
  const a = analyzeAncestry(node as unknown as NodeLike, rootId);
  const flags = buildFlags(a, {
    missingFont: node.hasMissingFont,
    mixedFonts: node.fontName === figma.mixed,
    boundToVariable: !!node.boundVariables?.characters,
  });
  const found = findRecord(node, ledger);
  // syncState is recomputed from the live text on every read, never trusted from storage.
  const record = found ? { ...found, nodeId: node.id, syncState: detectSync(found, node.characters) } : undefined;
  return {
    insideInstance: a.insideInstance,
    item: {
      nodeId: node.id,
      text: node.characters,
      nodeName: node.name,
      parentName: a.parentName,
      pageName: a.pageName,
      locationPath: a.path,
      screenId: a.screenId,
      screenName: a.screenName,
      screenContext: a.screenContext,
      location: formatLocation(a.pageName, a.path),
      flags,
      ...(record ? { record } : {}),
    },
  };
}
