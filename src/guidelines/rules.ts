import { baseName, hash64, normSection, normText, slug, tidy } from "./hash.ts";
import type { Table, Unit } from "./units.ts";

/** The convention these recognizers implement. Provisional: written against synthetic examples, NOT the guideline specification. */
export const CONVENTION = "provisional-v0";

export type RuleKind = "replace" | "remove" | "capitalize" | "acronym" | "regex";
export type Confidence = "high" | "medium" | "low";
export type RuleOrigin = "terminology-table" | "acronym-table" | "capitalization-table" | "rule-block";

export interface Rule {
  /** Derived from normalized file + section + trigger (or the explicit `id` of a rule block). */
  id: string;
  kind: RuleKind;
  /** Literal text, or the regular expression source for kind "regex". */
  trigger: string;
  /** null for "remove". */
  replacement: string | null;
  caseSensitive: boolean;
  wholeWord: boolean;
  confidence: Confidence;
  source: { file: string; section: string[]; line: number; origin: RuleOrigin; explicitId: boolean };
}

export interface RuleResult { rule?: Rule; /** The row holds no wrong wording, only an example of the right one: data, not a rule. */ example?: string; /** Further rules from the same row (a cell that lists several wrong forms). */ more?: Rule[]; invalid?: string }

/** Confidence follows the rule type, not the author's optimism (a rule block may lower it, never raise it above the type). */
export const DEFAULT_CONFIDENCE: Record<RuleKind, Confidence> = { replace: "high", capitalize: "high", acronym: "medium", remove: "medium", regex: "medium" };
const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

export function ruleId(file: string, section: readonly string[], trigger: string): string {
  return `${slug(trigger)}-${hash64(`${baseName(file)}|${normSection(section)}|${normText(trigger)}`).slice(0, 8)}`;
}

const DONT = ["don't use", "do not use", "avoid", "don't say", "deprecated", "don't do", "don't", "canadian & british", "canadian and british", "incorrect"];
const USE = ["use", "use instead", "say", "preferred", "new terms", "new term", "american", "do", "correct"];
const ACR = ["acronym", "abbreviation"];
const EXP = ["expansion", "spell out", "spelled out", "full term", "meaning", "stands for"];
const TERM = ["term", "word", "phrase"];
const FORM = ["capitalization", "capitalize as", "correct form", "correct capitalization", "write as"];
/** Header text without emoji, bold marks or other symbols ("✅ **Do**" → "do"). */
const norm = (h: string) => normText(h).replace(/[^\p{L}\p{N}'&\s]/gu, "").replace(/\s+/g, " ").trim();
const find = (header: string[], names: string[]) => header.findIndex((h) => names.includes(norm(h)));

export type TableKind = "terminology" | "acronym" | "capitalization" | "marked" | "product-names" | "reference" | "partial" | "unknown";
export interface TableClass { kind: TableKind; cols?: [number, number]; why?: string }

export function classifyTable(t: Table): TableClass {
  const d = find(t.header, DONT), u = find(t.header, USE);
  if (d >= 0 && u >= 0) return { kind: "terminology", cols: [d, u] };
  if (d >= 0 || u >= 0) return { kind: "partial", why: d >= 0 ? "has a “Don’t use” column but no “Use” column" : "has a “Use” column but no “Don’t use” column" };
  const a = find(t.header, ACR), e = find(t.header, EXP);
  if (a >= 0 && e >= 0) return { kind: "acronym", cols: [a, e] };
  if (e >= 0 || find(t.header, ["acronym"]) >= 0) return { kind: "partial", why: e < 0 ? "has an “Acronym” column but no “Expansion” column" : "has an “Expansion” column but no “Acronym” column" };
  const m = find(t.header, TERM), f = find(t.header, FORM);
  if (m >= 0 && f >= 0) return { kind: "capitalization", cols: [m, f] };
  if (f >= 0) return { kind: "partial", why: "has a capitalization column but no “Term” column" };
  if (m >= 0 && find(t.header, ["category", "type", "group"]) >= 0) return { kind: "reference", why: "a lookup list (term and category), not a rule" };
  // "What | Official name": rows marked (deprecated) say what to write instead.
  const w = find(t.header, ["what", "name", "product"]), o = find(t.header, ["official name", "official"]);
  if (w >= 0 && o >= 0) return { kind: "product-names", cols: [w, o] };
  // Rows that put the right wording behind a ✅ and the wrong wording behind a ❌ in the same row.
  if (t.rows.some((r) => r.marks.includes("good") && r.marks.includes("bad"))) return { kind: "marked", cols: [0, 0] };
  return { kind: "unknown" };
}

const REMOVE = /^(remove phrase|remove|\(remove\)|delete|—)$/i;
const ACRONYM = /^[A-Z0-9][A-Z0-9&/-]{1,9}$/;

function base(u: Unit, origin: RuleOrigin, kind: RuleKind, trigger: string, replacement: string | null, over: Partial<Rule> = {}): Rule {
  return {
    id: ruleId(u.file, u.section, trigger), kind, trigger, replacement,
    caseSensitive: false, wholeWord: true, confidence: DEFAULT_CONFIDENCE[kind],
    source: { file: u.file, section: u.section, line: u.line, origin, explicitId: false }, ...over,
  };
}

/** Splits "a, b (x, y), c" on commas outside parentheses. */
const alternates = (s: string): string[] => {
  const out: string[] = []; let depth = 0, cur = "";
  for (const ch of s) { if (ch === "(") depth++; if (ch === ")") depth = Math.max(0, depth - 1); if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch; }
  out.push(cur);
  return out.map(tidy).filter(Boolean);
};
const QUALIFIER = /\([^)]*\)/;
/** Wording that stands for a pattern ("onboard/-ing", "(noun)") or an example (digits) cannot be matched literally. */
function unusable(x: string): string | null {
  if (QUALIFIER.test(x)) return `“${x}” has a qualifier in parentheses; a literal match would be wrong. Write it as a cb-rule block`;
  if (/\S\/\S|-\/|\/-/.test(x)) return `“${x}” stands for several forms; list each form or write a cb-rule block`;
  if (/\d/.test(x)) return `“${x}” looks like an example, not a pattern; write a regex cb-rule block if it should be checked`;
  return null;
}

const TBD = /\b(tbd|to be determined)\b/i;
/** "What | Official name": only rows marked (deprecated) are rules, the others are the names themselves (data). */
function ruleFromProduct(u: Unit, cols: [number, number]): RuleResult {
  const what = tidy(u.cells?.[cols[0]] ?? ""), official = tidy(u.cells?.[cols[1]] ?? "");
  if (!/\(deprecated\)/i.test(what)) return { example: "An official name (data, not a rule)" };
  const old = tidy(what.replace(/\(deprecated\)/gi, ""));
  if (!old || !official) return { invalid: "A deprecated name needs an official name next to it" };
  if (TBD.test(official)) return { invalid: `The official name “${official}” is still marked to be decided` };
  if (/\S\/\S/.test(old) || /\(/.test(official)) return { invalid: `“${old}” or “${official}” cannot be matched literally; write a cb-rule block` };
  if (old === official) return { invalid: "The deprecated and official names are identical" };
  return { rule: base(u, "terminology-table", "replace", old, official, { confidence: "medium" }) };
}

/** A row with a ✅ cell (right wording) and ❌ cells (wrong wording, comma-separated). A lone ✅ cell is an example of the right wording. */
function ruleFromMarked(u: Unit): RuleResult {
  const cells = u.cells ?? [], marks = u.marks ?? [];
  const good = cells.filter((_, i) => marks[i] === "good").map(tidy).filter(Boolean);
  const bad = cells.flatMap((c, i) => (marks[i] === "bad" ? alternates(c) : []));
  if (bad.length === 0) return { example: "Example of the preferred wording, with no wording to avoid" };
  if (good.length !== 1) return { invalid: "A row needs exactly one ✅ wording to replace the ❌ wording with" };
  const b = good[0]!;
  const unus = [...bad, b].map(unusable).find((x) => x !== null);
  if (unus) return { invalid: unus };
  // Case-sensitive: these are often short abbreviations where “MS” and “ms” are different things.
  const rules = bad.filter((w) => w !== b).map((w) => base(u, "terminology-table", "replace", w, b, { confidence: "medium", caseSensitive: true }));
  if (rules.length === 0) return { invalid: "The ✅ and ❌ wording are identical" };
  const [first, ...more] = rules;
  return { rule: first!, more };
}

/** "base/ing" and "base/-ing" stand for the base and the base with that ending. */
const SUFFIXED = /^(.*\S)\/-?(ing|ed|es|s|er|ers|ly)$/i;
const forms = (s: string): string[] => { const m = SUFFIXED.exec(s); return m ? [m[1]!, m[1]! + m[2]!] : [s]; };

/** One row of a recognized table. */
export function ruleFromRow(u: Unit, kind: Exclude<TableKind, "partial" | "unknown" | "reference">, cols: [number, number]): RuleResult {
  if (kind === "marked") return ruleFromMarked(u);
  if (kind === "product-names") return ruleFromProduct(u, cols);
  const POS = /\s*\((?:noun|verb|adjective|adverb)\)/gi; // a part-of-speech tag is only a hint: dropped, and the rule is trusted less
  const rawA = tidy(u.cells?.[cols[0]] ?? ""), rawB = tidy(u.cells?.[cols[1]] ?? "");
  const tagged = kind === "terminology" && (rawA.search(POS) >= 0 || rawB.search(POS) >= 0); // search ignores the g flag's lastIndex
  const a = rawA.replace(POS, "").trim(), b = rawB.replace(POS, "").trim();
  if (!a && b && kind === "terminology") return { example: "Example of the preferred wording, with no wording to avoid" };
  if (!a) return { invalid: "The first column is empty" };
  if (!b) return { invalid: "The second column is empty (write “Remove phrase” to remove the text)" };
  if (kind === "terminology") {
    if (REMOVE.test(b)) return { rule: base(u, "terminology-table", "remove", a, null) };
    const wrong = alternates(a);
    if (wrong.length === 0) return { invalid: "The first column is empty" };
    if (alternates(b).length > 1) return { invalid: "The replacement lists several options; pick one or write a cb-rule block" };
    // "onboard/-ing | on board/ing": the same endings on both sides stand for one pair of rules each.
    const bForms = forms(b);
    if (bForms.length > 1 || wrong.some((w) => forms(w).length > 1)) {
      const pairs: [string, string][] = [];
      for (const w of wrong) { const wf = forms(w); if (wf.length !== bForms.length) return { invalid: `“${w}” and “${b}” do not stand for the same number of forms; list each form or write a cb-rule block` }; wf.forEach((x, i) => pairs.push([x, bForms[i]!])); }
      const badForm = pairs.flat().map(unusable).find((x) => x !== null);
      if (badForm) return { invalid: badForm };
      const out = pairs.filter(([x, y]) => x !== y).map(([x, y]) => normText(x) === normText(y) ? base(u, "terminology-table", "capitalize", y, y, { confidence: "medium" }) : base(u, "terminology-table", "replace", x, y, tagged ? { confidence: "medium" } : {}));
      if (out.length === 0) return { invalid: "“Don’t use” and “Use” are identical" };
      const [f, ...rest] = out;
      return { rule: f!, more: rest };
    }
    const bad = [...wrong, b].map(unusable).find((x) => x !== null);
    if (bad) return { invalid: bad };
    const rules: Rule[] = [];
    for (const w of wrong) {
      if (w === b) return { invalid: "“Don’t use” and “Use” are identical" };
      // Only the capitalization differs: a capitalization rule (medium: the wording may legitimately start a sentence).
      if (normText(w) === normText(b)) rules.push(base(u, "terminology-table", "capitalize", b, b, { confidence: "medium" }));
      else rules.push(base(u, "terminology-table", "replace", w, b, tagged ? { confidence: "medium" } : {}));
    }
    const [first, ...more] = rules;
    return { rule: first!, more };
  }
  if (kind === "acronym") {
    if (!ACRONYM.test(a)) return { invalid: `“${a}” does not look like an acronym (capital letters or digits, 2-10 characters)` };
    const expansion = b.replace(new RegExp(`\\s*\\(${a.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\\)\\s*$`), "");
    if (!expansion) return { invalid: "The expansion is empty" };
    return { rule: base(u, "acronym-table", "acronym", a, `${expansion} (${a})`, { caseSensitive: true }) };
  }
  if (normText(a) !== normText(b)) return { invalid: `“${b}” is not the same text as “${a}”: this table only fixes capitalization` };
  return { rule: base(u, "capitalization-table", "capitalize", a, b) };
}

const BLOCK_KEYS = ["id", "type", "pattern", "replacement", "confidence", "case-sensitive", "whole-word", "note"];
const TYPES: Record<string, RuleKind> = { replace: "replace", remove: "remove", regex: "regex", capitalize: "capitalize" };

function unquote(v: string): string {
  const t = v.trim();
  return (t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) ? t.slice(1, -1) : t;
}

/** A `cb-rule` fenced block: `key: value` lines, optionally wrapped in a leading `rule:` line. */
export function ruleFromBlock(u: Unit): RuleResult {
  const kv = new Map<string, string>();
  for (const raw of u.block ?? []) {
    const line = raw.trim();
    if (!line || line === "rule:") continue;
    const m = /^([a-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) return { invalid: `Cannot read the line “${line.slice(0, 60)}” (expected key: value)` };
    if (!BLOCK_KEYS.includes(m[1]!)) return { invalid: `Unknown key “${m[1]}” (known: ${BLOCK_KEYS.join(", ")})` };
    if (kv.has(m[1]!)) return { invalid: `The key “${m[1]}” appears twice` };
    kv.set(m[1]!, unquote(m[2]!));
  }
  const type = TYPES[kv.get("type") ?? ""];
  if (!type) return { invalid: `Missing or unknown type (use: ${Object.keys(TYPES).join(", ")})` };
  const pattern = kv.get("pattern") ?? "";
  if (!pattern) return { invalid: "Missing pattern" };
  if (pattern.length > 200) return { invalid: "Pattern is longer than 200 characters" };
  const replacement = kv.get("replacement");
  if (type !== "remove" && replacement === undefined) return { invalid: `A ${type} rule needs a replacement` };
  if (type === "capitalize" && normText(replacement ?? "") !== normText(pattern)) return { invalid: "A capitalize rule’s replacement must be the same text in the casing you want" };
  if (type === "regex") { try { new RegExp(pattern, "u"); } catch (e) { return { invalid: `The pattern is not a valid regular expression: ${e instanceof Error ? e.message : "error"}` }; } }
  const conf = kv.get("confidence");
  if (conf !== undefined && !(conf in RANK)) return { invalid: "confidence must be high, medium or low" };
  const bool = (k: string, d: boolean): boolean | null => { const v = kv.get(k); return v === undefined ? d : v === "true" ? true : v === "false" ? false : null; };
  const cs = bool("case-sensitive", type === "regex"), ww = bool("whole-word", type !== "regex");
  if (cs === null || ww === null) return { invalid: "case-sensitive and whole-word must be true or false" };
  const explicit = kv.get("id");
  if (explicit !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(explicit)) return { invalid: "id may contain letters, digits, . _ - (max 64)" };
  const type0 = DEFAULT_CONFIDENCE[type];
  const confidence: Confidence = conf !== undefined && RANK[conf as Confidence] < RANK[type0] ? (conf as Confidence) : type0;
  const rule = base(u, "rule-block", type, pattern, type === "remove" ? null : replacement ?? null, { caseSensitive: cs, wholeWord: ww, confidence });
  if (explicit !== undefined) { rule.id = explicit; rule.source.explicitId = true; }
  return { rule };
}
