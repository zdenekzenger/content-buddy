import { NS } from "../shared/config.ts";
import { isOwnedNode } from "./markers.ts";

// "Auto" scan scope must follow what the USER selected, not what the plugin selected while navigating
// (SPEC.md §12). The plugin records the selection it sets; a change that matches it is plugin-driven and
// leaves the remembered user selection untouched.

let userSel: { id: string; name: string }[] = [];
let pluginKey: string | null = null;

const isOurs = (n: SceneNode): boolean => n.getSharedPluginData(NS, "mk") !== "" || n.getSharedPluginData(NS, "mkgrp") === "1";
const real = (nodes: readonly SceneNode[]): SceneNode[] => nodes.filter((n) => !isOurs(n));
const keyOf = (ids: string[]): string => [...ids].sort().join("|");

export function initSelection(): void {
  userSel = real(figma.currentPage.selection).map((n) => ({ id: n.id, name: n.name }));
  pluginKey = null;
}

/** Call right before the plugin changes the canvas selection. */
export function markPluginSelection(nodes: readonly { id: string }[]): void {
  pluginKey = keyOf(nodes.map((n) => n.id));
}

/** Returns true when the change came from the user and the remembered selection was updated. */
export function onSelectionChanged(): boolean {
  const raw = figma.currentPage.selection;
  const sel = real(raw);
  if (raw.length > 0 && sel.length === 0) return false; // clicking one of our markers is navigation, not a new scan scope
  if (pluginKey !== null && keyOf(sel.map((n) => n.id)) === pluginKey) return false;
  pluginKey = null;
  userSel = sel.map((n) => ({ id: n.id, name: n.name }));
  return true;
}

export function selectionSummary(): { selectionCount: number; selectionNames: string[]; pageName: string } {
  return { selectionCount: userSel.length, selectionNames: userSel.slice(0, 3).map((n) => n.name), pageName: figma.currentPage.name };
}

function onCurrentPage(n: BaseNode): boolean {
  let p: BaseNode | null = n;
  while (p && p.type !== "PAGE") p = p.parent;
  return p?.id === figma.currentPage.id;
}

/** The remembered user selection, minus layers that were deleted or are on another page. */
export async function userSelectionNodes(): Promise<SceneNode[]> {
  const out: SceneNode[] = [];
  for (const { id } of userSel) {
    try {
      const n = await figma.getNodeByIdAsync(id);
      if (n && !n.removed && "visible" in n && onCurrentPage(n)) out.push(n as SceneNode);
    } catch { /* gone */ }
  }
  return out;
}

/** Most text layers reported for one selection; a whole-page selection would otherwise flood the list. */
export const CANVAS_TEXT_MAX = 300;

/**
 * Text layers in the user's selection: selected text layers themselves plus every text layer inside selected
 * frames, groups, components and instances (a normal click in Figma selects the container, not the text).
 * Document order, de-duplicated, never our own marker labels.
 */
export function selectedTextIds(max = CANVAS_TEXT_MAX): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => { if (!seen.has(id)) { seen.add(id); out.push(id); } };
  for (const n of figma.currentPage.selection) {
    if (out.length >= max) break;
    try {
      if (n.removed || isOwnedNode(n)) continue;
      if (n.type === "TEXT") add(n.id);
      else if ("findAllWithCriteria" in n) for (const t of n.findAllWithCriteria({ types: ["TEXT"] })) { add(t.id); if (out.length >= max) break; }
    } catch { /* a node removed mid-selection */ }
  }
  return out;
}
