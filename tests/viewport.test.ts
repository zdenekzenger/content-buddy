import test from "node:test";
import assert from "node:assert/strict";
import { revealCenter } from "../src/shared/viewport.ts";

const view = { x: 0, y: 0, width: 2000, height: 1000 }; // zoom 1: 2000×1000 px on screen
const win = { w: 960, h: 720 }; // plugin window at the bottom right: x 1040..2000, y 280..1000

test("a layer in the free area is left alone", () => {
  assert.equal(revealCenter(view, 1, { x: 300, y: 300, width: 100, height: 20 }, win), null);
});

test("a layer under the plugin window is moved into the free area, zoom unchanged", () => {
  const c = revealCenter(view, 1, { x: 1500, y: 600, width: 100, height: 20 }, win)!;
  assert.ok(c);
  // after the move the layer is centred in the left free area: screen x = (2000 - 960) / 2 = 520
  const screenX = 1000 + (1550 - c.x); // viewport centre is c.x; layer centre 1550
  assert.equal(screenX, 520);
  assert.equal(c.y, 610);
});

test("a layer outside the viewport is brought in", () => {
  assert.ok(revealCenter(view, 1, { x: -500, y: 100, width: 100, height: 20 }, win));
  assert.ok(revealCenter(view, 1, { x: 100, y: 3000, width: 100, height: 20 }, win));
});

test("zoom scales the window's footprint in canvas units", () => {
  // zoom 0.5: the viewport spans 4000×2000 canvas units, the window covers 1920 of them on the right
  const v = { x: 0, y: 0, width: 4000, height: 2000 };
  assert.equal(revealCenter(v, 0.5, { x: 1000, y: 500, width: 100, height: 20 }, win), null);
  assert.ok(revealCenter(v, 0.5, { x: 3500, y: 1500, width: 100, height: 20 }, win));
});

test("minimised window or a too-narrow viewport does not try to avoid the window", () => {
  assert.equal(revealCenter(view, 1, { x: 1500, y: 600, width: 100, height: 20 }, { w: 960, h: 42 }), null);
  const narrow = { x: 0, y: 0, width: 1000, height: 800 };
  assert.equal(revealCenter(narrow, 1, { x: 500, y: 400, width: 100, height: 20 }, win), null);
  const c = revealCenter(narrow, 1, { x: 5000, y: 400, width: 100, height: 20 }, win)!;
  assert.equal(c.x, 5050); // just centred
});

test("a layer bigger than the free area is only moved when its centre is covered", () => {
  assert.equal(revealCenter(view, 1, { x: 100, y: 100, width: 1500, height: 700 }, win), null);
});
