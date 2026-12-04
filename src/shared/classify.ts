import type { TextFlags } from "./types.ts";

/** Structural subset of a Figma node, so this stays unit-testable without Figma. */
export interface NodeLike {
  id: string;
  name: string;
  type: string;
  visible?: boolean;
  locked?: boolean;
  parent: NodeLike | null;
}

export interface Ancestry {
  pageName: string;
  /** Top-level layer on the page down to the text's parent. */
  path: string[];
  parentName: string;
  hidden: boolean;
  locked: boolean;
  insideInstance: boolean;
  /** Screen-level container (stable node id), "" when the text sits directly on the page/section. */
  screenId: string;
  screenName: string;
  /** What contains the screen: its section, else the page. */
  screenContext: string;
}

const CONTAINER_TYPES = new Set(["FRAME", "COMPONENT", "COMPONENT_SET", "SECTION", "INSTANCE"]);

/**
 * Walk up from a text node once, collecting everything the list needs.
 * `rootId` is the scan root (selection item or page). An instance only counts
 * as "inside instance" when it sits strictly BELOW the root: selecting a Button
 * instance and scanning it must still return its label.
 */
export function analyzeAncestry(node: NodeLike, rootId: string): Ancestry {
  let hidden = node.visible === false;
  let locked = node.locked === true;
  let insideInstance = false;
  let passedRoot = node.id === rootId;
  const chain: NodeLike[] = [];
  let pageName = "";
  for (let cur = node.parent; cur; cur = cur.parent) {
    if (cur.type === "PAGE") { pageName = cur.name; break; }
    if (cur.type === "DOCUMENT") break;
    chain.push(cur);
    if (cur.visible === false) hidden = true;
    if (cur.locked === true) locked = true;
    if (!passedRoot && cur.type === "INSTANCE" && cur.id !== rootId) insideInstance = true;
    if (cur.id === rootId) passedRoot = true;
  }
  chain.reverse(); // top-level layer first
  const path = chain.map((n) => n.name);
  const container = [...chain].reverse().find((n) => CONTAINER_TYPES.has(n.type));
  const parentName = container?.name ?? chain[chain.length - 1]?.name ?? pageName;
  // Screen = the outermost layer that is not a section: the first frame under the page, or under a section.
  // Deeper frames are ignored on purpose so nested frames do not become separate groups.
  let context = pageName;
  let screen: NodeLike | undefined;
  for (const n of chain) {
    if (n.type === "SECTION") { context = n.name; continue; }
    screen = n;
    break;
  }
  return {
    pageName, path, parentName, hidden, locked, insideInstance,
    screenId: screen?.id ?? "",
    screenName: screen?.name ?? (context || pageName),
    screenContext: screen ? context : "",
  };
}

export function formatLocation(pageName: string, path: string[]): string {
  return [pageName, ...path].filter(Boolean).join(" › ");
}

export function buildFlags(
  a: Ancestry,
  extra: { missingFont: boolean; mixedFonts: boolean; boundToVariable: boolean },
): TextFlags {
  return {
    hidden: a.hidden,
    locked: a.locked,
    insideInstance: a.insideInstance,
    ...extra,
  };
}
