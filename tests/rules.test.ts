import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, toStored } from "../src/guidelines/analyze.ts";
import { activeRules, packRules, parseMeta, parseSuppressions, replaceImpact, RULES_CHUNK_CHARS, RULES_MAX, unpackRules, type AiBrief, type Suppression } from "../src/shared/ruleSet.ts";
import type { StoredRule, StoredRules } from "../src/guidelines/stored.ts";

const md = (section: string, extra = "") => `# G\n\n## ${section}\n\n| Don't use | Use |\n|---|---|\n| Log in | Sign in |\n| e-mail | email |\n${extra}`;
const set = (text: string, name = "g.md"): StoredRules => toStored(analyze([{ name, text }]).rules);
const A = set(md("Wording"));
const sup = (ruleId: string): Suppression => ({ ruleId, at: "t", by: null });
const brief = (v: string | null, decision: AiBrief["decision"] = "active", kind: AiBrief["kind"] = "suggestion"): AiBrief => ({ guidelineVersion: v, kind, decision });

test("rules round-trip through chunks; damaged chunks and rules are dropped, never thrown", () => {
  const chunks = packRules(A.rules)!;
  assert.deepEqual(unpackRules(chunks), A.rules);
  assert.deepEqual(unpackRules(["{not json", "{}", '[{"id":1}]']), []);
  const bad = JSON.stringify([{ ...A.rules[0], kind: "bogus" }, A.rules[1]]);
  assert.equal(unpackRules([bad]).length, 1);
});

test("large sets split into chunks under the limit; an absurd set is refused", () => {
  const many: StoredRule[] = Array.from({ length: 1200 }, (_, i) => ({ ...A.rules[0]!, id: `r${i}`, trigger: `trigger number ${i} `.repeat(3) }));
  const chunks = packRules(many)!;
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.length <= RULES_CHUNK_CHARS));
  assert.equal(unpackRules(chunks).length, 1200);
  assert.equal(packRules(Array.from({ length: RULES_MAX + 1 }, () => A.rules[0]!)), null);
});

test("meta and suppressions parse defensively", () => {
  assert.equal(parseMeta("nope"), null);
  assert.equal(parseMeta(JSON.stringify({ convention: "provisional-v0", guidelineVersion: "rules-1", at: "t", by: "Z", summary: null }))!.by, "Z");
  assert.deepEqual(parseSuppressions('[{"ruleId":"a","at":"t","by":"Z"},{"x":1}]'), [{ ruleId: "a", at: "t", by: "Z" }]);
  assert.deepEqual(parseSuppressions("{"), []);
});

test("suppressed rules are left out of the active set", () => {
  const id = A.rules[0]!.id;
  assert.equal(activeRules(A, [sup(id)]).length, A.rules.length - 1);
  assert.deepEqual(activeRules(null, []), []);
});

test("first upload and an identical re-upload never ask for confirmation", () => {
  assert.equal(replaceImpact(null, A, [], []).needsConfirm, false);
  const same = replaceImpact(A, set(md("Wording", "\nExtra prose.\n")), [brief(A.guidelineVersion)], [sup(A.rules[0]!.id)]);
  assert.equal(same.sameVersion, true);
  assert.equal(same.needsConfirm, false);
});

test("a changed rule set with open suggestions or dismissals needs confirmation, and says how many", () => {
  const next = set(md("Wording").replace("| Sign in |", "| Log on |"));
  const i = replaceImpact(A, next, [brief(A.guidelineVersion), brief(A.guidelineVersion, "dismissed"), brief(A.guidelineVersion, "used"), brief("other")], []);
  assert.equal(i.sameVersion, false);
  assert.deepEqual([i.openSuggestions, i.dismissed, i.needsConfirm], [1, 1, true]);
  assert.equal(i.changed, 1);
});

test("a changed rule set with nothing attached to it does not ask", () => {
  const i = replaceImpact(A, set(md("Wording").replace("| Sign in |", "| Log on |")), [brief(A.guidelineVersion, "used"), brief(A.guidelineVersion, "active", "none")], []);
  assert.equal(i.needsConfirm, false);
});

test("renaming a section orphans suppressions: same version, but the confirmation names them as renamed", () => {
  const renamed = set(md("Terms"));
  assert.equal(renamed.guidelineVersion, A.guidelineVersion);
  const id = A.rules.find((r) => r.trigger === "Log in")!.id;
  const i = replaceImpact(A, renamed, [], [sup(id)]);
  assert.equal(i.orphanedSuppressions, 1);
  assert.equal(i.renamed, 1);
  assert.equal(i.needsConfirm, true);
});

import { effectiveVersion } from "../src/shared/ruleSet.ts";
import { makeEntry, unpackChunk, packEntries } from "../src/shared/aiState.ts";
import { applyPatch, createRecord, parseRecord, serializeRecord } from "../src/shared/ledger.ts";

test("effective version changes with suppressions and ignores ids that are not in the set", () => {
  const a = A.rules[0]!.id, b = A.rules[1]!.id;
  assert.equal(effectiveVersion(A, []), A.guidelineVersion);
  assert.equal(effectiveVersion(A, [sup("gone")]), A.guidelineVersion);
  const v1 = effectiveVersion(A, [sup(a)]), v2 = effectiveVersion(A, [sup(a), sup(b)]);
  assert.notEqual(v1, A.guidelineVersion);
  assert.notEqual(v1, v2);
  assert.equal(effectiveVersion(A, [sup(b), sup(a)]), v2); // order does not matter
});

test("an entry made by a rule keeps its source through storage; an AI entry has none", () => {
  const d = { nodeId: "1:1", text: "Log in", nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "P", locationPath: [], location: "P", flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } };
  const o = { kind: "suggestion" as const, suggestion: "Sign in", reason: "r", guidance: [{ file: "g.md" }], confidence: "high" as const };
  const back = unpackChunk(packEntries([makeEntry(d, o, "v", "t", "rules"), makeEntry({ ...d, nodeId: "1:2" }, o, "v", "t")])[0]!);
  assert.equal(back[0]!.source, "rules");
  assert.equal(back[1]!.source, undefined);
});

test("'Use suggestion' from a rule is recorded as a guideline-rule proposal and survives storage", () => {
  const d = { nodeId: "1:1", text: "Log in", nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "P", locationPath: [], location: "P", flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } };
  const base = createRecord(d, { id: "cb_1", now: "t0", reviewer: "Z" });
  const next = applyPatch(base, { proposedCopy: "Sign in", aiSource: { guidelineVersion: "v", kind: "rule" } }, "t1", "Z");
  assert.equal(next.proposalSource?.kind, "rule");
  assert.equal(parseRecord(serializeRecord(next))?.proposalSource?.kind, "rule");
  assert.equal(applyPatch(base, { proposedCopy: "Sign in", aiSource: { guidelineVersion: "v" } }, "t1", "Z").proposalSource?.kind, "ai");
  assert.equal(applyPatch(next, { proposedCopy: "Other" }, "t2", "Z").proposalSource, undefined);
});

import { aiView } from "../src/shared/aiState.ts";
import { applyRules, rulesProvider } from "../src/guidelines/engine.ts";
import { parseResult } from "../src/shared/aiContract.ts";

const dtx = (text: string) => ({ nodeId: "1:1", text, nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "P", locationPath: [], location: "P", flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } });
const RO = { kind: "suggestion" as const, suggestion: "Sign in", reason: "r", guidance: [{ file: "g.md" }], confidence: "high" as const };

test("a rule suggestion carries the ids of the rules behind it, through the contract and storage", async () => {
  const hit = applyRules("Log in", A.rules)!;
  assert.deepEqual(hit.rules.map((r) => r.id), [A.rules.find((r) => r.trigger === "Log in")!.id]);
  const res = await rulesProvider(A).review({ schema: 1, requestId: "rq", items: [{ id: "1", copy: "Log in", type: "button", component: "c", screen: "s" }] }, new AbortController().signal) as { results: Record<string, unknown>[] };
  const o = parseResult(res.results[0], "Log in");
  assert.equal(o.kind, "suggestion");
  if (o.kind === "suggestion") assert.deepEqual(o.ruleIds, hit.rules.map((r) => r.id));
  assert.equal((parseResult({ status: "suggestion", suggestion: "x", reason: "r", guidance: [{ file: "a" }], ruleIds: [1, "ok", ""] }, "y") as { ruleIds?: string[] }).ruleIds?.join(), "ok");
});

test("a rule entry is outdated as soon as the rule set's version moves (suppression, new upload, removal); a service entry is not", () => {
  const ruleEntry = makeEntry(dtx("Log in"), RO, "rules-1", "t", "rules");
  const svcEntry = makeEntry(dtx("Log in"), RO, "svc-1", "t");
  const meta = (rulesVersion: string | null) => ({ guidelineVersion: "svc-1", rulesVersion });
  assert.equal(aiView(ruleEntry, { text: "Log in" }, meta("rules-1"), false), "suggestion");
  assert.equal(aiView(ruleEntry, { text: "Log in" }, meta("rules-1~ab12cd"), false), "outdated");
  assert.equal(aiView(ruleEntry, { text: "Log in" }, meta(null), false), "outdated");
  assert.equal(aiView(svcEntry, { text: "Log in" }, meta("rules-9"), false), "suggestion");
  assert.equal(aiView(ruleEntry, { text: "Log in" }, { guidelineVersion: "svc-1" }, false), "outdated"); // untracked falls back to the old comparison (rules-1 vs svc-1)
});

test("results stamped with a suppression mark still count as made under their guideline version when replacing", () => {
  const next = set(md("Wording").replace("| Sign in |", "| Log on |"));
  const i = replaceImpact(A, next, [brief(`${A.guidelineVersion}~abc123`)], []);
  assert.equal(i.openSuggestions, 1);
});
