import type { ScanScope } from "./types.ts";

/** One line saying what a scan is looking at, shown while it runs. */
export function scopeLabel(scope: ScanScope, rootNames: readonly string[], pageName: string): string {
  if (scope === "page") return `the current page “${pageName}”`;
  if (rootNames.length === 1) return `“${rootNames[0]}”`;
  return `${rootNames.length} selected layers`;
}
