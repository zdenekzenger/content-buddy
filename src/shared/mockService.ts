import { AI_SCHEMA, type ReviewItem, type ReviewRequest } from "./aiContract.ts";
import type { ReviewProvider } from "./aiRunner.ts";

// Built-in test service. It answers the real contract with simple rules so every state of the Review UI can be
// exercised without Microsoft, a network or a model. Replace it by pointing Settings at a real endpoint; nothing else
// in the plugin changes. The rules mirror docs/ai-test-set.md.

export type MockMode = "normal" | "mixed" | "batch_error" | "timeout";
export const MOCK_MODES: readonly MockMode[] = ["normal", "mixed", "batch_error", "timeout"];
export const MOCK_MODE_LABEL: Record<MockMode, string> = {
  normal: "Normal answers",
  mixed: "Partial failures, malformed and incomplete results",
  batch_error: "Every second request fails",
  timeout: "Never answers (timeout)",
};
export const sanitizeMockMode = (v: unknown): MockMode => (MOCK_MODES as readonly unknown[]).includes(v) ? (v as MockMode) : "normal";

export const MOCK_GUIDELINE_VERSION = "mock-2026-12-04";

type Raw = Record<string, unknown>;
interface Rule { test: (it: ReviewItem) => string | null; reason: string; guidance: { file: string; section?: string }[]; confidence?: "high" | "medium" | "low" }

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const RULES: Rule[] = [
  { // button / action: lead with the verb
    test: (it) => { const m = /^click here to (.+?)\.?$/i.exec(it.copy); return m ? sentence(m[1]!.replace(/\b(your|the)\s+/i, "")) : null; },
    reason: "Button labels name the action directly. Drop instructional wording such as “Click here to”.",
    guidance: [{ file: "actions.md", section: "Buttons" }, { file: "general-guidance.md", section: "Be direct" }],
    confidence: "high",
  },
  { // capitalisation: sentence case for buttons and labels
    test: (it) => {
      if (!/^(button|form label|heading|link)$/.test(it.type)) return null;
      const w = it.copy.split(/\s+/);
      if (w.length < 2 || !w.every((x) => /^[A-Z][a-z]*$/.test(x))) return null;
      return [w[0]!, ...w.slice(1).map((x) => x.toLowerCase())].join(" ");
    },
    reason: "Use sentence case: capitalize only the first word and proper nouns.",
    guidance: [{ file: "capitalization.md", section: "Sentence case" }],
    confidence: "high",
  },
  { // form label
    test: (it) => { const m = /^please (?:enter|type|provide) (?:your |the )?(.+?):?$/i.exec(it.copy); return m && it.type === "form label" ? sentence(m[1]!.toLowerCase()) : null; },
    reason: "Form labels name the field. Don’t ask the person to type; the field already implies it.",
    guidance: [{ file: "forms.md", section: "Labels" }],
    confidence: "medium",
  },
  { // error message
    test: (it) => { const m = /^error:?\s*invalid (.+?)[.!]*$/i.exec(it.copy); return m ? `Enter a valid ${m[1]!.toLowerCase()}.` : null; },
    reason: "Error messages say what to do next, in a calm tone, without labels like “Error:”.",
    guidance: [{ file: "errors.md", section: "Validation messages" }],
    confidence: "high",
  },
  { // vague, exclamatory: speculative
    test: (it) => /^oops/i.test(it.copy) ? "Something went wrong. Try again." : null,
    reason: "Avoid casual exclamations in errors. This is a loose match: the surrounding screen decides the right tone.",
    guidance: [{ file: "errors.md", section: "Tone" }],
    confidence: "low",
  },
  { // empty state
    test: (it) => /^no (data|results|items) (found|available)\.?$/i.test(it.copy) ? "Nothing here yet. Add an item to get started." : null,
    reason: "Empty states explain why the area is empty and offer the next step.",
    guidance: [{ file: "empty-states.md", section: "Structure" }],
    confidence: "medium",
  },
  { // notification
    test: (it) => { const m = /^your (.+?) has been (?:successfully )?(saved|submitted|sent|updated)!*$/i.exec(it.copy); return m ? `${sentence(m[1]!)} ${m[2]!.toLowerCase()}` : null; },
    reason: "Success notifications state the result briefly, without “successfully” or exclamation marks.",
    guidance: [{ file: "notifications.md", section: "Success" }],
    confidence: "high",
  },
  { // product terminology
    test: (it) => /\blog ?(in|out)\b/i.test(it.copy) ? it.copy.replace(/\blog ?(in|out)\b/gi, (_m, w: string) => `${/^[A-Z]/.test(_m) ? "Sign" : "sign"} ${w.toLowerCase()}`) : null,
    reason: "The product term is “Sign in” / “Sign out”, not “Log in” / “Log out”.",
    guidance: [{ file: "glossary.md", section: "Sign in" }],
    confidence: "high",
  },
  { // acronym: spell out on first use
    test: (it) => /\bPTO\b/.test(it.copy) && !/paid time off/i.test(it.copy) ? it.copy.replace(/\bPTO\b/, "paid time off (PTO)") : null,
    reason: "Spell out an acronym the first time it appears on a screen, with the acronym in parentheses.",
    guidance: [{ file: "acronyms.md", section: "First use" }],
    confidence: "medium",
  },
  { // date and time wording
    test: (it) => {
      const m = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(it.copy);
      if (!m) return null;
      const mo = Number(m[1]), day = Number(m[2]);
      if (mo < 1 || mo > 12 || day < 1 || day > 31) return null;
      return it.copy.replace(m[0], `${MONTHS[mo - 1]} ${day}, ${m[3]}`).replace(/\b(\d{1,2}):00\s?(AM|PM)\b/i, (_x, h: string, ap: string) => `${h} ${ap.toUpperCase()}`);
    },
    reason: "Write dates as “Mon D, YYYY” and drop “:00” from times on the hour.",
    guidance: [{ file: "dates-and-times.md", section: "Dates" }, { file: "dates-and-times.md", section: "Times" }],
    confidence: "medium",
  },
];

function review(it: ReviewItem): Raw {
  if (it.copy.trim() === "") return { id: it.id, status: "no_suggestion" };
  for (const r of RULES) {
    const s = r.test(it);
    if (s !== null && s !== it.copy) return { id: it.id, status: "suggestion", suggestion: s, reason: r.reason, guidance: r.guidance, confidence: r.confidence ?? "medium" };
  }
  return { id: it.id, status: "no_suggestion" }; // already good copy: say so rather than rewrite for the sake of it
}

/** Damage some results the way a real service might, so the plugin's validation and partial-failure states can be seen. */
function damage(results: Raw[]): Raw[] {
  return results.map((r, i) => {
    switch (i % 6) {
      case 2: return { id: r.id, status: "failed", error: "The model could not be reached for this item" };
      case 3: return { id: r.id, status: 42 };                                   // malformed
      case 4: return { id: r.id, status: "suggestion", suggestion: "Try again later", reason: "Looks friendlier.", guidance: [] }; // missing guidance
      case 5: return r.status === "suggestion" ? { id: r.id, status: "suggestion", suggestion: r.suggestion, guidance: r.guidance } : r; // missing reason
      default: return r;
    }
  });
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> => new Promise((res, rej) => {
  if (signal.aborted) { rej(new Error("aborted")); return; }
  const t = setTimeout(() => { signal.removeEventListener("abort", onAbort); res(); }, ms);
  const onAbort = () => { clearTimeout(t); rej(new Error("aborted")); };
  signal.addEventListener("abort", onAbort, { once: true });
});

export interface MockOptions { mode?: MockMode; latencyMs?: number }

export function mockProvider(opts: MockOptions = {}): ReviewProvider {
  const mode = opts.mode ?? "normal";
  let calls = 0;
  return {
    async review(req: ReviewRequest, signal: AbortSignal): Promise<unknown> {
      calls++;
      if (mode === "timeout") { await sleep(24 * 3600_000, signal); }
      await sleep((opts.latencyMs ?? 350) + 15 * req.items.length, signal);
      if (mode === "batch_error" && calls % 2 === 0) throw new Error("The service answered 503 (unavailable)");
      let results = req.items.map(review);
      if (mode === "mixed") results = damage(results);
      return { schema: AI_SCHEMA, requestId: req.requestId, guidelineVersion: MOCK_GUIDELINE_VERSION, results };
    },
  };
}
