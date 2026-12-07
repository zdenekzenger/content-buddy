import assert from "node:assert/strict";
import { test } from "node:test";
import { foldChanges, type RawChange } from "../src/shared/sync.ts";

const prop = (id: string, properties: string[], nodeType = "TEXT"): RawChange => ({ type: "PROPERTY_CHANGE", id, nodeType, properties });

test("only text edits matter: moving and resizing are ignored", () => {
  const plan = foldChanges([prop("1:1", ["x", "y"]), prop("1:2", ["width", "height"]), prop("1:3", ["characters"]), prop("1:4", ["name"]), prop("9:9", ["characters"], "FRAME")], new Set(["1:1", "1:3"]));
  assert.deepEqual(plan.refresh.sort(), ["1:3", "1:4"]);
  assert.deepEqual(plan.created, []);
});
test("a created node is read once as a candidate, never also as a refresh", () => {
  const plan = foldChanges([{ type: "CREATE", id: "2:1", nodeType: "FRAME" }, prop("2:1", ["characters"]), prop("3:1", ["parent"])], new Set());
  assert.deepEqual(plan.created.sort(), ["2:1", "3:1"]);
  assert.deepEqual(plan.refresh, []);
});
test("deleting a listed layer is direct; deleting a container asks for a check of the list", () => {
  const listed = new Set(["1:1"]);
  assert.deepEqual(foldChanges([{ type: "DELETE", id: "1:1", nodeType: "TEXT" }], listed), { refresh: [], created: [], deleted: ["1:1"], checkListed: false });
  const frame = foldChanges([{ type: "DELETE", id: "5:5", nodeType: "FRAME" }], listed);
  assert.equal(frame.checkListed, true);
  assert.deepEqual(frame.deleted, []);
  assert.equal(foldChanges([{ type: "DELETE", id: "7:7", nodeType: "TEXT" }], listed).checkListed, false, "an unlisted text layer deleted changes nothing");
});
test("a layer edited and then deleted in one burst is only a deletion", () => {
  const plan = foldChanges([prop("1:1", ["characters"]), { type: "DELETE", id: "1:1", nodeType: "TEXT" }], new Set(["1:1"]));
  assert.deepEqual(plan, { refresh: [], created: [], deleted: ["1:1"], checkListed: false });
});
