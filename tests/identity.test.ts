import assert from "node:assert/strict";
import { test } from "node:test";
import { componentLabel, layerIdInComponent, parseComponentRef, sameComponentLayer, type ComponentRef } from "../src/shared/identity.ts";
import { createRecord, parseRecord, serializeRecord } from "../src/shared/ledger.ts";
import type { DiscoveredText } from "../src/shared/types.ts";

const ref = (o: Partial<ComponentRef> = {}): ComponentRef => ({ instanceId: "I1:2", componentId: "10:1", componentKey: "k1", componentName: "Desktop", setName: "Primary Button", remote: false, layerId: "10:3", ...o });
const disc = (): DiscoveredText => ({ nodeId: "1:1", text: "Save", nodeName: "Label", parentName: "Button", pageName: "P", locationPath: ["Frame", "Button"], screenId: "", screenName: "", screenContext: "", location: "P › Frame › Button", flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } });

test("layer id is the last segment of an instance sublayer id", () => {
  assert.equal(layerIdInComponent("I12:3;45:6"), "45:6");
  assert.equal(layerIdInComponent("I12:3;45:6;7:8"), "7:8");
  assert.equal(layerIdInComponent("12:3"), "");
});

test("component reference parses defensively", () => {
  assert.equal(parseComponentRef(null), null);
  assert.equal(parseComponentRef({ instanceId: "a" }), null);
  assert.deepEqual(parseComponentRef({ instanceId: "a", componentId: "b", componentName: "C" }), { instanceId: "a", componentId: "b", componentName: "C", componentKey: "", setName: "", remote: false, layerId: "" });
});

test("same component layer needs the component and the inner layer", () => {
  assert.ok(sameComponentLayer(ref(), ref({ instanceId: "I9:9" })));
  assert.ok(!sameComponentLayer(ref(), ref({ layerId: "10:4" })));
  assert.ok(!sameComponentLayer(ref(), ref({ componentKey: "k2" })));
  assert.ok(!sameComponentLayer(ref({ layerId: "" }), ref({ layerId: "" })));
});

test("component label shows the set when the component is a variant", () => {
  assert.equal(componentLabel(ref()), "Primary Button › Desktop");
  assert.equal(componentLabel(ref({ setName: "" })), "Desktop");
});

test("record keeps its component and last-seen time through storage; old records still load", () => {
  const r = { ...createRecord(disc(), { id: "cb_aaaaaaaa", now: "2026-01-01T00:00:00Z", reviewer: "r" }), component: ref(), lastSeenAt: "2026-01-02T00:00:00Z" };
  const back = parseRecord(serializeRecord(r));
  assert.deepEqual(back?.component, ref());
  assert.equal(back?.lastSeenAt, "2026-01-02T00:00:00Z");
  const old = parseRecord(serializeRecord(createRecord(disc(), { id: "cb_bbbbbbbb", now: "x", reviewer: "" })));
  assert.equal(old?.component, undefined);
  assert.equal(old?.lastSeenAt, undefined);
});
