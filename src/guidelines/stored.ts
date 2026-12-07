import { normText } from "./hash.ts";
import type { Rule } from "./rules.ts";

// The rule set as the plugin stores it, and the comparison of two of them. Pure and small: the plugin sandbox imports this.

export interface StoredRule { id: string; kind: Rule["kind"]; trigger: string; replacement: string | null; caseSensitive: boolean; wholeWord: boolean; confidence: Rule["confidence"]; file: string; section: string[]; line: number }
/**
 * A rule the analyzer found in prose and proposes. It is NOT a rule until a person accepts it: "replacement: null" means
 * the sentence says what to avoid but not what to write instead, so the person has to type it.
 */
export interface Proposal { id: string; kind: "replace" | "capitalize"; trigger: string; replacement: string | null; file: string; section: string[]; line: number; reason: string; text: string }
export interface StoredRules { convention: string; guidelineVersion: string; rules: StoredRule[] }

export interface BaselineDiff {
  added: StoredRule[]; removed: StoredRule[];
  /** Same behaviour, different id: suppressions of the old id no longer apply to it. */
  idChanged: { before: StoredRule; after: StoredRule }[];
  /** Same id, different behaviour. */
  behaviorChanged: { before: StoredRule; after: StoredRule }[];
  versionChanged: boolean;
}

const behavior = (r: StoredRule): string => JSON.stringify([r.kind, r.caseSensitive ? r.trigger : normText(r.trigger), r.replacement, r.caseSensitive, r.wholeWord, r.confidence]);

export function compareBaseline(prev: StoredRules, next: StoredRules): BaselineDiff {
  const pById = new Map(prev.rules.map((r) => [r.id, r])), nById = new Map(next.rules.map((r) => [r.id, r]));
  const added = next.rules.filter((r) => !pById.has(r.id)), removed = prev.rules.filter((r) => !nById.has(r.id));
  const idChanged: BaselineDiff["idChanged"] = [];
  const left = [...removed];
  const stillAdded: StoredRule[] = [];
  for (const a of added) {
    const i = left.findIndex((r) => behavior(r) === behavior(a));
    if (i >= 0) { idChanged.push({ before: left[i]!, after: a }); left.splice(i, 1); } else stillAdded.push(a);
  }
  const behaviorChanged = next.rules.flatMap((n) => { const p = pById.get(n.id); return p && behavior(p) !== behavior(n) ? [{ before: p, after: n }] : []; });
  return { added: stillAdded, removed: left, idChanged, behaviorChanged, versionChanged: prev.guidelineVersion !== next.guidelineVersion };
}


/** Small enough to post between the UI and the sandbox and to keep next to the rules: no per-unit detail. */
export interface RuleSetSummary {
  convention: string;
  guidelineVersion: string;
  files: number;
  units: number;
  rules: number;
  /** Valid rules left out because a validation error points at them (they would give wrong suggestions). */
  excluded?: number;
  referenceRows: number;
  metrics: Record<"structured" | "candidates" | "judgment" | "invalid" | "unknown", { count: number; percent: number | null }> & { ruleHealth: { count: number; percent: number | null; attempted: number } };
  errors: number;
  warnings: number;
  skipped: { name: string; reason: string }[];
}
