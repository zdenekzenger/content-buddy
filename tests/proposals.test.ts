import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, toStored } from "../src/guidelines/analyze.ts";
import { buildRuleSet } from "../src/guidelines/ingest.ts";
import { proposalToRule, proposalsFrom } from "../src/guidelines/propose.ts";
import { applyRules } from "../src/guidelines/engine.ts";
import { activeRules, effectiveVersion, parseProposalList } from "../src/shared/ruleSet.ts";

const TEXT = `# G\n\n## Words\n\nUse "Tap" instead of "Click".\n\nDon't use "login" as a noun.\n\nCapitalize "Paylocity".\n\nAvoid "12:00 AM" in times.\n\nKeep it short and friendly.\n\n| Don't use | Use |\n|---|---|\n| Log in | Sign in |\n\nUse "Log in" instead of "Sign on".\n`;
const analysis = () => analyze([{ name: "g.md", text: TEXT }]);

test("prose that names wording becomes a proposal; nothing becomes a rule", () => {
  const a = analysis();
  assert.deepEqual(a.rules.map((r) => r.trigger), ["Log in"]); // only the table row
  const p = proposalsFrom(a, a.rules.map((r) => ({ trigger: r.trigger })));
  const by = Object.fromEntries(p.map((x) => [x.trigger, x]));
  assert.equal(by["Click"]?.replacement, "Tap");
  assert.equal(by["login"]?.replacement, null); // says what to avoid, not what to write: the person must type it
  assert.equal(by["Paylocity"]?.kind, "capitalize");
  assert.equal(by["12:00 AM"], undefined); // digits: cannot be matched literally
});

test("a proposal for wording an uploaded rule already covers is left out, and so is one already decided", () => {
  const a = analysis();
  const p = proposalsFrom(a, a.rules.map((r) => ({ trigger: r.trigger })));
  assert.ok(!p.some((x) => x.trigger === "Log in"));
  const tap = p.find((x) => x.trigger === "Click")!;
  assert.ok(!proposalsFrom(a, [], new Set([tap.id])).some((x) => x.id === tap.id));
});

test("buildRuleSet returns proposals next to the rules", () => {
  const b = buildRuleSet([{ name: "g.md", text: TEXT }]);
  assert.ok(b.proposals.length >= 3);
  assert.equal(b.stored.rules.length, 1);
});

test("accepting needs a usable replacement; a capitalization proposal needs none", () => {
  const p = proposalsFrom(analysis(), []);
  const login = p.find((x) => x.trigger === "login")!;
  assert.equal(proposalToRule(login), null);
  assert.equal(proposalToRule(login, "1"), null);
  const r = proposalToRule(login, "account")!;
  assert.deepEqual([r.kind, r.trigger, r.replacement, r.confidence], ["replace", "login", "account", "medium"]);
  assert.equal(proposalToRule(p.find((x) => x.trigger === "Paylocity")!)!.kind, "capitalize");
});

test("accepted rules run with the uploaded ones, change the version, and defer to an uploaded rule for the same wording", () => {
  const a = analysis();
  const stored = toStored(a.rules);
  const acc = proposalToRule(proposalsFrom(a, []).find((x) => x.trigger === "Click")!)!;
  assert.equal(activeRules(stored, [], [acc]).length, stored.rules.length + 1);
  assert.equal(applyRules("Click here", activeRules(stored, [], [acc]))?.suggestion, "Tap here");
  assert.equal(applyRules("Click here", activeRules(stored, []))?.suggestion, undefined);
  assert.notEqual(effectiveVersion(stored, [], [acc]), stored.guidelineVersion);
  assert.equal(effectiveVersion(stored, [], []), stored.guidelineVersion);
  const dup = { ...acc, trigger: "log in" };
  assert.equal(activeRules(stored, [], [dup]).length, stored.rules.length); // the uploaded rule wins
});

test("damaged proposal data loses the entries, never throws", () => {
  assert.deepEqual(parseProposalList("not json"), []);
  assert.deepEqual(parseProposalList(JSON.stringify([{ id: 1 }, { id: "a", trigger: "x", kind: "bogus" }])), []);
});
