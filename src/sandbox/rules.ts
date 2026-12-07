import { NS, RULES_ACCEPTED_KEY, RULES_CHUNK_PREFIX, RULES_IGNORED_KEY, RULES_META_KEY, RULES_PENDING_KEY, RULES_SUPPRESS_KEY } from "../shared/config.ts";
import { ACCEPTED_MAX, effectiveVersion, EMPTY_PROPOSALS, EMPTY_RULESET, IGNORED_MAX, packRules, parseMeta, parseProposalList, parseSuppressions, PENDING_MAX, PROPOSAL_ENTRY_MAX_CHARS, replaceImpact, SUPPRESSIONS_MAX, unpackRules, type Proposal, type Proposals, type RuleSetState, type Suppression } from "../shared/ruleSet.ts";
import { proposalToRule } from "../guidelines/propose.ts";
import type { RuleSetSummary, StoredRules } from "../guidelines/stored.ts";
import { aiBriefs, aiRulesChanged, setRulesVersionSource } from "./ai.ts";
import { post } from "./util.ts";

// The guideline rule set kept on the document root (SPEC.md §22): chunked JSON + a small meta key + a separate list of
// suppressions. Everyone who opens the file shares it. It is a copy of what the uploaded guidelines said: deleting it
// never touches a review record, and an AI/rule suggestion already used keeps its text.

let state: RuleSetState = EMPTY_RULESET;
let loaded = false;
setRulesVersionSource(() => { load(); return state.stored ? effectiveVersion(state.stored, state.suppressions, state.proposals.accepted) : null; });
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
    const proposals: Proposals = {
      pending: parseProposalList(figma.root.getSharedPluginData(NS, RULES_PENDING_KEY)).slice(0, PENDING_MAX),
      ignored: parseProposalList(figma.root.getSharedPluginData(NS, RULES_IGNORED_KEY)).slice(0, IGNORED_MAX),
      accepted: unpackRules([figma.root.getSharedPluginData(NS, RULES_ACCEPTED_KEY)]).slice(0, ACCEPTED_MAX),
    };
    state = meta ? { stored: { convention: meta.convention, guidelineVersion: meta.guidelineVersion, rules }, meta, suppressions, proposals } : { stored: null, meta: null, suppressions, proposals };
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
export function saveRules(next: StoredRules, summary: RuleSetSummary, confirmed: boolean, proposals?: Proposal[]): void {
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
  // Proposals from this upload wait for a decision; what was already decided is never proposed again, and wording an uploaded rule now covers is dropped.
  const decided = new Set([...state.proposals.ignored.map((p) => p.id), ...state.proposals.accepted.map((r) => r.id)]);
  const covered = new Set(next.rules.map((r) => r.trigger.trim().toLowerCase()));
  const pending = (proposals ?? state.proposals.pending).filter((p) => !decided.has(p.id) && !covered.has(p.trigger.trim().toLowerCase())).slice(0, PENDING_MAX);
  state = { stored: next, meta, suppressions: state.suppressions, proposals: { ...state.proposals, pending } };
  writeProposals(["pending"]);
  post({ type: "RULES_DATA", state });
  aiRulesChanged();
}

/** Writes some of the three proposal entries; false (and an error to the person) when one would be too large to store. */
function writeProposals(which: ("pending" | "ignored" | "accepted")[]): boolean {
  const keys = { pending: RULES_PENDING_KEY, ignored: RULES_IGNORED_KEY, accepted: RULES_ACCEPTED_KEY } as const;
  for (const w of which) {
    const json = state.proposals[w].length === 0 ? "" : JSON.stringify(state.proposals[w]); // an empty list leaves no entry behind
    if (json.length > PROPOSAL_ENTRY_MAX_CHARS) { post({ type: "ERROR", context: "RULES_PROPOSAL", message: "There are too many proposed rules to store in the file." }); return false; }
    figma.root.setSharedPluginData(NS, keys[w], json);
  }
  return true;
}

/** Accept, ignore or take back (undo) a rule proposed from prose. Only accepted rules ever run. */
export function decideProposal(id: string, action: "accept" | "ignore" | "undo", replacement?: string): void {
  load();
  const p = state.proposals;
  const find = (list: readonly Proposal[]) => list.find((x) => x.id === id);
  const without = (list: readonly Proposal[]) => list.filter((x) => x.id !== id);
  let next: Proposals = p;
  if (action === "accept") {
    const prop = find(p.pending) ?? find(p.ignored);
    if (!prop) { post({ type: "ERROR", context: "RULES_PROPOSAL", message: "This proposal no longer exists." }); return; }
    const rule = proposalToRule(prop, replacement ?? prop.replacement);
    if (!rule) { post({ type: "ERROR", context: "RULES_PROPOSAL", message: "Enter the wording to use instead (at least two characters, no digits or slashes)." }); return; }
    const accepted = [...p.accepted.filter((r) => r.id !== id), rule];
    if (accepted.length > ACCEPTED_MAX) { post({ type: "ERROR", context: "RULES_PROPOSAL", message: `At most ${ACCEPTED_MAX} rules can be accepted.` }); return; }
    next = { pending: without(p.pending), ignored: without(p.ignored), accepted };
  } else if (action === "ignore") {
    const prop = find(p.pending);
    if (!prop) return;
    next = { ...p, pending: without(p.pending), ignored: [prop, ...p.ignored].slice(0, IGNORED_MAX) };
  } else {
    const prop = find(p.ignored);
    const rule = p.accepted.find((r) => r.id === id);
    const back: Proposal | undefined = prop ?? (rule ? { id: rule.id, kind: rule.kind === "capitalize" ? "capitalize" : "replace", trigger: rule.trigger, replacement: rule.kind === "capitalize" ? rule.trigger : rule.replacement, file: rule.file, section: rule.section, line: rule.line, reason: "Accepted earlier", text: "" } : undefined);
    if (!back) return;
    next = { pending: [back, ...without(p.pending)].slice(0, PENDING_MAX), ignored: without(p.ignored), accepted: p.accepted.filter((r) => r.id !== id) };
  }
  const before = state;
  state = { ...state, proposals: next };
  if (!writeProposals(["pending", "ignored", ...(next.accepted !== p.accepted ? ["accepted" as const] : [])])) { state = before; return; }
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
  state = { stored: null, meta: null, suppressions: state.suppressions, proposals: { ...state.proposals, pending: [] } }; // decisions are kept; what was waiting came from the removed files
  writeProposals(["pending"]);
  post({ type: "RULES_DATA", state });
  aiRulesChanged();
}
