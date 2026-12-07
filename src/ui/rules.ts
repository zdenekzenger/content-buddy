import { buildRuleSet, ingestFiles, ingestZip, type Ingested, type RuleSetBuild } from "../guidelines/ingest.ts";
import { toCsvReport, toMarkdown } from "../guidelines/report.ts";
import type { SandboxToUi, UiToSandbox } from "../shared/messages.ts";
import { EMPTY_PROPOSALS, EMPTY_RULESET, type Proposal, type ReplaceImpact, type RuleSetState } from "../shared/ruleSet.ts";

/**
 * Settings → Guidance source → Local guideline rules (SPEC.md §22). Reads an uploaded zip or .md files in this window,
 * parses them with the same analyzer as the command-line report, and asks the sandbox to store the rule set in the file.
 * Nothing is uploaded anywhere: the files are read and parsed here.
 */
export interface RulesContext {
  readOnly(): boolean;
  send(m: UiToSandbox): void;
  toast(msg: string): void;
  /** The stored rule set or its suppressions changed. */
  changed(): void;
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
const $ = (id: string): HTMLElement => document.getElementById(id)!;
const pct = (m: { percent: number | null }) => (m.percent === null ? "–" : `${m.percent}%`);

function download(text: string, name: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function initRules(ctx: RulesContext) {
  let state: RuleSetState = EMPTY_RULESET;
  /** The upload waiting for the sandbox's answer (and, if needed, the person's confirmation). */
  let pending: RuleSetBuild | null = null;
  /** The last parse in this session: the full report can be downloaded only from it, as the files themselves are not kept. */
  let last: RuleSetBuild | null = null;
  let msg = "";

  const fmt = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); };
  const ruleLabel = (id: string): string => {
    const r = state.stored?.rules.find((x) => x.id === id) ?? state.proposals.accepted.find((x) => x.id === id);
    return r ? (r.replacement === null ? `Remove “${r.trigger}”` : `“${r.trigger}” → “${r.replacement}”`) : `A rule that is not in the current set (${id})`;
  };

  function renderStatus() {
    const s = state.meta?.summary;
    const parts = state.stored && state.meta
      ? [`Loaded ${fmt(state.meta.at)}${state.meta.by ? ` by ${state.meta.by}` : ""}`, `${state.stored.rules.length} rule${state.stored.rules.length === 1 ? "" : "s"}${s ? ` from ${s.files} file${s.files === 1 ? "" : "s"}` : ""}`, `version ${state.stored.guidelineVersion}`]
      : ["No guideline rules are loaded."];
    $("rules-status").textContent = parts.join(" · ");
    ($("rules-upload") as HTMLButtonElement).disabled = ctx.readOnly() || pending !== null;
    ($("rules-remove") as HTMLButtonElement).disabled = ctx.readOnly() || !state.stored;
    $("rules-remove").hidden = !state.stored;
    $("rules-pill").hidden = !state.stored;
    $("rules-msg").textContent = msg;
  }

  function renderCoverage() {
    const host = $("rules-coverage");
    const s = state.meta?.summary;
    if (!state.stored || !s) { host.replaceChildren(); return; }
    const m = s.metrics;
    const table = el("table", "rules-table");
    table.append(Object.assign(el("caption", "hint", "Coverage estimate (what rules can check, not how good the guidelines are)")));
    const rows: [string, string, string][] = [
      ["Valid rules", String(s.rules), `${pct(m.structured)} of ${s.units} guidance units`],
      ["Prose that could become a rule", String(m.candidates.count), pct(m.candidates)],
      ["Needs human judgment", String(m.judgment.count), pct(m.judgment)],
      ["Unknown", String(m.unknown.count), pct(m.unknown)],
      ["Invalid rows", String(m.invalid.count), pct(m.invalid)],
      ["Rule health", `${m.ruleHealth.count} of ${m.ruleHealth.attempted}`, pct(m.ruleHealth)],
    ];
    for (const [a, b, c] of rows) { const tr = el("tr"); tr.append(el("th", "", a), el("td", "", b), el("td", "muted", c)); table.append(tr); }
    const notes: HTMLElement[] = [];
    notes.push(el("div", "hint", `Estimates, labelled ${s.convention} (provisional). Lookup lists and ✅/❌ examples (${s.referenceRows} rows) are left out of the percentages. Prose is never turned into a rule.`));
    if (s.excluded) notes.push(el("div", "hint", `${s.excluded} rule${s.excluded === 1 ? " was" : "s were"} left out because the validation found an error in ${s.excluded === 1 ? "it" : "them"} (for example a pattern that matches everything, or a rule that rewrites its own output). The full report lists them.`));
    if (s.errors || s.warnings) notes.push(el("div", "hint", `Validation: ${s.errors} error${s.errors === 1 ? "" : "s"}, ${s.warnings} warning${s.warnings === 1 ? "" : "s"} (duplicates, conflicts, broad patterns). The full report lists them.`));
    if (s.skipped.length) notes.push(el("div", "hint", `Ignored ${s.skipped.length} file${s.skipped.length === 1 ? "" : "s"}: ${s.skipped.slice(0, 4).map((x) => `${x.name} (${x.reason})`).join("; ")}${s.skipped.length > 4 ? "…" : ""}`));
    notes.push(el("div", "hint", "Renaming or moving a section in a guideline file changes the ids of its rules, so suppressions made against the old ids stop applying."));
    const acts = el("div", "btn-row");
    if (last) acts.append(btn("Download report (.md)", "btn btn-ghost btn-sm", () => download(toMarkdown(last!.analysis, { generatedOn: new Date().toISOString().slice(0, 10) }), "guideline-report.md", "text/markdown;charset=utf-8")), btn("Download report (.csv)", "btn btn-ghost btn-sm", () => download(toCsvReport(last!.analysis), "guideline-report.csv", "text/csv;charset=utf-8")));
    else notes.push(el("div", "hint", "The full report is available right after an upload."));
    host.replaceChildren(table, ...notes, acts);
  }

  function renderSuppressed() {
    const host = $("rules-suppressed");
    if (state.suppressions.length === 0) { host.replaceChildren(); return; }
    const list = el("ul", "rules-sup");
    for (const s of state.suppressions) {
      const li = el("li");
      li.append(el("span", "", ruleLabel(s.ruleId)), btn("Restore", "btn btn-ghost btn-sm", () => ctx.send({ type: "RULES_SUPPRESS", ruleId: s.ruleId, suppressed: false })));
      list.append(li);
    }
    host.replaceChildren(el("div", "label", `Suppressed rules (${state.suppressions.length})`), el("div", "hint", "A suppressed rule is skipped when checking copy. It is kept apart from the rules, so a new upload does not delete it."), list);
  }

  /** One proposed rule: the sentence it came from, the wording, and Accept / Ignore. Nothing runs until Accept. */
  function proposalRow(p: Proposal): HTMLElement {
    const li = el("li", "rules-prop");
    li.append(el("div", "rules-prop-text", `“${p.text}”`), el("div", "hint", `${p.file}:${p.line}${p.section.length ? " · " + p.section.join(" › ") : ""}`));
    const line = el("div", "rules-prop-rule");
    let input: HTMLInputElement | null = null;
    if (p.kind === "capitalize") line.append(el("span", "", `Always write “${p.trigger}” exactly like this.`));
    else if (p.replacement !== null) line.append(el("span", "", `Replace “${p.trigger}” with “${p.replacement}”`));
    else {
      line.append(el("span", "", `Replace “${p.trigger}” with:`));
      input = el("input", "field") as HTMLInputElement;
      input.type = "text"; input.maxLength = 80; input.placeholder = "the wording to use instead"; input.setAttribute("aria-label", `Wording to use instead of ${p.trigger}`);
      line.append(input);
    }
    const acts = el("div", "btn-row");
    const accept = btn("Accept rule", "btn btn-secondary btn-sm", () => ctx.send({ type: "RULES_PROPOSAL", id: p.id, action: "accept", ...(input ? { replacement: input.value } : {}) }));
    accept.disabled = ctx.readOnly();
    const ignore = btn("Ignore", "btn btn-ghost btn-sm", () => ctx.send({ type: "RULES_PROPOSAL", id: p.id, action: "ignore" }));
    ignore.disabled = ctx.readOnly();
    acts.append(accept, ignore);
    li.append(line, acts);
    return li;
  }

  function renderProposals() {
    const host = $("rules-proposals");
    const { pending: pend, ignored, accepted } = state.proposals;
    const total = pend.length + ignored.length + accepted.length;
    host.hidden = total === 0;
    if (total === 0) return;
    $("rules-prop-sum").textContent = `Rules proposed from text (${pend.length} waiting${accepted.length ? ` · ${accepted.length} accepted` : ""})`;
    const body = $("rules-prop-body");
    const parts: HTMLElement[] = [el("div", "hint", "These sentences in your guidelines name the wording. They are not rules until you accept them, and accepted rules are kept when you upload updated guidelines.")];
    if (pend.length) { const ul = el("ul", "rules-props"); for (const p of pend) ul.append(proposalRow(p)); parts.push(ul); }
    if (accepted.length) {
      parts.push(el("div", "label", `Accepted (${accepted.length})`));
      const ul = el("ul", "rules-sup");
      for (const r of accepted) { const li = el("li"); li.append(el("span", "", ruleLabel(r.id)), btn("Undo", "btn btn-ghost btn-sm", () => ctx.send({ type: "RULES_PROPOSAL", id: r.id, action: "undo" }))); ul.append(li); }
      parts.push(ul);
    }
    if (ignored.length) {
      parts.push(el("div", "label", `Ignored (${ignored.length})`));
      const ul = el("ul", "rules-sup");
      for (const p of ignored) { const li = el("li"); li.append(el("span", "", `“${p.trigger}”${p.replacement ? ` → “${p.replacement}”` : ""}`), btn("Reconsider", "btn btn-ghost btn-sm", () => ctx.send({ type: "RULES_PROPOSAL", id: p.id, action: "undo" }))); ul.append(li); }
      parts.push(ul);
    }
    body.replaceChildren(...parts);
  }

  function render() {
    renderStatus();
    renderCoverage();
    renderProposals();
    renderSuppressed();
  }

  function renderConfirm(impact: ReplaceImpact | null) {
    const host = $("rules-confirm");
    if (!impact || !pending) { host.hidden = true; host.replaceChildren(); return; }
    const lines: string[] = [];
    if (impact.openSuggestions) lines.push(`${impact.openSuggestions} open suggestion${impact.openSuggestions === 1 ? "" : "s"} will become outdated and need checking again.`);
    if (impact.dismissed) lines.push(`${impact.dismissed} dismissed suggestion${impact.dismissed === 1 ? "" : "s"} will no longer count as dismissed.`);
    if (impact.orphanedSuppressions) lines.push(`${impact.orphanedSuppressions} suppressed rule${impact.orphanedSuppressions === 1 ? "" : "s"} no longer exist${impact.orphanedSuppressions === 1 ? "s" : ""} in the new files${impact.renamed ? ` (${impact.renamed} look renamed or moved: the rule is there, under a new id)` : ""}, so the suppression will stop applying.`);
    const diff = `${impact.added} added · ${impact.removed} removed · ${impact.changed} changed`;
    const acts = el("div", "btn-row");
    acts.append(btn("Replace guidelines", "btn btn-primary btn-sm", () => { if (pending) ctx.send({ type: "RULES_SAVE", stored: pending.stored, summary: pending.summary, confirmed: true, proposals: pending.proposals }); }), btn("Cancel", "btn btn-ghost btn-sm", () => { pending = null; msg = "The upload was cancelled. Nothing changed."; renderConfirm(null); render(); }));
    host.replaceChildren(el("div", "ai-title", "Replace the current guidelines?"), ...lines.map((l) => el("div", "ai-reason", l)), el("div", "hint", `Rules: ${diff}. Review statuses and proposals are not touched.`), acts);
    host.hidden = false;
  }

  async function read(files: File[]): Promise<Ingested> {
    const zip = files.find((f) => /\.zip$/i.test(f.name));
    if (zip) return ingestZip(new Uint8Array(await zip.arrayBuffer()));
    return ingestFiles(await Promise.all(files.map(async (f) => ({ name: f.name, text: await f.text() }))));
  }

  async function upload(files: File[]) {
    if (ctx.readOnly() || files.length === 0) return;
    msg = "Reading…";
    render();
    try {
      const ing = await read(files);
      if (ing.error) { msg = ing.error; render(); return; }
      const build = buildRuleSet(ing.files, ing.skipped);
      last = build;
      if (build.stored.rules.length === 0) { msg = `No rules were found in ${ing.files.length} file${ing.files.length === 1 ? "" : "s"} (${build.summary.units} guidance units read). Nothing was changed. The report shows what was recognized.`; render(); return; }
      pending = build;
      msg = `Parsed ${ing.files.length} file${ing.files.length === 1 ? "" : "s"}: ${build.stored.rules.length} rules. Saving…`;
      render();
      ctx.send({ type: "RULES_SAVE", stored: build.stored, summary: build.summary, confirmed: false, proposals: build.proposals });
    } catch (e) {
      pending = null;
      msg = `The guidelines could not be read${e instanceof Error ? `: ${e.message}` : ""}.`;
      render();
    }
  }

  function onData(m: Extract<SandboxToUi, { type: "RULES_DATA" }>) {
    state = { ...m.state, proposals: m.state.proposals ?? EMPTY_PROPOSALS };
    if (pending && state.stored && state.stored.guidelineVersion === pending.stored.guidelineVersion) {
      pending = null;
      msg = "Guidelines loaded. Suggestions are checked against these rules when the source is “Local guideline rules”.";
      renderConfirm(null);
    }
    render();
    ctx.changed();
  }

  function onImpact(m: Extract<SandboxToUi, { type: "RULES_IMPACT" }>) {
    if (!pending || pending.stored.guidelineVersion !== m.guidelineVersion) return;
    msg = "Replacing the current guidelines needs your confirmation.";
    renderConfirm(m.impact);
    render();
  }

  /** The sandbox could not save (view-only, too many rules): stop waiting. */
  function failed(message: string) {
    if (!pending) return;
    pending = null;
    msg = message;
    renderConfirm(null);
    render();
  }

  $("rules-upload").addEventListener("click", () => $("rules-file").click());
  $("rules-file").addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = ""; // the same file can be chosen again
    void upload(files);
  });
  $("rules-remove").addEventListener("click", () => ctx.send({ type: "RULES_CLEAR" }));

  return { state: () => state, onData, onImpact, failed, render, isPending: () => pending !== null };
}
