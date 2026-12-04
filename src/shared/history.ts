import { emptyBuckets, recordDisplayState, type Bucket } from "./derive.ts";
import type { ReviewRecord } from "./types.ts";

/** One row of "Past reviews": everything the file remembers about one page. Built from the stored ledger, so it survives closing the plugin. */
export interface HistoryEntry {
  pageName: string;
  total: number;
  buckets: Record<Bucket, number>;
  /** Top-level layers (screens) that hold reviewed text, most reviewed first, capped. */
  screens: string[];
  screenCount: number;
  /** ISO time of the latest change on this page. */
  updatedAt: string;
}

export function summarizeHistory(records: Iterable<ReviewRecord>, maxScreens = 3): HistoryEntry[] {
  const byPage = new Map<string, { e: HistoryEntry; screens: Map<string, number> }>();
  for (const r of records) {
    const page = r.pageName || "Untitled page";
    let g = byPage.get(page);
    if (!g) { g = { e: { pageName: page, total: 0, buckets: emptyBuckets(), screens: [], screenCount: 0, updatedAt: "" }, screens: new Map() }; byPage.set(page, g); }
    g.e.total++;
    g.e.buckets[recordDisplayState(r)]++;
    if (r.updatedAt > g.e.updatedAt) g.e.updatedAt = r.updatedAt;
    const screen = r.locationPath[0] || r.parentName || "";
    if (screen) g.screens.set(screen, (g.screens.get(screen) ?? 0) + 1);
  }
  const out: HistoryEntry[] = [];
  for (const { e, screens } of byPage.values()) {
    const sorted = [...screens.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    e.screenCount = sorted.length;
    e.screens = sorted.slice(0, maxScreens).map(([n]) => n);
    out.push(e);
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
