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
