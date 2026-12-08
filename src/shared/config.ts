// Tunables live here, not as scattered literals.
export const VERSION = "0.25.0";

/** Namespace for shared plugin data (document ledger + node stamps). */
export const NS = "contentbuddy";
/** Ledger keys on figma.root: one key per record => per-record last-write-wins. */
export const LEDGER_PREFIX = "r:";
/** Node stamp key holding the record id. */
export const STAMP_KEY = "rid";
/** Document-level key (not a ledger record) holding the latest CSV import: { id, at, count }. */
export const LAST_IMPORT_KEY = "m:lastimport";
/** Engineering handoff (docs/ENGINEERING-HANDOFF.md): stored file link (when figma.fileKey is unavailable) and one key per export. */
export const HANDOFF_FILEKEY_KEY = "m:filekey";
export const HANDOFF_EXPORT_PREFIX = "x:";
export const SCHEMA_VERSION = 2;

export const SCAN = {
  /** Safety ceiling on text layers listed by one scan. Reaching it is always reported ("stopped at N, more exist"), never silent. */
  maxItems: 50_000,
  /** Results are streamed to the UI in messages of this many items. */
  chunkSize: 500,
  /** Yield to the host every N nodes so Figma does not flag the plugin unresponsive. */
  yieldEvery: 100,
  /** Hang guard only: a large page can legitimately take minutes. */
  timeoutMs: 600_000,
} as const;

export const UI = {
  /** Default size suits the two-column review layout. */
  width: 960,
  height: 720,
  minWidth: 420, // below 560 the layout falls back to a stacked layout
  minHeight: 40, // header-only (minimized) state; same as Design System Buddy
  /** Smallest height restored from a saved size (a minimized state is never persisted). */
  restoreMinHeight: 480,
  minimizedHeight: 42,
  maxWidth: 1600,
  maxHeight: 1200,
  storageKey: "cb.uiSize",
  /** Header S/M/L presets — identical to Design System Buddy. */
  presets: {
    s: { w: 860, h: 640 },
    m: { w: 1040, h: 720 },
    l: { w: 1280, h: 860 },
  },
} as const;

export const APPLY = {
  /** Cap on one batch so a runaway selection cannot lock the plugin. */
  maxBatch: 500,
  fontTimeoutMs: 15_000,
  /** Warn when the new copy is this much longer than the current copy. */
  lengthWarnRatio: 1.3,
  yieldEvery: 10,
} as const;

export const AI = {
  /** Items per request to the content review service (the contract suggests 20-40). */
  batchSize: 25,
  /** Requests in flight at once. */
  concurrency: 2,
  /** A service that has not answered by now is reported as failed. */
  timeoutMs: 30_000,
  /** Canvas markers drawn for AI suggestions on one page. */
  maxMarkers: 1000,
} as const;

/** Document keys for stored AI results: chunked `a:<n>` plus `a:meta`. Separate from review records (`r:`). */
export const AI_CHUNK_PREFIX = "a:";
export const AI_META_KEY = "a:meta";

/** Document keys for the guideline rule set: chunked `g:<n>`, `g:meta` (version, who, when, summary) and `g:sup` (suppressions). */
export const RULES_CHUNK_PREFIX = "g:";
export const RULES_META_KEY = "g:meta";
export const RULES_SUPPRESS_KEY = "g:sup";
/** Rules proposed from prose: waiting for a decision, ignored, and accepted (the only ones that run). */
export const RULES_PENDING_KEY = "g:pend";
export const RULES_IGNORED_KEY = "g:ign";
export const RULES_ACCEPTED_KEY = "g:acc";
