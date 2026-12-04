import type { AiOutcome, ReviewItem } from "./aiContract.ts";
import { runAnalysis, type BatchResult, type ReviewProvider, type RunOptions } from "./aiRunner.ts";

// "Local rules first, then AI" (SPEC.md §23). Pure orchestration: it knows two providers and nothing else, so the same
// runner, timeouts, batching and cancellation apply to both. Nothing here touches review statuses.

export type Source = "rules" | "service";

export interface CombinedOptions extends Omit<RunOptions, "onBatch"> {
  /**
   * Called per finished batch, in completion order. `source` says who answered. With a service present, items the rules
   * had nothing for are NOT reported from the rules pass (they are about to be asked of the service); without one, they
   * are reported as "no suggestion" from the rules.
   */
  onBatch(r: BatchResult, source: Source): void;
  /**
   * An earlier service answer that is still valid for this item. Such items are not sent again: they are reported as
   * coming from the service, with that answer, without a request.
   */
  cached?(item: ReviewItem): { outcome: AiOutcome; guidelineVersion: string | null } | undefined;
}

export interface CombinedSummary {
  cancelled: boolean;
  total: number;
  /** Items a rule produced a suggestion for. */
  matchedByRules: number;
  /** Items sent to the service because no rule matched. */
  sentToService: number;
  /** Unmatched items answered from an earlier service result, without a request. */
  reusedFromService: number;
  /** Of those, how many the service answered (including "no suggestion" and failures) before the run ended. */
  serviceCompleted: number;
}

const RULES_BATCH = 1000; // local and instant: one pass is enough

/**
 * Rules answer every item first. Only the items without a rule suggestion go to the service. Rule results are delivered
 * before the service is called, so a failing, slow or cancelled service never costs the person a rule result.
 */
export async function runCombined(rules: ReviewProvider, service: ReviewProvider | null, items: readonly ReviewItem[], opts: CombinedOptions): Promise<CombinedSummary> {
  const { onBatch, cached, ...base } = opts;
  const summary: CombinedSummary = { cancelled: false, total: items.length, matchedByRules: 0, sentToService: 0, reusedFromService: 0, serviceCompleted: 0 };
  const byId = new Map(items.map((i) => [i.id, i]));
  const unmatched: ReviewItem[] = [];

  // Phase 1: rules, locally.
  await runAnalysis(rules, items, {
    ...base, batchSize: RULES_BATCH, concurrency: 1,
    onBatch: (r) => {
      const keep = new Map<string, AiOutcome>();
      const keepItems: ReviewItem[] = [];
      for (const it of r.items) {
        const o = r.outcomes.get(it.id);
        if (o?.kind === "suggestion") { summary.matchedByRules++; keep.set(it.id, o); keepItems.push(it); }
        else if (service) unmatched.push(byId.get(it.id) ?? it); // no rule suggestion, or the rule check itself failed: ask the service
        else { keep.set(it.id, o ?? { kind: "none" }); keepItems.push(it); }
      }
      if (keepItems.length) onBatch({ items: keepItems, outcomes: keep, guidelineVersion: r.guidelineVersion }, "rules");
    },
  });
  if (base.signal.aborted) { summary.cancelled = true; return summary; }

  // Phase 2: the service, for what the rules did not cover.
  if (service && unmatched.length) {
    const hits: ReviewItem[] = [], toSend: ReviewItem[] = [], reused = new Map<string, AiOutcome>();
    let version: string | null = null;
    for (const u of unmatched) {
      const c = cached?.(u);
      if (c) { hits.push(u); reused.set(u.id, c.outcome); version = c.guidelineVersion; } else toSend.push(u);
    }
    if (hits.length) { summary.reusedFromService = hits.length; onBatch({ items: hits, outcomes: reused, guidelineVersion: version }, "service"); }
    summary.sentToService = toSend.length;
    if (toSend.length === 0) return summary;
    const s = await runAnalysis(service, toSend, { ...base, onBatch: (r) => onBatch(r, "service") });
    summary.serviceCompleted = s.completed;
    summary.cancelled = s.cancelled;
  }
  return summary;
}
