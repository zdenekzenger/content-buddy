import test from "node:test";
import assert from "node:assert/strict";

// Fake page with `frames` top-level frames of `per` text layers each, to test chunking, cancel and the ceiling.
type FN = { id: string; name: string; type: string; parent: FN | null; children: FN[]; characters?: string; visible: boolean; locked: boolean; hasMissingFont?: boolean; fontName?: unknown; boundVariables?: unknown;
  getSharedPluginData: () => string; findAllWithCriteria?: () => FN[] };
const posted: any[] = [];
const byId = (id: string): FN | null => { const walk = (n: FN): FN | null => n.id === id ? n : n.children.map(walk).find(Boolean) ?? null; return walk(page); };
const page: FN = { id: "0:1", name: "Big page", type: "PAGE", parent: null, children: [], visible: true, locked: false, getSharedPluginData: () => "" };
const build = (frames: number, per: number) => {
  page.children = [];
  for (let f = 0; f < frames; f++) {
    const fr: FN = { id: `f${f}`, name: `Screen ${f}`, type: "FRAME", parent: page, children: [], visible: true, locked: false, getSharedPluginData: () => "" };
    for (let t = 0; t < per; t++) fr.children.push({ id: `${f}:${t}`, name: `T${t}`, type: "TEXT", parent: fr, children: [], characters: `Text ${f}-${t}`, visible: true, locked: false, hasMissingFont: false, fontName: { family: "x" }, boundVariables: undefined, getSharedPluginData: () => "" });
    fr.findAllWithCriteria = () => fr.children;
    page.children.push(fr);
  }
};
(globalThis as any).figma = {
  editorType: "figma", mixed: Symbol("mixed"), currentPage: page, viewport: { zoom: 1 },
  root: { getSharedPluginDataKeys: () => [], getSharedPluginData: () => "", setSharedPluginData: () => {} },
  ui: { postMessage: (m: any) => posted.push(m) },
  getNodeByIdAsync: async (id: string) => byId(id),
};
const { runScan, cancelScan } = await import("../src/sandbox/scan.ts");
const { initSelection } = await import("../src/sandbox/selection.ts");
const { SCAN } = await import("../src/shared/config.ts");
const collectItems = () => {
  const chunks = posted.filter((p) => p.type === "SCAN_CHUNK").flatMap((p) => p.items);
  const done = posted.filter((p) => p.type === "SCAN_COMPLETE").pop();
  return { all: [...chunks, ...(done?.items ?? [])], done };
};

test("more than 2,000 layers are all delivered, in chunks, with a matching total", async () => {
  build(30, 100); // 3,000 layers
  posted.length = 0;
  await runScan("page", false);
  const { all, done } = collectItems();
  assert.equal(all.length, 3000);
  assert.equal(done.total, 3000);
  assert.equal(done.candidates, 3000);
  assert.equal(done.truncated, false);
  assert.equal(done.cancelled, false);
  assert.equal(new Set(all.map((d: any) => d.nodeId)).size, 3000, "no duplicates");
  const chunks = posted.filter((p) => p.type === "SCAN_CHUNK");
  assert.ok(chunks.length >= 5 && chunks.every((c) => c.items.length <= SCAN.chunkSize), "streamed in bounded chunks");
  assert.ok(done.items.length <= SCAN.chunkSize);
});
test("progress reports found layers while finding, then real counts while reading", async () => {
  build(10, 100);
  posted.length = 0;
  await runScan("page", false);
  const prog = posted.filter((p) => p.type === "SCAN_PROGRESS");
  assert.ok(prog.some((p) => p.phase === "finding" && p.found > 0));
  assert.ok(prog.some((p) => p.phase === "reading" && p.total === 1000 && p.done > 0));
});
test("cancel while reading keeps what was read and says so", async () => {
  build(20, 100);
  posted.length = 0;
  const orig = (globalThis as any).figma.ui.postMessage;
  (globalThis as any).figma.ui.postMessage = (m: any) => { orig(m); if (m.type === "SCAN_CHUNK") cancelScan(); };
  await runScan("page", false);
  (globalThis as any).figma.ui.postMessage = orig;
  const { all, done } = collectItems();
  assert.equal(done.cancelled, true);
  assert.equal(all.length, done.total);
  assert.ok(done.total > 0 && done.total < 2000, `partial result kept (${done.total})`);
});
test("hitting the safety ceiling is reported, never silent", async () => {
  const saved = (SCAN as any).maxItems;
  (SCAN as any).maxItems = 700;
  try {
    build(10, 100);
    posted.length = 0;
    await runScan("page", false);
    const { all, done } = collectItems();
    assert.equal(done.truncated, true);
    assert.equal(all.length, 700);
    assert.equal(done.candidates, 1000, "reports how many exist");
  } finally { (SCAN as any).maxItems = saved; }
});

const select = (nodes: FN[]) => { (page as any).selection = nodes; initSelection(); };
const emptyFrame = (): FN => { const f: FN = { id: "empty", name: "Empty frame", type: "FRAME", parent: page, children: [], visible: true, locked: false, getSharedPluginData: () => "" }; f.findAllWithCriteria = () => []; page.children.push(f); return f; };
test("Auto with a selection that has text scans the selection and says what it scans", async () => {
  build(3, 4);
  select([page.children[1]!]);
  posted.length = 0;
  await runScan("auto", false);
  const { all, done } = collectItems();
  assert.equal(done.scope, "selection");
  assert.equal(done.fellBack, undefined);
  assert.equal(all.length, 4);
  assert.deepEqual(posted.filter((p) => p.type === "SCAN_SCOPE").map((p) => [p.scope, p.fellBack, p.label]), [["selection", false, "“Screen 1”"]]);
});
test("Auto with a selection that has no text falls back to the page and says so", async () => {
  build(3, 4);
  select([emptyFrame()]);
  posted.length = 0;
  await runScan("auto", false);
  const { all, done } = collectItems();
  assert.equal(done.scope, "page");
  assert.equal(done.fellBack, true);
  assert.equal(all.length, 12);
  assert.deepEqual(posted.filter((p) => p.type === "SCAN_SCOPE").map((p) => [p.scope, p.fellBack]), [["selection", false], ["page", true]]);
});
test("Auto with nothing selected scans the page without a fallback notice", async () => {
  build(2, 3);
  select([]);
  posted.length = 0;
  await runScan("auto", false);
  const { all, done } = collectItems();
  assert.equal(done.scope, "page");
  assert.equal(done.fellBack, undefined);
  assert.equal(all.length, 6);
});
test("Selection mode stays strict: no text in the selection is an empty result, never the whole page", async () => {
  build(3, 4);
  select([emptyFrame()]);
  posted.length = 0;
  await runScan("selection", false);
  const { all, done } = collectItems();
  assert.equal(done.scope, "selection");
  assert.equal(all.length, 0);
  select([]);
  posted.length = 0;
  await runScan("selection", false);
  assert.ok(posted.some((p) => p.type === "ERROR"), "nothing selected is refused");
  assert.ok(!posted.some((p) => p.type === "SCAN_COMPLETE"));
});
test("Auto falls back when the selection holds only excluded instance text, and not when it is included", async () => {
  build(1, 1);
  const inst: FN = { id: "inst", name: "Button", type: "INSTANCE", parent: page, children: [], visible: true, locked: false, getSharedPluginData: () => "" };
  const t: FN = { id: "inst:t", name: "Label", type: "TEXT", parent: inst, children: [], characters: "Go", visible: true, locked: false, hasMissingFont: false, fontName: { family: "x" }, getSharedPluginData: () => "" };
  const outer: FN = { id: "outer", name: "Card", type: "FRAME", parent: page, children: [inst], visible: true, locked: false, getSharedPluginData: () => "" };
  inst.parent = outer; inst.children = [t];
  outer.findAllWithCriteria = () => [t];
  page.children.push(outer);
  select([outer]);
  posted.length = 0;
  await runScan("auto", false);
  assert.equal(collectItems().done.fellBack, true, "instance text excluded: nothing to list, so the page is scanned");
  posted.length = 0;
  await runScan("auto", true);
  assert.equal(collectItems().done.fellBack, undefined, "instance text included: the selection has text");
});
