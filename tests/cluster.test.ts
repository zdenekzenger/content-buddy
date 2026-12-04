import test from "node:test";
import assert from "node:assert/strict";
import { clusterPoints, levelZoom, zoomLevel, ZOOM_STEP, type Pt } from "../src/shared/cluster.ts";

const pt = (id: string, x: number, y: number, kind: Pt["kind"] = "approved", pinned = false): Pt => ({ id, x, y, kind, pinned });

test("nearby points merge, far points stay separate", () => {
  const c = clusterPoints([pt("a", 0, 0), pt("b", 10, 5), pt("c", 500, 500)], 30);
  assert.equal(c.length, 2);
  const big = c.find((x) => x.members.length === 2)!;
  assert.deepEqual(big.members.map((m) => m.id).sort(), ["a", "b"]);
  assert.equal(big.key, "a,b");
  assert.equal(big.x, 5);
});

test("zooming in shrinks the radius so clusters separate", () => {
  const pts = [pt("a", 0, 0), pt("b", 20, 0)];
  assert.equal(clusterPoints(pts, 26 / 0.5).length, 1); // zoomed out: 26 screen px = 52 canvas units
  assert.equal(clusterPoints(pts, 26 / 4).length, 2);   // zoomed in: 6.5 canvas units
});

test("pinned (selected) points are never merged", () => {
  const c = clusterPoints([pt("a", 0, 0), pt("b", 1, 1, "approved", true), pt("c", 2, 2)], 50);
  assert.equal(c.length, 2);
  assert.equal(c.find((x) => x.members.some((m) => m.id === "b"))!.members.length, 1);
});

test("result is deterministic regardless of input order, and mixed kinds are flagged", () => {
  const a = clusterPoints([pt("a", 0, 0, "approved"), pt("b", 5, 0, "applied"), pt("c", 90, 0)], 30);
  const b = clusterPoints([pt("c", 90, 0), pt("b", 5, 0, "applied"), pt("a", 0, 0, "approved")], 30);
  assert.deepEqual(a.map((x) => x.key).sort(), b.map((x) => x.key).sort());
  assert.equal(a.find((x) => x.members.length === 2)!.kind, "mixed");
});

test("many points stay fast and conserve membership", () => {
  const pts: Pt[] = [];
  for (let i = 0; i < 3000; i++) pts.push(pt(`p${i}`, (i % 60) * 40, Math.floor(i / 60) * 40));
  const c = clusterPoints(pts, 60);
  assert.equal(c.reduce((n, x) => n + x.members.length, 0), 3000);
  assert.ok(c.length < 3000);
});

test("zoom levels are quantised and round-trip approximately", () => {
  assert.equal(zoomLevel(1), 0);
  assert.equal(zoomLevel(1.1), 0);
  assert.notEqual(zoomLevel(2), zoomLevel(1));
  assert.ok(Math.abs(levelZoom(zoomLevel(3)) / 3 - 1) < ZOOM_STEP - 1);
  assert.equal(zoomLevel(0), zoomLevel(0.0001)); // clamped
});
