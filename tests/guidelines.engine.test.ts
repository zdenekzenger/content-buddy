import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, toStored, type StoredRule } from "../src/guidelines/analyze.ts";
import { applyRules, rulesProvider } from "../src/guidelines/engine.ts";
import { parseResponse, AI_SCHEMA, type ReviewRequest } from "../src/shared/aiContract.ts";
import { runAnalysis } from "../src/shared/aiRunner.ts";

const md = `# Guide

## Terminology

| ✅ **Do** | ❌ **Don't do** |
| --- | --- |
| lifecycle | life cycle, life-cycle |
| email | e-mail |
| internet | Internet |

## Wording

| Don't use | Use |
|---|---|
| Log in | Sign in |
| Click here to | Remove phrase |
| Cancel | Dismiss |
| Cancel | Close |

## Acronyms

| Acronym | Expansion |
|---|---|
| PTO | paid time off |
`;
const set = toStored(analyze([{ name: "guide.md", text: md }]).rules);
const rules: StoredRule[] = set.rules;
const one = (copy: string) => applyRules(copy, rules);

test("replace keeps the sentence-start capital and never touches unrelated words", () => {
  assert.equal(one("Log in to continue")?.suggestion, "Sign in to continue");
  assert.equal(one("Please log in")?.suggestion, "Please sign in");
  assert.equal(one("Catalog")?.suggestion, undefined);
  assert.equal(one("Review the life cycle and life-cycle")?.suggestion, "Review the lifecycle and lifecycle");
});

test("remove takes the phrase and its space and restores a sentence start", () => {
  assert.equal(one("Click here to save")?.suggestion, "Save");
});

test("capitalization rule flags the wrong casing only", () => {
  assert.equal(one("Use the Internet")?.suggestion, "Use the internet");
  assert.equal(one("Use the internet"), null);
  assert.equal(one("Use the Internet")?.confidence, "medium");
});

test("acronym: first use is spelled out, an already spelled-out or parenthesized use is left alone", () => {
  assert.equal(one("Request PTO")?.suggestion, "Request paid time off (PTO)");
  assert.equal(one("Request paid time off (PTO)"), null);
  assert.equal(one("Request paid time off or PTO"), null);
});

test("conflicting rules give no recommendation rather than choosing", () => {
  assert.equal(one("Cancel"), null);
});

test("already-correct copy and empty copy produce nothing", () => {
  assert.equal(one("Sign in"), null);
  assert.equal(one(""), null);
});

test("confidence is the lowest of the rules used; reason and guidance point at the source", () => {
  const h = one("Log in to the Internet")!;
  assert.equal(h.confidence, "medium");
  assert.equal(h.suggestion, "Sign in to the internet");
  assert.equal(h.rules.length, 2);
});

test("one rule's output does not trigger another (single pass)", () => {
  const chain: StoredRule[] = [
    { id: "a", kind: "replace", trigger: "alpha", replacement: "beta", caseSensitive: false, wholeWord: true, confidence: "high", file: "f.md", section: ["S"], line: 1 },
    { id: "b", kind: "replace", trigger: "beta", replacement: "gamma", caseSensitive: false, wholeWord: true, confidence: "high", file: "f.md", section: ["S"], line: 2 },
  ];
  assert.equal(applyRules("alpha", chain)?.suggestion, "beta");
});

test("the provider answers the review contract and passes its validation", async () => {
  const provider = rulesProvider(set);
  const req: ReviewRequest = { schema: AI_SCHEMA, requestId: "rq_1", items: [
    { id: "1", copy: "Log in", type: "button", component: "c", screen: "s" },
    { id: "2", copy: "Save", type: "button", component: "c", screen: "s" },
  ] };
  const parsed = parseResponse(await provider.review(req, new AbortController().signal), req);
  assert.equal(parsed.guidelineVersion, set.guidelineVersion);
  const a = parsed.outcomes.get("1")!, b = parsed.outcomes.get("2")!;
  assert.equal(a.kind, "suggestion");
  if (a.kind === "suggestion") { assert.equal(a.suggestion, "Sign in"); assert.deepEqual(a.guidance, [{ file: "guide.md", section: "Guide › Wording" }]); assert.equal(a.confidence, "high"); }
  assert.equal(b.kind, "none");
});

test("it runs through the same analysis runner as every provider", async () => {
  const items = [{ id: "1", copy: "Log in", type: "button", component: "c", screen: "s" }];
  const got: string[] = [];
  await runAnalysis(rulesProvider(set), items, { batchSize: 25, concurrency: 2, timeoutMs: 1000, signal: new AbortController().signal, onBatch: (r) => got.push(r.outcomes.get("1")!.kind) });
  assert.deepEqual(got, ["suggestion"]);
});
