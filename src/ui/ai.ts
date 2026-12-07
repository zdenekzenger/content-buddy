import { cacheKey, hashText, type AiOutcome } from "../shared/aiContract.ts";
import { runCombined } from "../shared/aiCombined.ts";
import { runAnalysis, type ReviewProvider } from "../shared/aiRunner.ts";
import { aiCounts, aiView, canReplace, makeEntry, planRun, serviceCache, type AiDecision, type AiEntry, type AiMeta, type AiView } from "../shared/aiState.ts";
import { AI } from "../shared/config.ts";
import { mockProvider } from "../shared/mockService.ts";
import { rulesProvider } from "../guidelines/engine.ts";
import { flagRuleConflict } from "../guidelines/conflict.ts";
import { activeRules, effectiveVersion, type RuleSetState } from "../shared/ruleSet.ts";
import type { SandboxToUi, UiToSandbox } from "../shared/messages.ts";
import type { DiscoveredText, Settings } from "../shared/types.ts";

/** AI suggestions (SPEC.md §21). Owns AI state only; review statuses are never read or written here. */
export interface AiContext {
  items(): DiscoveredText[];
  inList(): DiscoveredText[];
  selected(): DiscoveredText | undefined;
  settings(): Settings;
  readOnly(): boolean;
  send(m: UiToSandbox): void;
  toast(msg: string): void;
  /** AI state changed for these items (empty = all): refresh rows, the open detail view and counts. */
  changed(nodeIds: string[]): void;
  /** "Use suggestion": ui.ts turns it into a Proposed change through the normal save path. */
  use(d: DiscoveredText, text: string, guidelineVersion: string | null, source: "ai" | "rule"): void;
  /** The stored guideline rule set (Settings → Guidance source) and its suppressions. */
  rules(): RuleSetState;
  /** The AI-only filter was toggled. */
  filterToggled(): void;
  /** Close the Review tools popup (after pressing Analyze there). */
  closeTools(): void;
}

const el = (tag: string, cls = "", text?: string): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const btn = (label: string, cls: string, onClick: () => void): HTMLButtonElement => {
  const b = el("button", cls, label) as HTMLButtonElement;
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
};

/** The only place that knows how to reach a service: a URL from Settings, or the built-in test service. */
function httpProvider(url: string): ReviewProvider {
  return {
    async review(req, signal) {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req), signal, credentials: "omit", referrerPolicy: "no-referrer" });
      if (!res.ok) throw new Error(`The service answered ${res.status}`);
      return res.json();
    },
  };
}

export const CONFIDENCE_LABEL = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" } as const;

export function initAi(ctx: AiContext) {
  const entries = new Map<string, AiEntry>();
  let meta: AiMeta = { guidelineVersion: null };
  let loaded = false;
  let aiFilter: "off" | "any" | "rule" | "ai" = "off";
  let scope: "list" | "item" = "list";
  let run: { total: number; done: number; ctl: AbortController } | null = null;
  let note = "";
  const analyzing = new Set<string>();

  const showLow = () => ctx.settings().aiShowLow;
  /** What entries are judged against: the service's version, and (for rule entries) the rule set's version right now. */
  const curMeta = (): AiMeta => ({ guidelineVersion: meta.guidelineVersion, rulesVersion: rulesVersion() });
  const view = (d: DiscoveredText): AiView => aiView(entries.get(d.nodeId), d, curMeta(), showLow());
  const useRules = () => ctx.settings().guidanceSource === "rules";
  /** The version suggestions made now are stamped with: for rules it also reflects which rules are suppressed. */
  const rulesVersion = (): string | null => { const r = ctx.rules(); return r.stored ? effectiveVersion(r.stored, r.suppressions, r.proposals.accepted) : null; };
  const rulesProv = (): ReviewProvider => { const r = ctx.rules(); return rulesProvider({ rules: activeRules(r.stored, r.suppressions, r.proposals.accepted), guidelineVersion: rulesVersion() ?? "none" }); };
  const serviceProv = (): ReviewProvider => { const s = ctx.settings(); return s.aiEndpoint ? httpProvider(s.aiEndpoint) : mockProvider({ mode: s.aiMockMode }); };
  const provider = (): ReviewProvider => (ctx.settings().guidanceSource === "rules" ? rulesProv() : serviceProv());
  /** "Local rules first, then AI" is only in effect when rules are loaded; otherwise everything goes to the service. */
  const isBoth = () => ctx.settings().guidanceSource === "both" && !!ctx.rules().stored;
  const serviceName = (): string => { const u = ctx.settings().aiEndpoint; if (!u) return "the built-in test service"; try { return new URL(u).host; } catch { return "the configured service"; } };
  /** Wording follows where a suggestion came from, never the current setting alone: a rule suggestion is never called AI. */
  const isRuleEntry = (nodeId: string): boolean => entries.get(nodeId)?.source === "rules";
  const blockTitle = (nodeId: string): string => entries.has(nodeId) ? (isRuleEntry(nodeId) ? "Suggestion (guideline rule)" : "Suggestion (AI)") : isBoth() ? "Suggestion" : useRules() ? "Suggestion (guideline rule)" : "Suggestion (AI)";

  function apply(list: AiEntry[], gv: string | null) {
    for (const e of list) entries.set(e.nodeId, e);
    if (gv !== null) meta = { guidelineVersion: gv }; // rule runs pass null: their version is the rule set's, tracked apart
    ctx.send({ type: "AI_SAVE", entries: list, guidelineVersion: gv });
    ctx.changed(list.map((e) => e.nodeId));
  }

  /**
   * "Local rules first, then AI" (SPEC.md §23). Every item is checked by the rules (free, instant, re-run every time);
   * only items with no rule suggestion go to the service. One entry per item, labelled by who answered. A rule result
   * replaces an AI one; nothing replaces a suggestion the person already used.
   */
  async function analyzeBoth(list: DiscoveredText[], force: boolean) {
    const groups = planRun(list, new Map(), { guidelineVersion: null }, true); // identical copy + context share one answer
    if (groups.send.length === 0) { note = "Nothing to check."; renderBar(); return; }
    const cache = force ? new Map<string, AiEntry>() : serviceCache(entries, meta);
    const ctl = new AbortController();
    const targetCount = [...groups.targets.values()].reduce((n, t) => n + t.length, 0);
    run = { total: targetCount, done: 0, ctl };
    note = "";
    const tally = { rules: 0, ai: 0, none: 0, failed: 0 };
    for (const t of groups.targets.values()) for (const d of t) analyzing.add(d.nodeId);
    ctx.changed([...analyzing]);
    renderBar();
    try {
      const summary = await runCombined(rulesProv(), serviceProv(), groups.send, {
        ...AI, signal: ctl.signal,
        cached: (item) => { const e = cache.get(cacheKey(item, meta.guidelineVersion)); return e ? { outcome: e.outcome, guidelineVersion: e.guidelineVersion } : undefined; },
        onBatch: (r, source) => {
          const out: AiEntry[] = [];
          const at = new Date().toISOString();
          for (const it of r.items) for (const d of groups.targets.get(it.id) ?? []) {
            const raw: AiOutcome = r.outcomes.get(it.id) ?? { kind: "failed", error: "No result for this item" };
            const o = source === "rules" ? raw : flagRuleConflict(raw, activeRules(ctx.rules().stored, ctx.rules().suppressions, ctx.rules().proposals.accepted));
            analyzing.delete(d.nodeId);
            run!.done++;
            if (!canReplace(entries.get(d.nodeId))) continue; // a suggestion already used stays as it is
            if (o.kind === "failed") tally.failed++; else if (o.kind === "none") tally.none++; else if (source === "rules") tally.rules++; else tally.ai++;
            out.push(makeEntry(d, o, r.guidelineVersion, at, source === "rules" ? "rules" : undefined));
          }
          if (out.length) apply(out, source === "rules" ? null : r.guidelineVersion);
          renderBar();
        },
      });
      const left = [...analyzing];
      analyzing.clear();
      if (left.length) ctx.changed(left);
      const parts = [`${tally.rules} by rules`, `${tally.ai} by AI`, `${tally.none} no suggestion`, ...(tally.failed ? [`${tally.failed} could not be analyzed`] : [])];
      const sent = summary.sentToService ? ` ${summary.sentToService} sent to the service.` : " Nothing was sent to the service.";
      note = summary.cancelled ? `Cancelled. ${run?.done ?? 0} of ${targetCount} done; results so far are kept (${parts.join(" · ")}).` : `${targetCount} checked: ${parts.join(" · ")}.${sent}${ctx.rules().stored ? "" : " No guideline rules are loaded, so everything went to the service."}`;
    } catch (e) {
      analyzing.clear();
      note = `Analysis stopped: ${e instanceof Error ? e.message : "unknown error"}`;
      ctx.changed([]);
    } finally {
      run = null;
      renderBar();
    }
  }

  async function analyze(list: DiscoveredText[], force = false) {
    if (run || ctx.readOnly()) return;
    if (list.length === 0) { ctx.toast("Nothing to analyze"); return; }
    if (isBoth()) return analyzeBoth(list, force);
    const src: "rules" | undefined = useRules() ? "rules" : undefined;
    if (src && !ctx.rules().stored) { note = "No guideline rules are loaded. Upload your guideline files in Settings → Guidance source first."; ctx.toast("Upload guideline files first"); renderBar(); return; }
    // Results are compared by version, so what was made under another version or another provider is not reused.
    const runMeta: AiMeta = src ? { guidelineVersion: rulesVersion() } : meta;
    const plan = planRun(list, entries, runMeta, force);
    const now = new Date().toISOString();
    const copied = plan.reused.filter((r) => r.from.nodeId !== r.d.nodeId).map((r) => makeEntry(r.d, r.from.outcome, r.from.guidelineVersion, now, r.from.source));
    if (copied.length) apply(copied, null);
    if (plan.send.length === 0) { note = `Nothing new to analyze: ${plan.reused.length} already analyzed with the current guidelines.`; ctx.toast("Already up to date"); renderBar(); return; }
    const targetCount = [...plan.targets.values()].reduce((n, t) => n + t.length, 0);
    const ctl = new AbortController();
    run = { total: targetCount, done: 0, ctl };
    note = "";
    let failed = 0;
    for (const t of plan.targets.values()) for (const d of t) analyzing.add(d.nodeId);
    ctx.changed([...analyzing]);
    renderBar();
    try {
      const summary = await runAnalysis(provider(), plan.send, {
        ...AI, signal: ctl.signal,
        onBatch: (r) => {
          const out: AiEntry[] = [];
          const at = new Date().toISOString();
          for (const it of r.items) for (const d of plan.targets.get(it.id) ?? []) {
            const o: AiOutcome = r.outcomes.get(it.id) ?? { kind: "failed", error: "No result for this item" };
            if (o.kind === "failed") failed++;
            out.push(makeEntry(d, o, r.guidelineVersion, at, src));
            analyzing.delete(d.nodeId);
            run!.done++;
          }
          apply(out, src ? null : r.guidelineVersion);
          renderBar();
        },
      });
      const left = [...analyzing];
      analyzing.clear();
      if (left.length) ctx.changed(left);
      const ok = (run?.done ?? 0) - failed;
      note = summary.cancelled
        ? `Cancelled. ${run?.done ?? 0} of ${targetCount} analyzed; results so far are kept.`
        : failed > 0 ? `${ok} of ${targetCount} analyzed. ${failed} could not be analyzed.${plan.reused.length ? ` ${plan.reused.length} reused.` : ""}` : `${targetCount} analyzed.${plan.reused.length ? ` ${plan.reused.length} reused from earlier results.` : ""}`;
    } catch (e) {
      analyzing.clear();
      note = `Analysis stopped: ${e instanceof Error ? e.message : "unknown error"}`;
      ctx.changed([]);
    } finally {
      run = null;
      renderBar();
    }
  }

  const cancel = () => run?.ctl.abort();
  const analyzeScope = () => void analyze(scope === "item" ? (ctx.selected() ? [ctx.selected()!] : []) : ctx.inList());
  const retryFailed = () => void analyze(ctx.items().filter((d) => view(d) === "failed"));

  function setDecision(nodeId: string, decision: AiDecision) {
    const e = entries.get(nodeId);
    if (!e) return;
    entries.set(nodeId, { ...e, decision });
    ctx.send({ type: "AI_SET", nodeId, decision });
    ctx.changed([nodeId]);
  }

  /* ───────────── list-side bar ───────────── */

  /** Bulk controls live in the Review tools popup (next to Scan); the list side only shows progress, results and retry. */
  function renderTools() {
    const hosts = [...document.querySelectorAll<HTMLElement>(".ai-tools")];
    if (hosts.length === 0) return;
    for (const h of hosts) h.hidden = ctx.readOnly();
    if (ctx.readOnly()) return;
    const list = ctx.inList();
    const target = scope === "item" ? (ctx.selected() ? [ctx.selected()!] : []) : list;
    const plan = planRun(target, entries, useRules() ? { guidelineVersion: rulesVersion() } : meta);
    const pending = [...plan.targets.values()].reduce((n, t) => n + t.length, 0);
    const verb = useRules() || isBoth() ? "check" : "analyze";
    const empty = scope === "item" ? `Select an item to ${verb} it.` : `Scan content first, then ${verb} it.`;
    const info = target.length === 0 ? empty : isBoth()
      ? `${pending} to check · ${target.length - pending} already checked. Rules check every item on this device. Only items no rule covers are sent to ${serviceName()} (copy, layer type, component and screen names).`
      : useRules()
      ? (ctx.rules().stored ? `${pending} to check · ${target.length - pending} already checked. Runs on this device with your uploaded guideline rules; nothing is sent anywhere.` : "No guideline rules are loaded. Upload your guideline files in Settings → Guidance source.")
      : `${pending} to send · ${target.length - pending} already analyzed. Sends copy, layer type, component and screen names to ${serviceName()}.`;
    for (const host of hosts) { // the same controls appear in the overview and in the Review tools popup
      const sel = el("select", "field scope-select ai-scope") as HTMLSelectElement;
      sel.setAttribute("aria-label", isBoth() ? "What to check with rules and AI" : useRules() ? "What to check against the guideline rules" : "What to analyze with AI");
      for (const [v, label] of [["list", `Items in the list (${list.length})`], ["item", "Selected item"]] as const) { const o = el("option", "", label) as HTMLOptionElement; o.value = v; sel.append(o); }
      sel.value = scope;
      sel.addEventListener("change", () => { scope = sel.value === "item" ? "item" : "list"; renderTools(); });
      const go = btn(run ? (useRules() || isBoth() ? "Checking…" : "Analyzing…") : (useRules() || isBoth() ? "Check" : "Analyze"), "btn btn-secondary ai-go", () => { ctx.closeTools(); analyzeScope(); });
      go.disabled = target.length === 0 || run !== null;
      go.title = isBoth() ? "Check the copy against your guideline rules, then ask the content review service about items no rule covers. You choose what to do with each suggestion." : useRules() ? "Check the copy against your guideline rules. You choose what to do with each suggestion." : "Ask the content review service for suggestions. You choose what to do with each one.";
      const row = el("div", "scan-row");
      row.append(sel, go);
      host.replaceChildren(el("label", "scan-label", isBoth() ? "Suggestions (rules, then AI)" : useRules() ? "Guideline rule suggestions" : "AI suggestions"), row, el("div", "hint", info));
    }
  }

  function renderBar() {
    renderTools();
    const host = document.getElementById("ai-bar");
    if (!host) return;
    const c = aiCounts(ctx.items(), entries, curMeta(), showLow());
    if (ctx.readOnly()) { host.hidden = true; return; }
    if (run) {
      host.hidden = false;
      const pct = run.total ? run.done / run.total : 0;
      const prog = el("div", "ai-progress");
      const bar = el("div", "ai-progress-bar");
      bar.style.width = `${Math.round(pct * 100)}%`;
      prog.append(bar);
      const row = el("div", "ai-row");
      row.append(el("span", "ai-status", `${isBoth() ? "Checking" : useRules() ? "Checking guideline rules" : "Analyzing with AI"}: ${run.done} of ${run.total}…`), btn("Cancel", "btn btn-ghost btn-sm", cancel));
      host.replaceChildren(row, prog);
      host.setAttribute("aria-busy", "true");
      return;
    }
    host.removeAttribute("aria-busy");
    const chips = el("div", "ai-chips");
    if (c.outdated) chips.append(el("span", "ai-chip static", `${c.outdated} outdated`));
    if (c.failed) chips.append(el("span", "ai-chip static", `${c.failed} failed`), btn("Retry failed", "btn btn-ghost btn-sm", retryFailed));
    const parts: HTMLElement[] = [];
    if (note) parts.push(el("div", "ai-note", note));
    if (chips.childElementCount) parts.push(chips);
    host.hidden = parts.length === 0;
    host.replaceChildren(...parts);
  }

  function setAiFilter(f: "off" | "any" | "rule" | "ai") {
    if (aiFilter === f) return;
    aiFilter = f;
    ctx.filterToggled();
    renderBar();
  }
  const setAiOnly = (on: boolean) => setAiFilter(on ? "any" : "off");
  const filterMatches = (d: DiscoveredText): boolean => aiFilter === "off" || (view(d) === "suggestion" && (aiFilter === "any" || (aiFilter === "rule") === isRuleEntry(d.nodeId)));

  /* ───────────── detail block ───────────── */

  function fillBlock(host: HTMLElement, d: DiscoveredText) {
    const e = entries.get(d.nodeId);
    const v = analyzing.has(d.nodeId) ? "analyzing" : view(d);
    const head = el("div", "ai-head");
    head.append(el("span", "ai-title", blockTitle(d.nodeId)));
    const body: HTMLElement[] = [];
    const retry = (label: string, force = true) => btn(label, "btn btn-secondary btn-sm", () => void analyze([d], force));
    switch (v) {
      case "analyzing":
        body.push(el("div", "hint", "Analyzing…"));
        break;
      case "none":
        if (!ctx.readOnly()) body.push(btn(isBoth() ? "✦ Get suggestion" : useRules() ? "✦ Check guideline rules" : "✦ Get AI suggestion", "btn btn-secondary btn-sm", () => void analyze([d], false)));
        break;
      case "no_suggestion":
        body.push(el("div", "hint", isRuleEntry(d.nodeId) ? "No guideline rule applies to this copy. That is not a review: it does not mean the copy is approved, only that none of the uploaded rules matched." : "The AI had no suggestion for this copy under the current guidelines. That is not a review: it does not mean the copy is approved."), retry(useRules() ? "Check again" : "Analyze again"));
        break;
      case "failed":
        body.push(el("div", "ai-error", `Could not be analyzed: ${e && e.outcome.kind === "failed" ? e.outcome.error : "unknown error"}`), retry("Retry"));
        break;
      case "outdated":
        body.push(el("div", "hint", e && e.textHash !== hashText(d.text) ? "Outdated: the copy changed since it was analyzed." : "Outdated: the guidelines changed since it was analyzed."), retry("Analyze again"));
        break;
      case "low":
        body.push(el("div", "hint", "A low-confidence suggestion is hidden. Turn on “Show low-confidence suggestions” in Settings to see it."));
        break;
      case "dismissed":
        body.push(el("div", "hint", "You dismissed this suggestion."), btn("Show again", "btn btn-ghost btn-sm", () => setDecision(d.nodeId, "active")));
        break;
      case "used":
        body.push(el("div", "hint", "This suggestion was used as the proposal."));
        break;
      case "suggestion": {
        const o = (e as AiEntry).outcome;
        if (o.kind !== "suggestion") break;
        head.append(el("span", `ai-conf ${o.confidence}`, CONFIDENCE_LABEL[o.confidence]));
        const text = el("div", "ai-text", o.suggestion);
        const why = el("div", "ai-reason");
        why.append(el("b", "", "Why: "), o.reason);
        const refs = el("ul", "ai-refs");
        refs.setAttribute("aria-label", "Guideline references");
        for (const g of o.guidance) refs.append(el("li", "", g.section ? `${g.file} › ${g.section}` : g.file));
        const acts = el("div", "btn-row");
        const use = btn("Use suggestion", "btn btn-primary btn-sm", () => ctx.use(d, o.suggestion, (e as AiEntry).guidelineVersion, isRuleEntry(d.nodeId) ? "rule" : "ai"));
        use.disabled = ctx.readOnly();
        acts.append(use, btn("Dismiss", "btn btn-ghost btn-sm", () => setDecision(d.nodeId, "dismissed")));
        const used = isRuleEntry(d.nodeId) ? ruleList(o.ruleIds ?? []) : null;
        const clash = o.ruleConflict ? el("div", "ai-conflict", `Conflicts with a guideline rule: it would still change this text to “${o.ruleConflict.suggestion}”. Confidence was lowered; the suggestion is unchanged.`) : null;
        body.push(text, ...(clash ? [clash] : []), why, refs, ...(used ? [used] : []), acts, el("div", "hint", `${isRuleEntry(d.nodeId) ? "Produced by a rule written in your guideline files." : "A draft based on your content guidelines."} Using it adds a Proposed change that still needs your approval; nothing changes in the design.`));
        break;
      }
    }
    host.replaceChildren(head, ...body);
  }

  /** The rules behind a rule suggestion, each with a way to stop using it: the person decides, nothing is hidden. */
  function ruleList(ids: string[]): HTMLElement | null {
    const st = ctx.rules();
    const live = ids.flatMap((id) => { const r = st.stored?.rules.find((x) => x.id === id) ?? st.proposals.accepted.find((x) => x.id === id); return r ? [r] : []; });
    if (live.length === 0) return null;
    const host = el("div", "ai-rules");
    host.append(el("div", "hint", live.length === 1 ? "Rule used" : "Rules used"));
    for (const r of live) {
      const row = el("div", "ai-rule");
      const off = st.suppressions.some((s) => s.ruleId === r.id);
      row.append(el("span", "ai-rule-text", r.replacement === null ? `Remove “${r.trigger}”` : `“${r.trigger}” → “${r.replacement}”`));
      const b = btn(off ? "Restore rule" : "Suppress rule", "btn btn-ghost btn-sm", () => { ctx.send({ type: "RULES_SUPPRESS", ruleId: r.id, suppressed: !off }); ctx.toast(off ? "Rule restored. Check again to use it." : "Rule suppressed. It is skipped from now on; restore it in Settings → Guidance source."); });
      b.disabled = ctx.readOnly();
      b.title = "A suppressed rule is skipped when checking copy. It stays in your guideline files; this only affects this Figma file.";
      row.append(b);
      host.append(row);
    }
    return host;
  }

  function block(d: DiscoveredText): HTMLElement {
    const host = el("div", "ai-block");
    host.id = "ai-block";
    host.setAttribute("aria-live", "polite");
    fillBlock(host, d);
    return host;
  }

  function refreshBlock() {
    const d = ctx.selected();
    const host = document.getElementById("ai-block");
    if (d && host) fillBlock(host, d);

  }

  function onData(m: Extract<SandboxToUi, { type: "AI_DATA" }>) {
    entries.clear();
    for (const e of m.entries) entries.set(e.nodeId, e);
    meta = { guidelineVersion: m.guidelineVersion };
    loaded = true;
    ctx.changed([]);
    renderBar();
  }

  return {
    view, analyze, cancel, retryFailed, block, refreshBlock, renderBar, onData, setDecision,
    entry: (nodeId: string) => entries.get(nodeId),
    isRuleEntry,
    useRules,
    isBoth,
    guidelineVersion: () => meta.guidelineVersion,
    isLoaded: () => loaded,
    isRunning: () => run !== null,
    isAnalyzing: (nodeId: string) => analyzing.has(nodeId),
    get aiOnly() { return aiFilter !== "off"; },
    get aiFilter() { return aiFilter; },
    setAiOnly,
    setAiFilter,
    filterMatches,
    clear: () => { run?.ctl.abort(); entries.clear(); meta = { guidelineVersion: null }; note = ""; ctx.send({ type: "AI_CLEAR" }); ctx.changed([]); renderBar(); },
    counts: () => aiCounts(ctx.items(), entries, curMeta(), showLow()),
  };
}
