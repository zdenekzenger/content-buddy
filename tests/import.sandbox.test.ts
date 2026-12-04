import test from "node:test";
import assert from "node:assert/strict";

// End-to-end import in the sandbox with a fake document: existing proposals edited through the CSV must be saved.
type FN = { id: string; name: string; type: string; parent: any; removed: boolean; characters: string; visible: boolean; locked: boolean; hasMissingFont: boolean; fontName: unknown; boundVariables: undefined;
  data: Map<string, string>; getSharedPluginData: (n: string, k: string) => string; setSharedPluginData: (n: string, k: string, v: string) => void; absoluteBoundingBox: null };
const page: any = { id: "0:1", name: "P", type: "PAGE", parent: null, children: [] as FN[], getSharedPluginData: () => "" };
const nodes = new Map<string, FN>();
const root = new Map<string, string>();
const posted: any[] = [];
const mkNode = (id: string, text: string): FN => {
  const data = new Map<string, string>();
  const n: FN = { id, name: "L" + id, type: "TEXT", parent: page, removed: false, characters: text, visible: true, locked: false, hasMissingFont: false, fontName: {}, boundVariables: undefined, data, absoluteBoundingBox: null,
    getSharedPluginData: (_n, k) => data.get(k) ?? "", setSharedPluginData: (_n, k, v) => { if (v === "") data.delete(k); else data.set(k, v); } };
  nodes.set(id, n); page.children.push(n); return n;
};
(globalThis as any).figma = {
  editorType: "figma", mixed: Symbol("m"), currentPage: page, viewport: { zoom: 1 },
  root: { getSharedPluginDataKeys: () => [...root.keys()], getSharedPluginData: (_n: string, k: string) => root.get(k) ?? "", setSharedPluginData: (_n: string, k: string, v: string) => { if (v === "") root.delete(k); else root.set(k, v); } },
  getNodeByIdAsync: async (id: string) => nodes.get(id) ?? null,
  clientStorage: { getAsync: async () => undefined, setAsync: async () => {} },
  ui: { postMessage: (m: any) => posted.push(m) },
};
const { importRecords, saveRecordPatch } = await import("../src/sandbox/records.ts");
const { loadLedger } = await import("../src/sandbox/store.ts");

test("editing an existing proposal through import saves it (items that already have a record)", async () => {
  for (let i = 0; i < 5; i++) mkNode(`1:${i}`, `Text ${i}`);
  // Create records the normal way: type a proposal for each, approve two.
  for (let i = 0; i < 5; i++) await saveRecordPatch(`1:${i}`, { proposedCopy: `First ${i}` });
  await saveRecordPatch("1:0", { status: "approved" });
  await saveRecordPatch("1:1", { status: "approved" });
  posted.length = 0;
  const rows = [0, 1, 2, 3, 4].map((i) => ({ nodeId: `1:${i}`, patch: { proposedCopy: `Edited ${i}` } }));
  await importRecords(rows, { id: "imp_test", at: "2026-12-04T15:34:00Z" });
  const done = posted.find((p) => p.type === "IMPORT_DONE");
  assert.ok(done, `got ${posted.map((p) => p.type + (p.message ? ":" + p.message : ""))}`);
  assert.deepEqual(done.failed, []);
  assert.equal(done.items.length, 5);
  for (let i = 0; i < 5; i++) assert.equal(loadLedger().byNodeId.get(`1:${i}`)!.proposedCopy, `Edited ${i}`);
  assert.equal(loadLedger().byNodeId.get("1:0")!.status, "proposed", "an approved proposal that was edited needs approval again");
  assert.equal(JSON.parse(root.get([...root.keys()].find((k) => k.startsWith("r:"))!)!).schema, 2);
});

test("each import stamps its records with a batch id; the latest import is the last batch, and older ones keep their records", async () => {
  posted.length = 0;
  await importRecords([{ nodeId: "1:0", patch: { proposedCopy: "A1" }, line: 2 }, { nodeId: "1:1", patch: { proposedCopy: "B1" }, line: 3 }], { id: "imp_one", at: "2026-12-04T10:00:00Z" });
  let last = posted.filter((p) => p.type === "LAST_IMPORT").pop();
  assert.deepEqual(last.lastImport, { id: "imp_one", at: "2026-12-04T10:00:00Z", count: 2 });
  assert.equal(loadLedger().byNodeId.get("1:0")!.importBatchId, "imp_one");
  assert.equal(loadLedger().byNodeId.get("1:0")!.importRow, 2);
  assert.equal(loadLedger().byNodeId.get("1:0")!.status, "proposed", "importing adds no status: the review status follows the normal rules");
  posted.length = 0;
  await importRecords([{ nodeId: "1:2", patch: { proposedCopy: "C2" }, line: 2 }], { id: "imp_two", at: "2026-12-04T11:00:00Z" });
  last = posted.filter((p) => p.type === "LAST_IMPORT").pop();
  assert.deepEqual(last.lastImport, { id: "imp_two", at: "2026-12-04T11:00:00Z", count: 1 });
  assert.equal(loadLedger().byNodeId.get("1:0")!.importBatchId, "imp_one", "records of the earlier import are untouched");
  assert.equal(loadLedger().byNodeId.get("1:0")!.proposedCopy, "A1");
  // a later chunk of the same import adds to its count
  posted.length = 0;
  await importRecords([{ nodeId: "1:3", patch: { notes: "n" }, line: 9 }], { id: "imp_two", at: "2026-12-04T11:00:00Z" });
  assert.equal(posted.filter((p) => p.type === "LAST_IMPORT").pop().lastImport.count, 2);
  // survives a reload from the document
  const { reloadLedger } = await import("../src/sandbox/store.ts");
  assert.equal(reloadLedger().byNodeId.get("1:3")!.importBatchId, "imp_two");
});
