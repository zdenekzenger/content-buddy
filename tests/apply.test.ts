import { test } from "node:test";
import assert from "node:assert/strict";
import { canRevert, isBatchCandidate, markApplied, markReverted, planApply } from "../src/shared/apply.ts";
import { createRecord } from "../src/shared/ledger.ts";
import type { DiscoveredText, ReviewRecord, TextFlags } from "../src/shared/types.ts";

const flags: TextFlags = { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false };
const base = (text: string, over: Partial<ReviewRecord> | null, f: Partial<TextFlags> = {}): DiscoveredText => {
  const d: DiscoveredText = { nodeId: "1:1", text, nodeName: "Btn", screenId: "", screenName: "", screenContext: "", parentName: "F", pageName: "P", locationPath: ["F"], location: "P › F", flags: { ...flags, ...f } };
  if (over) d.record = { ...createRecord(d, { id: "cb_a", now: "t0", reviewer: "A" }), ...over };
  return d;
};

test("ready: proposal differs, nothing blocking", () => {
  const p = planApply(base("Submit request", { proposedCopy: "Send request", status: "approved" }));
  assert.deepEqual([p.ready, p.reasons], [true, []]);
});

test("blocked: no record, empty or identical proposal", () => {
  assert.equal(planApply(base("x", null)).ready, false);
  assert.equal(planApply(base("x", { proposedCopy: "" })).ready, false);
  assert.match(planApply(base("x", { proposedCopy: "x" })).reasons[0]!, /already shows/);
});

test("blocked: conflict, locked, missing font, variable-bound", () => {
  const r = { proposedCopy: "y", syncState: "conflict" as const };
  assert.match(planApply(base("x", r)).reasons.join(), /Resolve the conflict/);
  const p = planApply(base("x", { proposedCopy: "y" }, { locked: true, missingFont: true, boundToVariable: true }));
  assert.equal(p.reasons.length, 3);
});

test("mixed styles blocked unless flatten opt-in, which adds a warning", () => {
  const d = base("x", { proposedCopy: "y" }, { mixedFonts: true });
  assert.equal(planApply(d).ready, false);
  const p = planApply(d, { flattenMixed: true });
  assert.equal(p.ready, true);
  assert.match(p.warnings.join(), /flattened/);
});

test("warnings: hidden, instance override, much longer copy", () => {
  const p = planApply(base("Hi", { proposedCopy: "A much longer sentence" }, { hidden: true, insideInstance: true }));
  assert.equal(p.ready, true);
  assert.equal(p.warnings.length, 3);
});

test("batch candidates are Approved items with a proposal", () => {
  assert.equal(isBatchCandidate(base("x", { status: "approved", proposedCopy: "y" })), true);
  assert.equal(isBatchCandidate(base("x", { status: "proposed", proposedCopy: "y" })), false);
  assert.equal(isBatchCandidate(base("x", { status: "approved", proposedCopy: "" })), false);
  assert.equal(isBatchCandidate(base("x", null)), false);
});

test("apply then revert round-trip restores the baseline", () => {
  const r0 = base("Submit request", { proposedCopy: "Send request", status: "approved" }).record!;
  const applied = markApplied(r0, "Submit request", "Send request", "t1", "Alex");
  assert.deepEqual([applied.status, applied.baselineCopy, applied.revertCopy, applied.originalCopy], ["approved", "Send request", "Submit request", "Submit request"]);
  assert.deepEqual(canRevert(applied, "Send request"), { ok: true });
  const reverted = markReverted(applied, "t2", "Alex");
  assert.deepEqual([reverted.status, reverted.baselineCopy, reverted.revertCopy, reverted.proposedCopy], ["proposed", "Submit request", null, "Send request"]);
});

test("revert refused when the design changed after apply, or nothing was applied", () => {
  const applied = markApplied(base("a", { proposedCopy: "b" }).record!, "a", "b", "t1", "");
  assert.equal(canRevert(applied, "edited elsewhere").ok, false);
  assert.equal(canRevert(base("a", { proposedCopy: "b" }).record, "a").ok, false);
  assert.equal(canRevert(undefined, "a").ok, false);
});
