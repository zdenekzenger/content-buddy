import { test } from "node:test";
import assert from "node:assert/strict";
import { createRecord, newRecordId, parseRecord, serializeRecord } from "../src/shared/ledger.ts";
import { applyBlockers, type DiscoveredText } from "../src/shared/types.ts";

const d: DiscoveredText = {
  nodeId: "1:2", text: 'Say "hi",\nthere — é', nodeName: "Label", screenId: "", screenName: "", screenContext: "", parentName: "Form", pageName: "P",
  locationPath: ["Form"], location: "P › Form",
  flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false },
};

test("record id: format and no collisions in a sample", () => {
  const ids = new Set(Array.from({ length: 2000 }, () => newRecordId()));
  assert.ok(ids.size > 1990);
  for (const id of ids) assert.match(id, /^cb_[2-9a-km-np-z]{8}$/);
});

test("createRecord seeds original = baseline and no proposal", () => {
  const r = createRecord(d, { id: "cb_x", now: "2026-01-01T00:00:00Z", reviewer: "A" });
  assert.equal(r.originalCopy, d.text);
  assert.equal(r.baselineCopy, d.text);
  assert.equal(r.proposedCopy, "");
  assert.equal(r.status, "not_reviewed");
});

test("serialize/parse round-trips multiline, quotes and unicode", () => {
  const r = createRecord(d, { id: "cb_x", now: "t", reviewer: "A" });
  assert.deepEqual(parseRecord(serializeRecord(r)), r);
});

test("parse rejects malformed, wrong-shape and newer-schema data", () => {
  const good = JSON.parse(serializeRecord(createRecord(d, { id: "cb_x", now: "t", reviewer: "" })));
  assert.equal(parseRecord("not json"), null);
  assert.equal(parseRecord("[]"), null);
  assert.equal(parseRecord(JSON.stringify({ ...good, status: "bogus" })), null);
  assert.equal(parseRecord(JSON.stringify({ ...good, schema: 99 })), null);
  assert.equal(parseRecord(JSON.stringify({ ...good, locationPath: [1] })), null);
  const { id: _omit, ...noId } = good;
  assert.equal(parseRecord(JSON.stringify(noId)), null);
});

test("applyBlockers reports unsafe layers", () => {
  assert.deepEqual(applyBlockers(d.flags), []);
  assert.deepEqual(applyBlockers({ ...d.flags, locked: true, missingFont: true }), ["locked", "missing_font"]);
});
