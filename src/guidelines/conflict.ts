import type { AiOutcome } from "../shared/aiContract.ts";
import { applyRules } from "./engine.ts";
import type { StoredRule } from "./stored.ts";

const LOWER = { high: "medium", medium: "low", low: "low" } as const;

/**
 * Checks an AI suggestion against the local rules. If a rule would still change the AI's own text, the suggestion is
 * kept as written but flagged and its confidence lowered one step. The text is never rewritten. Re-running on an
 * already flagged outcome starts from the confidence it had before it was flagged.
 */
export function flagRuleConflict(o: AiOutcome, rules: readonly StoredRule[]): AiOutcome {
  if (o.kind !== "suggestion") return o;
  const { ruleConflict: prev, ...rest } = o;
  const base = prev ? { ...rest, confidence: prev.originalConfidence } : rest;
  const hit = rules.length ? applyRules(o.suggestion, rules) : null;
  if (!hit) return base;
  return { ...base, confidence: LOWER[base.confidence], ruleConflict: { suggestion: hit.suggestion, ruleIds: hit.rules.map((r) => r.id).slice(0, 10), originalConfidence: base.confidence } };
}
