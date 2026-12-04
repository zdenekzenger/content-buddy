import type { ApplyResult } from "./types.ts";

export interface BatchDeps {
  worker: (nodeId: string) => Promise<ApplyResult>;
  onProgress?: (done: number, total: number) => void;
  /** Yield to the host between nodes. */
  yieldFn?: () => Promise<void>;
  yieldEvery?: number;
  /** Fallback label when the worker throws before it can name the layer. */
  labelFor?: (nodeId: string) => string;
}

/**
 * Sequential, failure-isolated batch: one thrown error becomes one "failed" result and the
 * rest of the batch still runs. Sequential on purpose: bounded load, deterministic order.
 */
export async function runBatch(ids: readonly string[], deps: BatchDeps): Promise<ApplyResult[]> {
  const out: ApplyResult[] = [];
  for (const id of ids) {
    try {
      out.push(await deps.worker(id));
    } catch (e) {
      out.push({
        nodeId: id,
        label: deps.labelFor?.(id) ?? id,
        outcome: "failed",
        reasons: [e instanceof Error ? e.message : String(e)],
        notes: [],
      });
    }
    deps.onProgress?.(out.length, ids.length);
    if (deps.yieldFn && out.length % (deps.yieldEvery ?? 10) === 0) await deps.yieldFn();
  }
  return out;
}

export function summarize(results: readonly ApplyResult[]): { applied: number; skipped: number; failed: number } {
  const s = { applied: 0, skipped: 0, failed: 0 };
  for (const r of results) s[r.outcome]++;
  return s;
}
