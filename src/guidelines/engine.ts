import { AI_SCHEMA, type ReviewItem, type ReviewRequest } from "../shared/aiContract.ts";
import type { ReviewProvider } from "../shared/aiRunner.ts";
import type { StoredRule, StoredRules } from "./analyze.ts";
import { ruleRegex } from "./match.ts";

// Applies a stored rule set (provisional-v0) to a piece of copy. Pure: no DOM, no Figma, no network. It answers the
// same contract as any other review provider, so the runner, cache, markers and states need no special case.
// Only rules that were written down as rules run here. Prose is never turned into a rule.

type Conf = "high" | "medium" | "low";
const RANK: Record<Conf, number> = { low: 0, medium: 1, high: 2 };

interface Edit { start: number; end: number; text: string; rule: StoredRule }

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** "Log in" typed as "Log in" → "Sign in"; typed at the start of a sentence as "log in" → "sign in" keeps its own casing. */
function carryCase(found: string, replacement: string): string {
  if (/^\p{Lu}/u.test(found) && /^\p{Ll}/u.test(replacement) && !/^\p{Lu}{2}/u.test(found)) return upper(replacement);
  if (/^\p{Ll}/u.test(found) && /^\p{Lu}/u.test(replacement) && !/^\p{Lu}{2}/u.test(replacement) && !/\p{Lu}/u.test(replacement.slice(1))) return lowerFirst(replacement);
  return replacement;
}

function editsFor(copy: string, rule: StoredRule): Edit[] {
  const re = ruleRegex(rule);
  if (!re) return [];
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  const out: Edit[] = [];
  for (const m of copy.matchAll(g)) {
    if (m[0] === "") continue;
    const start = m.index!, end = start + m[0].length;
    switch (rule.kind) {
      case "replace":
        out.push({ start, end, text: rule.caseSensitive ? rule.replacement ?? "" : carryCase(m[0], rule.replacement ?? ""), rule }); break;
      case "capitalize":
        if (m[0] !== rule.replacement) out.push({ start, end, text: rule.replacement ?? m[0], rule });
        break;
      case "remove": {
        // Take one neighbouring space with the phrase so no double spaces remain.
        const before = copy[start - 1] === " " ? 1 : 0, after = before === 0 && copy[end] === " " ? 1 : 0;
        out.push({ start: start - before, end: end + after, text: "", rule });
        break;
      }
      case "acronym": {
        // Only when the acronym stands alone: the spelled-out form (or "Full term (ACR)") is not already there.
        const expansion = (rule.replacement ?? "").replace(/\s*\([^)]*\)\s*$/, "");
        if (new RegExp(`${expansion.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(copy)) break;
        if (/^\s*\(/.test(copy.slice(end))) break; // already "(ACR)"
        out.push({ start, end, text: rule.replacement ?? m[0], rule });
        return out; // first use only
      }
      case "regex":
        out.push({ start, end, text: m[0].replace(new RegExp(re.source, re.flags.replace("g", "")), rule.replacement ?? ""), rule }); break;
    }
  }
  return out;
}

export interface RuleHit { suggestion: string; rules: StoredRule[]; confidence: Conf }

/**
 * The suggestion for one string, or null. Edits that overlap are ambiguous: the engine gives no recommendation rather
 * than choose. Rules run once, in one pass, so one rule's output never triggers another.
 */
export function applyRules(copy: string, rules: readonly StoredRule[]): RuleHit | null {
  const edits = rules.flatMap((r) => editsFor(copy, r)).sort((a, b) => a.start - b.start || b.end - a.end);
  if (edits.length === 0) return null;
  for (let i = 1; i < edits.length; i++) {
    const p = edits[i - 1]!, c = edits[i]!;
    if (c.start < p.end) {
      if (c.start === p.start && c.end === p.end && c.text === p.text) { edits.splice(i, 1); i--; continue; } // same fix from two rules
      return null; // conflicting or overlapping fixes
    }
  }
  let out = copy;
  for (const e of [...edits].reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  out = out.replace(/ {2,}/g, " ").replace(/\s+([.,;:!?])/g, "$1").trim();
  if (rules.length && edits.some((e) => e.rule.kind === "remove") && out) out = upper(out); // a removed lead-in leaves a sentence start
  if (out === copy || out === "") return null;
  const used = [...new Map(edits.map((e) => [e.rule.id, e.rule])).values()];
  const confidence = used.reduce<Conf>((c, r) => RANK[r.confidence] < RANK[c] ? r.confidence : c, "high");
  return { suggestion: out, rules: used, confidence };
}

const label = (r: StoredRule) => r.replacement === null ? `remove “${r.trigger}”` : `“${r.trigger}” → “${r.replacement}”`;

/** The built-in provider for "Local guideline rules". Answers the review contract; the plugin validates it like any other. */
export function rulesProvider(set: Pick<StoredRules, "rules" | "guidelineVersion">): ReviewProvider {
  return {
    async review(req: ReviewRequest): Promise<unknown> {
      const results = req.items.map((it: ReviewItem) => {
        if (it.copy.trim() === "") return { id: it.id, status: "no_suggestion" };
        const hit = applyRules(it.copy, set.rules);
        if (!hit) return { id: it.id, status: "no_suggestion" };
        const guidance = [...new Map(hit.rules.map((r) => [`${r.file}\u0000${r.section.join(" › ")}`, { file: r.file, ...(r.section.length ? { section: r.section.join(" › ") } : {}) }])).values()];
        return { id: it.id, status: "suggestion", suggestion: hit.suggestion, ruleIds: hit.rules.map((r) => r.id), reason: `Guideline rule: ${hit.rules.slice(0, 3).map(label).join("; ")}${hit.rules.length > 3 ? ` and ${hit.rules.length - 3} more` : ""}.`, guidance, confidence: hit.confidence };
      });
      return { schema: AI_SCHEMA, requestId: req.requestId, guidelineVersion: set.guidelineVersion, results };
    },
  };
}
