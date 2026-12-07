import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { analyze, compareBaseline, CONVENTION, toStored } from "../src/guidelines/analyze.ts";
import { splitUnits } from "../src/guidelines/units.ts";
import { classifyProse } from "../src/guidelines/classify.ts";
import { toCsvReport, toMarkdown } from "../src/guidelines/report.ts";

const TERMS = `# Guide

## Terminology

| Don't use | Use | Note |
|---|---|---|
| Log in | Sign in | term |
| Click here to | Remove phrase | |
| Cancel | Cancel request | self |

## Acronyms

| Acronym | Expansion |
|---|---|
| PTO | paid time off |

## Capitalization

| Term | Capitalize as |
|---|---|
| ok | OK |
`;
const run = (text: string, name = "guide.md") => analyze([{ name, text }]);

test("provisional-v0 is the convention name", () => assert.equal(CONVENTION, "provisional-v0"));

test("splitter tracks lines and skips front matter, comments, headings and other code", () => {
  const md = `---\ntitle: x\n---\n# H\n<!-- hidden\nnote -->\nA paragraph.\n\n\`\`\`js\ncode\n\`\`\`\n\n- an item\n`;
  const s = splitUnits("g.md", md);
  assert.deepEqual(s.units.map((u) => [u.kind, u.line, u.text]), [["paragraph", 7, "A paragraph."], ["list-item", 13, "an item"]]);
});

test("table rows become rules; remove-phrase rows become remove rules", () => {
  const a = run(TERMS);
  const ids = a.rules.map((r) => r.kind).sort();
  assert.ok(a.rules.some((r) => r.kind === "replace" && r.trigger === "Log in" && r.replacement === "Sign in"));
  assert.ok(a.rules.some((r) => r.kind === "remove" && r.trigger === "Click here to"));
  assert.ok(a.rules.some((r) => r.kind === "acronym"));
  assert.ok(a.rules.some((r) => r.kind === "capitalize"));
  assert.ok(ids.length >= 5);
  assert.ok(a.units.every((u) => u.line > 0));
});

test("self-triggering replacement is an error", () => {
  const a = run(TERMS);
  assert.ok(a.findings.some((f) => f.kind === "self-trigger" && f.severity === "error"));
});

test("case-only terminology row becomes a medium-confidence capitalization rule, not a self-trigger", () => {
  const a = run(`# G\n\n## T\n\n| Don't use | Use |\n|---|---|\n| Sign out | Sign Out |\n`);
  assert.equal(a.findings.filter((f) => f.kind === "self-trigger").length, 0);
  assert.deepEqual(a.rules.map((r) => [r.kind, r.trigger, r.confidence]), [["capitalize", "Sign Out", "medium"]]);
});

test("real-world table shapes: emoji headers, several wrong forms in one cell, qualifiers and examples are handled", () => {
  const a = run(`# G\n\n## S\n\n| ✅ **Do** | ❌ **Don't do** |\n| --- | --- |\n| lifecycle | life cycle, life-cycle |\n| license (noun) | licence (noun) |\n| January 3, 2026 | January 3rd, 2026 |\n| Friday, February 21, 2023 | |\n`);
  assert.deepEqual(a.rules.map((r) => r.trigger).sort(), ["licence", "life cycle", "life-cycle"]);
  assert.equal(a.rules.find((r) => r.trigger === "licence")!.confidence, "medium"); // part-of-speech tag dropped, trusted less
  assert.equal(a.units.filter((u) => u.cls === "invalid").length, 1); // the date example
  assert.equal(a.metrics.referenceRows, 1); // the row with no wording to avoid
  assert.equal(a.metrics.structured.count, 2); // two rows, three rules
});

test("table-of-contents links, source banners and lookup lists are not counted as guidance", () => {
  const a = run(`# G\n\n> **Source:** [Confluence](https://x) · **Last updated:** now\n>\n> This page is a working copy.\n\n## Table of Contents\n\n- [One](#one)\n  - [Two](#two)\n\n| Term | Category |\n| --- | --- |\n| IRS | General |\n\nReal paragraph.\n`);
  assert.equal(a.metrics.units, 1);
  assert.equal(a.metrics.referenceRows, 1);
});

test("duplicates and conflicts are found", () => {
  const a = run(`# G\n\n## T\n\n| Don't use | Use |\n|---|---|\n| Log in | Sign in |\n| log in | Sign in |\n| Cancel | Dismiss |\n| Cancel | Close |\n`);
  assert.ok(a.findings.some((f) => f.kind === "duplicate"));
  assert.ok(a.findings.some((f) => f.kind === "conflict"));
});

test("broad empty-matching regex is an error and does not flood chain warnings", () => {
  const a = run("# G\n\n## R\n\n```cb-rule\ntype: regex\npattern: .*\nreplacement: x\n```\n\n| Don't use | Use |\n|---|---|\n| Foo | Bar |\n| Baz | Qux |\n");
  assert.ok(a.findings.some((f) => f.kind === "broad" && f.severity === "error"));
  assert.equal(a.findings.filter((f) => f.kind === "chain").length, 0);
});

test("rule blocks: valid, unknown key invalid, bad regex invalid, confidence can only be lowered", () => {
  const blk = (body: string) => `# G\n\n## R\n\n\`\`\`cb-rule\n${body}\n\`\`\`\n`;
  assert.equal(run(blk("type: replace\npattern: Foo\nreplacement: Bar")).rules.length, 1);
  assert.equal(run(blk("type: replace\npattern: Foo\nreplacement: Bar\nbogus: 1")).rules.length, 0);
  assert.equal(run(blk("type: regex\npattern: (\nreplacement: x")).rules.length, 0);
  const r = run(blk("type: replace\npattern: Foo\nreplacement: Bar\nconfidence: low")).rules[0]!;
  assert.equal(r.confidence, "low");
  const hi = run(blk("type: acronym\npattern: ABC\nreplacement: A B C\nconfidence: high")).rules[0];
  assert.ok(!hi || hi.confidence !== "high");
});

test("prose is classified but never becomes a rule", () => {
  const cand = classifyProse("Don't use \"Log in\"; use \"Sign in\" instead.");
  assert.equal(cand.cls, "candidate");
  assert.ok(cand.suggestion);
  assert.equal(classifyProse("Keep the tone warm and consider the user's intent.").cls, "judgment");
  assert.equal(classifyProse("Welcome to the guidelines.").cls, "unknown");
  const a = run("# G\n\n## T\n\nDon't use \"Log in\"; use \"Sign in\" instead.\n");
  assert.equal(a.rules.length, 0);
  assert.equal(a.units[0]!.cls, "candidate");
});

test("metrics: counts and percentages add up and are estimates", () => {
  const a = run(TERMS + "\nBe warm and consider intent.\n\nHello there.\n");
  const m = a.metrics;
  assert.equal(m.units, a.units.length);
  assert.equal(m.structured.count, a.rules.length);
  const sum = m.structured.count + m.candidates.count + m.judgment.count + m.invalid.count + m.unknown.count;
  assert.equal(sum, m.units);
  assert.equal(m.ruleHealth.attempted, a.rules.length + m.invalid.count);
  assert.equal(run("").metrics.structured.percent, null);
});

test("guidelineVersion ignores prose, comments, whitespace, notes, section names and order", () => {
  const base = run(TERMS).guidelineVersion;
  assert.match(base, /^rules-[0-9a-f]{12}$/);
  assert.equal(run(TERMS + "\nNew prose paragraph.\n\n<!-- comment -->\n").guidelineVersion, base);
  assert.equal(run(TERMS.replace("| term |", "| different note |").replace(/\|---\|/g, "|----|")).guidelineVersion, base);
  assert.equal(run(TERMS.replace("## Terminology", "## Wording")).guidelineVersion, base);
  assert.equal(run(TERMS, "other.md").guidelineVersion, base);
  const reordered = TERMS.replace("| Log in | Sign in | term |\n| Click here to | Remove phrase | |\n", "| Click here to | Remove phrase | |\n| Log in | Sign in | term |\n");
  assert.equal(run(reordered).guidelineVersion, base);
});

test("guidelineVersion changes when behavior changes", () => {
  const base = run(TERMS).guidelineVersion;
  assert.notEqual(run(TERMS.replace("| Sign in |", "| Log on |")).guidelineVersion, base);
  assert.notEqual(run(TERMS.replace("| Log in | Sign in | term |", "| Log in | Sign in | term |\n| Foo | Bar | |")).guidelineVersion, base);
});

test("rule ids are stable for the same file+section+trigger and change on rename", () => {
  const id = (t: string, f = "guide.md") => run(t, f).rules.find((r) => r.trigger === "Log in")!.id;
  assert.equal(id(TERMS), id(TERMS + "\nextra prose\n"));
  assert.notEqual(id(TERMS), id(TERMS.replace("## Terminology", "## Wording")));
  assert.notEqual(id(TERMS), id(TERMS, "renamed.md"));
});

test("baseline comparison reports idChanged when only the section was renamed", () => {
  const prev = toStored(run(TERMS).rules);
  const next = analyze([{ name: "guide.md", text: TERMS.replace("## Terminology", "## Wording") }], { baseline: prev });
  assert.ok(next.baseline);
  assert.ok(next.baseline.idChanged.length >= 1);
  assert.equal(next.baseline.versionChanged, false);
  const d = compareBaseline(prev, toStored(run(TERMS.replace("| Sign in |", "| Log on |")).rules));
  assert.ok(d.behaviorChanged.length + d.added.length + d.removed.length >= 1);
});

test("report: renaming warning, provisional label, synthetic banner, csv formula guard", () => {
  const syn = analyze([{ name: "s.md", text: "<!-- SYNTHETIC FIXTURE -->\n# G\n\n## T\n\n| Don't use | Use |\n|---|---|\n| =cmd | Sign in |\n" }]);
  assert.equal(syn.synthetic, true);
  const md = toMarkdown(syn);
  assert.match(md, /SYNTHETIC/i);
  assert.match(md, /provisional-v0/);
  assert.match(md, /Renaming or moving a section/);
  assert.match(md, /estimate/i);
  const csv = toCsvReport(syn);
  assert.ok(!/(^|,)"?=cmd/m.test(csv), "formula must be neutralised");
  assert.equal(run(TERMS).synthetic, false);
});

test("synthetic fixture set analyzes end to end", () => {
  const dir = new URL("./fixtures/guidelines-synthetic-v0/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => ({ name: f, text: readFileSync(new URL(f, dir), "utf8") }));
  assert.equal(files.length, 3);
  const a = analyze(files);
  assert.equal(a.synthetic, true);
  assert.ok(a.rules.length > 10);
  for (const k of ["duplicate", "conflict", "self-trigger", "broad", "id-fragile"]) assert.ok(a.findings.some((f) => f.kind === k), k);
});

test("layer 1: ✅/❌ cell tables, deprecated product names and suffix forms become rules", () => {
  const a = run(`# G\n\n## U\n\n| Unit | Abbreviation | |\n| --- | --- | --- |\n| Millisecond | ✅ ms | ❌ Millisec, MS |\n| Second | ✅ s | ❌ sec |\n| Day | ✅ d | |\n\n## P\n\n| **What** | **Official name** |\n| --- | --- |\n| Acme (deprecated) | Globex |\n| Acme AI (deprecated) | Globex AI (TBD) |\n| Globex | Globex |\n\n## W\n\n| Don't use | Use |\n|---|---|\n| on board/ing | onboard/-ing |\n`);
  const pairs = a.rules.map((r) => `${r.trigger}>${r.replacement}`).sort();
  assert.deepEqual(pairs, ["Acme>Globex", "MS>ms", "Millisec>ms", "on board>onboard", "on boarding>onboarding", "sec>s"]);
  assert.ok(a.rules.find((r) => r.trigger === "MS")!.caseSensitive);
  assert.equal(a.units.filter((u) => u.cls === "invalid").length, 1); // the “to be decided” name
  assert.equal(a.metrics.referenceRows, 2); // the Day row (✅ only) and the plain product name
});
