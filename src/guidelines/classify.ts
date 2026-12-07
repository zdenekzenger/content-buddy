import { tidy } from "./hash.ts";

// Classification of PROSE units. This is analysis only: nothing here ever produces an executable rule.

export type ProseClass = "candidate" | "judgment" | "unknown";
export interface ProseProposal { kind: "replace" | "capitalize"; trigger: string; replacement: string | null }
export interface ProseResult { cls: ProseClass; reason: string; /** Markdown the author could write instead (candidates only). */ suggestion?: string; /** The concrete rule a person could accept (only when the sentence names the wording). Never executed by itself. */ proposal?: ProseProposal }

const Q = "[\"'`]";
const cell = (s: string) => tidy(s).replace(/\|/g, "\\|");
const row = (a: string, b: string) => `| Don't use | Use |\n|---|---|\n| ${cell(a)} | ${cell(b)} |`;
const norm = (s: string) => s.replace(/[‘’‛]/g, "'").replace(/[“”]/g, '"');

const PATTERNS: { re: RegExp; reason: string; make: (m: RegExpExecArray) => string; prop?: (m: RegExpExecArray) => ProseProposal }[] = [
  { re: new RegExp(`(?:always )?(?:say|use|write|call it) ${Q}(.+?)${Q},? (?:and )?(?:not|instead of|rather than) ${Q}(.+?)${Q}`, "i"), reason: "Names a preferred and a prohibited term", make: (m) => row(m[2]!, m[1]!), prop: (m) => ({ kind: "replace", trigger: m[2]!, replacement: m[1]! }) },
  { re: new RegExp(`(?:use|prefer) ${Q}(.+?)${Q} (?:instead of|rather than|over) ${Q}(.+?)${Q}`, "i"), reason: "Names a preferred and a prohibited term", make: (m) => row(m[2]!, m[1]!), prop: (m) => ({ kind: "replace", trigger: m[2]!, replacement: m[1]! }) },
  { re: new RegExp(`${Q}(.+?)${Q}\\s*(?:→|->|=>)\\s*${Q}(.+?)${Q}`), reason: "Shows a replacement as an arrow", make: (m) => row(m[1]!, m[2]!), prop: (m) => ({ kind: "replace", trigger: m[1]!, replacement: m[2]! }) },
  { re: new RegExp(`(?:don't|do not|never|avoid)\\s+(?:use|using|say|saying|write|writing)\\s+${Q}(.+?)${Q}`, "i"), reason: "Prohibits a phrase", make: (m) => `${row(m[1]!, "(preferred wording, or: Remove phrase)")}`, prop: (m) => ({ kind: "replace", trigger: m[1]!, replacement: null }) },
  { re: new RegExp(`capitali[sz]e ${Q}(.+?)${Q}`, "i"), reason: "States a capitalization", make: (m) => `| Term | Capitalize as |\n|---|---|\n| ${cell(m[1]!)} | ${cell(m[1]!)} |`, prop: (m) => ({ kind: "capitalize", trigger: m[1]!, replacement: m[1]! }) },
  { re: new RegExp(`${Q}(.+?)${Q} (?:is|should be) (?:always )?(?:written in )?(?:capitali[sz]ed|lowercase|lower case)`, "i"), reason: "States a capitalization", make: (m) => `| Term | Capitalize as |\n|---|---|\n| ${cell(m[1]!)} | (the casing to use) |` },
  { re: /[Ss]pell out ([A-Z][A-Z0-9&/-]{1,9})\b/, reason: "Describes acronym handling", make: (m) => `| Acronym | Expansion |\n|---|---|\n| ${cell(m[1]!)} | (the full term) |` },
  { re: /\b([A-Z][A-Z0-9&/-]{1,9})\b\s+stands for/, reason: "Describes acronym handling", make: (m) => `| Acronym | Expansion |\n|---|---|\n| ${cell(m[1]!)} | (the full term) |` },
  { re: /(?:format|write|use)\s+(?:the\s+)?(?:dates?|times?|numbers?|currency)\b/i, reason: "Describes a date, time or number format", make: () => "```cb-rule\ntype: regex\npattern: \"(the pattern that finds the wrong format)\"\nreplacement: \"(the correct format)\"\n```" },
];

const JUDGMENT = /\b(tone|voice|friendly|conversational|warm|empath\w*|clear(?:ly)?|clarity|concise|brief|plain language|jargon|context|audience|intent|appropriate|natural|human|positive|encourag\w*|helpful|reassur\w*|inclusive|respectful|simple|easy to understand|user'?s? (?:goal|needs?)|next (?:step|action)|actionable|scannable)\b/i;

export function classifyProse(text: string): ProseResult {
  const t = norm(text);
  for (const p of PATTERNS) {
    const m = p.re.exec(t);
    if (m) return { cls: "candidate", reason: p.reason, suggestion: p.make(m), ...(p.prop ? { proposal: p.prop(m) } : {}) };
  }
  if (new RegExp(`${Q}[^"'\`]{2,}${Q}`).test(t) && /\b(always|never|avoid|don't|do not|must|should not|shouldn't)\b/i.test(t))
    return { cls: "candidate", reason: "Mentions specific wording with a firm instruction", suggestion: row("(the wording to avoid)", "(the wording to use, or: Remove phrase)") };
  if (JUDGMENT.test(t)) return { cls: "judgment", reason: "Depends on tone, clarity or context" };
  return { cls: "unknown", reason: "Not recognized as a rule or as judgment-based guidance" };
}
