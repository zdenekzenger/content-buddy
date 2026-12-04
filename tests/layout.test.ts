import test from "node:test";
import assert from "node:assert/strict";
import { clampSplit, isCompact, sanitizeSplit, SPLIT } from "../src/shared/layout.ts";

test("clampSplit keeps both columns usable", () => {
  assert.equal(clampSplit(35, 1000), 35);
  assert.ok(Math.abs(clampSplit(5, 1000) - 22) < 0.001);
  assert.ok(Math.abs(clampSplit(95, 1000) - 63.4) < 0.001);
});
test("clampSplit degrades safely", () => {
  assert.equal(clampSplit(NaN, 1000), SPLIT.default);
  assert.equal(clampSplit(90, 500), 70);
  assert.equal(clampSplit(10, 0), 20);
});
test("isCompact follows navigation width, not window width", () => {
  assert.equal(isCompact(299), true);
  assert.equal(isCompact(300), false);
});
test("sanitizeSplit rejects junk", () => {
  assert.equal(sanitizeSplit("x"), 35);
  assert.equal(sanitizeSplit(2), 35);
  assert.equal(sanitizeSplit(42.34), 42.3);
});
