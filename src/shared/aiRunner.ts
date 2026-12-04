import { AI_SCHEMA, newRequestId, parseResponse, type AiOutcome, type ReviewItem, type ReviewRequest } from "./aiContract.ts";

/** Anything that can answer a review request: the built-in test service, an HTTP gateway, a future SDK. */
export interface ReviewProvider {
  review(req: ReviewRequest, signal: AbortSignal): Promise<unknown>;
}

export interface BatchResult {
  items: ReviewItem[];
  outcomes: Map<string, AiOutcome>;
  guidelineVersion: string | null;
}

export interface RunOptions {
  batchSize: number;
  concurrency: number;
  timeoutMs: number;
  /** User cancellation. */
  signal: AbortSignal;
  /** Called once per finished batch, in completion order. Failed batches arrive as all-failed outcomes. */
  onBatch(r: BatchResult): void;
  rand?: () => number;
}

export interface RunSummary { cancelled: boolean; sent: number; completed: number }

const chunk = <T>(a: readonly T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
};

const failedBatch = (items: ReviewItem[], error: string): BatchResult => ({
  items,
  guidelineVersion: null,
  outcomes: new Map(items.map((i) => [i.id, { kind: "failed", error } as AiOutcome])),
});

/** One batch with a hard deadline: a service that never answers cannot leave the UI waiting. */
async function runBatch(provider: ReviewProvider, items: ReviewItem[], opts: RunOptions): Promise<BatchResult | "cancelled"> {
  const req: ReviewRequest = { schema: AI_SCHEMA, requestId: newRequestId(opts.rand), items };
  const ctl = new AbortController();
  let timedOut = false;
  const onCancel = () => ctl.abort();
  opts.signal.addEventListener("abort", onCancel, { once: true });
  const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, opts.timeoutMs);
  try {
    const raw = await provider.review(req, ctl.signal);
    const parsed = parseResponse(raw, req);
    return { items, outcomes: parsed.outcomes, guidelineVersion: parsed.guidelineVersion };
  } catch (e) {
    if (opts.signal.aborted) return "cancelled";
    if (timedOut) return failedBatch(items, `The service did not answer within ${Math.round(opts.timeoutMs / 1000)} seconds`);
    return failedBatch(items, e instanceof Error && e.message ? e.message.slice(0, 160) : "The service could not be reached");
  } finally {
    clearTimeout(timer);
    opts.signal.removeEventListener("abort", onCancel);
  }
}

/**
 * Send items in batches with bounded concurrency. Results are reported per batch as they arrive, so cancelling (or a
 * crash) keeps everything already received. Nothing here knows what the provider is.
 */
export async function runAnalysis(provider: ReviewProvider, items: readonly ReviewItem[], opts: RunOptions): Promise<RunSummary> {
  const batches = chunk(items, Math.max(1, opts.batchSize));
  let next = 0, completed = 0;
  const worker = async () => {
    while (!opts.signal.aborted) {
      const mine = batches[next++];
      if (!mine) return;
      const r = await runBatch(provider, mine, opts);
      if (r === "cancelled") return;
      completed += mine.length;
      opts.onBatch(r);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, batches.length || 1)) }, worker));
  return { cancelled: opts.signal.aborted, sent: items.length, completed };
}
