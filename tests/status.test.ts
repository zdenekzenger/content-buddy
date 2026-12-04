import test from "node:test";
import assert from "node:assert/strict";
import { applyPatch, createRecord, parseRecord, serializeRecord } from "../src/shared/ledger.ts";
import { countStatuses, getApplicationState, getDisplayStatus, getIssueState, isBlocked, isVisible, sanitizeStatusFilter } from "../src/shared/status.ts";
import { markerKind, markerShown } from "../src/shared/markers.ts";
import { clusterPoints } from "../src/shared/cluster.ts";
import { parseStatus } from "../src/shared/importPlan.ts";
import type { DiscoveredText, ReviewRecord } from "../src/shared/types.ts";

const d: DiscoveredText = { nodeId: "1:1", text: "Hi", nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "P", locationPath: [], location: "P",
  flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } };
const rec = (o: Partial<ReviewRecord> = {}): ReviewRecord => ({ ...createRecord(d, { id: "cb_a", now: "t", reviewer: "" }), ...o });

test("display status priority: Needs attention > Applied > Approved > Proposed > Not reviewed", () => {
  assert.equal(getDisplayStatus(undefined), "not_reviewed");
  assert.equal(getDisplayStatus(rec({ status: "proposed", proposedCopy: "x" })), "proposed");
  assert.equal(getDisplayStatus(rec({ status: "approved", proposedCopy: "x" })), "approved");
  const applied = rec({ status: "approved", proposedCopy: "x", appliedCopy: "x" });
  assert.equal(getDisplayStatus(applied), "applied");
  assert.equal(getDisplayStatus(applied, { sync: "conflict" }), "attention");
  assert.equal(getDisplayStatus(rec({ followUp: true }), {}), "attention");
});
test("application state refers to the current proposal only", () => {
  assert.equal(getApplicationState(rec({ status: "approved", proposedCopy: "x", appliedCopy: "x" })), "applied");
  assert.equal(getApplicationState(rec({ status: "approved", proposedCopy: "y", appliedCopy: "x" })), "not_applied");
  assert.equal(getApplicationState(rec({ status: "approved" })), "not_applied");
});
test("issue state: conflict/missing/blocked; warnings are not issues", () => {
  assert.equal(getIssueState(rec(), { sync: "conflict" }), "conflict");
  assert.equal(getIssueState(rec(), { sync: "missing" }), "missing_layer");
  assert.equal(getIssueState(rec(), { blocked: true }), "blocked");
  assert.equal(getIssueState(rec(), {}), "none");
  assert.equal(isBlocked(rec({ status: "approved", proposedCopy: "x" }), 1), true);
  assert.equal(isBlocked(rec({ status: "proposed", proposedCopy: "x" }), 1), false);
});
test("transitions: approval never applies; editing an approved proposal returns to Proposed; clearing returns to Not reviewed", () => {
  let r = applyPatch(rec(), { proposedCopy: "Hello" }, "t1", "A");
  assert.equal(r.status, "proposed");
  r = applyPatch(r, { status: "approved" }, "t2", "A");
  assert.equal(r.status, "approved");
  assert.equal(getApplicationState(r), "not_applied");
  r = applyPatch(r, { proposedCopy: "Hello!" }, "t3", "A");
  assert.equal(r.status, "proposed");
  r = applyPatch(r, { proposedCopy: "" }, "t4", "A");
  assert.equal(r.status, "not_reviewed");
  assert.equal(applyPatch(rec(), { status: "proposed" }, "t", "").status, "not_reviewed", "Proposed needs a proposal");
  const applied = rec({ status: "approved", proposedCopy: "x", appliedCopy: "x", notes: "keep" });
  const edited = applyPatch(applied, { proposedCopy: "y" }, "t", "");
  assert.equal(getApplicationState(edited), "not_applied");
  assert.equal(edited.appliedCopy, "x", "history is retained");
  assert.equal(edited.notes, "keep");
});
test("migration is lossless and idempotent", () => {
  const legacy = (o: object) => parseRecord(JSON.stringify({ ...rec(), schema: 1, ...o }))!;
  assert.equal(legacy({ status: "in_review", proposedCopy: "x" }).status, "proposed");
  assert.equal(legacy({ status: "in_review", notes: "n" }).status, "not_reviewed");
  assert.equal(legacy({ status: "in_review", notes: "n" }).notes, "n");
  const a = legacy({ status: "applied", proposedCopy: "x" });
  assert.deepEqual([a.status, a.appliedCopy], ["approved", "x"]);
  const f = legacy({ status: "follow_up", proposedCopy: "x" });
  assert.deepEqual([f.status, f.followUp], ["proposed", true]);
  assert.equal(getDisplayStatus(f, {}), "attention");
  assert.deepEqual(parseRecord(serializeRecord(a)), a);
  assert.equal(a.originalCopy, "Hi");
});
test("filters: exclusive, explicit filter overrides Skip approved", () => {
  assert.equal(isVisible("approved", "all", true), false);
  assert.equal(isVisible("applied", "all", true), false);
  assert.equal(isVisible("proposed", "all", true), true);
  assert.equal(isVisible("attention", "all", true), true);
  assert.equal(isVisible("approved", "approved", true), true);
  assert.equal(isVisible("applied", "applied", true), true);
  assert.equal(isVisible("approved", "proposed", false), false);
  assert.equal(isVisible("approved", "all", false), true);
  assert.equal(sanitizeStatusFilter("issues"), "attention");
  assert.equal(sanitizeStatusFilter("in_review"), "proposed");
  assert.deepEqual(countStatuses(["approved", "proposed", "proposed", "attention"] as const, (s) => s), { all: 4, not_reviewed: 0, proposed: 2, approved: 1, applied: 0, attention: 1 });
});
test("canvas follows Skip approved; Not reviewed has no marker", () => {
  assert.equal(markerKind(rec(), "ok"), null);
  assert.equal(markerShown("approved", "all", true), false);
  assert.equal(markerShown("applied", "all", true), false);
  assert.equal(markerShown("proposed", "all", true), true);
  assert.equal(markerShown("approved", "approved", true), true);
});
test("clusters are computed from visible markers only", () => {
  const pt = (id: string, x: number, kind: "approved" | "proposed") => ({ id, x, y: 0, kind });
  const pts = [pt("a", 0, "approved"), pt("b", 5, "proposed"), pt("c", 8, "approved")].filter((p) => markerShown(p.kind, "all", true));
  const cl = clusterPoints(pts, 30);
  assert.equal(cl.length, 1);
  assert.equal(cl[0]!.members.length, 1);
});
test("import normalises legacy statuses", () => {
  assert.deepEqual(parseStatus("in review"), { status: "proposed" });
  assert.equal(parseStatus("Applied")!.status, "approved");
  assert.equal(parseStatus("needs attention")!.status, null);
  assert.equal(parseStatus("nope"), null);
});
