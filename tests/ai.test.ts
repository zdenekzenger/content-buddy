import { test } from "node:test";
import assert from "node:assert/strict";
import { AI_SCHEMA, cacheKey, hashText, inferType, parseResponse, toReviewItem, type ReviewItem, type ReviewRequest } from "../src/shared/aiContract.ts";
import { runAnalysis, type BatchResult } from "../src/shared/aiRunner.ts";
import { aiCounts, aiView, evict, makeEntry, packEntries, planRun, unpackChunk, type AiEntry } from "../src/shared/aiState.ts";
import { mockProvider, MOCK_GUIDELINE_VERSION } from "../src/shared/mockService.ts";
import { applyPatch, createRecord, parseRecord, serializeRecord } from "../src/shared/ledger.ts";
import type { DiscoveredText } from "../src/shared/types.ts";

const d = (nodeId: string, text: string, over: Partial<DiscoveredText> = {}): DiscoveredText => ({
  nodeId, text, nodeName: "Label", screenId: "s", screenName: "Request form", screenContext: "", parentName: "Primary button", pageName: "P", locationPath: [], location: "P",
  flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false }, ...over,
});
const req = (items: ReviewItem[], requestId = "rq_1"): ReviewRequest => ({ schema: AI_SCHEMA, requestId, items });
const item = (id: string, copy: string, type = "button"): ReviewItem => ({ id, copy, type, component: "c", screen: "s" });
const ok = { schema: 1, requestId: "rq_1", guidelineVersion: "v1" };
const sug = { status: "suggestion", suggestion: "Submit request", reason: "Direct action.", guidance: [{ file: "actions.md", section: "Buttons" }], confidence: "high" };

/* ───────────── contract validation ───────────── */

test("a complete suggestion is accepted with reason, references and confidence", () => {
  const r = parseResponse({ ...ok, results: [{ id: "a", ...sug }] }, req([item("a", "Click here to submit your request")]));
  const o = r.outcomes.get("a")!;
  assert.equal(o.kind, "suggestion");
  if (o.kind === "suggestion") { assert.equal(o.suggestion, "Submit request"); assert.equal(o.confidence, "high"); assert.deepEqual(o.guidance, [{ file: "actions.md", section: "Buttons" }]); }
  assert.equal(r.guidelineVersion, "v1");
});

test("a suggestion without text, reason or guidance is never shown: it becomes a visible failure", () => {
  const cases: [string, Record<string, unknown>][] = [
    ["no text", { ...sug, suggestion: "  " }],
    ["no reason", { ...sug, reason: "" }],
    ["reason missing", (({ reason: _r, ...rest }) => rest)(sug)],
    ["empty guidance", { ...sug, guidance: [] }],
    ["guidance without file", { ...sug, guidance: [{ section: "x" }] }],
    ["guidance not an array", { ...sug, guidance: "actions.md" }],
  ];
  for (const [name, r] of cases) {
    const o = parseResponse({ ...ok, results: [{ id: "a", ...r }] }, req([item("a", "x")])).outcomes.get("a")!;
    assert.equal(o.kind, "failed", name);
  }
});

test("no_suggestion, failed and unknown statuses; a suggestion equal to the copy is no suggestion", () => {
  const rs = req([item("a", "Fine"), item("b", "x"), item("c", "x"), item("d", "Same")]);
  const r = parseResponse({ ...ok, results: [{ id: "a", status: "no_suggestion" }, { id: "b", status: "failed", error: "boom" }, { id: "c", status: 42 }, { id: "d", ...sug, suggestion: "Same" }] }, rs);
  assert.deepEqual(r.outcomes.get("a"), { kind: "none" });
  assert.deepEqual(r.outcomes.get("b"), { kind: "failed", error: "boom" });
  assert.equal(r.outcomes.get("c")!.kind, "failed");
  assert.deepEqual(r.outcomes.get("d"), { kind: "none" });
});

test("an item missing from the answer fails; extra and duplicate ids are ignored", () => {
  const r = parseResponse({ ...ok, results: [{ id: "a", status: "no_suggestion" }, { id: "a", ...sug }, { id: "zzz", ...sug }] }, req([item("a", "x"), item("b", "y")]));
  assert.deepEqual(r.outcomes.get("a"), { kind: "none" }); // first answer wins
  assert.equal(r.outcomes.get("b")!.kind, "failed");
  assert.equal(r.outcomes.size, 2);
});

test("a malformed answer fails every item and never throws", () => {
  const rs = req([item("a", "x"), item("b", "y")]);
  for (const raw of [null, "text", [], 7, { ...ok, schema: 2, results: [] }, { ...ok, requestId: "other", results: [] }, { ...ok, results: "no" }, { schema: 1 }]) {
    const r = parseResponse(raw, rs);
    assert.equal(r.outcomes.size, 2);
    for (const o of r.outcomes.values()) assert.equal(o.kind, "failed");
  }
});

test("confidence is optional: missing means medium; unknown values do not escalate", () => {
  const { confidence: _c, ...noConf } = sug;
  const a = parseResponse({ ...ok, results: [{ id: "a", ...noConf }, { id: "b", ...sug, confidence: "certain" }] }, req([item("a", "x"), item("b", "x")]));
  for (const id of ["a", "b"]) { const o = a.outcomes.get(id)!; assert.ok(o.kind === "suggestion" && o.confidence === "medium"); }
});

test("hashing and the cache key follow copy, context and guideline version", () => {
  const base = { copy: "Save", type: "button", component: "c", screen: "s" };
  assert.equal(hashText("a"), hashText("a"));
  assert.notEqual(hashText("a"), hashText("b"));
  assert.equal(cacheKey(base, "v1"), cacheKey({ ...base }, "v1"));
  for (const changed of [{ copy: "Save!" }, { type: "link" }, { component: "d" }, { screen: "t" }]) assert.notEqual(cacheKey({ ...base, ...changed }, "v1"), cacheKey(base, "v1"));
  assert.notEqual(cacheKey(base, "v2"), cacheKey(base, "v1"));
  assert.notEqual(cacheKey(base, null), cacheKey(base, "v1"));
});

test("text type is inferred from layer names, defaulting to text", () => {
  assert.equal(inferType({ nodeName: "Label", parentName: "Primary Button" }), "button");
  assert.equal(inferType({ nodeName: "msg", parentName: "Error state" }), "error");
  assert.equal(inferType({ nodeName: "Toast text", parentName: "x" }), "notification");
  assert.equal(inferType({ nodeName: "Text", parentName: "Frame 12" }), "text");
  assert.equal(toReviewItem(d("1:1", "Hi")).screen, "Request form");
});

/* ───────────── AI state is separate from review state ───────────── */

const meta = { guidelineVersion: "v1" };
const entryFor = (x: DiscoveredText, o: AiEntry["outcome"], gv: string | null = "v1") => makeEntry(x, o, gv, "t");
const SUG = { kind: "suggestion" as const, suggestion: "Submit request", reason: "r", guidance: [{ file: "a.md" }], confidence: "high" as const };

test("view states: suggestion, none, failed, outdated by copy, outdated by guidelines, dismissed, used, low", () => {
  const x = d("1", "Click here to submit");
  assert.equal(aiView(undefined, x, meta, false), "none");
  assert.equal(aiView(entryFor(x, SUG), x, meta, false), "suggestion");
  assert.equal(aiView(entryFor(x, { kind: "none" }), x, meta, false), "no_suggestion");
  assert.equal(aiView(entryFor(x, { kind: "failed", error: "e" }), x, meta, false), "failed");
  assert.equal(aiView(entryFor(x, SUG), d("1", "Click here to submit now"), meta, false), "outdated");
  assert.equal(aiView(entryFor(x, SUG, "v0"), x, meta, false), "outdated");
  assert.equal(aiView({ ...entryFor(x, SUG), decision: "dismissed" }, x, meta, false), "dismissed");
  assert.equal(aiView({ ...entryFor(x, SUG), decision: "used" }, x, meta, false), "used");
  assert.equal(aiView(entryFor(x, SUG), d("1", "Submit request"), meta, false), "used"); // the design already shows it
  const low = { ...SUG, confidence: "low" as const };
  assert.equal(aiView(entryFor(x, low), x, meta, false), "low");
  assert.equal(aiView(entryFor(x, low), x, meta, true), "suggestion");
});

test("a failed entry stays failed even when the copy changed (it is retryable, not outdated)", () => {
  const x = d("1", "a");
  assert.equal(aiView(entryFor(x, { kind: "failed", error: "e" }), d("1", "b"), meta, false), "failed");
});

test("counts", () => {
  const a = d("1", "a"), b = d("2", "b"), c = d("3", "c"), e = d("4", "e");
  const m = new Map([[a.nodeId, entryFor(a, SUG)], [b.nodeId, entryFor(b, { kind: "failed", error: "x" })], [c.nodeId, entryFor(c, { kind: "none" })]]);
  assert.deepEqual(aiCounts([a, b, c, e], m, meta, false), { suggestions: 1, outdated: 0, failed: 1, analysed: 2, unanalysed: 2 });
});

test("AI never reads or writes review status: applying a patch without aiSource keeps statuses as before", () => {
  const rec = createRecord(d("1", "Click here"), { id: "cb_1", now: "t", reviewer: "A" });
  const used = applyPatch(rec, { proposedCopy: "Submit", aiSource: { guidelineVersion: "v1" } }, "t2", "Ana");
  assert.equal(used.status, "proposed"); // never approved by the AI path
  assert.equal(used.appliedCopy, null);
  assert.deepEqual(used.proposalSource, { kind: "ai", acceptedBy: "Ana", at: "t2", guidelineVersion: "v1" });
});

test("proposal source survives storage, stays through status changes, and is cleared by any other edit", () => {
  const rec = createRecord(d("1", "Click here"), { id: "cb_1", now: "t", reviewer: "A" });
  const used = applyPatch(rec, { proposedCopy: "Submit", aiSource: { guidelineVersion: null } }, "t2", "Ana");
  assert.deepEqual(parseRecord(serializeRecord(used))!.proposalSource, used.proposalSource);
  assert.ok(applyPatch(used, { status: "approved" }, "t3", "Bo").proposalSource);   // approving by a person keeps the provenance
  assert.ok(applyPatch(used, { notes: "n" }, "t3", "Bo").proposalSource);
  assert.equal(applyPatch(used, { proposedCopy: "Submit it" }, "t3", "Bo").proposalSource, undefined); // hand edit
  assert.equal(applyPatch(used, { proposedCopy: "" }, "t3", "Bo").proposalSource, undefined);
});

/* ───────────── planning, cache, de-duplication ───────────── */

test("plan: identical copy and context is sent once and answers every layer", () => {
  const list = [d("1", "Save"), d("2", "Save"), d("3", "Cancel")];
  const p = planRun(list, new Map(), { guidelineVersion: null });
  assert.equal(p.send.length, 2);
  assert.deepEqual(p.targets.get("1")!.map((x) => x.nodeId), ["1", "2"]);
});

test("plan: cached results are reused, other layers with the same text reuse them too, failures never cache", () => {
  const a = d("1", "Save"), b = d("2", "Save"), c = d("3", "Cancel"), f = d("4", "Close");
  const entries = new Map([[a.nodeId, entryFor(a, SUG)], [c.nodeId, entryFor(c, { kind: "failed", error: "x" })]]);
  const p = planRun([a, b, c, f], entries, meta);
  assert.deepEqual(p.reused.map((r) => r.d.nodeId).sort(), ["1", "2"]); // a is its own cache hit; b borrows from a
  assert.deepEqual(p.send.map((i) => i.id).sort(), ["3", "4"]);          // failed c is retried
});

test("plan: changed copy, changed context, changed guidelines or force all cause a new request", () => {
  const a = d("1", "Save");
  const entries = new Map([[a.nodeId, entryFor(a, SUG)]]);
  assert.equal(planRun([d("1", "Save!")], entries, meta).send.length, 1);
  assert.equal(planRun([d("1", "Save", { screenName: "Other" })], entries, meta).send.length, 1);
  assert.equal(planRun([a], entries, { guidelineVersion: "v2" }).send.length, 1);
  assert.equal(planRun([a], entries, meta, true).send.length, 1);
  assert.equal(planRun([a], entries, meta).send.length, 0);
});

test("plan: empty copy is skipped", () => {
  assert.equal(planRun([d("1", "  ")], new Map(), meta).send.length, 0);
});

/* ───────────── storage format ───────────── */

test("entries pack into bounded chunks and round-trip", () => {
  const list = Array.from({ length: 800 }, (_, i) => entryFor(d(`1:${i}`, `Text ${i} ${"x".repeat(60)}`), { ...SUG, reason: "é".repeat(80) }));
  const chunks = packEntries(list);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.length <= 40_000 + 2000);
  const back = chunks.flatMap(unpackChunk);
  assert.deepEqual(back, list);
});

test("damaged storage loses entries, not the plugin", () => {
  assert.deepEqual(unpackChunk("{{{"), []);
  assert.deepEqual(unpackChunk("{}"), []);
  assert.deepEqual(unpackChunk(JSON.stringify([{ nodeId: "1" }, { nodeId: "2", textHash: "h", cacheKey: "k", outcome: { kind: "suggestion", suggestion: "x" } }, null])), []);
});

test("eviction keeps open suggestions and drops the oldest others", () => {
  const m = new Map<string, AiEntry>();
  const open = entryFor(d("open", "o"), SUG);
  m.set("open", open);
  for (let i = 0; i < 5; i++) m.set(`n${i}`, entryFor(d(`n${i}`, `t${i}`), { kind: "none" }));
  evict(m, 3);
  assert.equal(m.size, 3);
  assert.ok(m.has("open"));
  assert.ok(!m.has("n0") && m.has("n4"));
});

/* ───────────── runner + mock service: every contract response ───────────── */

const fast = { latencyMs: 0 };
const items = (n: number): ReviewItem[] => Array.from({ length: n }, (_, i) => item(`i${i}`, i % 2 ? "Already fine" : "Click here to submit your request"));

async function run(provider: ReturnType<typeof mockProvider>, list: ReviewItem[], over: Partial<Parameters<typeof runAnalysis>[2]> = {}) {
  const results: BatchResult[] = [];
  const ctl = new AbortController();
  const summary = await runAnalysis(provider, list, { batchSize: 4, concurrency: 2, timeoutMs: 2000, signal: ctl.signal, onBatch: (r) => results.push(r), ...over });
  return { results, summary, ctl };
}
const all = (rs: BatchResult[]) => new Map(rs.flatMap((r) => [...r.outcomes]));

test("runner: items are batched and every item gets one outcome", async () => {
  const { results, summary } = await run(mockProvider(fast), items(10));
  assert.equal(results.length, 3); // 4 + 4 + 2
  assert.equal(all(results).size, 10);
  assert.deepEqual(summary, { cancelled: false, sent: 10, completed: 10 });
  assert.equal(results[0]!.guidelineVersion, MOCK_GUIDELINE_VERSION);
});

test("mock normal: suggestion and no_suggestion", async () => {
  const { results } = await run(mockProvider(fast), items(2));
  const m = all(results);
  assert.equal(m.get("i0")!.kind, "suggestion");
  assert.equal(m.get("i1")!.kind, "none");
});

test("mock mixed: failed, malformed, missing reason and missing guidance all surface as failures inside a batch that otherwise works", async () => {
  const list = Array.from({ length: 6 }, (_, i) => item(`m${i}`, "Click here to submit your request"));
  const { results } = await run(mockProvider({ mode: "mixed", ...fast }), list, { batchSize: 6 });
  const m = all(results);
  const errs = list.map((i) => { const o = m.get(i.id)!; return o.kind === "failed" ? o.error : o.kind; });
  assert.equal(errs[0], "suggestion");
  assert.equal(errs[1], "suggestion");
  assert.match(errs[2]!, /could not be reached/);   // failed
  assert.match(errs[3]!, /Unreadable/);             // malformed
  assert.match(errs[4]!, /no guideline reference/); // missing guidance
  assert.match(errs[5]!, /no reason/);              // missing reason
});

test("mock batch_error: every second request fails as a whole, the rest succeed, and a retry can succeed", async () => {
  const provider = mockProvider({ mode: "batch_error", ...fast });
  const first = await run(provider, items(8), { batchSize: 4, concurrency: 1 });
  const kinds = first.results.map((r) => [...r.outcomes.values()].every((o) => o.kind === "failed"));
  assert.deepEqual(kinds, [false, true]);
  const failedIds = first.results[1]!.items;
  const retry = await run(provider, failedIds, { batchSize: 4 });
  assert.ok([...all(retry.results).values()].every((o) => o.kind !== "failed")); // third call succeeds
});

test("mock timeout: a service that never answers is reported as failed, not waited on forever", async () => {
  const { results, summary } = await run(mockProvider({ mode: "timeout", ...fast }), items(3), { timeoutMs: 40 });
  assert.equal(results.length, 1);
  const o = [...all(results).values()];
  assert.ok(o.every((x) => x.kind === "failed" && /did not answer/.test(x.error)));
  assert.equal(summary.cancelled, false);
});

test("cancel: stops sending, keeps what already arrived, reports cancelled", async () => {
  const ctl = new AbortController();
  const results: BatchResult[] = [];
  const provider = mockProvider({ latencyMs: 20 });
  const p = runAnalysis(provider, items(40), { batchSize: 4, concurrency: 1, timeoutMs: 2000, signal: ctl.signal, onBatch: (r) => { results.push(r); if (results.length === 2) ctl.abort(); } });
  const summary = await p;
  assert.equal(summary.cancelled, true);
  assert.equal(results.length, 2);
  assert.ok(summary.completed < 40);
});

test("cancel while a request is in flight does not report that batch", async () => {
  const ctl = new AbortController();
  const results: BatchResult[] = [];
  const p = runAnalysis(mockProvider({ mode: "timeout", ...fast }), items(4), { batchSize: 4, concurrency: 1, timeoutMs: 5000, signal: ctl.signal, onBatch: (r) => results.push(r) });
  setTimeout(() => ctl.abort(), 20);
  const summary = await p;
  assert.equal(summary.cancelled, true);
  assert.equal(results.length, 0);
});

test("a provider that throws or answers garbage fails its batch only", async () => {
  let n = 0;
  const provider = { review: async (r: ReviewRequest) => { n++; if (n === 1) throw new Error("network down"); return n === 2 ? "garbage" : { schema: 1, requestId: r.requestId, results: r.items.map((i) => ({ id: i.id, status: "no_suggestion" })) }; } };
  const { results } = await run(provider, items(12), { concurrency: 1 });
  assert.equal(results.length, 3);
  const [a, b, c] = results.map((r) => [...r.outcomes.values()]);
  assert.ok(a!.every((o) => o.kind === "failed" && o.error === "network down"));
  assert.ok(b!.every((o) => o.kind === "failed"));
  assert.ok(c!.every((o) => o.kind === "none"));
});

/* ───────────── the ten-case test set (docs/ai-test-set.md) ───────────── */

test("test set: the built-in service answers the ten representative cases as documented", async () => {
  const cases: [string, string, string | null, string][] = [
    ["button", "Click here to submit your request", "Submit request", "actions.md"],
    ["form label", "Please enter your Email Address", "Email address", "forms.md"],
    ["error", "Error: invalid phone number", "Enter a valid phone number.", "errors.md"],
    ["empty state", "No results found", "Nothing here yet. Add an item to get started.", "empty-states.md"],
    ["notification", "Your request has been successfully submitted!", "Request submitted", "notifications.md"],
    ["text", "Log in to continue", "Sign in to continue", "glossary.md"],
    ["text", "Submit your PTO request", "Submit your paid time off (PTO) request", "acronyms.md"],
    ["button", "Submit Your Request", "Submit your request", "capitalization.md"],
    ["text", "Due on 12/04/2026 at 3:00 PM", "Due on Dec 4, 2026 at 3 PM", "dates-and-times.md"],
    ["button", "Submit request", null, ""],
  ];
  const list = cases.map(([type, copy], i) => item(`c${i}`, copy, type));
  const { results } = await run(mockProvider(fast), list, { batchSize: 10 });
  const m = all(results);
  cases.forEach(([, , want, file], i) => {
    const o = m.get(`c${i}`)!;
    if (want === null) assert.equal(o.kind, "none", "already-good copy must get no suggestion");
    else { assert.ok(o.kind === "suggestion", cases[i]![1]); if (o.kind === "suggestion") { assert.equal(o.suggestion, want); assert.ok(o.guidance.some((g) => g.file === file)); } }
  });
});

test("the low-confidence example is marked low", async () => {
  const { results } = await run(mockProvider(fast), [item("a", "Oops! That did not work", "error")]);
  const o = all(results).get("a")!;
  assert.ok(o.kind === "suggestion" && o.confidence === "low");
});

test("service URL: https only, no embedded credentials, otherwise empty (built-in test service)", async () => {
  const { sanitizeEndpoint } = await import("../src/shared/aiConfig.ts");
  assert.equal(sanitizeEndpoint(""), "");
  assert.equal(sanitizeEndpoint("http://example.com/review"), "");
  assert.equal(sanitizeEndpoint("https://user:pw@example.com/review"), "");
  assert.equal(sanitizeEndpoint("not a url"), "");
  assert.equal(sanitizeEndpoint(" https://gateway.example.com/review "), "https://gateway.example.com/review");
});
