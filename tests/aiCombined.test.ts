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
