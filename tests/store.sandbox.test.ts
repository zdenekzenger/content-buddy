import test from "node:test";
import assert from "node:assert/strict";
import { createRecord, serializeRecord } from "../src/shared/ledger.ts";
import type { DiscoveredText } from "../src/shared/types.ts";

// Fake document root that counts host reads: the point of the ledger cache is to avoid one read per record per call.
const data = new Map<string, string>();
let reads = 0;
(globalThis as unknown as { figma: unknown }).figma = {
  editorType: "figma",
  currentPage: { id: "0:1", children: [], findAllWithCriteria: () => [] },
  root: {
    getSharedPluginDataKeys: () => [...data.keys()],
    getSharedPluginData: (_n: string, k: string) => { reads++; return data.get(k) ?? ""; },
    setSharedPluginData: (_n: string, k: string, v: string) => { if (v === "") data.delete(k); else data.set(k, v); },
  },
  ui: { postMessage: () => {} },
  viewport: { zoom: 1 },
};
const { loadLedger, reloadLedger, invalidateLedger, saveRecord } = await import("../src/sandbox/store.ts");

const d = (id: string): DiscoveredText => ({ nodeId: id, text: "Hi", nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "P", locationPath: [], location: "P",
  flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } });
const N = 3000;
for (let i = 0; i < N; i++) data.set(`r:cb_${i}`, serializeRecord(createRecord(d(`1:${i}`), { id: `cb_${i}`, now: "t", reviewer: "" })));

test("the ledger is read once, then served from memory", () => {
  invalidateLedger(); reads = 0;
  assert.equal(loadLedger().byId.size, N);
  assert.equal(reads, N);
  for (let i = 0; i < 50; i++) loadLedger();
  assert.equal(reads, N, "50 more loads cost no host reads");
});
test("saving keeps the cache current, including a record that moved to another layer", () => {
  const l = loadLedger();
  const r = { ...l.byId.get("cb_7")!, nodeId: "9:9", proposedCopy: "Yo", status: "proposed" as const };
  const before = reads;
  saveRecord(r, null);
  assert.equal(reads, before, "a save does not re-read the document");
  assert.equal(loadLedger().byId.get("cb_7")!.proposedCopy, "Yo");
  assert.equal(loadLedger().byNodeId.get("9:9")!.id, "cb_7");
  assert.equal(loadLedger().byNodeId.get("1:7"), undefined, "the old layer link is gone");
  assert.equal(JSON.parse(data.get("r:cb_7")!).proposedCopy, "Yo", "and it was written to the document");
});
test("reload sees changes made outside the plugin; invalidate forces a re-read", () => {
  data.set("r:cb_new", serializeRecord(createRecord(d("5:5"), { id: "cb_new", now: "t", reviewer: "" })));
  assert.equal(loadLedger().byId.has("cb_new"), false, "cached until told otherwise");
  assert.equal(reloadLedger().byId.has("cb_new"), true);
  data.delete("r:cb_new");
  invalidateLedger();
  assert.equal(loadLedger().byId.has("cb_new"), false);
});
