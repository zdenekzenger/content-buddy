import assert from "node:assert/strict";
import { test } from "node:test";

type FN = { id: string; name: string; type: string; parent: FN | null; children: FN[]; characters?: string; visible: boolean; locked: boolean; removed?: boolean; hasMissingFont?: boolean; fontName?: unknown; boundVariables?: unknown;
  getSharedPluginData: () => string; findAllWithCriteria?: () => FN[] };
const posted: any[] = [];
let handler: ((e: any) => void) | null = null;
const page: FN = { id: "0:1", name: "P", type: "PAGE", parent: null, children: [], visible: true, locked: false, getSharedPluginData: () => "" };
const frame = (id: string, parent: FN): FN => { const f: FN = { id, name: id, type: "FRAME", parent, children: [], visible: true, locked: false, getSharedPluginData: () => "" }; f.findAllWithCriteria = () => { const out: FN[] = []; const w = (n: FN) => n.children.forEach((c) => { if (c.type === "TEXT") out.push(c); w(c); }); w(f); return out; }; parent.children.push(f); return f; };
const text = (id: string, parent: FN, characters: string): FN => { const t: FN = { id, name: "T", type: "TEXT", parent, children: [], characters, visible: true, locked: false, hasMissingFont: false, fontName: { family: "x" }, getSharedPluginData: () => "" }; parent.children.push(t); return t; };
const all = new Map<string, FN>();
const reg = (n: FN) => { all.set(n.id, n); n.children.forEach(reg); return n; };
(globalThis as any).figma = {
  editorType: "figma", mixed: Symbol("mixed"), currentPage: Object.assign(page, { on: (_: string, f: any) => { handler = f; }, off: () => { handler = null; } }), viewport: { zoom: 1 },
  root: { getSharedPluginDataKeys: () => [], getSharedPluginData: () => "", setSharedPluginData: () => {} },
  ui: { postMessage: (m: any) => posted.push(m) },
  getNodeByIdAsync: async (id: string) => { const n = all.get(id); return n ?? null; },
};
const { setSyncScope, bindSync, setSyncPaused } = await import("../src/sandbox/sync.ts");
const { SYNC_DEBOUNCE_MS } = await import("../src/shared/sync.ts");
const wait = (ms = SYNC_DEBOUNCE_MS + 80) => new Promise((r) => setTimeout(r, ms));
const fire = (...changes: any[]) => handler!({ nodeChanges: changes });
const prop = (n: FN, properties: string[]) => ({ type: "PROPERTY_CHANGE", node: n, properties });
const updates = () => posted.filter((p) => p.type === "SYNC_UPDATE");

const a = frame("f1", page), t1 = text("1:1", a, "Hello"), t2 = text("1:2", a, "World");
const b = frame("f2", page);
reg(page);
bindSync();

test("a text edit refreshes only that item, after a debounce, and a burst becomes one update", async () => {
  setSyncScope({ rootIds: [page.id], page: true, includeInstanceText: false }, ["1:1", "1:2"]);
  posted.length = 0;
  t1.characters = "Hello there";
  fire(prop(t1, ["characters"])); fire(prop(t1, ["characters"])); fire(prop(t2, ["x"]));
  await wait();
  assert.equal(updates().length, 1);
  assert.deepEqual(updates()[0].changed.map((i: any) => [i.nodeId, i.text]), [["1:1", "Hello there"]]);
  assert.deepEqual(updates()[0].added, []);
});
test("a new text layer in scope is added; one outside a selection scope is not", async () => {
  setSyncScope({ rootIds: [a.id], page: false, includeInstanceText: false }, ["1:1", "1:2"]);
  posted.length = 0;
  const inA = reg(text("1:3", a, "New in A")), inB = reg(text("2:1", b, "New in B"));
  fire({ type: "CREATE", node: inA }, { type: "CREATE", node: inB });
  await wait();
  assert.deepEqual(updates()[0].added.map((i: any) => i.nodeId), ["1:3"]);
});
test("a pasted frame brings its text layers with it", async () => {
  setSyncScope({ rootIds: [page.id], page: true, includeInstanceText: false }, ["1:1"]);
  posted.length = 0;
  const copy = frame("f3", page); text("3:1", copy, "Copy one"); text("3:2", copy, "Copy two"); reg(copy);
  fire({ type: "CREATE", node: copy });
  await wait();
  assert.deepEqual(updates()[0].added.map((i: any) => i.nodeId).sort(), ["3:1", "3:2"]);
});
test("deleting a frame marks its listed layers removed; nothing else is touched", async () => {
  const gone = frame("f4", page); const g1 = reg(text("4:1", gone, "Bye")); reg(gone);
  setSyncScope({ rootIds: [page.id], page: true, includeInstanceText: false }, ["1:1", "4:1"]);
  posted.length = 0;
  gone.removed = true; g1.removed = true; all.delete("f4"); all.delete("4:1");
  fire({ type: "DELETE", node: { id: "f4", type: "FRAME", removed: true } });
  await wait();
  assert.deepEqual(updates()[0].removed, ["4:1"]);
});
test("no update while a scan runs, and nothing is posted for changes that do not matter", async () => {
  setSyncScope({ rootIds: [page.id], page: true, includeInstanceText: false }, ["1:1"]);
  posted.length = 0;
  setSyncPaused(true);
  fire(prop(t1, ["characters"]));
  await wait();
  setSyncPaused(false);
  fire(prop(t1, ["x", "y"]));
  await wait();
  assert.equal(updates().length, 0);
});
test("instance text stays out unless it is included", async () => {
  setSyncScope({ rootIds: [page.id], page: true, includeInstanceText: false }, []);
  posted.length = 0;
  const inst: FN = { ...frame("i1", page), type: "INSTANCE" } as FN; inst.findAllWithCriteria = () => inst.children;
  text("i1:1", inst, "Inside instance"); reg(inst);
  fire({ type: "CREATE", node: inst });
  await wait();
  assert.equal(updates().length, 0);
});
