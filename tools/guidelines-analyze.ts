// npm run guidelines:analyze -- <files or folders> [--out dir] [--baseline rules.json] [--print] [--strict]
// Analyzes Markdown guideline files for the local rules engine (provisional-v0). Reads files, writes a report; changes nothing else.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { analyze, type StoredRules } from "../src/guidelines/analyze.ts";
import { toCsvReport, toMarkdown, toRulesJson } from "../src/guidelines/report.ts";

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const opt = (n: string): string | undefined => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const valueOf = new Set(["--out", "--baseline"].map((n) => opt(n)).filter((v): v is string => !!v));
const inputs = args.filter((a) => !a.startsWith("--") && !valueOf.has(a));

function collect(p: string, out: string[]): void {
  const s = statSync(p);
  if (s.isDirectory()) { for (const e of readdirSync(p).sort()) if (e !== "node_modules" && !e.startsWith(".")) collect(join(p, e), out); }
  else if (/\.md$/i.test(p)) out.push(p);
}

if (inputs.length === 0) {
  console.error("Usage: npm run guidelines:analyze -- <files or folders> [--out dir] [--baseline rules.json] [--print] [--strict]");
  process.exit(2);
}
const paths: string[] = [];
for (const i of inputs) { if (!existsSync(i)) { console.error(`Not found: ${i}`); process.exit(2); } collect(i, paths); }
if (paths.length === 0) { console.error("No .md files found."); process.exit(2); }

let baseline: StoredRules | undefined;
const bp = opt("--baseline");
if (bp) { try { baseline = JSON.parse(readFileSync(bp, "utf8")) as StoredRules; } catch (e) { console.error(`Could not read the baseline: ${e instanceof Error ? e.message : e}`); process.exit(2); } }

const files = paths.map((p) => ({ name: p.split("/").slice(-2).join("/").replace(/^\.\//, ""), text: readFileSync(p, "utf8") }));
const a = analyze(files, baseline ? { baseline } : {});
const out = resolve(opt("--out") ?? "guidelines-report");
mkdirSync(out, { recursive: true });
const day = new Date().toISOString().slice(0, 10);
writeFileSync(join(out, "report.md"), toMarkdown(a, { generatedOn: day }));
writeFileSync(join(out, "report.csv"), toCsvReport(a));
writeFileSync(join(out, "rules.json"), toRulesJson(a));

const m = a.metrics, p = (x: { percent: number | null }) => (x.percent === null ? "n/a" : `${x.percent}%`);
console.log(`${a.synthetic ? "SYNTHETIC INPUT: numbers describe the analyzer, not real guidelines.\n" : ""}Convention ${a.convention} · version ${a.guidelineVersion}`);
console.log(`${a.files.length} files · ${m.units} guidance units · ${a.rules.length} valid rules`);
console.log(`Structured coverage ${p(m.structured)} · conversion candidates ${p(m.candidates)} · needs judgment ${p(m.judgment)} · invalid ${p(m.invalid)} · unknown ${p(m.unknown)} · rule health ${p(m.ruleHealth)} (estimates)`);
const errors = a.findings.filter((f) => f.severity === "error").length;
console.log(`Findings: ${errors} errors, ${a.findings.length - errors} warnings`);
console.log(`Wrote ${join(out, "report.md")}, report.csv, rules.json`);
if (flag("--print")) console.log("\n" + toMarkdown(a, { generatedOn: day }));
if (flag("--strict") && (errors > 0 || m.invalid.count > 0)) process.exit(1);
