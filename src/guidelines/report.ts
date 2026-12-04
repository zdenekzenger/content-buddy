import { toCsv } from "../shared/csv.ts";
import type { Analysis, ClassifiedUnit, Metric } from "./analyze.ts";
import { toStored } from "./analyze.ts";

const pct = (m: Metric): string => (m.percent === null ? "n/a" : `${m.percent}%`);
const loc = (u: { file: string; line: number }) => `${u.file}:${u.line}`;
const sec = (s: string[]) => (s.length ? s.join(" › ") : "(no heading)");
const cut = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const md = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");

const SUMMARY_NOTE = `Percentages are **estimates of machine-checkability, not of guideline quality**. A guidance unit is a table row, list item, paragraph or rule block; headings, front matter, comments and other code blocks are not counted. "Prose that could be a rule" is analysis only: the plugin never runs a rule inferred from prose.`;

export function toMarkdown(a: Analysis, opts: { generatedOn?: string } = {}): string {
  const L: string[] = [];
  const m = a.metrics;
  L.push("# Guideline analysis", "");
  L.push(`Convention: \`${a.convention}\` (provisional, not the guideline specification) · Guideline version: \`${a.guidelineVersion}\`${opts.generatedOn ? ` · ${opts.generatedOn}` : ""}`, "");
  if (a.synthetic) L.push("> **SYNTHETIC INPUT.** At least one analyzed file is marked synthetic. These numbers show how the analyzer behaves, not how much of any real guideline is machine-checkable.", "");
  L.push(SUMMARY_NOTE, "");
  L.push("## Summary", "");
  L.push(`${a.files.length} file${a.files.length === 1 ? "" : "s"} · ${m.units} guidance units · ${a.rules.length} valid rules${m.referenceRows ? ` · ${m.referenceRows} lookup-list rows and good/bad examples left out of the percentages` : ""}`, "");
  L.push("| Metric (estimate) | Units | Share |", "|---|---:|---:|");
  L.push(`| Structured coverage: units that are valid rules ÷ all units | ${m.structured.count} | ${pct(m.structured)} |`);
  L.push(`| Conversion candidates: prose that looks checkable | ${m.candidates.count} | ${pct(m.candidates)} |`);
  L.push(`| Needs judgment: tone, clarity, context | ${m.judgment.count} | ${pct(m.judgment)} |`);
  L.push(`| Invalid structure | ${m.invalid.count} | ${pct(m.invalid)} |`);
  L.push(`| Unknown | ${m.unknown.count} | ${pct(m.unknown)} |`);
  L.push(`| Rule health: valid ÷ attempted (${m.ruleHealth.attempted} attempted) | ${m.ruleHealth.count} | ${pct(m.ruleHealth)} |`, "");
  const errs = a.findings.filter((f) => f.severity === "error").length, warns = a.findings.length - errs;
  L.push(`Validation: ${errs} error${errs === 1 ? "" : "s"}, ${warns} warning${warns === 1 ? "" : "s"}.`, "");

  L.push("## By file and section", "", "| File | Section | Units | Rules | Candidates | Judgment | Invalid | Unknown |", "|---|---|---:|---:|---:|---:|---:|---:|");
  for (const s of a.sections) L.push(`| ${md(s.file)} | ${md(sec(s.section))} | ${s.units} | ${s.rules} | ${s.candidates} | ${s.judgment} | ${s.invalid} | ${s.unknown} |`);
  L.push("");

  const byCls = (c: ClassifiedUnit["cls"]) => a.units.filter((u) => u.cls === c);
  L.push("## Recognized rules", "");
  if (!a.rules.length) L.push("None.", "");
  else {
    L.push("| Id | Kind | Trigger | Becomes | Confidence | Source |", "|---|---|---|---|---|---|");
    for (const r of a.rules) L.push(`| \`${r.id}\` | ${r.kind} | ${md(r.trigger)} | ${r.replacement === null ? "(remove)" : md(r.replacement)} | ${r.confidence} | ${loc(r.source)} · ${md(sec(r.source.section))} |`);
    L.push("");
  }

  L.push("## Prose that could be a rule", "", "Write these in a supported structure and the plugin can check them. Nothing below is executed as it stands.", "");
  const cand = byCls("candidate");
  if (!cand.length) L.push("None found.", "");
  for (const u of cand) {
    L.push(`- **${loc(u)}** · ${md(sec(u.section))}: “${md(cut(u.text))}” — ${u.reason}.`);
    if (u.suggestion) L.push("", ...u.suggestion.split("\n").map((l) => "  " + l), "");
  }
  L.push("", "## Needs judgment", "", "Valid guidance that cannot be checked mechanically. No action implied; the Copilot provider is the place for it.", "");
  const jud = byCls("judgment");
  if (!jud.length) L.push("None found.");
  for (const u of jud) L.push(`- ${loc(u)} · ${md(sec(u.section))}: ${md(cut(u.text))}`);

  L.push("", "## Invalid structure", "");
  const inv = byCls("invalid");
  if (!inv.length) L.push("None.");
  for (const u of inv) L.push(`- **${loc(u)}** · ${md(sec(u.section))}: ${u.reason}. (“${md(cut(u.text, 80))}”)`);
  const bad = a.tables.filter((t) => t.kind === "partial");
  for (const t of bad) L.push(`- **${t.file}:${t.line}** table ${t.why}.`);

  const group = (kinds: string[], title: string, empty: string) => {
    L.push("", `## ${title}`, "");
    const fs = a.findings.filter((f) => kinds.includes(f.kind));
    if (!fs.length) L.push(empty);
    for (const f of fs) L.push(`- ${f.severity === "error" ? "**Error**" : "Warning"} · ${f.kind}: ${f.message}`);
  };
  group(["duplicate", "conflict", "overlap", "id-collision"], "Duplicates and conflicts", "None.");
  group(["self-trigger", "chain", "broad", "regex-risk", "capitalization"], "Risky rules", "None.");

  L.push("", "## Unknown headings and tables", "");
  if (!a.unknownSections.length) L.push("Every section has at least one classified unit.");
  for (const s of a.unknownSections) L.push(`- ${s.file}:${s.line} · ${md(sec(s.section))}: ${s.units} unit${s.units === 1 ? "" : "s"}, none classified.`);
  const unk = a.tables.filter((t) => t.kind === "unknown");
  for (const t of unk) L.push(`- ${t.file}:${t.line} · table (${t.rows} rows) with headers the analyzer does not know.`);

  L.push("", "## Rule ids and renaming", "");
  L.push("A rule's id is derived from its file name, section path and trigger. **Renaming or moving a section (or renaming the file) changes the ids of the rules under it and breaks any suppression made against the old ids.** A `cb-rule` block with an explicit `id:` keeps its id wherever it moves.", "");
  const frag = a.findings.filter((f) => f.kind === "id-fragile");
  if (!frag.length) L.push("No fragile ids detected.");
  for (const f of frag) L.push(`- ${f.message}`);
  if (a.baseline) {
    const b = a.baseline;
    L.push("", "### Compared with the baseline", "", `Guideline version ${b.versionChanged ? "**changed**" : "unchanged"} · ${b.added.length} added · ${b.removed.length} removed · ${b.idChanged.length} id changed (same behavior) · ${b.behaviorChanged.length} behavior changed.`);
    for (const c of b.idChanged) L.push(`- id changed: “${c.after.trigger}” ${c.before.id} → ${c.after.id}`);
    for (const r of b.removed) L.push(`- removed: “${r.trigger}” (${r.id})`);
    for (const r of b.added) L.push(`- added: “${r.trigger}” (${r.id})`);
    for (const c of b.behaviorChanged) L.push(`- behavior changed: ${c.after.id}`);
  }
  L.push("");
  return L.join("\n");
}

export function toCsvReport(a: Analysis): string {
  const rows: string[][] = [["file", "section", "line", "end line", "kind", "class", "rule id", "text", "detail", "suggestion"]];
  for (const u of a.units) rows.push([u.file, sec(u.section), String(u.line), String(u.endLine), u.kind, u.cls, u.ruleId ?? "", cut(u.text, 300), u.reason, u.suggestion ?? ""]);
  for (const f of a.findings) rows.push([f.where[0]?.file ?? "", "", String(f.where[0]?.line ?? ""), "", "finding", f.severity, f.ruleIds.join(" "), "", `${f.kind}: ${f.message}`, ""]);
  return toCsv(rows);
}

export const toRulesJson = (a: Analysis): string => JSON.stringify(toStored(a.rules), null, 2) + "\n";
