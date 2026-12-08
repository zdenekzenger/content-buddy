import { HANDOFF_EXPORT_PREFIX, HANDOFF_FILEKEY_KEY, NS } from "../shared/config.ts";
import { HANDOFF_HISTORY_LIMIT, itemsFit, parseFileKey, type HandoffHistoryEntry } from "../shared/handoff.ts";
import { post } from "./util.ts";

// Export history and file link for the engineering handoff, kept in the file (shared plugin data on the document root),
// so "approved since the last export" works for everyone who opens it and needs no backend.

/** `figma.fileKey` only exists for private plugins; reading it must never throw. */
function figmaKey(): string {
  try { return (figma as unknown as { fileKey?: string }).fileKey ?? ""; } catch { return ""; }
}

function parseEntry(json: string): HandoffHistoryEntry | null {
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.at !== "string") return null;
    const items = o.items && typeof o.items === "object" ? Object.fromEntries(Object.entries(o.items as Record<string, unknown>).filter(([, v]) => typeof v === "number")) as Record<string, number> : undefined;
    return { id: o.id, at: o.at, by: typeof o.by === "string" ? o.by : "", mode: o.mode === "since" ? "since" : "all", count: typeof o.count === "number" ? o.count : 0, ...(items ? { items } : {}) };
  } catch { return null; }
}

export function readHandoffHistory(): HandoffHistoryEntry[] {
  const out: HandoffHistoryEntry[] = [];
  for (const k of figma.root.getSharedPluginDataKeys(NS)) {
    if (!k.startsWith(HANDOFF_EXPORT_PREFIX)) continue;
    const e = parseEntry(figma.root.getSharedPluginData(NS, k));
    if (e) out.push(e);
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

export function sendHandoff(error?: string): void {
  const own = figmaKey();
  const stored = figma.root.getSharedPluginData(NS, HANDOFF_FILEKEY_KEY);
  post({
    type: "HANDOFF_STATE", fileKey: own || stored, source: own ? "figma" : stored ? "stored" : "none",
    exports: readHandoffHistory(), ...(error ? { error } : {}),
  });
}

export function setHandoffFile(link: string): void {
  if (link.trim() === "") { figma.root.setSharedPluginData(NS, HANDOFF_FILEKEY_KEY, ""); sendHandoff(); return; }
  const key = parseFileKey(link);
  if (!key) { sendHandoff("That does not look like a Figma file link. Copy it from the browser address bar or Share, Copy link."); return; }
  figma.root.setSharedPluginData(NS, HANDOFF_FILEKEY_KEY, key);
  sendHandoff();
}

/** Remember an export. Rows too large for one stored value are dropped, so that export cannot be a baseline (the UI says so). */
export function recordHandoffExport(entry: HandoffHistoryEntry): void {
  const keep: HandoffHistoryEntry = entry.items && itemsFit(entry.items) ? entry : { id: entry.id, at: entry.at, by: entry.by, mode: entry.mode, count: entry.count };
  figma.root.setSharedPluginData(NS, HANDOFF_EXPORT_PREFIX + keep.id, JSON.stringify(keep));
  const all = readHandoffHistory();
  for (const old of all.slice(HANDOFF_HISTORY_LIMIT)) figma.root.setSharedPluginData(NS, HANDOFF_EXPORT_PREFIX + old.id, "");
  sendHandoff();
}
