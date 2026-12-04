import { NS, RULES_CHUNK_PREFIX, RULES_META_KEY, RULES_SUPPRESS_KEY } from "../shared/config.ts";
import { effectiveVersion, EMPTY_RULESET, packRules, parseMeta, parseSuppressions, replaceImpact, SUPPRESSIONS_MAX, unpackRules, type RuleSetState, type Suppression } from "../shared/ruleSet.ts";
import type { RuleSetSummary, StoredRules } from "../guidelines/stored.ts";
import { aiBriefs, aiRulesChanged, setRulesVersionSource } from "./ai.ts";
import { post } from "./util.ts";

// The guideline rule set kept on the document root (SPEC.md §22): chunked JSON + a small meta key + a separate list of
// suppressions. Everyone who opens the file shares it. It is a copy of what the uploaded guidelines said: deleting it
// never touches a review record, and an AI/rule suggestion already used keeps its text.

let state: RuleSetState = EMPTY_RULESET;
let loaded = false;
setRulesVersionSource(() => { load(); return state.stored ? effectiveVersion(state.stored, state.suppressions) : null; });
let writtenChunks = new Set<string>();
const isChunk = (k: string) => k.startsWith(RULES_CHUNK_PREFIX) && /^\d+$/.test(k.slice(RULES_CHUNK_PREFIX.length));

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    const meta = parseMeta(figma.root.getSharedPluginData(NS, RULES_META_KEY));
    const keys = figma.root.getSharedPluginDataKeys(NS).filter(isChunk).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
    writtenChunks = new Set(keys);
    const rules = unpackRules(keys.map((k) => figma.root.getSharedPluginData(NS, k)));
    const suppressions = parseSuppressions(figma.root.getSharedPluginData(NS, RULES_SUPPRESS_KEY));
    state = meta ? { stored: { convention: meta.convention, guidelineVersion: meta.guidelineVersion, rules }, meta, suppressions } : { stored: null, meta: null, suppressions };
  } catch (e) { console.warn("[ContentBuddy] could not read the guideline rules", e); }
}

export function sendRules(): void {
  load();
  post({ type: "RULES_DATA", state });
}

const who = (): string | null => { try { return figma.currentUser?.name ?? null; } catch { return null; } };

/**
 * Replace the stored rule set. Replacing one that already has work attached (open or dismissed suggestions, suppressions
 * that would stop applying) needs the person's confirmation: without it nothing is written and RULES_IMPACT says why.
 */
export function saveRules(next: StoredRules, summary: RuleSetSummary, confirmed: boolean): void {
  load();
  const impact = replaceImpact(state.stored, next, aiBriefs(), state.suppressions);
  if (impact.needsConfirm && !confirmed) { post({ type: "RULES_IMPACT", guidelineVersion: next.guidelineVersion, impact }); return; }
  const chunks = packRules(next.rules);
  if (!chunks) { post({ type: "ERROR", context: "RULES_SAVE", message: "These guidelines have too many rules to store in the file." }); return; }
  const meta = { convention: next.convention, guidelineVersion: next.guidelineVersion, at: new Date().toISOString(), by: who(), summary };
  const keys = new Set<string>();
  chunks.forEach((c, i) => { const k = `${RULES_CHUNK_PREFIX}${i}`; keys.add(k); figma.root.setSharedPluginData(NS, k, c); });
  for (const k of writtenChunks) if (!keys.has(k)) figma.root.setSharedPluginData(NS, k, ""); // chunk no longer needed
  writtenChunks = keys;
  figma.root.setSharedPluginData(NS, RULES_META_KEY, JSON.stringify(meta));
  state = { stored: next, meta, suppressions: state.suppressions };
  post({ type: "RULES_DATA", state });
  aiRulesChanged();
}

export function setSuppressed(ruleId: string, suppressed: boolean): void {
  load();
  const others = state.suppressions.filter((s) => s.ruleId !== ruleId);
  if (suppressed && others.length >= SUPPRESSIONS_MAX) { post({ type: "ERROR", context: "RULES_SUPPRESS", message: `At most ${SUPPRESSIONS_MAX} rules can be suppressed.` }); return; }
  const list: Suppression[] = suppressed ? [...others, { ruleId, at: new Date().toISOString(), by: who() }] : others;
  figma.root.setSharedPluginData(NS, RULES_SUPPRESS_KEY, JSON.stringify(list));
  state = { ...state, suppressions: list };
  post({ type: "RULES_DATA", state });
  aiRulesChanged();
}

/** Remove the rule set. Suppressions are kept: they name rule ids and apply again if the same rules are uploaded later. */
export function clearRules(): void {
  load();
  for (const k of writtenChunks) figma.root.setSharedPluginData(NS, k, "");
  figma.root.setSharedPluginData(NS, RULES_META_KEY, "");
  writtenChunks = new Set();
  state = { stored: null, meta: null, suppressions: state.suppressions };
  post({ type: "RULES_DATA", state });
  aiRulesChanged();
}
