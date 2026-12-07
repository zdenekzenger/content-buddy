import type { Analysis } from "./analyze.ts";
import { normText } from "./hash.ts";
import { ruleId } from "./rules.ts";
import type { Proposal, StoredRule } from "./stored.ts";

export const PROPOSALS_PENDING_MAX = 60;

/** Wording a literal match cannot stand for: patterns, slashes, digits, a qualifier in parentheses, or something too short to be safe. */
const unusable = (x: string): boolean => x.trim().length < 2 || /\S\/\S/.test(x) || /\d/.test(x) || /\(/.test(x) || x.length > 80;

/**
 * Rules the analyzer proposes from prose, for a person to accept or ignore. Nothing here is executed. A proposal is left
 * out when a rule for the same wording already exists, or when the wording cannot be matched literally.
 */
export function proposalsFrom(a: Analysis, existing: readonly Pick<StoredRule, "trigger">[], skipIds: ReadonlySet<string> = new Set()): Proposal[] {
  const have = new Set(existing.map((r) => normText(r.trigger)));
  const out = new Map<string, Proposal>();
  for (const u of a.units) {
    if (u.cls !== "candidate" || !u.proposal) continue;
    const { kind, trigger, replacement } = u.proposal;
    const t = trigger.trim(), r = replacement === null ? null : replacement.trim();
    if (unusable(t) || (r !== null && unusable(r)) || have.has(normText(t))) continue;
    if (kind === "replace" && r !== null && r === t) continue;
    const id = ruleId(u.file, u.section, t);
    if (skipIds.has(id) || out.has(id)) continue;
    out.set(id, { id, kind, trigger: t, replacement: r, file: u.file, section: u.section, line: u.line, reason: u.reason, text: u.text.length > 240 ? u.text.slice(0, 239) + "…" : u.text });
    if (out.size >= PROPOSALS_PENDING_MAX) break;
  }
  return [...out.values()];
}

/** The rule a proposal becomes once accepted. Medium confidence: a person approved it, but it began as prose. */
export function proposalToRule(p: Proposal, replacement: string | null = p.replacement): StoredRule | null {
  const r = replacement === null ? null : replacement.trim();
  if (p.kind === "capitalize") return { id: p.id, kind: "capitalize", trigger: p.trigger, replacement: p.trigger, caseSensitive: false, wholeWord: true, confidence: "medium", file: p.file, section: p.section, line: p.line };
  if (!r || unusable(r) || r === p.trigger) return null; // a replacement is required
  return { id: p.id, kind: "replace", trigger: p.trigger, replacement: r, caseSensitive: false, wholeWord: true, confidence: "medium", file: p.file, section: p.section, line: p.line };
}
