import test from "node:test";
import assert from "node:assert/strict";
import { analyzeHealth, type LiveText } from "../src/shared/health.ts";
import { createRecord } from "../src/shared/ledger.ts";
import type { DiscoveredText } from "../src/shared/types.ts";

const disc = (nodeId: string, text: string): DiscoveredText => ({
  nodeId, text, nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "Page", locationPath: ["Frame"], location: "Page › Frame",
  flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false },
});
const rec = (id: string, nodeId: string, text: string) => createRecord(disc(nodeId, text), { id, now: "t", reviewer: "" });
const live = (nodeId: string, text: string, rid = ""): LiveText => ({ nodeId, text, rid, location: "Page › Frame" });

test("stamped and legacy-linked records are healthy", () => {
  const h = analyzeHealth([rec("cb_a", "1:1", "Hi"), rec("cb_b", "1:2", "Bye")], [live("9:9", "Hi", "cb_a"), live("1:2", "Bye")]);
  assert.equal(h.linked, 2);
  assert.equal(h.missing.length, 0);
});
test("missing record gets candidates with the same text, never already-linked layers", () => {
  const r = rec("cb_a", "1:1", "Hello");
  const h = analyzeHealth([r, rec("cb_b", "1:2", "Hello")], [live("2:1", "Hello"), live("1:2", "Hello", "cb_b"), live("2:2", "Other")]);
  assert.equal(h.missing.length, 1);
  assert.equal(h.missing[0]!.recordId, "cb_a");
  assert.deepEqual(h.missing[0]!.candidates.map((c) => c.nodeId), ["2:1"]);
});
test("a layer stolen by another record's stamp makes the record missing", () => {
  const h = analyzeHealth([rec("cb_a", "1:1", "Hi")], [live("1:1", "Hi", "cb_zzz")]);
  assert.equal(h.missing.length, 1);
  assert.equal(h.orphanStamps, 1);
});
test("duplicate stamps are grouped; the last-known node is primary", () => {
  const h = analyzeHealth([rec("cb_a", "3:3", "Hi")], [live("2:2", "Hi", "cb_a"), live("3:3", "Hi", "cb_a")]);
  assert.equal(h.duplicates.length, 1);
  assert.equal(h.duplicates[0]!.primaryNodeId, "3:3");
  assert.equal(h.missing.length, 0);
});
test("candidates are capped and empty copy never matches", () => {
  const texts = Array.from({ length: 12 }, (_, i) => live(`5:${i}`, "Same"));
  const h = analyzeHealth([rec("cb_a", "1:1", "Same"), rec("cb_b", "1:2", "")], texts);
  assert.equal(h.missing[0]!.candidates.length, 5);
  assert.equal(h.missing[1]!.candidates.length, 0);
});
