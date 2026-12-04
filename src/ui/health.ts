import type { Candidate, DuplicateGroup, HealthReport, MissingRecord } from "../shared/health.ts";

/** File health view (SPEC.md §9): missing layers (relink / forget) and duplicate stamps. */
export interface HealthContext {
  isReadOnly(): boolean;
  checkFile(): void;
  locate(nodeId: string): void;
  relink(recordId: string, nodeId: string): void;
  keepStamp(recordId: string, nodeId: string): void;
  forget(recordId: string): void;
  toast(msg: string): void;
}

const $ = (id: string): HTMLElement => document.getElementById(id)!;
const el = (tag: string, cls = "", text?: string): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const btn = (label: string, cls: string, on: () => void, disabled = false): HTMLButtonElement => {
  const b = el("button", `btn ${cls} btn-sm`, label) as HTMLButtonElement;
  b.type = "button";
  b.disabled = disabled;
  b.addEventListener("click", on);
  return b;
};
const clip = (s: string, n = 90) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function initHealth(ctx: HealthContext) {
  let report: HealthReport | null = null;
  let corrupt = 0;
  let busy = false;
  let armedForget: string | null = null;
  let pendingFocus: string | null = null;

  function render() {
    const box = $("health-body");
    box.replaceChildren();
    $("health-run").toggleAttribute("disabled", busy);
    $("health-run").textContent = busy ? "Checking…" : report ? "Check again" : "Check file";
    if (!report) {
      box.append(el("div", "hint", busy ? "Checking every page of this file. Large files can take a moment." : "Compares your review records with the layers in this file and finds missing layers and copied layers."));
      return;
    }
    const r = report;
    const ro = ctx.isReadOnly();
    const sum = el("div", "counts");
    sum.append(el("span", "", `${r.linked} of ${r.checkedRecords} linked`), el("span", r.missing.length ? "io-bad" : "", `${r.missing.length} missing`), el("span", r.duplicates.length ? "io-bad" : "", `${r.duplicates.length} copied`));
    box.append(sum);
    if (r.truncated) box.append(el("div", "banner warn", "This file is very large; only part of it was checked, so some layers may be reported missing by mistake. Delete actions are turned off."));
    if (corrupt) box.append(el("div", "banner warn", `${corrupt} stored record${corrupt === 1 ? "" : "s"} could not be read and ${corrupt === 1 ? "was" : "were"} skipped.`));
    if (r.orphanStamps) box.append(el("div", "hint", `${r.orphanStamps} layer${r.orphanStamps === 1 ? " carries" : "s carry"} a review link to a record that is not in this file (e.g. pasted from another file). They are treated as new.`));
    if (!r.missing.length && !r.duplicates.length) box.append(el("div", "hint", "Everything is linked. Nothing to fix."));

    if (r.missing.length) {
      box.append(el("h3", "h3", `Missing layers (${r.missing.length})`));
      box.append(el("div", "hint", "These records have no layer in the file any more. Relink to a matching layer, or delete the record."));
      const ul = el("ul", "io-list");
      for (const m of r.missing) ul.append(missingCard(m, ro, r.truncated));
      box.append(ul);
    }
    if (r.duplicates.length) {
      box.append(el("h3", "h3", `Copied layers (${r.duplicates.length})`));
      box.append(el("div", "hint", "A review link was copied with a layer. Choose which layer keeps it; the others become unreviewed."));
      const ul = el("ul", "io-list");
      for (const d of r.duplicates) ul.append(dupCard(d, ro));
      box.append(ul);
    }
    if (pendingFocus) { (box.querySelector(`[data-focus="${pendingFocus}"]`) as HTMLElement | null)?.focus(); pendingFocus = null; }
  }

  function missingCard(m: MissingRecord, ro: boolean, truncated: boolean): HTMLElement {
    const li = el("li", "tbl-row io-error");
    li.append(el("div", "name", `“${clip(m.originalCopy)}”`));
    if (m.proposedCopy) li.append(el("div", "hint", `Proposed: ${clip(m.proposedCopy)}`));
    li.append(el("div", "hint", `Last seen: ${m.lastLocation || "unknown"}`));
    if (m.candidates.length) {
      li.append(el("div", "hint", "Possible matches:"));
      for (const c of m.candidates) li.append(candidateRow(m, c, ro));
    } else li.append(el("div", "hint", "No layer with the same text was found."));
    const row = el("div", "btn-row");
    const armed = armedForget === m.recordId;
    const del = btn(armed ? "Click again to delete record" : "Delete record", armed ? "btn-danger" : "btn-ghost", () => {
      if (armedForget === m.recordId) { armedForget = null; ctx.forget(m.recordId); }
      else { armedForget = m.recordId; pendingFocus = `forget:${m.recordId}`; render(); }
    }, ro || truncated);
    del.dataset.focus = `forget:${m.recordId}`;
    del.addEventListener("blur", () => { if (armedForget === m.recordId) { armedForget = null; render(); } });
    row.append(del);
    li.append(row);
    return li;
  }

  function candidateRow(m: MissingRecord, c: Candidate, ro: boolean): HTMLElement {
    const row = el("div", "cand");
    row.append(el("span", "cand-t", `${clip(c.location, 60)} · same as ${c.matches}`));
    const b = el("span", "cand-b");
    b.append(btn("Locate", "btn-ghost", () => ctx.locate(c.nodeId)), btn("Relink", "btn-secondary", () => ctx.relink(m.recordId, c.nodeId), ro));
    row.append(b);
    return row;
  }

  function dupCard(d: DuplicateGroup, ro: boolean): HTMLElement {
    const li = el("li", "tbl-row io-error");
    li.append(el("div", "name", `“${clip(d.originalCopy)}” is on ${d.nodes.length} layers`));
    for (const n of d.nodes) {
      const row = el("div", "cand");
      row.append(el("span", "cand-t", `${clip(n.location, 60)}${n.nodeId === d.primaryNodeId ? " · original" : ""}`));
      const b = el("span", "cand-b");
      b.append(btn("Locate", "btn-ghost", () => ctx.locate(n.nodeId)), btn("Keep link here", "btn-secondary", () => ctx.keepStamp(d.recordId, n.nodeId), ro));
      row.append(b);
      li.append(row);
    }
    return li;
  }

  $("health-run").addEventListener("click", () => { busy = true; render(); ctx.checkFile(); });

  return {
    open() { armedForget = null; if (!report) { busy = true; ctx.checkFile(); } render(); },
    result(r: HealthReport, corruptKeys: number) { report = r; corrupt = corruptKeys; busy = false; armedForget = null; render(); },
    failed() { busy = false; render(); },
    /** A sandbox action finished; drop the fixed entry locally (no full re-check needed). */
    action(a: "relink" | "keep" | "forget", recordId: string, ok: boolean, message: string) {
      ctx.toast(message);
      if (!ok || !report) return;
      if (a === "keep") report = { ...report, duplicates: report.duplicates.filter((d) => d.recordId !== recordId), linked: report.linked };
      else report = { ...report, missing: report.missing.filter((m) => m.recordId !== recordId), linked: a === "relink" ? report.linked + 1 : report.linked, checkedRecords: a === "forget" ? report.checkedRecords - 1 : report.checkedRecords };
      render();
    },
  };
}
