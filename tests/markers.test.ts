import test from "node:test";
import assert from "node:assert/strict";
import { markerKind, markerShown, sanitizeMarkerFilter } from "../src/shared/markers.ts";
import { createRecord } from "../src/shared/ledger.ts";
import type { DiscoveredText, ReviewRecord } from "../src/shared/types.ts";

const d: DiscoveredText = { nodeId: "1:1", text: "Hi", nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "P", locationPath: [], location: "P",
  flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } };
const rec = (o: Partial<ReviewRecord>): ReviewRecord => ({ ...createRecord(d, { id: "cb_a", now: "t", reviewer: "" }), ...o });

test("marker kind combines status and change state", () => {
  assert.equal(markerKind(rec({}), "ok"), null);
  assert.equal(markerKind(rec({ status: "proposed", proposedCopy: "x" }), "ok"), "proposed");
  assert.equal(markerKind(rec({ status: "proposed", proposedCopy: "Hello" }), "ok"), "proposed");
  assert.equal(markerKind(rec({ status: "approved", proposedCopy: "Hello" }), "ok"), "approved");
  assert.equal(markerKind(rec({ status: "approved" }), "ok"), "approved"); // reviewed as-is, no change
  assert.equal(markerKind(rec({ status: "approved", proposedCopy: "Hello", appliedCopy: "Hello" }), "ok"), "applied");
  assert.equal(markerKind(rec({ followUp: true }), "ok"), "attention");
});
test("conflict wins over every status, so applied-then-edited is not shown as applied", () => {
  assert.equal(markerKind(rec({ status: "approved", proposedCopy: "x", appliedCopy: "x" }), "conflict"), "attention");
  assert.equal(markerKind(rec({ status: "approved" }), "conflict"), "attention");
});
test("filters", () => {
  assert.equal(markerShown(null, "all"), false);
  assert.equal(markerShown("approved", "all"), true);
  assert.equal(markerShown("approved", "applied"), false);
  assert.equal(markerShown("attention", "attention"), true);
  assert.equal(markerShown("proposed", "attention"), false);
  assert.equal(sanitizeMarkerFilter("zzz"), "all");
});
