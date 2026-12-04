import test from "node:test";
import assert from "node:assert/strict";

// Fake page with `frames` top-level frames of `per` text layers each, to test chunking, cancel and the ceiling.
type FN = { id: string; name: string; type: string; parent: FN | null; children: FN[]; characters?: string; visible: boolean; locked: boolean; hasMissingFont?: boolean; fontName?: unknown; boundVariables?: unknown;
  getSharedPluginData: () => string; findAllWithCriteria?: () => FN[] };
const posted: any[] = [];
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
};
const { runScan, cancelScan } = await import("../src/sandbox/scan.ts");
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
