import { test } from "node:test";
import assert from "node:assert/strict";
import { wordDiff } from "../src/shared/diff.ts";

const join = (a: string, b: string) => wordDiff(a, b).map((s) => `${s.op}:${s.text}`);

test("identical and empty", () => {
  assert.deepEqual(wordDiff("", ""), []);
  assert.deepEqual(join("Same", "Same"), ["eq:Same"]);
});

test("single changed word keeps the rest equal", () => {
  assert.deepEqual(join("Submit request", "Send request"), ["del:Submit", "ins:Send", "eq: request"]);
});

test("insertion and deletion", () => {
  assert.deepEqual(join("Save", "Save changes"), ["eq:Save", "ins: changes"]);
  assert.deepEqual(join("Save changes", "Save"), ["eq:Save", "del: changes"]);
});

test("punctuation is its own token", () => {
  assert.deepEqual(join("Done.", "Done!"), ["eq:Done", "del:.", "ins:!"]);
});

test("multiline and unicode round-trip: eq+del rebuild the old text, eq+ins the new", () => {
  const a = "Línea uno\nLine two — “quoted”";
  const b = "Línea uno\nLine three — “quoted”";
  const segs = wordDiff(a, b);
  assert.equal(segs.filter((s) => s.op !== "ins").map((s) => s.text).join(""), a);
  assert.equal(segs.filter((s) => s.op !== "del").map((s) => s.text).join(""), b);
});

test("very long input falls back to a plain replace", () => {
  const a = "a ".repeat(2000);
  assert.deepEqual(wordDiff(a, "b").map((s) => s.op), ["del", "ins"]);
});
