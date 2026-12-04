import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeAncestry, formatLocation, type NodeLike } from "../src/shared/classify.ts";

const n = (id: string, name: string, type: string, parent: NodeLike | null, extra: Partial<NodeLike> = {}): NodeLike =>
  ({ id, name, type, parent, ...extra });

const doc = n("0:0", "Doc", "DOCUMENT", null);
const page = n("0:1", "Checkout", "PAGE", doc);

test("basic text layer: path, parent, page", () => {
  const frame = n("1:1", "Payment", "FRAME", page);
  const grp = n("1:2", "Group 1", "GROUP", frame);
  const t = n("1:3", "Label", "TEXT", grp);
  const a = analyzeAncestry(t, page.id);
  assert.deepEqual(a.path, ["Payment", "Group 1"]);
  assert.equal(a.parentName, "Payment"); // nearest container skips GROUP
  assert.equal(a.pageName, "Checkout");
  assert.equal(formatLocation(a.pageName, a.path), "Checkout › Payment › Group 1");
  assert.deepEqual([a.hidden, a.locked, a.insideInstance], [false, false, false]);
});

test("hidden/locked are inherited from ancestors", () => {
  const frame = n("1:1", "F", "FRAME", page, { locked: true });
  const grp = n("1:2", "G", "GROUP", frame, { visible: false });
  const t = n("1:3", "T", "TEXT", grp);
  const a = analyzeAncestry(t, page.id);
  assert.equal(a.locked, true);
  assert.equal(a.hidden, true);
});

test("instance below the scan root counts as inside instance", () => {
  const frame = n("1:1", "F", "FRAME", page);
  const inst = n("1:2", "Button", "INSTANCE", frame);
  const t = n("1:3", "Label", "TEXT", inst);
  assert.equal(analyzeAncestry(t, frame.id).insideInstance, true);
  assert.equal(analyzeAncestry(t, page.id).insideInstance, true);
});

test("scanning an instance itself still returns its own text", () => {
  const frame = n("1:1", "F", "FRAME", page);
  const inst = n("1:2", "Button", "INSTANCE", frame);
  const t = n("1:3", "Label", "TEXT", inst);
  assert.equal(analyzeAncestry(t, inst.id).insideInstance, false);
});

test("a nested instance inside a selected instance is flagged", () => {
  const outer = n("1:1", "Card", "INSTANCE", page);
  const inner = n("1:2", "Icon button", "INSTANCE", outer);
  const t = n("1:3", "Label", "TEXT", inner);
  assert.equal(analyzeAncestry(t, outer.id).insideInstance, true);
});

test("selected text layer: root is the node itself", () => {
  const frame = n("1:1", "F", "FRAME", page);
  const t = n("1:3", "T", "TEXT", frame);
  const a = analyzeAncestry(t, t.id);
  assert.equal(a.insideInstance, false);
  assert.equal(a.parentName, "F");
});

test("text directly on the page falls back to page name", () => {
  const t = n("1:3", "T", "TEXT", page);
  const a = analyzeAncestry(t, page.id);
  assert.deepEqual(a.path, []);
  assert.equal(a.parentName, "Checkout");
});

test("screen = outermost non-section layer; nested frames do not split groups", () => {
  const frame = n("1:1", "Request form", "FRAME", page);
  const inner = n("1:2", "Footer", "FRAME", frame);
  const t = n("1:3", "Label", "TEXT", inner);
  const a = analyzeAncestry(t, page.id);
  assert.deepEqual([a.screenId, a.screenName, a.screenContext], ["1:1", "Request form", "Checkout"]);
});
test("screen inside a section uses the section as context", () => {
  const section = n("2:1", "Employee requests", "SECTION", page);
  const frame = n("2:2", "Success screen", "FRAME", section);
  const t = n("2:3", "Title", "TEXT", frame);
  const a = analyzeAncestry(t, page.id);
  assert.deepEqual([a.screenId, a.screenName, a.screenContext], ["2:2", "Success screen", "Employee requests"]);
});
test("text directly on the page or in a section has no screen id", () => {
  const onPage = analyzeAncestry(n("3:1", "T", "TEXT", page), page.id);
  assert.equal(onPage.screenId, "");
  assert.equal(onPage.screenName, "Checkout");
  const section = n("3:2", "Notes", "SECTION", page);
  const inSection = analyzeAncestry(n("3:3", "T", "TEXT", section), page.id);
  assert.deepEqual([inSection.screenId, inSection.screenName], ["", "Notes"]);
});
