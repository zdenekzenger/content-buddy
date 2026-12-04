import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8, zipSync } from "fflate";
import { buildRuleSet, ingestFiles, ingestZip, LIMITS } from "../src/guidelines/ingest.ts";
import { applyRules } from "../src/guidelines/engine.ts";

const TERMS = "# Guide\n\n## Spelling\n\n| ✅ **Do** | ❌ **Don't do** |\n| --- | --- |\n| email | e-mail |\n";
const zip = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

test("a zip is unpacked: only .md files, no hidden or macOS metadata, sorted names", () => {
  const r = ingestZip(zip({ "Glossary/spelling.md": TERMS, "a.md": "# A\n\nHello.\n", "image.png": "x", "__MACOSX/._a.md": "x", ".hidden.md": "x", "notes.txt": "x" }));
  assert.equal(r.error, undefined);
  assert.deepEqual(r.files.map((f) => f.name), ["Glossary/spelling.md", "a.md"]);
  assert.deepEqual(r.skipped.map((s) => s.name).sort(), ["image.png", "notes.txt"]);
});

test("not a zip, a zip with no Markdown, and an oversized zip give a clear error and never throw", () => {
  assert.match(ingestZip(new Uint8Array([1, 2, 3, 4])).error!, /readable zip/);
  assert.match(ingestZip(zip({ "a.png": "x" })).error!, /No Markdown/);
  assert.match(ingestZip(new Uint8Array(LIMITS.zipBytes + 1)).error!, /limit/);
});

test("a Markdown file over the size limit is skipped with a reason; the rest still load", () => {
  const r = ingestZip(zip({ "big.md": "x".repeat(LIMITS.mdBytes + 10), "ok.md": TERMS }));
  assert.deepEqual(r.files.map((f) => f.name), ["ok.md"]);
  assert.match(r.skipped.find((s) => s.name === "big.md")!.reason, /larger than/);
});

test("too many files: the extra ones are skipped, not the whole package", () => {
  const many: Record<string, string> = {};
  for (let i = 0; i < LIMITS.files + 5; i++) many[`f${String(i).padStart(3, "0")}.md`] = "# H\n\nx\n";
  const r = ingestZip(zip(many));
  assert.equal(r.files.length, LIMITS.files);
  assert.equal(r.skipped.length, 5);
});

test("path tricks are neutralised", () => {
  const r = ingestZip(zip({ "../../evil.md": TERMS, "C:\\x\\y.md": TERMS }));
  assert.ok(r.files.every((f) => !f.name.includes("..") && !f.name.includes("\\")));
});

test("loose files: Markdown kept, others skipped, empty selection is an error", () => {
  const r = ingestFiles([{ name: "a.md", text: TERMS }, { name: "b.pdf", text: "x" }]);
  assert.equal(r.files.length, 1);
  assert.equal(r.skipped[0]!.name, "b.pdf");
  assert.match(ingestFiles([{ name: "b.pdf", text: "x" }]).error!, /No Markdown/);
});

test("buildRuleSet: stored rules carry their source, the summary is small, and the engine can use the result", () => {
  const r = ingestZip(zip({ "Glossary/spelling.md": TERMS }));
  const b = buildRuleSet(r.files, r.skipped);
  assert.equal(b.stored.rules.length, 1);
  assert.deepEqual([b.stored.rules[0]!.file, b.stored.rules[0]!.section], ["Glossary/spelling.md", ["Guide", "Spelling"]]);
  assert.equal(b.summary.guidelineVersion, b.stored.guidelineVersion);
  assert.ok(JSON.stringify(b.summary).length < 1500);
  assert.equal(applyRules("Send an e-mail", b.stored.rules)?.suggestion, "Send an email");
});

test("the same content in a different zip order or with extra prose has the same guideline version", () => {
  const v = (files: Record<string, string>) => { const r = ingestZip(zip(files)); return buildRuleSet(r.files).stored.guidelineVersion; };
  assert.equal(v({ "a.md": TERMS, "b.md": "# B\n\nProse.\n" }), v({ "b.md": "# B\n\nOther prose.\n", "a.md": TERMS }));
});

test("rules that a validation error points at are left out of the stored set; warnings do not exclude", () => {
  const md = "# G\n\n## T\n\n| Don't use | Use |\n|---|---|\n| Log in | Sign in |\n| Cancel | Cancel request |\n| Foo | Bar |\n| Foo | Baz |\n";
  const r = ingestFiles([{ name: "g.md", text: md }]);
  const b = buildRuleSet(r.files);
  const triggers = b.stored.rules.map((x) => x.trigger);
  assert.ok(triggers.includes("Log in"));
  assert.ok(!triggers.includes("Cancel")); // rewrites its own output
  assert.ok(!triggers.includes("Foo")); // conflicting
  assert.ok((b.summary.excluded ?? 0) >= 3);
  assert.equal(b.summary.rules, b.stored.rules.length);
  assert.equal(applyRules("Cancel", b.stored.rules), null);
});

test("an empty-matching regex block never reaches the engine", () => {
  const md = "# G\n\n## R\n\n```cb-rule\ntype: regex\npattern: .*\nreplacement: x\n```\n\n| Don't use | Use |\n|---|---|\n| Log in | Sign in |\n";
  const b = buildRuleSet(ingestFiles([{ name: "g.md", text: md }]).files);
  assert.equal(applyRules("Log in", b.stored.rules)?.suggestion, "Sign in");
  assert.equal(applyRules("Save", b.stored.rules), null);
});
