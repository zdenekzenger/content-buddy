import test from "node:test";
import assert from "node:assert/strict";
import { makeEntry, unpackChunk, type AiEntry } from "../src/shared/aiState.ts";
import type { DiscoveredText } from "../src/shared/types.ts";

// Fake of the Figma surface used by sandbox/ai.ts and sandbox/markers.ts: stored AI results and the AI canvas markers.
class FNode {
  type: string; id: string; name = ""; parent: FNode | null = null; children: FNode[] = []; removed = false;
  x = 0; y = 0; width = 12; height = 12; characters = ""; visible = true; fills: unknown[] = []; strokes: unknown[] = [];
  strokeWeight = 0; strokeAlign = ""; locked = false; clipsContent = true; fontSize = 12; cornerRadius = 0; layoutMode = "NONE"; fontName: unknown = null; absoluteBoundingBox: { x: number; y: number; width: number; height: number } | null = null;
  selection: FNode[] = [];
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
const posted: { type: string }[] = [];
let ids = 100;
const find = (id: string): FNode | null => { const walk = (n: FNode): FNode | null => { for (const c of n.children) { if (c.id === id) return c; const r = walk(c); if (r) return r; } return null; }; return walk(page); };
(globalThis as unknown as { figma: unknown }).figma = {
  editorType: "figma",
  currentPage: page,
  currentUser: { name: "T" },
  clientStorage: { getAsync: async () => undefined, setAsync: async () => {} },
  root: {
    getSharedPluginDataKeys: () => [...rootData.keys()],
    getSharedPluginData: (_n: string, k: string) => rootData.get(k) ?? "",
    setSharedPluginData: (_n: string, k: string, v: string) => { if (v === "") rootData.delete(k); else rootData.set(k, v); },
  },
  createEllipse: () => new FNode("ELLIPSE", `m${ids++}`),
  createRectangle: () => new FNode("RECTANGLE", `r${ids++}`),
  createFrame: () => new FNode("FRAME", `f${ids++}`),
  createText: () => new FNode("TEXT", `t${ids++}`),
  loadFontAsync: async () => {},
  viewport: { zoom: 1 },
  ui: { postMessage: (m: { type: string }) => posted.push(m) },
  getNodeByIdAsync: async (id: string) => find(id),
};
const { setMarkerConfig, syncMarkers, markerSelection } = await import("../src/sandbox/markers.ts");
const { saveAi, setAiDecision, clearAi, flushAi, sendAi } = await import("../src/sandbox/ai.ts");

const dt = (nodeId: string, text: string): DiscoveredText => ({ nodeId, text, nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "P", locationPath: [], location: "P",
  flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } });
const SUG = { kind: "suggestion" as const, suggestion: "Submit", reason: "r", guidance: [{ file: "a.md" }], confidence: "high" as const };
function addText(id: string, text: string, x = 100, y = 100): FNode {
  const n = new FNode("TEXT", id); n.characters = text; n.absoluteBoundingBox = { x, y, width: 50, height: 16 }; page.appendChild(n); return n;
}
const container = () => page.children.find((c) => c.type === "FRAME" && c.getSharedPluginData("", "mkgrp") === "1");
const aiMarkers = () => (container()?.children ?? []).filter((c) => c.type === "RECTANGLE");
const settle = () => new Promise((r) => setTimeout(r, 30));
const entry = (nodeId: string, text: string, o: AiEntry["outcome"] = SUG, gv: string | null = "v1"): AiEntry => makeEntry(dt(nodeId, text), o, gv, "t");

test("an active suggestion gets a rounded-square AI marker; nothing else does", async () => {
  setMarkerConfig({ showMarkers: true, markerFilter: "all" });
  addText("1:1", "Click here"); addText("1:2", "Fine");
  saveAi([entry("1:1", "Click here"), entry("1:2", "Fine", { kind: "none" })], "v1");
  await settle();
  assert.equal(aiMarkers().length, 1);
  assert.match(aiMarkers()[0]!.name, /AI suggestion/);
  assert.equal(aiMarkers()[0]!.getSharedPluginData("", "mk"), "ai:1:1");
  assert.ok(posted.some((m) => m.type === "MARKERS_STATE" && (m as unknown as { ai: number }).ai === 1));
});

test("results are persisted in chunks on the document root and reload intact", async () => {
  flushAi();
  const raw = rootData.get("a:0")!;
  assert.ok(raw);
  assert.deepEqual(unpackChunk(raw).map((e) => e.nodeId), ["1:1", "1:2"]);
  assert.equal(JSON.parse(rootData.get("a:meta")!).guidelineVersion, "v1");
  assert.ok(![...rootData.keys()].some((k) => k.startsWith("r:")), "AI storage never writes review records");
  posted.length = 0;
  sendAi();
  const data = posted.find((m) => m.type === "AI_DATA") as unknown as { entries: AiEntry[]; guidelineVersion: string };
  assert.equal(data.entries.length, 2);
  assert.equal(data.guidelineVersion, "v1");
});

test("a changed copy makes the suggestion outdated: its marker goes away on the next sync", async () => {
  find("1:1")!.characters = "Click here now";
  await syncMarkers();
  assert.equal(aiMarkers().length, 0);
  find("1:1")!.characters = "Click here"; // back to what was analysed
  await syncMarkers();
  assert.equal(aiMarkers().length, 1);
});

test("dismissing or using a suggestion removes its marker; the decision is stored", async () => {
  setAiDecision("1:1", "dismissed");
  await settle();
  assert.equal(aiMarkers().length, 0);
  flushAi();
  assert.equal(unpackChunk(rootData.get("a:0")!).find((e) => e.nodeId === "1:1")!.decision, "dismissed");
  setAiDecision("1:1", "active");
  await settle();
  assert.equal(aiMarkers().length, 1);
  setAiDecision("1:1", "used");
  await settle();
  assert.equal(aiMarkers().length, 0);
  setAiDecision("1:1", "active");
  await settle();
});

test("low-confidence suggestions have no marker by default", async () => {
  addText("1:3", "Oops");
  saveAi([entry("1:3", "Oops", { ...SUG, confidence: "low" })], "v1");
  await settle();
  assert.equal(aiMarkers().length, 1); // still only 1:1
});

test("an AI marker sits beside, not on, the status marker of the same layer, and clicking it opens that layer", async () => {
  const n = find("1:1")!;
  const rec = { schema: 2, id: "cb_a", nodeId: "1:1", pageName: "P", parentName: "p", nodeName: "n", locationPath: [], originalCopy: "Click here", baselineCopy: "Click here", proposedCopy: "Submit", revertCopy: null, dismissedCopy: null, status: "proposed", appliedCopy: null, followUp: false, syncState: "ok", notes: "", reviewer: "", createdAt: "t", updatedAt: "t" };
  rootData.set("r:cb_a", JSON.stringify(rec));
  n.data.set("rid", "cb_a");
  const { invalidateLedger } = await import("../src/sandbox/store.ts");
  invalidateLedger();
  await syncMarkers();
  const ai = aiMarkers()[0]!;
  const status = container()!.children.find((c) => c.type === "ELLIPSE")!;
  assert.ok(status);
  assert.ok(ai.x < status.x, "AI marker is one slot further left");
  page.selection = [ai];
  (page as unknown as { selection: FNode[] }).selection = [ai];
  assert.deepEqual(markerSelection(), { kind: "marker", nodeId: "1:1" });
  // Both markers belong to one layer, so they are never combined into a numbered cluster, even zoomed far out.
  (globalThis as unknown as { figma: { viewport: { zoom: number } } }).figma.viewport.zoom = 0.05;
  await syncMarkers();
  assert.equal(container()!.children.filter((c) => c.type === "FRAME").length, 0);
  (globalThis as unknown as { figma: { viewport: { zoom: number } } }).figma.viewport.zoom = 1;
});

test("a cluster of several layers counts layers, lists each layer once and names the AI suggestion", async () => {
  addText("1:4", "Other", 104, 100); // close to 1:1 on screen
  saveAi([entry("1:4", "Other")], "v1");
  await settle();
  await syncMarkers();
  const cl = container()!.children.find((c) => c.type === "FRAME")!;
  assert.ok(cl, "three markers on two layers form a cluster");
  assert.equal(cl.name, "CB · 2 reviews here");
  page.selection = [cl];
  (page as unknown as { selection: FNode[] }).selection = [cl];
  const hit = markerSelection();
  assert.ok(hit && hit.kind === "cluster");
  if (hit && hit.kind === "cluster") {
    assert.equal(hit.members.length, 2);
    assert.ok(hit.members.find((m) => m.nodeId === "1:1")!.sub.includes("AI suggestion"));
  }
  find("1:4")!.remove();
  saveAi([entry("1:4", "Other", { kind: "none" })], "v1");
  await settle();
});

test("clearing removes stored results and markers, and never touches review records", async () => {
  clearAi();
  await settle();
  flushAi();
  assert.equal(aiMarkers().length, 0);
  assert.ok(![...rootData.keys()].some((k) => k.startsWith("a:") && k !== "a:meta"));
  assert.ok(rootData.has("r:cb_a"));
});
