import test from "node:test";
import assert from "node:assert/strict";
import { createRecord, serializeRecord } from "../src/shared/ledger.ts";
import type { DiscoveredText, ReviewRecord } from "../src/shared/types.ts";

// Minimal fake of the Figma API surface used by sandbox/markers.ts, to test duplicate prevention,
// obsolete-marker cleanup and idempotency without Figma.
class FNode {
  type: string; id: string; name = ""; parent: FNode | null = null; children: FNode[] = []; removed = false;
  x = 0; y = 0; width = 12; height = 12; characters = ""; visible = true; fills: unknown[] = []; strokes: unknown[] = [];
  strokeWeight = 0; strokeAlign = ""; locked = false; clipsContent = true; fontSize = 12; cornerRadius = 0; layoutMode = "NONE"; fontName: unknown = null; absoluteBoundingBox: { x: number; y: number; width: number; height: number } | null = null;
  data = new Map<string, string>();
  constructor(type: string, id: string) { this.type = type; this.id = id; }
  getSharedPluginData(_ns: string, k: string) { return this.data.get(k) ?? ""; }
  setSharedPluginData(_ns: string, k: string, v: string) { if (v === "") this.data.delete(k); else this.data.set(k, v); }
  resize(w: number, h: number) { this.width = w; this.height = h; }
  appendChild(c: FNode) { c.parent?.children.splice(c.parent.children.indexOf(c), 1); c.parent = this; this.children.push(c); }
  remove() { this.removed = true; this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  findAllWithCriteria() { const out: FNode[] = []; const walk = (n: FNode) => { for (const c of n.children) { if (c.type === "TEXT" && c.data.has("rid")) out.push(c); walk(c); } }; walk(this); return out; }
}
const page = new FNode("PAGE", "0:1");
const rootData = new Map<string, string>();
const posted: unknown[] = [];
let ids = 100;
(globalThis as unknown as { figma: unknown }).figma = {
  editorType: "figma",
  currentPage: page,
  root: {
    getSharedPluginDataKeys: () => [...rootData.keys()],
    getSharedPluginData: (_n: string, k: string) => rootData.get(k) ?? "",
    setSharedPluginData: (_n: string, k: string, v: string) => { rootData.set(k, v); },
  },
  createEllipse: () => new FNode("ELLIPSE", `m${ids++}`),
  createFrame: () => new FNode("FRAME", `f${ids++}`),
  createText: () => new FNode("TEXT", `t${ids++}`),
  loadFontAsync: async () => {},
  viewport: { zoom: 1 },
  group: (nodes: FNode[], parent: FNode) => { const g = new FNode("GROUP", `g${ids++}`); parent.appendChild(g); nodes.forEach((n) => g.appendChild(n)); return g; },
  ui: { postMessage: (m: unknown) => posted.push(m) },
  getNodeByIdAsync: async () => null,
};
const { invalidateLedger } = await import("../src/sandbox/store.ts");
const { setMarkerConfig, syncMarkers, updateMarker, removeMarker, cleanupMarkers, resnapMarkers } = await import("../src/sandbox/markers.ts");

const d = (nodeId: string, text: string): DiscoveredText => ({ nodeId, text, nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "P", locationPath: [], location: "P",
  flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } });
function addText(id: string, text: string, rid: string, rec: Partial<ReviewRecord>, x = 100, y = 100): { node: FNode; rec: ReviewRecord } {
  const node = new FNode("TEXT", id);
  node.characters = text; node.absoluteBoundingBox = { x, y, width: 50, height: 16 };
  node.data.set("rid", rid);
  page.appendChild(node);
  const r: ReviewRecord = { ...createRecord(d(id, text), { id: rid, now: "t", reviewer: "" }), ...rec };
  rootData.set(`r:${rid}`, serializeRecord(r));
  invalidateLedger(); // the test writes the document directly, bypassing saveRecord
  return { node, rec: r };
}
const containers = () => page.children.filter((c) => c.type === "FRAME" && c.getSharedPluginData("", "mkgrp") === "1");
const markers = () => containers().flatMap((g) => g.children);
const setZoom = (z: number) => { (globalThis as unknown as { figma: { viewport: { zoom: number } } }).figma.viewport.zoom = z; };

test("sync creates one marker per reviewed layer, none for unreviewed", async () => {
  setMarkerConfig({ showMarkers: true, markerFilter: "all" });
  addText("1:1", "Hi", "cb_a", { status: "approved", proposedCopy: "Hello", baselineCopy: "Hi" });
  addText("1:2", "Yo", "cb_b", {}, 200, 200);
  addText("1:3", "Bye", "cb_c", { status: "proposed", proposedCopy: "Bye!" }, 300, 300);
  await syncMarkers();
  assert.equal(markers().length, 2);
  assert.equal(containers().length, 1);
});
test("sync is idempotent: no duplicates on repeat or concurrent calls", async () => {
  await Promise.all([syncMarkers(), syncMarkers(), syncMarkers()]);
  await syncMarkers();
  assert.equal(markers().length, 2);
});
test("a marker whose layer was deleted is removed, not orphaned", async () => {
  page.children.find((c) => c.id === "1:3")!.remove();
  await syncMarkers();
  assert.equal(markers().length, 1);
});
test("filter hides other kinds; turning indicators off removes the group", async () => {
  setMarkerConfig({ showMarkers: true, markerFilter: "applied" });
  await syncMarkers();
  assert.equal(markers().length, 0);
  setMarkerConfig({ showMarkers: true, markerFilter: "all" });
  await syncMarkers();
  assert.equal(markers().length, 1);
  setMarkerConfig({ showMarkers: false, markerFilter: "all" });
  await syncMarkers();
  assert.equal(containers().length, 0);
});
test("incremental update follows status changes and the layer's position", async () => {
  setMarkerConfig({ showMarkers: true, markerFilter: "all" });
  await syncMarkers();
  const t = page.children.find((c) => c.id === "1:1")!;
  const rec = { ...JSON.parse(rootData.get("r:cb_a")!), status: "approved", proposedCopy: "Hello", appliedCopy: "Hello" } as ReviewRecord;
  t.characters = "Hello"; t.absoluteBoundingBox = { x: 500, y: 400, width: 50, height: 16 };
  updateMarker(rec, t as never);
  const m = markers()[0]!;
  assert.match(m.name, /Applied/);
  assert.ok(m.x < 500 && m.y === 400);
  removeMarker("cb_a");
  assert.equal(markers().length, 0);
});
test("duplicate stamps: only one marker for the record", async () => {
  addText("2:1", "Dup", "cb_d", { status: "approved", baselineCopy: "Dup", nodeId: "2:1" }, 10, 10);
  const second = new FNode("TEXT", "2:2"); second.characters = "Dup"; second.absoluteBoundingBox = { x: 90, y: 90, width: 5, height: 5 }; second.data.set("rid", "cb_d"); page.appendChild(second);
  await syncMarkers();
  assert.equal(markers().filter((m) => m.getSharedPluginData("", "mk") === "cb_d").length, 1);
});

test("nearby markers form a numbered cluster when zoomed out and separate when zoomed in", async () => {
  for (const c of [...page.children]) c.remove();
  rootData.clear();
  invalidateLedger();
  setMarkerConfig({ showMarkers: true, markerFilter: "all" });
  addText("3:1", "A", "cb_p", { status: "approved", proposedCopy: "A2", baselineCopy: "A" }, 1000, 1000);
  addText("3:2", "B", "cb_q", { status: "approved", proposedCopy: "B", appliedCopy: "B", baselineCopy: "B" }, 1030, 1010);
  addText("3:3", "C", "cb_r", { status: "approved", proposedCopy: "C2", baselineCopy: "C" }, 5000, 5000);
  setZoom(4);
  await syncMarkers();
  assert.equal(markers().length, 3, "zoomed in: three individual markers");
  setZoom(0.25);
  await syncMarkers();
  const m = markers();
  assert.equal(m.length, 2, "zoomed out: two nearby markers merge");
  const cluster = m.find((n) => n.getSharedPluginData("", "mkc") !== "")!;
  assert.equal(cluster.getSharedPluginData("", "mkc"), "cb_p,cb_q");
  assert.equal(cluster.getSharedPluginData("", "mkk"), "mixed");
  assert.equal(cluster.children[0]?.characters, "2", "count label");
  assert.ok(cluster.width > 40, "marker size scales up so it stays about the same size on screen");
  setZoom(4);
  await syncMarkers();
  assert.equal(markers().length, 3, "zoomed in again: clusters separate");
});
test("clustering reuses nodes: a second layout with the same input changes nothing", async () => {
  setZoom(0.25);
  await syncMarkers();
  const before = markers().map((n) => n.id).sort();
  await syncMarkers();
  assert.deepEqual(markers().map((n) => n.id).sort(), before);
  setZoom(1);
});

test("a marker the user dragged is put back by resnap", async () => {
  setMarkerConfig({ showMarkers: true, markerFilter: "all" });
  setZoom(1);
  await syncMarkers();
  const m = markers().find((n) => n.type === "ELLIPSE")!;
  const x0 = m.x, y0 = m.y;
  m.x += 400; m.y += 400; // user drags it away
  resnapMarkers();
  assert.equal(markers().find((n) => n.id === m.id)!.x, x0);
  assert.equal(markers().find((n) => n.id === m.id)!.y, y0);
});
test("closing the plugin removes every marker from the page, reopening restores them", async () => {
  await syncMarkers();
  assert.ok(markers().length > 0);
  cleanupMarkers();
  assert.equal(containers().length, 0);
  assert.equal(markers().length, 0);
  await syncMarkers(); // next run
  assert.ok(markers().length > 0);
});

test("approved with no proposed change (copy left as is) still gets a marker", async () => {
  for (const c of [...page.children]) c.remove();
  rootData.clear();
  invalidateLedger();
  setMarkerConfig({ showMarkers: true, markerFilter: "all" });
  const { node, rec } = addText("4:1", "Keep me", "cb_k", { status: "approved", proposedCopy: "", baselineCopy: "Keep me" }, 700, 700);
  await syncMarkers();
  assert.equal(markers().length, 1);
  assert.match(markers()[0]!.name, /Approved/);
  node.absoluteBoundingBox = { x: 900, y: 900, width: 50, height: 16 };
  updateMarker(rec, node as never);
  assert.equal(markers().length, 1);
});

test("the container is brought back on top when newer frames cover it", async () => {
  const cover = new FNode("FRAME", "9:9"); page.appendChild(cover);
  assert.notEqual(page.children[page.children.length - 1], containers()[0]);
  await syncMarkers();
  assert.equal(page.children[page.children.length - 1], containers()[0]);
});
test("reviewed layers hidden by the marker filter are counted, not silently dropped", async () => {
  setMarkerConfig({ showMarkers: true, markerFilter: "proposed", skipApproved: false });
  posted.length = 0;
  await syncMarkers();
  const st = posted.filter((p) => (p as { type: string }).type === "MARKERS_STATE").pop() as { shown: number; filteredOut: number };
  assert.equal(st.shown, 0);
  assert.equal(st.filteredOut, 1);
  setMarkerConfig({ showMarkers: true, markerFilter: "all" });
});
