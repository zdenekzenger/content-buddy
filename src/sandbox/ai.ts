import { AI_CHUNK_PREFIX, AI_META_KEY, NS } from "../shared/config.ts";
import { evict, packEntries, unpackChunk, type AiDecision, type AiEntry, type AiMeta } from "../shared/aiState.ts";
import type { AiBrief } from "../shared/ruleSet.ts";
import { loadSettings } from "./settings.ts";
import { setAiMarkers, syncMarkers } from "./markers.ts";
import { post } from "./util.ts";

// Stored AI results (SPEC.md §21): chunked JSON on the document root, separate from review records. They are a cache
// of what the service said plus what the person did with it; deleting them never touches a review status.

const entries = new Map<string, AiEntry>();
let meta: AiMeta = { guidelineVersion: null };
let loaded = false;
/** Last written text per chunk key, so only chunks that changed are rewritten. */
let written = new Map<string, string>();
let persistTimer: ReturnType<typeof setTimeout> | undefined;
let dirty = false;

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const keys = figma.root.getSharedPluginDataKeys(NS).filter((k) => k.startsWith(AI_CHUNK_PREFIX) && k !== AI_META_KEY).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
    for (const k of keys) {
      const raw = figma.root.getSharedPluginData(NS, k);
      written.set(k, raw);
      for (const e of unpackChunk(raw)) entries.set(e.nodeId, e);
    }
    const m: unknown = JSON.parse(figma.root.getSharedPluginData(NS, AI_META_KEY) || "null");
    if (m && typeof m === "object" && typeof (m as { guidelineVersion?: unknown }).guidelineVersion === "string") meta = { guidelineVersion: (m as { guidelineVersion: string }).guidelineVersion };
  } catch (e) { console.warn("[ContentBuddy] could not read AI results", e); }
}

export function flushAi(): void {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = undefined; }
  if (!dirty) return;
  dirty = false;
  try {
    const chunks = packEntries([...entries.values()]);
    const next = new Map<string, string>();
    chunks.forEach((c, i) => next.set(`${AI_CHUNK_PREFIX}${i}`, c));
    for (const [k, v] of next) if (written.get(k) !== v) figma.root.setSharedPluginData(NS, k, v);
    for (const k of written.keys()) if (!next.has(k)) figma.root.setSharedPluginData(NS, k, ""); // chunk no longer needed
    written = next;
    figma.root.setSharedPluginData(NS, AI_META_KEY, JSON.stringify(meta));
  } catch (e) {
    post({ type: "ERROR", context: "AI_SAVE", message: `AI results could not be saved to the file${e instanceof Error ? `: ${e.message}` : ""}` });
  }
}

function changed(): void {
  dirty = true;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(flushAi, 500);
  void refreshMarkers();
}

/** The stored rule set's version right now (rules.ts registers it; kept as a callback so the two files do not import each other). */
let rulesVersionNow: () => string | null = () => null;
export function setRulesVersionSource(fn: () => string | null): void { rulesVersionNow = fn; }
/** The rule set or a suppression changed: rule suggestions may now be outdated, so redraw their markers. */
export function aiRulesChanged(): void { if (loaded) void refreshMarkers(); }

async function refreshMarkers(): Promise<void> {
  const s = await loadSettings();
  setAiMarkers([...entries.values()], { ...meta, rulesVersion: rulesVersionNow() }, s.aiShowLow);
  await syncMarkers();
}

/** What the rule-set replacement needs to know about stored AI results. */
export function aiBriefs(): AiBrief[] {
  load();
  return [...entries.values()].map((e) => ({ guidelineVersion: e.guidelineVersion, kind: e.outcome.kind, decision: e.decision }));
}

export function sendAi(): void {
  load();
  post({ type: "AI_DATA", entries: [...entries.values()], guidelineVersion: meta.guidelineVersion });
  void refreshMarkers();
}

export function saveAi(incoming: AiEntry[], guidelineVersion: string | null): void {
  load();
  for (const e of incoming) { entries.delete(e.nodeId); entries.set(e.nodeId, e); } // newest last: eviction drops the oldest
  if (guidelineVersion !== null) meta = { guidelineVersion };
  evict(entries);
  changed();
}

export function setAiDecision(nodeId: string, decision: AiDecision): void {
  load();
  const e = entries.get(nodeId);
  if (!e) return;
  entries.set(nodeId, { ...e, decision });
  changed();
}

export function clearAi(): void {
  load();
  entries.clear();
  meta = { guidelineVersion: null };
  changed();
  post({ type: "AI_DATA", entries: [], guidelineVersion: null });
}

/** Settings changed (Show low confidence): redraw the AI markers. */
export function aiSettingsChanged(): void {
  if (loaded) void refreshMarkers();
}
