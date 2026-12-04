import type { DiscoveredText } from "./types.ts";

// The content review service contract (docs/CONTENT-REVIEW-SERVICE.md). Content Buddy depends on THIS and nothing
// else: not on Copilot Studio, the Retrieval API, SharePoint, Direct Line or any model. Whatever answers a request
// (the built-in test service today, a gateway later) is validated here before anything reaches the UI.

export const AI_SCHEMA = 1;
export const MAX_SUGGESTION = 2000;
export const MAX_REASON = 600;

export type AiConfidence = "high" | "medium" | "low";

export interface ReviewItem {
  /** Opaque to the service; echoed back. Content Buddy uses the Figma node id. */
  id: string;
  copy: string;
  /** Kind of text: button, form label, error, notification, empty state, heading, link, tooltip, text. */
  type: string;
  /** Name of the component (or parent layer) the text sits in. */
  component: string;
  /** Name of the screen (top-level frame) the text is on. */
  screen: string;
}

export interface ReviewRequest {
  schema: typeof AI_SCHEMA;
  requestId: string;
  items: ReviewItem[];
}

export interface GuidanceRef { file: string; section?: string }

export type AiOutcome =
  | { kind: "suggestion"; suggestion: string; reason: string; guidance: GuidanceRef[]; confidence: AiConfidence; /** Optional: ids of the guideline rules that produced it (only a rule-based provider sends them). */ ruleIds?: string[]; /** Set locally when a guideline rule would still change this AI text. The text itself is never rewritten. */ ruleConflict?: { suggestion: string; ruleIds: string[]; originalConfidence: AiConfidence } }
  | { kind: "none" }
  | { kind: "failed"; error: string };

export interface ParsedResponse {
  /** Version of the guidelines the answer was based on; null when the service does not report one. */
  guidelineVersion: string | null;
  outcomes: Map<string, AiOutcome>;
}

/** Small, stable, non-cryptographic hash (FNV-1a, 32 bit): enough to tell whether copy or context changed. */
export function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

const TYPE_RULES: [RegExp, string][] = [
  [/button|btn|\bcta\b/i, "button"],
  [/error|invalid|validation/i, "error"],
  [/toast|snackbar|alert|notification|banner/i, "notification"],
  [/empty/i, "empty state"],
  [/label|field|input|placeholder|form/i, "form label"],
  [/tooltip|hint|helper/i, "tooltip"],
  [/link/i, "link"],
  [/heading|title|header|h[1-6]\b/i, "heading"],
];

/** Best-effort text type from layer and parent names. The service may refine it; unknown stays "text". */
export function inferType(d: Pick<DiscoveredText, "nodeName" | "parentName">): string {
  const hay = `${d.nodeName} ${d.parentName}`;
  for (const [re, t] of TYPE_RULES) if (re.test(hay)) return t;
  return "text";
}

export function toReviewItem(d: DiscoveredText): ReviewItem {
  return { id: d.nodeId, copy: d.text, type: inferType(d), component: d.parentName, screen: d.screenName };
}

/** Same copy in the same context under the same guidelines gives the same answer: that is the cache key. */
export function cacheKey(it: Pick<ReviewItem, "copy" | "type" | "component" | "screen">, guidelineVersion: string | null): string {
  return `${hashText([it.copy, it.type, it.component, it.screen].join("\u0001"))}:${guidelineVersion ?? "-"}`;
}

export const newRequestId = (rand: () => number = Math.random): string => "rq_" + Math.floor(rand() * 36 ** 6).toString(36).padStart(6, "0");

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonBlank = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

function parseGuidance(v: unknown): GuidanceRef[] {
  if (!Array.isArray(v)) return [];
  const out: GuidanceRef[] = [];
  for (const g of v) {
    if (!isObj(g) || !nonBlank(g.file)) continue;
    out.push({ file: g.file.trim().slice(0, 200), ...(nonBlank(g.section) ? { section: g.section.trim().slice(0, 200) } : {}) });
  }
  return out.slice(0, 10);
}

/** One result. A suggestion is only accepted with text, a reason and at least one guideline reference. */
export function parseResult(r: unknown, original: string): AiOutcome {
  if (!isObj(r)) return { kind: "failed", error: "Unreadable result" };
  switch (r.status) {
    case "no_suggestion":
      return { kind: "none" };
    case "failed":
      return { kind: "failed", error: nonBlank(r.error) ? r.error.slice(0, 200) : "The service could not review this text" };
    case "suggestion": {
      if (!nonBlank(r.suggestion)) return { kind: "failed", error: "Incomplete answer: no suggestion text" };
      if (!nonBlank(r.reason)) return { kind: "failed", error: "Incomplete answer: no reason" };
      const guidance = parseGuidance(r.guidance);
      if (guidance.length === 0) return { kind: "failed", error: "Incomplete answer: no guideline reference" };
      if (r.suggestion.length > MAX_SUGGESTION) return { kind: "failed", error: "Incomplete answer: suggestion too long" };
      if (r.suggestion === original) return { kind: "none" }; // a "change" that changes nothing is not a suggestion
      const confidence: AiConfidence = r.confidence === "high" || r.confidence === "low" ? r.confidence : "medium";
      const ruleIds = Array.isArray(r.ruleIds) ? r.ruleIds.filter((x): x is string => nonBlank(x) && x.length <= 80).slice(0, 10) : [];
      return { kind: "suggestion", suggestion: r.suggestion, reason: r.reason.trim().slice(0, MAX_REASON), guidance, confidence, ...(ruleIds.length ? { ruleIds } : {}) };
    }
    default:
      return { kind: "failed", error: "Unreadable result" };
  }
}

/**
 * Validate a whole answer against the request. Never throws and never leaves an item without an outcome: anything the
 * service did not answer properly becomes a visible "failed", so partial failure is normal rather than special.
 */
export function parseResponse(raw: unknown, req: ReviewRequest): ParsedResponse {
  const outcomes = new Map<string, AiOutcome>();
  const failAll = (error: string): ParsedResponse => {
    for (const it of req.items) outcomes.set(it.id, { kind: "failed", error });
    return { guidelineVersion: null, outcomes };
  };
  if (!isObj(raw)) return failAll("The service returned an unreadable answer");
  if (raw.schema !== AI_SCHEMA) return failAll("The service uses a different contract version");
  if (raw.requestId !== req.requestId) return failAll("The service answered a different request");
  if (!Array.isArray(raw.results)) return failAll("The service returned an unreadable answer");
  const byId = new Map<string, unknown>();
  for (const r of raw.results) if (isObj(r) && typeof r.id === "string" && !byId.has(r.id)) byId.set(r.id, r);
  for (const it of req.items) {
    outcomes.set(it.id, byId.has(it.id) ? parseResult(byId.get(it.id), it.copy) : { kind: "failed", error: "No result for this item" });
  }
  return { guidelineVersion: nonBlank(raw.guidelineVersion) ? raw.guidelineVersion.slice(0, 80) : null, outcomes };
}
