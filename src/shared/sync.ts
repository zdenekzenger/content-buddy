// Incremental synchronization (SPEC.md §25): which part of a burst of Figma document changes matters to the list.
// Pure: the sandbox reads the events and does the reading and posting (src/sandbox/sync.ts).

/** What the sandbox keeps from one Figma node change. */
export interface RawChange {
  type: "CREATE" | "DELETE" | "PROPERTY_CHANGE";
  id: string;
  nodeType: string;
  properties?: readonly string[];
}

/** Properties of a text layer that change what the list shows or what Apply may do. Moving or resizing is not among them. */
export const TEXT_PROPS: ReadonlySet<string> = new Set(["characters", "name", "visible", "locked", "fontName", "parent", "textStyleId", "boundVariables"]);

export interface SyncPlan {
  /** Text layers to read again. */
  refresh: string[];
  /** Nodes that appeared (any type: a pasted frame brings text layers with it). */
  created: string[];
  /** Listed layers that were deleted outright. */
  deleted: string[];
  /** A container was deleted: its text layers are not reported one by one, so listed layers must be checked. */
  checkListed: boolean;
}

/**
 * Fold a burst of changes into what to do. Dragging, resizing and restyling touch many nodes and none of it matters
 * here, so only text edits, new nodes and deletions survive. `listed` are the node ids the list shows.
 */
export function foldChanges(changes: readonly RawChange[], listed: ReadonlySet<string>): SyncPlan {
  const refresh = new Set<string>(), created = new Set<string>(), deleted = new Set<string>();
  let checkListed = false;
  for (const c of changes) {
    if (c.type === "CREATE") created.add(c.id);
    else if (c.type === "DELETE") {
      if (listed.has(c.id)) deleted.add(c.id);
      else if (c.nodeType !== "TEXT") checkListed = true;
    } else if (c.nodeType === "TEXT" && c.properties?.some((p) => TEXT_PROPS.has(p))) {
      if (c.properties.includes("parent")) created.add(c.id); // moved in or out of the scope: decided against the scope, not the list
      refresh.add(c.id);
    }
  }
  for (const id of created) refresh.delete(id); // a created node is read once, as a candidate
  for (const id of deleted) { refresh.delete(id); created.delete(id); }
  return { refresh: [...refresh], created: [...created], deleted: [...deleted], checkListed };
}

/** Most layers read per flush; a bigger burst (a pasted page, a find-and-replace) is better served by a scan. */
export const SYNC_MAX_READ = 200;
/** Most listed layers checked for deletion per flush. */
export const SYNC_MAX_CHECK = 3000;
export const SYNC_DEBOUNCE_MS = 300;
