import { classifyProse } from "./classify.ts";
import { baseName, hash64, normSection, normText, tidy } from "./hash.ts";
import { classifyTable, CONVENTION, ruleFromBlock, ruleFromRow, type Rule, type TableClass } from "./rules.ts";
import { splitUnits, type Unit } from "./units.ts";
import { validateRules, type Finding } from "./validate.ts";

export { CONVENTION };

export type UnitClass = "recognized" | "candidate" | "judgment" | "invalid" | "unknown" | "reference";
export interface ClassifiedUnit {
  file: string; section: string[]; line: number; endLine: number; kind: Unit["kind"]; text: string;
  cls: UnitClass;
  reason: string;
  ruleId?: string;
  suggestion?: string;
}

export interface Metric { count: number; percent: number | null }
export interface Metrics {
  /** Guidance units: table rows, list items, paragraphs and rule blocks. Headings, front matter, comments and other code are excluded. */
  units: number;
  /** Rows of lookup lists and ✅/❌ examples: data rather than guidance, kept out of every percentage. */
  referenceRows: number;
  /** Valid rules created ÷ all guidance units (estimate). */
  structured: Metric;
  /** Prose that looks mechanically checkable but is not in a supported structure (estimate). */
  candidates: Metric;
  /** Prose about tone, clarity, context, intent… (estimate). */
  judgment: Metric;
  invalid: Metric;
  unknown: Metric;
  /** Valid rules ÷ attempted rules (valid + invalid) (estimate). null when nothing was attempted. */
  ruleHealth: Metric & { attempted: number };
}

export interface FileSummary { file: string; units: number; rules: number; candidates: number; judgment: number; invalid: number; unknown: number }
export interface SectionSummary { file: string; section: string[]; units: number; rules: number; candidates: number; judgment: number; invalid: number; unknown: number }
export interface TableInfo { file: string; section: string[]; line: number; kind: TableClass["kind"]; rows: number; why?: string }

export interface StoredRule { id: string; kind: Rule["kind"]; trigger: string; replacement: string | null; caseSensitive: boolean; wholeWord: boolean; confidence: Rule["confidence"]; file: string; section: string[]; line: number }
export interface StoredRules { convention: string; guidelineVersion: string; rules: StoredRule[] }

export interface BaselineDiff {
  added: StoredRule[]; removed: StoredRule[];
  /** Same behaviour, different id: suppressions of the old id no longer apply to it. */
  idChanged: { before: StoredRule; after: StoredRule }[];
  /** Same id, different behaviour. */
  behaviorChanged: { before: StoredRule; after: StoredRule }[];
  versionChanged: boolean;
}

export interface Analysis {
  convention: string;
  files: FileSummary[];
  sections: SectionSummary[];
  tables: TableInfo[];
  units: ClassifiedUnit[];
  rules: Rule[];
  findings: Finding[];
  /** Sections that contain guidance but where nothing could be classified. */
  unknownSections: { file: string; section: string[]; units: number; line: number }[];
  metrics: Metrics;
  guidelineVersion: string;
  /** True when any input file carries a SYNTHETIC marker: its numbers describe the parser, not real guidelines. */
  synthetic: boolean;
  baseline?: BaselineDiff;
}

const metric = (count: number, total: number): Metric => ({ count, percent: total === 0 ? null : Math.round((count / total) * 1000) / 10 });

/** What a rule DOES, with everything that is only about where it was written (file, section, id, notes) left out. */
function executable(r: Rule): string {
  return JSON.stringify([r.kind, r.caseSensitive ? r.trigger.trim() : normText(r.trigger), r.replacement === null ? null : tidy(r.replacement), r.caseSensitive, r.wholeWord, r.confidence]);
}

/**
 * Version of the rule set: a hash of the normalized, deterministically sorted, de-duplicated executable rules plus the
 * convention name. Prose, comments, whitespace, headings, file names and ids do not change it.
 */
export function guidelineVersionOf(rules: readonly Rule[]): string {
  const canon = [...new Set(rules.map(executable))].sort();
  return `rules-${hash64(`${CONVENTION}\n${canon.join("\n")}`).slice(0, 12)}`;
}

export const toStored = (rules: readonly Rule[]): StoredRules => ({
  convention: CONVENTION,
  guidelineVersion: guidelineVersionOf(rules),
  rules: rules.map((r) => ({ id: r.id, kind: r.kind, trigger: r.trigger, replacement: r.replacement, caseSensitive: r.caseSensitive, wholeWord: r.wholeWord, confidence: r.confidence, file: r.source.file, section: r.source.section, line: r.source.line })),
});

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

export function analyze(files: { name: string; text: string }[], opts: { baseline?: StoredRules } = {}): Analysis {
  const units: ClassifiedUnit[] = [];
  const rules: Rule[] = [];
  const tables: TableInfo[] = [];
  const findings: Finding[] = [];
  const headingKeys = new Map<string, number>();

  for (const f of files) {
    const split = splitUnits(f.name, f.text);
    for (const h of split.headings) {
      const k = `${baseName(f.name)}|${normSection(h.path)}`;
      headingKeys.set(k, (headingKeys.get(k) ?? 0) + 1);
    }
    const tclass = split.tables.map(classifyTable);
    for (const t of split.tables) tables.push({ file: f.name, section: t.section, line: t.line, kind: tclass[t.index]!.kind, rows: t.rows.length, ...(tclass[t.index]!.why ? { why: tclass[t.index]!.why! } : {}) });
    for (const u of split.units) {
      const base = { file: u.file, section: u.section, line: u.line, endLine: u.endLine, kind: u.kind, text: u.text };
      if (u.kind === "rule-block") {
        const r = ruleFromBlock(u);
        if (r.rule) { rules.push(r.rule); units.push({ ...base, cls: "recognized", reason: "Valid rule block", ruleId: r.rule.id }); }
        else units.push({ ...base, cls: "invalid", reason: r.invalid ?? "Invalid rule block" });
        continue;
      }
      if (u.kind === "table-row") {
        const tc = tclass[u.table!]!;
        if (tc.kind === "reference") { units.push({ ...base, cls: "reference", reason: "Lookup list row (data, not guidance)" }); continue; }
        if (tc.kind === "partial") { units.push({ ...base, cls: "invalid", reason: `This table ${tc.why}, so its rows cannot be read` }); continue; }
        if (tc.kind !== "unknown") {
          const r = ruleFromRow(u, tc.kind, tc.cols!);
          if (r.example) { units.push({ ...base, cls: "reference", reason: r.example }); continue; }
          if (r.rule) { rules.push(r.rule, ...(r.more ?? [])); units.push({ ...base, cls: "recognized", reason: `${tc.kind} table row${r.more?.length ? ` (${1 + r.more.length} rules)` : ""}`, ruleId: r.rule.id }); }
          else units.push({ ...base, cls: "invalid", reason: r.invalid ?? "Invalid row" });
          continue;
        }
      }
      // A ✅/❌ line is a worked example of good or bad copy: useful as test data later, not a rule and not guidance to count.
      if (/^[✅❌✔✖✓✗]/u.test(u.text)) { units.push({ ...base, cls: "reference", reason: "Good/bad example (data, not guidance)" }); continue; }
      const p = classifyProse(u.text);
      units.push({ ...base, cls: p.cls, reason: p.reason, ...(p.suggestion ? { suggestion: p.suggestion } : {}) });
    }
  }

  // Duplicate headings in one file make ids of rules under them ambiguous.
  for (const [k, n] of headingKeys) if (n > 1) {
    const [file, section] = k.split("|");
    const rs = rules.filter((r) => baseName(r.source.file) === file && normSection(r.source.section) === section);
    if (rs.length) findings.push({ kind: "id-fragile", severity: "warn", message: `The heading “${section}” appears ${n} times in ${file}. Rules under it share an id basis; give each heading a distinct name.`, ruleIds: rs.map((r) => r.id), where: rs.map((r) => ({ file: r.source.file, line: r.source.line })) });
  }
  findings.push(...validateRules(rules));

  const count = (c: UnitClass) => units.filter((u) => u.cls === c).length;
  const referenceRows = count("reference");
  const total = units.length - referenceRows, valid = count("recognized"), invalid = count("invalid");
  const metrics: Metrics = {
    units: total, referenceRows,
    structured: metric(valid, total),
    candidates: metric(count("candidate"), total),
    judgment: metric(count("judgment"), total),
    invalid: metric(invalid, total),
    unknown: metric(count("unknown"), total),
    ruleHealth: { ...metric(valid, valid + invalid), attempted: valid + invalid },
  };

  const sectionKey = (u: { file: string; section: string[] }) => `${u.file}\u0000${u.section.join(" › ")}`;
  const secs = new Map<string, SectionSummary>();
  const firstLine = new Map<string, number>();
  for (const u of units) {
    if (u.cls === "reference") continue;
    const k = sectionKey(u);
    const s = secs.get(k) ?? secs.set(k, { file: u.file, section: u.section, units: 0, rules: 0, candidates: 0, judgment: 0, invalid: 0, unknown: 0 }).get(k)!;
    s.units++;
    if (!firstLine.has(k)) firstLine.set(k, u.line);
    if (u.cls === "recognized") s.rules++; else if (u.cls === "candidate") s.candidates++; else if (u.cls === "judgment") s.judgment++; else if (u.cls === "invalid") s.invalid++; else s.unknown++;
  }
  const sections = [...secs.values()];
  const fileSummaries: FileSummary[] = files.map((f) => {
    const mine = sections.filter((s) => s.file === f.name);
    const sum = (k: "units" | "rules" | "candidates" | "judgment" | "invalid" | "unknown") => mine.reduce((n, s) => n + s[k], 0);
    return { file: f.name, units: sum("units"), rules: sum("rules"), candidates: sum("candidates"), judgment: sum("judgment"), invalid: sum("invalid"), unknown: sum("unknown") };
  });
  const unknownSections = sections.filter((s) => s.units > 0 && s.unknown === s.units).map((s) => ({ file: s.file, section: s.section, units: s.units, line: firstLine.get(sectionKey(s)) ?? 0 }));

  const analysis: Analysis = {
    convention: CONVENTION, files: fileSummaries, sections, tables, units, rules, findings, unknownSections, metrics,
    guidelineVersion: guidelineVersionOf(rules),
    synthetic: files.some((f) => /SYNTHETIC/i.test(f.text)),
  };
  if (opts.baseline) {
    const diff = compareBaseline(opts.baseline, toStored(rules));
    analysis.baseline = diff;
    for (const c of diff.idChanged) findings.push({ kind: "id-fragile", severity: "warn", message: `The rule “${c.after.trigger}” kept its behavior but its id changed (${c.before.id} → ${c.after.id}), probably because its section or file was renamed or moved. Suppressions of the old id no longer apply.`, ruleIds: [c.before.id, c.after.id], where: [{ file: c.after.file, line: c.after.line }] });
  }
  return analysis;
}
