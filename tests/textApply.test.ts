import { test } from "node:test";
import assert from "node:assert/strict";
import { replaceText, type TextEnv, type TextNodeLike } from "../src/shared/textApply.ts";

const MIXED = Symbol("mixed");
const arial = { family: "Inter", style: "Regular" };
const bold = { family: "Inter", style: "Bold" };

function node(over: Partial<TextNodeLike> = {}): TextNodeLike & { sets: string[] } {
  let chars = over.characters ?? "Submit request";
  const sets: string[] = [];
  return {
    fontName: arial, width: 100, height: 20, getRangeAllFontNames: () => [arial, bold, arial], ...over,
    get characters() { return chars; },
    set characters(v: string) { chars = v; sets.push(v); },
    sets,
  } as TextNodeLike & { sets: string[] };
}
const env = (loaded: unknown[] = [], fail?: (f: unknown) => boolean): TextEnv => ({
  mixed: MIXED,
  loadFont: async (f) => { if (fail?.(f)) throw new Error("not available"); loaded.push(f); },
});

test("single text layer: font loaded, text replaced", async () => {
  const loaded: unknown[] = [];
  const n = node();
  await replaceText(n, "Send request", env(loaded));
  assert.equal(n.characters, "Send request");
  assert.deepEqual(loaded, [arial]);
});

test("multiline and unicode text is written verbatim", async () => {
  const n = node();
  const t = 'Line "one",\nLíne two — ✓';
  await replaceText(n, t, env());
  assert.equal(n.characters, t);
});

test("mixed fonts: every distinct font is loaded once", async () => {
  const loaded: unknown[] = [];
  await replaceText(node({ fontName: MIXED }), "x", env(loaded));
  assert.equal(loaded.length, 2);
});

test("font load failure throws and leaves the text untouched", async () => {
  const n = node();
  await assert.rejects(replaceText(n, "New", env([], () => true)), /Font could not be loaded: not available/);
  assert.equal(n.characters, "Submit request");
  assert.deepEqual(n.sets, []);
});

test("reports size change, fixed boxes and truncation", async () => {
  const n = node({ textAutoResize: "NONE", textTruncation: "ENDING" });
  const desc = Object.getOwnPropertyDescriptor(n, "characters")!;
  Object.defineProperty(n, "characters", { ...desc, set(v: string) { desc.set!.call(n, v); n.height = 40; } });
  const { notes } = await replaceText(n, "A much longer line that wraps", env());
  assert.equal(notes.length, 3);
  assert.match(notes[0]!, /100×20 → 100×40/);
  assert.match(notes[1]!, /Fixed-size/);
  assert.match(notes[2]!, /truncate/);
});

test("no notes when nothing about the layout changed", async () => {
  assert.deepEqual((await replaceText(node({ textAutoResize: "HEIGHT" }), "Same size", env())).notes, []);
});
