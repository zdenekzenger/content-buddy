import { test } from "node:test";
import assert from "node:assert/strict";
import { analyze, toStored } from "../src/guidelines/analyze.ts";
import { rulesProvider } from "../src/guidelines/engine.ts";
import { runCombined, type Source } from "../src/shared/aiCombined.ts";
import type { BatchResult, ReviewProvider } from "../src/shared/aiRunner.ts";
import { AI_SCHEMA, type ReviewItem, type ReviewRequest } from "../src/shared/aiContract.ts";

const set = toStored(analyze([{ name: "g.md", text: "# G\n\n## T\n\n| Don't use | Use |\n|---|---|\n| Log in | Sign in |\n| e-mail | email |\n" }]).rules);
const it = (id: string, copy: string): ReviewItem => ({ id, copy, type: "button", component: "c", screen: "s" });
const opts = (signal = new AbortController().signal) => ({ batchSize: 25, concurrency: 2, timeoutMs: 1000, signal });

/** A service that records what it was asked and answers every item with a suggestion. */
function spy(): { provider: ReviewProvider; asked: string[][] } {
  const asked: string[][] = [];
  return {
    asked,
    provider: { async review(req: ReviewRequest) {
      asked.push(req.items.map((i) => i.id));
      return { schema: AI_SCHEMA, requestId: req.requestId, guidelineVersion: "svc-1", results: req.items.map((i) => ({ id: i.id, status: "suggestion", suggestion: `${i.copy}!`, reason: "r", guidance: [{ file: "a.md" }] })) };
    } },
  };
}
const collect = () => { const got: { source: Source; id: string; kind: string }[] = []; return { got, onBatch: (r: BatchResult, source: Source) => { for (const i of r.items) got.push({ source, id: i.id, kind: r.outcomes.get(i.id)!.kind }); } }; };

test("rules answer first; only items without a rule suggestion are sent to the service", async () => {
  const svc = spy(), c = collect();
  const s = await runCombined(rulesProvider(set), svc.provider, [it("1", "Log in"), it("2", "Save"), it("3", "Send an e-mail"), it("4", "Cancel")], { ...opts(), onBatch: c.onBatch });
  assert.deepEqual(svc.asked, [["2", "4"]]);
  assert.deepEqual(c.got.map((g) => `${g.source}:${g.id}:${g.kind}`), ["rules:1:suggestion", "rules:3:suggestion", "service:2:suggestion", "service:4:suggestion"]);
  assert.deepEqual([s.total, s.matchedByRules, s.sentToService, s.serviceCompleted, s.cancelled], [4, 2, 2, 2, false]);
});

test("when every item matches a rule the service is never called", async () => {
  const svc = spy(), c = collect();
  const s = await runCombined(rulesProvider(set), svc.provider, [it("1", "Log in"), it("3", "e-mail")], { ...opts(), onBatch: c.onBatch });
  assert.equal(svc.asked.length, 0);
  assert.equal(s.sentToService, 0);
});

test("without a service, unmatched items are reported by the rules as no suggestion", async () => {
  const c = collect();
  const s = await runCombined(rulesProvider(set), null, [it("1", "Log in"), it("2", "Save")], { ...opts(), onBatch: c.onBatch });
  assert.deepEqual(c.got.map((g) => `${g.source}:${g.id}:${g.kind}`), ["rules:1:suggestion", "rules:2:none"]);
  assert.equal(s.sentToService, 0);
});

test("a failing service loses nothing: rule results were delivered first and the service items fail on their own", async () => {
  const c = collect();
  const bad: ReviewProvider = { async review() { throw new Error("503"); } };
  const s = await runCombined(rulesProvider(set), bad, [it("1", "Log in"), it("2", "Save")], { ...opts(), onBatch: c.onBatch });
  assert.deepEqual(c.got.map((g) => `${g.source}:${g.id}:${g.kind}`), ["rules:1:suggestion", "service:2:failed"]);
  assert.equal(s.serviceCompleted, 1);
});

test("cancelling during the service pass keeps the rule results", async () => {
  const ctl = new AbortController(), c = collect();
  const slow: ReviewProvider = { review: (_r, signal) => new Promise((_res, rej) => signal.addEventListener("abort", () => rej(new Error("aborted")))) };
  const p = runCombined(rulesProvider(set), slow, [it("1", "Log in"), it("2", "Save")], { ...opts(ctl.signal), onBatch: c.onBatch });
  setTimeout(() => ctl.abort(), 20);
  const s = await p;
  assert.equal(s.cancelled, true);
  assert.deepEqual(c.got.map((g) => g.source + ":" + g.id), ["rules:1"]);
});

test("cancelled before the run starts: nothing is sent anywhere", async () => {
  const ctl = new AbortController(); ctl.abort();
  const svc = spy(), c = collect();
  const s = await runCombined(rulesProvider(set), svc.provider, [it("1", "Save")], { ...opts(ctl.signal), onBatch: c.onBatch });
  assert.equal(svc.asked.length, 0);
  assert.equal(s.cancelled, true);
  assert.equal(c.got.length, 0);
});

test("a rules pass that itself fails sends those items to the service instead of dropping them", async () => {
  const svc = spy(), c = collect();
  const broken: ReviewProvider = { async review() { throw new Error("boom"); } };
  await runCombined(broken, svc.provider, [it("1", "Save")], { ...opts(), onBatch: c.onBatch });
  assert.deepEqual(svc.asked, [["1"]]);
});

test("many items are batched for the service by the normal batch size, rules see them in one pass", async () => {
  const svc = spy(), c = collect();
  const items = Array.from({ length: 60 }, (_, i) => it(`s${i}`, `Copy ${i}`));
  const s = await runCombined(rulesProvider(set), svc.provider, items, { ...opts(), onBatch: c.onBatch });
  assert.equal(s.sentToService, 60);
  assert.deepEqual(svc.asked.map((a) => a.length).sort((a, b) => b - a), [25, 25, 10]);
});

import { canReplace, makeEntry, serviceCache, type AiEntry } from "../src/shared/aiState.ts";
import { cacheKey, toReviewItem } from "../src/shared/aiContract.ts";

const dtx = (nodeId: string, text: string) => ({ nodeId, text, nodeName: "Label", screenId: "s", screenName: "s", screenContext: "", parentName: "c", pageName: "P", locationPath: [], location: "P", flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } });
const SUG = { kind: "suggestion" as const, suggestion: "Hi", reason: "r", guidance: [{ file: "a.md" }], confidence: "high" as const };

test("a valid earlier service answer is reused for an unmatched item without a request", async () => {
  const svc = spy(), c = collect();
  const cached = new Map([["2", { outcome: { kind: "none" as const }, guidelineVersion: "svc-1" }]]);
  const s = await runCombined(rulesProvider(set), svc.provider, [it("1", "Log in"), it("2", "Save"), it("3", "Cancel")], { ...opts(), cached: (i) => cached.get(i.id), onBatch: c.onBatch });
  assert.deepEqual(svc.asked, [["3"]]);
  assert.deepEqual(c.got.map((g) => `${g.source}:${g.id}:${g.kind}`), ["rules:1:suggestion", "service:2:none", "service:3:suggestion"]);
  assert.deepEqual([s.reusedFromService, s.sentToService], [1, 1]);
});

test("serviceCache holds valid service answers only: not rule results, not failures, not another version", () => {
  const meta = { guidelineVersion: "svc-1" };
  const e = (id: string, o: AiEntry["outcome"], gv: string | null, src?: "rules") => makeEntry(dtx(id, `Copy ${id}`), o, gv, "t", src);
  const m = new Map<string, AiEntry>([
    ["1", e("1", SUG, "svc-1")], ["2", e("2", SUG, "rules-1", "rules")], ["3", e("3", { kind: "failed", error: "x" }, "svc-1")],
    ["4", e("4", SUG, "svc-0")], ["5", e("5", { kind: "none" }, "svc-1")],
  ]);
  assert.deepEqual([...serviceCache(m, meta).values()].map((x) => x.nodeId).sort(), ["1", "5"]);
  assert.equal(serviceCache(m, { guidelineVersion: null }).size, 3); // no version known: every non-failed service answer counts (1, 4, 5)
  assert.ok(serviceCache(m, meta).has(cacheKey(toReviewItem(dtx("1", "Copy 1")), "svc-1"))); // keyed so the UI can look an item up
});

test("nothing replaces a suggestion that was used; everything else may be replaced", () => {
  const base = makeEntry(dtx("1", "Log in"), SUG, "v", "t");
  assert.equal(canReplace(undefined), true);
  assert.equal(canReplace(base), true);
  assert.equal(canReplace({ ...base, decision: "dismissed" }), true);
  assert.equal(canReplace({ ...base, decision: "used" }), false);
});
