import test from "node:test";
import assert from "node:assert/strict";

// Auto scan scope must follow the USER's selection, not selections the plugin makes while navigating.
interface N { id: string; name: string; type: string; removed: boolean; parent: N | null; data: Map<string, string>; visible: boolean;
  getSharedPluginData(ns: string, k: string): string }
const mkNode = (id: string, name: string, parent: N | null, data: Record<string, string> = {}): N =>
  ({ id, name, type: parent ? "FRAME" : "PAGE", removed: false, parent, visible: true, data: new Map(Object.entries(data)), getSharedPluginData(_n, k) { return this.data.get(k) ?? ""; } });
const page = mkNode("0:1", "Page", null);
const nodes = new Map<string, N>([[page.id, page]]);
const add = (id: string, name: string, data?: Record<string, string>) => { const n = mkNode(id, name, page, data); nodes.set(id, n); return n; };
const frame = add("1:1", "Request form");
const text = add("1:2", "Label");
const marker = add("9:1", "dot", { mk: "cb_a" });
const fig = { currentPage: Object.assign(page, { selection: [] as N[] }), getNodeByIdAsync: async (id: string) => nodes.get(id) ?? null };
(globalThis as unknown as { figma: unknown }).figma = fig;
const sel = await import("../src/sandbox/selection.ts");
const select = (...n: N[]) => { fig.currentPage.selection = n; };

test("a user selection is remembered", async () => {
  select(frame);
  sel.initSelection();
  assert.equal(sel.selectionSummary().selectionCount, 1);
  assert.deepEqual((await sel.userSelectionNodes()).map((n) => n.id), ["1:1"]);
});
test("plugin-driven selection does not replace the remembered user selection", async () => {
  sel.markPluginSelection([text]);
  select(text);
  assert.equal(sel.onSelectionChanged(), false);
  assert.deepEqual((await sel.userSelectionNodes()).map((n) => n.id), ["1:1"]);
  assert.equal(sel.selectionSummary().selectionNames[0], "Request form");
});
test("a later user selection wins, and deselecting clears it", async () => {
  select(frame);
  assert.equal(sel.onSelectionChanged(), true);
  select();
  assert.equal(sel.onSelectionChanged(), true);
  assert.equal(sel.selectionSummary().selectionCount, 0);
});
test("clicking a canvas marker is navigation, not a new scan scope", async () => {
  select(frame);
  sel.onSelectionChanged();
  select(marker);
  assert.equal(sel.onSelectionChanged(), false);
  assert.equal(sel.selectionSummary().selectionCount, 1);
});
test("deleted layers drop out of the remembered selection", async () => {
  select(frame);
  sel.onSelectionChanged();
  frame.removed = true;
  assert.deepEqual(await sel.userSelectionNodes(), []);
});
