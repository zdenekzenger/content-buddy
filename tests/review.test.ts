import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPatch, createRecord, detectSync, resolveConflict } from "../src/shared/ledger.ts";
import { counts, displayState, isIssue, itemVisible, matchesQuery } from "../src/shared/derive.ts";
import type { DiscoveredText, ReviewRecord, TextFlags } from "../src/shared/types.ts";

const flags: TextFlags = { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false };
const item = (text: string, record?: ReviewRecord, f: Partial<TextFlags> = {}): DiscoveredText => ({
  nodeId: "1:1", text, nodeName: "Primary button", screenId: "", screenName: "", screenContext: "", parentName: "Request form", pageName: "P",
  locationPath: ["Request form"], location: "P › Request form", flags: { ...flags, ...f }, ...(record ? { record } : {}),
});
const rec = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  ...createRecord(item("Submit request"), { id: "cb_a", now: "t0", reviewer: "A" }), ...over,
});

test("detectSync: conflict example from the brief", () => {
  const r = rec({ proposedCopy: "Send request" });
  assert.equal(detectSync(r, "Submit request"), "ok");
  assert.equal(detectSync(r, "Submit form"), "conflict");
});

test("detectSync: design already shows proposal, or a dismissed value, is not a conflict", () => {
  const r = rec({ proposedCopy: "Send request" });
  assert.equal(detectSync(r, "Send request"), "ok");
  assert.equal(detectSync({ ...r, dismissedCopy: "Submit form" }, "Submit form"), "ok");
  assert.equal(detectSync({ ...r, dismissedCopy: "Submit form" }, "Submit again"), "conflict");
});

test("an empty proposal never matches an emptied design layer", () => {
  assert.equal(detectSync(rec({ proposedCopy: "" }), ""), "conflict");
});

test("resolveConflict: keep proposal / keep design / dismiss", () => {
  const r = rec({ proposedCopy: "Send request", status: "approved" });
  const kp = resolveConflict(r, "Submit form", "keep_proposal", "t1");
  assert.deepEqual([kp.baselineCopy, kp.proposedCopy, kp.status], ["Submit form", "Send request", "approved"]);
  assert.equal(detectSync(kp, "Submit form"), "ok");
  const kd = resolveConflict(r, "Submit form", "keep_design", "t1");
  assert.deepEqual([kd.baselineCopy, kd.proposedCopy, kd.status], ["Submit form", "", "not_reviewed"]);
  assert.equal(kd.originalCopy, "Submit request"); // original is immutable
  const dm = resolveConflict(r, "Submit form", "dismiss", "t1");
  assert.deepEqual([dm.baselineCopy, dm.dismissedCopy], ["Submit request", "Submit form"]);
});

test("applyPatch only touches provided fields and stamps reviewer/time", () => {
  const r = applyPatch(rec(), { proposedCopy: "Send request" }, "t2", "Alex");
  assert.deepEqual([r.proposedCopy, r.status, r.notes, r.reviewer, r.updatedAt], ["Send request", "proposed", "", "Alex", "t2"]);
  assert.equal(applyPatch(r, { notes: "n" }, "t3", "").reviewer, "Alex"); // empty reviewer keeps the old one
});

test("displayState precedence", () => {
  assert.equal(displayState(item("x")), "not_reviewed");
  assert.equal(displayState(item("x", rec({ proposedCopy: "y", status: "proposed" }))), "proposed");
  assert.equal(displayState(item("x", rec({ proposedCopy: "y", status: "approved" }))), "approved");
  assert.equal(displayState(item("x", rec({ status: "proposed", proposedCopy: "y" }))), "proposed");
  assert.equal(displayState(item("x", rec({ status: "approved", proposedCopy: "y", appliedCopy: "y", syncState: "conflict" }))), "attention");
  assert.equal(displayState(item("x", rec({ status: "approved", proposedCopy: "y", appliedCopy: "y" }))), "applied");
  assert.equal(displayState(item("x", rec({ followUp: true, status: "proposed", proposedCopy: "y" }))), "attention");
  assert.equal(displayState(item("x", rec({ syncState: "missing" }))), "attention");
});

test("filters, counts and issues", () => {
  const items = [
    item("a"),
    item("b", rec({ proposedCopy: "B", status: "proposed" })),
    item("c", rec({ status: "approved", proposedCopy: "C", appliedCopy: "C" })),
    item("d", rec({ syncState: "conflict" })),
    item("e", undefined, { locked: true }),
    item("f", rec({ followUp: true })),
  ];
  assert.deepEqual(counts(items), { all: 6, not_reviewed: 2, proposed: 1, approved: 0, applied: 1, attention: 2 });
  assert.equal(isIssue(items[4]!), false, "a locked layer is only a warning");
  assert.equal(isIssue(items[3]!), true);
  assert.equal(itemVisible(items[1]!, "proposed", false), true);
});

test("search covers copy, proposal, layer and location, case-insensitively", () => {
  const d = item("Submit request", rec({ proposedCopy: "Send it" }));
  for (const q of ["SUBMIT", "send it", "primary", "request form", ""]) assert.equal(matchesQuery(d, q), true, q);
  assert.equal(matchesQuery(d, "zzz"), false);
});
