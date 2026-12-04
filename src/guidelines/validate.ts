import { normText } from "./hash.ts";
import { ruleRegex } from "./match.ts";
import type { Rule } from "./rules.ts";

export type FindingKind = "duplicate" | "conflict" | "overlap" | "self-trigger" | "chain" | "broad" | "regex-risk" | "capitalization" | "id-collision" | "id-fragile";
export interface Finding {
  kind: FindingKind;
  severity: "error" | "warn";
  message: string;
  ruleIds: string[];
  where: { file: string; line: number }[];
}

const COMMON = new Set("a an the to of in on at by for from with and or but not no is are was were be been it its this that these those you your we our us i me my he she they them his her their as if so do does did can will would should could may might have has had get got".split(" "));
/** Typical UI strings: a rule that matches a large share of these is too broad to be trusted. */
const PROBES = ["Save", "Cancel", "Submit request", "Your changes have been saved", "Sign in", "Sign out", "Delete this item?", "Enter your email address", "No results found", "Something went wrong. Try again.", "Due on Dec 4, 2026", "Select an option", "Add employee", "Learn more", "Back to home", "Your request has been submitted", "Welcome back", "Continue", "Search", "Settings"];

const where = (r: Rule) => ({ file: r.source.file, line: r.source.line });
const label = (r: Rule) => `“${r.trigger}”${r.replacement ? ` → “${r.replacement}”` : " (remove)"}`;
const at = (r: Rule) => `${r.source.file}:${r.source.line}`;
const outcome = (r: Rule) => `${r.kind}:${r.replacement ?? ""}`;

export function validateRules(rules: readonly Rule[]): Finding[] {
  const out: Finding[] = [];
  const add = (f: Finding) => out.push(f);
  const lit = (r: Rule) => r.kind !== "regex";

  // Duplicates, conflicts and id collisions: group by the thing a rule is triggered by.
  const byTrigger = new Map<string, Rule[]>();
  for (const r of rules) { if (!lit(r)) continue; const k = normText(r.trigger); (byTrigger.get(k) ?? byTrigger.set(k, []).get(k)!).push(r); }
  for (const [trig, list] of byTrigger) {
    if (list.length < 2) continue;
    const first = list[0]!;
    for (const r of list.slice(1)) {
      if (outcome(r) === outcome(first) && r.caseSensitive === first.caseSensitive) add({ kind: "duplicate", severity: "warn", message: `${label(r)} at ${at(r)} repeats the rule at ${at(first)}.`, ruleIds: [first.id, r.id], where: [where(first), where(r)] });
    }
    const outcomes = new Map<string, Rule>();
    for (const r of list) if (!outcomes.has(outcome(r))) outcomes.set(outcome(r), r);
    if (outcomes.size > 1) {
      const rs = [...outcomes.values()];
      add({ kind: "conflict", severity: "error", message: `“${trig}” is handled differently: ${rs.map((r) => `${label(r)} (${at(r)})`).join(" vs ")}. The plugin would not apply either silently.`, ruleIds: rs.map((r) => r.id), where: rs.map(where) });
    }
  }
  const byId = new Map<string, Rule[]>();
  for (const r of rules) (byId.get(r.id) ?? byId.set(r.id, []).get(r.id)!).push(r);
  for (const [id, list] of byId) {
    if (list.length < 2) continue;
    const kinds = new Set(list.map(outcome));
    if (kinds.size > 1 && new Set(list.map((r) => normText(r.trigger))).size === 1 && !out.some((f) => f.kind === "conflict" && f.ruleIds.includes(id)))
      add({ kind: "id-collision", severity: "warn", message: `${list.length} different rules share the id “${id}” (same file, section and trigger). Suppressing one would suppress all.`, ruleIds: [id], where: list.map(where) });
  }

  // Overlapping triggers (one phrase contains another): precedence decides, so say so.
  const lits = rules.filter((r) => lit(r) && r.kind !== "acronym");
  for (const a of lits) for (const b of lits) {
    const A = normText(a.trigger), B = normText(b.trigger);
    if (a === b || A === B || A.length <= B.length) continue;
    const re = ruleRegex({ kind: "replace", trigger: b.trigger, caseSensitive: false, wholeWord: true });
    if (re && re.test(a.trigger) && outcome(a) !== outcome(b))
      add({ kind: "overlap", severity: "warn", message: `“${a.trigger}” (${at(a)}) contains “${b.trigger}” (${at(b)}). Both can match one string: the more specific rule wins and the other is skipped for that text.`, ruleIds: [a.id, b.id], where: [where(a), where(b)] });
  }

  for (const r of rules) {
    const re = ruleRegex(r);
    if (!re) continue;
    // Self-triggering: applying the rule produces text the rule matches again.
    if (r.replacement !== null && (r.kind === "replace" || r.kind === "regex") && re.test(r.replacement))
      add({ kind: "self-trigger", severity: "error", message: `${label(r)} at ${at(r)}: the replacement still contains the trigger, so applying the rule again would match its own output.${r.replacement !== null && normText(r.replacement) === normText(r.trigger) ? " It only changes capitalization: use a capitalization table instead." : ""}`, ruleIds: [r.id], where: [where(r)] });
    // Too broad.
    if (r.kind === "regex") {
      if (re.test("")) add({ kind: "broad", severity: "error", message: `The pattern at ${at(r)} matches empty text, so it matches everything.`, ruleIds: [r.id], where: [where(r)] });
      else if (PROBES.filter((p) => re.test(p)).length >= PROBES.length * 0.3) add({ kind: "broad", severity: "warn", message: `The pattern at ${at(r)} matches ${PROBES.filter((p) => re.test(p)).length} of ${PROBES.length} typical UI strings: it is very broad.`, ruleIds: [r.id], where: [where(r)] });
      if (/\([^)]*[+*][^)]*\)[+*{]/.test(r.trigger)) add({ kind: "regex-risk", severity: "warn", message: `The pattern at ${at(r)} has a repeated group inside a repeat, which can be very slow on some text.`, ruleIds: [r.id], where: [where(r)] });
    } else {
      const words = r.trigger.trim().split(/\s+/);
      if (words.length === 1 && (COMMON.has(normText(r.trigger)) || r.trigger.length <= 2) && r.kind !== "acronym")
        add({ kind: "broad", severity: "warn", message: `“${r.trigger}” at ${at(r)} is a single very common word: it would match in almost any sentence.`, ruleIds: [r.id], where: [where(r)] });
    }
    // An id built from nothing stable.
    if (!r.source.explicitId && r.source.section.length === 0)
      add({ kind: "id-fragile", severity: "warn", message: `The rule at ${at(r)} sits above any heading, so its id depends only on the file name and trigger. Put it under a heading.`, ruleIds: [r.id], where: [where(r)] });
  }

  // Chains: one rule's output triggers another (a loop when it goes both ways).
  const subs = rules.filter((r) => r.kind === "replace" && r.replacement !== null);
  for (const a of subs) for (const b of rules) {
    if (a === b || b.kind === "acronym" || b.kind === "capitalize") continue;
    const re = ruleRegex(b);
    if (!re || re.test("") || !re.test(a.replacement!) || (b.kind !== "regex" && normText(a.trigger) === normText(b.trigger))) continue;
    const back = b.replacement !== null && ruleRegex(a)?.test(b.replacement);
    if (a.id > b.id && back) continue; // report a cycle once
    add({ kind: "chain", severity: back ? "error" : "warn", message: back ? `${label(a)} (${at(a)}) and ${label(b)} (${at(b)}) undo each other.` : `The output of ${label(a)} (${at(a)}) is matched by ${label(b)} (${at(b)}): the result depends on the order they run in.`, ruleIds: [a.id, b.id], where: [where(a), where(b)] });
  }

  // Capitalization inconsistencies: the same wording written with different casing in different rules.
  const forms = new Map<string, Map<string, Rule>>();
  for (const r of rules) {
    if (r.replacement === null || r.kind === "regex") continue;
    const k = normText(r.replacement);
    const m = forms.get(k) ?? forms.set(k, new Map()).get(k)!;
    if (!m.has(r.replacement)) m.set(r.replacement, r);
  }
  for (const m of forms.values()) if (m.size > 1) {
    const rs = [...m.values()];
    add({ kind: "capitalization", severity: "warn", message: `The same wording is capitalized differently: ${rs.map((r) => `“${r.replacement}” (${at(r)})`).join(" vs ")}.`, ruleIds: rs.map((r) => r.id), where: rs.map(where) });
  }
  return out;
}
