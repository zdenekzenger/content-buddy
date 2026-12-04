import { hash64 } from "../guidelines/hash.ts";
import { compareBaseline, type RuleSetSummary, type StoredRule, type StoredRules } from "../guidelines/stored.ts";

// The guideline rule set the plugin keeps in the Figma file, and the rules for replacing it. Pure: the sandbox does the
// reading and writing (src/sandbox/rules.ts). Suppressions are stored apart from the rules and name rule ids, so a new
// upload never silently deletes a person's decision.

export const RULES_CHUNK_CHARS = 40_000;
export const RULES_MAX = 5000;
export const SUPPRESSIONS_MAX = 2000;

export interface Suppression { ruleId: string; at: string; by: string | null }
export interface RuleSetMeta { convention: string; guidelineVersion: string; at: string; by: string | null; summary: RuleSetSummary | null }

/** What the sandbox hands the UI: everything about the stored rule set. */
export interface RuleSetState { stored: StoredRules | null; meta: RuleSetMeta | null; suppressions: Suppression[] }
export const EMPTY_RULESET: RuleSetState = { stored: null, meta: null, suppressions: [] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const KINDS = ["replace", "remove", "capitalize", "acronym", "regex"];
const CONF = ["high", "medium", "low"];

/** Chunked JSON so no plugin-data entry nears the 100 kB limit. Null = too many rules to store. */
export function packRules(rules: readonly StoredRule[]): string[] | null {
  if (rules.length > RULES_MAX) return null;
  const chunks: string[] = [];
  let cur: string[] = [], len = 2;
  for (const r of rules) {
    const s = JSON.stringify(r);
    if (cur.length > 0 && len + s.length + 1 > RULES_CHUNK_CHARS) { chunks.push(`[${cur.join(",")}]`); cur = []; len = 2; }
    cur.push(s); len += s.length + 1;
  }
  if (cur.length) chunks.push(`[${cur.join(",")}]`);
  return chunks;
}

/** Defensive: a damaged chunk loses its rules (the guideline zip is the source of truth), never the plugin. */
export function unpackRules(chunks: readonly string[]): StoredRule[] {
  const out: StoredRule[] = [];
  for (const c of chunks) {
    let v: unknown;
    try { v = JSON.parse(c); } catch { continue; }
    if (!Array.isArray(v)) continue;
    for (const r of v) {
      if (!isObj(r) || typeof r.id !== "string" || typeof r.trigger !== "string" || !KINDS.includes(r.kind as string) || !CONF.includes(r.confidence as string)) continue;
      if (r.replacement !== null && typeof r.replacement !== "string") continue;
      out.push({
        id: r.id, kind: r.kind as StoredRule["kind"], trigger: r.trigger, replacement: r.replacement as string | null,
        caseSensitive: r.caseSensitive === true, wholeWord: r.wholeWord !== false, confidence: r.confidence as StoredRule["confidence"],
        file: typeof r.file === "string" ? r.file : "", section: Array.isArray(r.section) ? r.section.filter((x): x is string => typeof x === "string") : [], line: typeof r.line === "number" ? r.line : 0,
      });
    }
  }
  return out;
}

export function parseMeta(json: string): RuleSetMeta | null {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return null; }
  if (!isObj(v) || typeof v.guidelineVersion !== "string" || typeof v.convention !== "string") return null;
  return { convention: v.convention, guidelineVersion: v.guidelineVersion, at: typeof v.at === "string" ? v.at : "", by: typeof v.by === "string" ? v.by : null, summary: isObj(v.summary) ? (v.summary as unknown as RuleSetSummary) : null };
}

export function parseSuppressions(json: string): Suppression[] {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(v)) return [];
  return v.flatMap((s): Suppression[] => isObj(s) && typeof s.ruleId === "string" ? [{ ruleId: s.ruleId, at: typeof s.at === "string" ? s.at : "", by: typeof s.by === "string" ? s.by : null }] : []).slice(0, SUPPRESSIONS_MAX);
}

/** Rules the engine may run: everything not suppressed. */
export const activeRules = (stored: StoredRules | null, suppressions: readonly Suppression[]): StoredRule[] => {
  if (!stored) return [];
  const off = new Set(suppressions.map((s) => s.ruleId));
  return stored.rules.filter((r) => !off.has(r.id));
};

/** What a stored AI result needs to be judged by a replacement. Structural, so this file does not depend on aiState. */
export interface AiBrief { guidelineVersion: string | null; kind: "suggestion" | "none" | "failed"; decision: "active" | "dismissed" | "used" }

export interface ReplaceImpact {
  sameVersion: boolean;
  /** Open suggestions made under the current version: they become outdated. */
  openSuggestions: number;
  /** Dismissed suggestions made under the current version: the dismissal no longer applies. */
  dismissed: number;
  /** Suppressions whose rule is not in the new set. */
  orphanedSuppressions: number;
  /** Of those, rules that only changed id (a renamed or moved section): the same rule exists under a new id. */
  renamed: number;
  added: number; removed: number; changed: number;
  needsConfirm: boolean;
}

/**
 * What replacing the rule set does to work already done. A confirmation is needed only when the new version would
 * invalidate suggestions, dismissals or suppressions; the first upload, or one with the same version, never asks.
 */
export function replaceImpact(prev: StoredRules | null, next: StoredRules, ai: readonly AiBrief[], suppressions: readonly Suppression[]): ReplaceImpact {
  if (!prev) return { sameVersion: false, openSuggestions: 0, dismissed: 0, orphanedSuppressions: 0, renamed: 0, added: next.rules.length, removed: 0, changed: 0, needsConfirm: false };
  const diff = compareBaseline(prev, next);
  const sameVersion = prev.guidelineVersion === next.guidelineVersion;
  const nextIds = new Set(next.rules.map((r) => r.id));
  const renamedFrom = new Set(diff.idChanged.map((c) => c.before.id));
  const orphaned = suppressions.filter((s) => !nextIds.has(s.ruleId));
  // Results are stamped with the effective version: the guideline version, plus "~mark" when some rules are suppressed.
  const ofPrev = (v: string | null) => v === prev.guidelineVersion || (v !== null && v.startsWith(`${prev.guidelineVersion}~`));
  const mine = ai.filter((e) => e.kind === "suggestion" && ofPrev(e.guidelineVersion));
  const openSuggestions = sameVersion ? 0 : mine.filter((e) => e.decision === "active").length;
  const dismissed = sameVersion ? 0 : mine.filter((e) => e.decision === "dismissed").length;
  const orphanedSuppressions = orphaned.length;
  return {
    sameVersion, openSuggestions, dismissed, orphanedSuppressions,
    renamed: orphaned.filter((s) => renamedFrom.has(s.ruleId)).length,
    added: diff.added.length, removed: diff.removed.length, changed: diff.behaviorChanged.length,
    needsConfirm: openSuggestions + dismissed + orphanedSuppressions > 0,
  };
}

/**
 * The version suggestions are stamped with. It is the guideline version, plus a short mark of which rules are suppressed:
 * suppressing or restoring a rule changes what the engine says, so earlier results must read as outdated.
 */
export function effectiveVersion(stored: StoredRules, suppressions: readonly Suppression[]): string {
  const live = new Set(stored.rules.map((r) => r.id));
  const ids = suppressions.map((s) => s.ruleId).filter((id) => live.has(id)).sort();
  return ids.length === 0 ? stored.guidelineVersion : `${stored.guidelineVersion}~${hash64(ids.join("|")).slice(0, 6)}`;
}
