import { LAST_IMPORT_KEY, LEDGER_PREFIX, NS, STAMP_KEY } from "../shared/config.ts";
import { parseRecord, serializeRecord } from "../shared/ledger.ts";
import { updateMarker } from "./markers.ts";
import type { LastImport, ReviewRecord } from "../shared/types.ts";

// Persistence (SPEC.md §5): record ledger on the document root, one key per record,
// plus a small stamp (record id) on each reviewed text node. Shared plugin data is
// used so it does not depend on the plugin id each teammate's dev import gets.

export interface Ledger {
  byId: Map<string, ReviewRecord>;
  byNodeId: Map<string, ReviewRecord>;
  /** Keys that failed to parse; surfaced rather than silently dropped. */
  corrupt: string[];
}

/**
 * The ledger is read from the document once and then kept in memory: every key read is a host API call, and loading
 * thousands of records on each save or imported row does not scale. `saveRecord` keeps the cache current; anything that
 * can change the stored data from elsewhere (a new scan, history, the health check, a deleted record) calls
 * `reloadLedger()` / `invalidateLedger()`. Callers must treat the result as read-only.
 */
let cache: Ledger | null = null;

function readLedger(): Ledger {
  const byId = new Map<string, ReviewRecord>();
  const byNodeId = new Map<string, ReviewRecord>();
  const corrupt: string[] = [];
  for (const key of figma.root.getSharedPluginDataKeys(NS)) {
    if (!key.startsWith(LEDGER_PREFIX)) continue;
    const rec = parseRecord(figma.root.getSharedPluginData(NS, key));
    if (!rec) { corrupt.push(key); continue; }
    byId.set(rec.id, rec);
    byNodeId.set(rec.nodeId, rec);
  }
  return { byId, byNodeId, corrupt };
}

export function loadLedger(): Ledger {
  return (cache ??= readLedger());
}

/** Re-read from the document (so edits made by teammates or other tools since the last read are seen). */
export function reloadLedger(): Ledger {
  cache = readLedger();
  return cache;
}

export const invalidateLedger = (): void => { cache = null; };

/** Phase 2 will call this on user edits (never during a scan). */
export function saveRecord(rec: ReviewRecord, node: SceneNode | null): void {
  figma.root.setSharedPluginData(NS, LEDGER_PREFIX + rec.id, serializeRecord(rec));
  if (cache) {
    const old = cache.byId.get(rec.id);
    if (old && cache.byNodeId.get(old.nodeId) === old) cache.byNodeId.delete(old.nodeId);
    cache.byId.set(rec.id, rec);
    cache.byNodeId.set(rec.nodeId, rec);
  }
  node?.setSharedPluginData(NS, STAMP_KEY, rec.id);
  updateMarker(rec, node); // keep the canvas marker in step with the record (cheap, current page only)
}

export function readLastImport(): LastImport | null {
  try {
    const v: unknown = JSON.parse(figma.root.getSharedPluginData(NS, LAST_IMPORT_KEY) || "null");
    const o = v as Record<string, unknown> | null;
    return o && typeof o.id === "string" && typeof o.at === "string" ? { id: o.id, at: o.at, count: typeof o.count === "number" ? o.count : 0 } : null;
  } catch { return null; }
}
export function writeLastImport(m: LastImport): void {
  figma.root.setSharedPluginData(NS, LAST_IMPORT_KEY, JSON.stringify(m));
}

export const readStamp = (node: SceneNode): string => node.getSharedPluginData(NS, STAMP_KEY);
