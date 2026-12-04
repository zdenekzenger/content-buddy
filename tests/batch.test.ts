import { test } from "node:test";
import assert from "node:assert/strict";
import { runBatch, summarize } from "../src/shared/batch.ts";
import type { ApplyResult } from "../src/shared/types.ts";

const ok = (id: string): ApplyResult => ({ nodeId: id, label: id, outcome: "applied", reasons: [], notes: [] });

test("partial failures: throws become failed results, the rest still run, order preserved", async () => {
  const progress: number[] = [];
  const results = await runBatch(["a", "b", "c", "d"], {
    worker: async (id) => {
      if (id === "b") throw new Error("Font could not be loaded: x");
      if (id === "c") return { nodeId: id, label: id, outcome: "skipped", reasons: ["Layer is locked."], notes: [] };
      return ok(id);
    },
    onProgress: (done) => progress.push(done),
  });
  assert.deepEqual(results.map((r) => `${r.nodeId}:${r.outcome}`), ["a:applied", "b:failed", "c:skipped", "d:applied"]);
  assert.equal(results[1]!.reasons[0], "Font could not be loaded: x");
  assert.deepEqual(summarize(results), { applied: 2, skipped: 1, failed: 1 });
  assert.deepEqual(progress, [1, 2, 3, 4]);
});

test("runs sequentially (never more than one worker at a time) and yields on schedule", async () => {
  let active = 0, peak = 0, yields = 0;
  await runBatch(Array.from({ length: 25 }, (_, i) => String(i)), {
    worker: async (id) => { active++; peak = Math.max(peak, active); await Promise.resolve(); active--; return ok(id); },
    yieldFn: async () => { yields++; },
    yieldEvery: 10,
  });
  assert.equal(peak, 1);
  assert.equal(yields, 2);
});

test("empty batch", async () => {
  assert.deepEqual(await runBatch([], { worker: async (id) => ok(id) }), []);
});
