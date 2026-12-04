import type { Rule } from "./rules.ts";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The matcher a rule describes. Used here to validate rules; the plugin's local provider will use the same one. null = not compilable. */
export function ruleRegex(r: Pick<Rule, "kind" | "trigger" | "caseSensitive" | "wholeWord">): RegExp | null {
  const flags = "u" + (r.caseSensitive ? "" : "i");
  try {
    if (r.kind === "regex") return new RegExp(r.trigger, flags);
    const body = r.trigger.trim().split(/\s+/).map(esc).join("\\s+");
    return new RegExp(r.wholeWord ? `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])` : body, flags);
  } catch { return null; }
}
