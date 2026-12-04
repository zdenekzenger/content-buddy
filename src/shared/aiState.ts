import { cacheKey, hashText, toReviewItem, type AiOutcome, type ReviewItem } from "./aiContract.ts";
import type { DiscoveredText } from "./types.ts";

// AI state is its own thing: it never reads or writes a review status (status.ts). An AI suggestion is a draft that
// becomes a Proposed change only when a person uses it.

/** What the person did with a suggestion. Only meaningful for outcome.kind === "suggestion". */
export type AiDecision = "active" | "dismissed" | "used";

export interface AiEntry {
  nodeId: string;
  /** Hash of the copy that was analysed: a different current text makes the entry outdated. */
  textHash: string;
  /** Copy + context + guideline version: the cache key. */
  cacheKey: string;
  guidelineVersion: string | null;
  at: string;
  outcome: AiOutcome;
  decision: AiDecision;
  /** Absent = the content review service (AI). "rules" = a local guideline rule. Decides the wording shown to the person. */
  source?: "rules";
}

export interface AiMeta {
  /** Newest guideline version the content review service reported. Its entries from another version are outdated. */
  guidelineVersion: string | null;
  /**
   * The version of the stored guideline rule set right now (with its suppressions), or null when none is stored.
   * Entries made by a local rule are judged against this, not against the service's version. Absent = not tracked.
   */
  rulesVersion?: string | null;
}

/** What the UI shows for one item. */
export type AiView =
  | "none"          // never analysed
  | "suggestion"    // a usable suggestion
  | "no_suggestion" // analysed; the service had nothing to suggest
  | "failed"        // the service could not review it (retryable)
  | "outdated"      // the copy or the guidelines changed since it was analysed
  | "dismissed"
  | "used"
  | "low";          // low confidence, hidden unless the setting is on

export function aiView(e: AiEntry | undefined, d: Pick<DiscoveredText, "text">, meta: AiMeta, showLow: boolean): AiView {
  if (!e) return "none";
  if (e.outcome.kind === "failed") return "failed";
  // A suggestion that was used (or whose wording the design now shows) stays "used": applying it changes the copy, which is not "outdated".
  if (e.outcome.kind === "suggestion" && (e.decision === "used" || d.text === e.outcome.suggestion)) return "used";
  const want = e.source === "rules" && meta.rulesVersion !== undefined ? (meta.rulesVersion ?? "none") : meta.guidelineVersion;
  const outdated = e.textHash !== hashText(d.text) || (want !== null && e.guidelineVersion !== want);
  if (outdated) return "outdated";
  if (e.outcome.kind === "none") return "no_suggestion";
  if (e.decision === "dismissed") return "dismissed";
  if (e.outcome.confidence === "low" && !showLow) return "low";
  return "suggestion";
}

/** The same rule from the sandbox, which knows the live text but not a DiscoveredText. */
export const aiActive = (e: AiEntry, text: string, meta: AiMeta, showLow: boolean): boolean => aiView(e, { text }, meta, showLow) === "suggestion";

export interface AiCounts { suggestions: number; outdated: number; failed: number; analysed: number; unanalysed: number }

export function aiCounts(items: readonly DiscoveredText[], entries: ReadonlyMap<string, AiEntry>, meta: AiMeta, showLow: boolean): AiCounts {
  const c: AiCounts = { suggestions: 0, outdated: 0, failed: 0, analysed: 0, unanalysed: 0 };
  for (const d of items) {
    const v = aiView(entries.get(d.nodeId), d, meta, showLow);
    if (v === "suggestion") c.suggestions++;
    else if (v === "outdated") c.outdated++;
    else if (v === "failed") c.failed++;
    if (v === "none" || v === "outdated" || v === "failed") c.unanalysed++; else c.analysed++;
  }
  return c;
}

export interface RunPlan {
  /** One representative per distinct (copy, context): what is actually sent. */
  send: ReviewItem[];
  /** Representative id -> every item that shares its answer. */
  targets: Map<string, DiscoveredText[]>;
  /** Items answered from an earlier result without asking the service. */
  reused: { d: DiscoveredText; from: AiEntry }[];
}

/**
 * Decide what really has to be sent. An item is skipped when an entry for the same copy + context + guideline version
 * exists (its own, or another layer's with identical text). Failed entries are never cached. `force` ignores the cache.
 */
export function planRun(list: readonly DiscoveredText[], entries: ReadonlyMap<string, AiEntry>, meta: AiMeta, force = false): RunPlan {
  const byKey = new Map<string, AiEntry>();
  if (!force) for (const e of entries.values()) if (e.outcome.kind !== "failed" && (meta.guidelineVersion === null || e.guidelineVersion === meta.guidelineVersion)) byKey.set(e.cacheKey, e);
  const plan: RunPlan = { send: [], targets: new Map(), reused: [] };
  const rep = new Map<string, string>(); // cache key -> representative id
  for (const d of list) {
    if (d.text.trim() === "") continue; // nothing to review
    const item = toReviewItem(d);
    const key = cacheKey(item, meta.guidelineVersion);
    const hit = byKey.get(key);
    if (hit && hit.textHash === hashText(d.text)) { plan.reused.push({ d, from: hit }); continue; }
    const r = rep.get(key);
    if (r) { plan.targets.get(r)!.push(d); continue; }
    rep.set(key, d.nodeId);
    plan.send.push(item);
    plan.targets.set(d.nodeId, [d]);
  }
  return plan;
}

/**
 * Valid results of the content review service, by cache key: the answers an "both" run may reuse instead of asking
 * again. Failed results and results of local rules are never in it.
 */
export function serviceCache(entries: ReadonlyMap<string, AiEntry>, meta: AiMeta): Map<string, AiEntry> {
  const out = new Map<string, AiEntry>();
  for (const e of entries.values()) {
    if (e.source === "rules" || e.outcome.kind === "failed") continue;
    if (meta.guidelineVersion !== null && e.guidelineVersion !== meta.guidelineVersion) continue;
    out.set(e.cacheKey, e);
  }
  return out;
}

/** A new result may replace what is stored for an item, except a suggestion the person already used. */
export const canReplace = (existing: AiEntry | undefined): boolean => !existing || existing.decision !== "used";

export function makeEntry(d: DiscoveredText, outcome: AiOutcome, guidelineVersion: string | null, now: string, source?: "rules"): AiEntry {
  return { nodeId: d.nodeId, textHash: hashText(d.text), cacheKey: cacheKey(toReviewItem(d), guidelineVersion), guidelineVersion, at: now, outcome, decision: "active", ...(source ? { source } : {}) };
}

/* ───────────── persistence format: chunked JSON so no plugin-data entry nears the 100 kB limit ───────────── */

export const AI_CHUNK_CHARS = 40_000;
export const AI_MAX_ENTRIES = 3000;

export function packEntries(entries: readonly AiEntry[]): string[] {
  const chunks: string[] = [];
  let cur: string[] = [], len = 2;
  for (const e of entries) {
    const s = JSON.stringify(e);
    if (cur.length > 0 && len + s.length + 1 > AI_CHUNK_CHARS) { chunks.push(`[${cur.join(",")}]`); cur = []; len = 2; }
    cur.push(s); len += s.length + 1;
  }
  if (cur.length) chunks.push(`[${cur.join(",")}]`);
  return chunks;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseOutcome(o: unknown): AiOutcome | null {
  if (!isObj(o)) return null;
  if (o.kind === "none") return { kind: "none" };
  if (o.kind === "failed") return typeof o.error === "string" ? { kind: "failed", error: o.error } : null;
  if (o.kind === "suggestion" && typeof o.suggestion === "string" && typeof o.reason === "string" && Array.isArray(o.guidance) && o.guidance.length > 0) {
    const guidance = o.guidance.filter((g): g is { file: string; section?: string } => isObj(g) && typeof g.file === "string").map((g) => ({ file: g.file, ...(typeof g.section === "string" ? { section: g.section } : {}) }));
    if (guidance.length === 0) return null;
    const ruleIds = Array.isArray(o.ruleIds) ? o.ruleIds.filter((x): x is string => typeof x === "string") : [];
    const c = isObj(o.ruleConflict) ? o.ruleConflict : null;
    const oc = c && (c.originalConfidence === "high" || c.originalConfidence === "medium" || c.originalConfidence === "low") ? (c.originalConfidence as "high" | "medium" | "low") : null;
    const rc = c && oc && typeof c.suggestion === "string" && Array.isArray(c.ruleIds) ? { suggestion: c.suggestion, ruleIds: c.ruleIds.filter((x): x is string => typeof x === "string").slice(0, 10), originalConfidence: oc } : null;
    return { kind: "suggestion", suggestion: o.suggestion, reason: o.reason, guidance, confidence: o.confidence === "high" || o.confidence === "low" ? o.confidence : "medium", ...(ruleIds.length ? { ruleIds } : {}), ...(rc ? { ruleConflict: rc } : {}) };
  }
  return null;
}

/** Defensive: a damaged chunk loses its entries (they are only a cache of what the service said), never the plugin. */
export function unpackChunk(json: string): AiEntry[] {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(v)) return [];
  const out: AiEntry[] = [];
  for (const e of v) {
    if (!isObj(e) || typeof e.nodeId !== "string" || typeof e.textHash !== "string" || typeof e.cacheKey !== "string") continue;
    const outcome = parseOutcome(e.outcome);
    if (!outcome) continue;
    out.push({
      nodeId: e.nodeId, textHash: e.textHash, cacheKey: e.cacheKey,
      guidelineVersion: typeof e.guidelineVersion === "string" ? e.guidelineVersion : null,
      at: typeof e.at === "string" ? e.at : "",
      outcome,
      decision: e.decision === "dismissed" || e.decision === "used" ? e.decision : "active",
      ...(e.source === "rules" ? { source: "rules" as const } : {}),
    });
  }
  return out;
}

/** Keep the store bounded: drop the oldest entries that are not an open suggestion first. */
export function evict(map: Map<string, AiEntry>, max = AI_MAX_ENTRIES): void {
  if (map.size <= max) return;
  const open = (e: AiEntry) => e.outcome.kind === "suggestion" && e.decision === "active";
  for (const [k, e] of map) { if (map.size <= max) return; if (!open(e)) map.delete(k); }
  for (const k of map.keys()) { if (map.size <= max) return; map.delete(k); }
}
