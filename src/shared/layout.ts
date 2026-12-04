/** Two-column layout maths (pure, unit-tested). Split is the navigation column's share of the container, in percent. */
const DIVIDER_PX = 6;
export const SPLIT = {
  default: 35,
  minLeftPx: 220,
  minRightPx: 360,
  /** Navigation column narrower than this collapses the filter chips into a popover. */
  compactBelowPx: 300,
  keyStep: 2,
  keyStepBig: 10,
} as const;

/** Clamp a split percentage so both columns keep their minimum usable width. */
export function clampSplit(pct: number, containerPx: number): number {
  const p = Number.isFinite(pct) ? pct : SPLIT.default;
  if (!(containerPx > 0)) return Math.min(70, Math.max(20, p));
  const lo = (SPLIT.minLeftPx / containerPx) * 100;
  const hi = 100 - ((SPLIT.minRightPx + DIVIDER_PX) / containerPx) * 100;
  if (lo >= hi) return Math.min(70, Math.max(20, p)); // container too small for both minimums: stacked layout takes over
  return Math.min(hi, Math.max(lo, p));
}

export const isCompact = (leftPx: number): boolean => leftPx < SPLIT.compactBelowPx;

/** Accept only a sane persisted split. */
export function sanitizeSplit(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 15 && v <= 80 ? Math.round(v * 10) / 10 : SPLIT.default;
}
