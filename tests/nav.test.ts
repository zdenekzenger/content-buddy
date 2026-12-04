import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeProposal, stepIndex, UndoStack } from "../src/shared/nav.ts";

test("stepIndex moves one step and stops at the ends", () => {
  assert.equal(stepIndex(5, 2, 1), 3);
  assert.equal(stepIndex(5, 2, -1), 1);
  assert.equal(stepIndex(5, 4, 1), null);
  assert.equal(stepIndex(5, 0, -1), null);
  assert.equal(stepIndex(0, -1, 1), null);
});

test("nothing selected: first item going forward, last going back", () => {
  assert.equal(stepIndex(4, -1, 1), 0);
  assert.equal(stepIndex(4, -1, -1), 3);
});

test("skip passes over reviewed items; null when none left", () => {
  const reviewed = new Set([1, 2, 4]);
  const skip = (i: number) => reviewed.has(i);
  assert.equal(stepIndex(6, 0, 1, skip), 3);
  assert.equal(stepIndex(6, 3, 1, skip), 5);
  assert.equal(stepIndex(6, 5, -1, skip), 3);
  assert.equal(stepIndex(6, 3, -1, skip), 0);
  assert.equal(stepIndex(6, 5, 1, skip), null);
  assert.equal(stepIndex(3, 0, 1, () => true), null);
});

test("normalizeProposal: identical-to-design means no proposal, except after apply", () => {
  assert.equal(normalizeProposal("Submit", "Submit", false), "");
  assert.equal(normalizeProposal("Send", "Submit", false), "Send");
  assert.equal(normalizeProposal("Send", "Send", true), "Send");
  assert.equal(normalizeProposal("", "Submit", false), "");
});

test("UndoStack is LIFO and bounded", () => {
  const u = new UndoStack<number>(3);
  [1, 2, 3, 4].forEach((n) => u.push(n));
  assert.equal(u.size, 3);
  assert.deepEqual([u.pop(), u.pop(), u.pop(), u.pop()], [4, 3, 2, undefined]);
  u.push(9); u.clear();
  assert.equal(u.size, 0);
});
