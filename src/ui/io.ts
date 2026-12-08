import { CsvError, parseCsv, toCsv } from "../shared/csv.ts";
import { planImport, type ImportPlan, type PlanItem, type PlanRow } from "../shared/importPlan.ts";
import { getStatusLabel, type DisplayStatus } from "../shared/status.ts";
import { buildExport, handoffFileName, HOLD_LABEL, newExportId, parseFileKey, validateHandoff, type HandoffHistoryEntry } from "../shared/handoff.ts";
import type { DiscoveredText } from "../shared/types.ts";

/** Import / Export view (SPEC.md §8). All state lives here; ui.ts only supplies context. */
export interface IoContext {
  getItems(): DiscoveredText[];
  getVisible(): DiscoveredText[];
  filterLabel(): string;
  isReadOnly(): boolean;
  pageLabel(): string;
  /** Send a bulk import to the sandbox. */
  sendImport(rows: { nodeId: string; patch: import("../shared/types.ts").RecordPatch; line?: number }[], batch: { id: string; at: string }): void;
  back(): void;
  /** Leave Import & Export and show only the records of the latest import in the Review list. */
  showImported(): void;
  /** Called once after an import saved something (the settings may ask for an automatic backup). */
  afterImport(): void;
  /** Select the layer on the canvas (pan only, no zoom). */
  select(nodeId: string): void;
  /** Select the layer and zoom to it. */
  locate(nodeId: string): void;
  toast(msg: string): void;
  /** Engineering handoff: ask the sandbox for the file link and export history, tell it a link or a finished export. */
  handoff: {
    get(): void;
    setFile(link: string): void;
    record(entry: HandoffHistoryEntry): void;
    reviewer(): string;
  };
}

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;
const el = (tag: string, cls = "", text?: string): HTMLElement => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};


/** Rows per message to the sandbox: bounded messages, visible progress, and a safe place to cancel between batches. */
const IMPORT_CHUNK = 500;
/** Preview rows built at a time (the file may hold thousands of changes). */
const PAGE_ROWS = 100;

type KindFilter = "work" | "changes" | "problems" | "unchanged" | "all";
const fmtDate = (s: string): string => {
  if (!s) return "";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

export function initIo(ctx: IoContext) {
  let plan: ImportPlan | null = null;
  let fileName = "";
  let importing = false;
  // Progress of the running import (batches are sent one after another).
  let queue: { nodeId: string; patch: import("../shared/types.ts").RecordPatch; line?: number }[] = [];
  let batch = { id: "", at: "" };
  let sentTotal = 0, savedTotal = 0, cancelled = false;
  let inFlight: typeof queue = [];
  let failedAll: { nodeId: string; reason: string }[] = [];
  // Which changes to import: everything eligible is ticked by default; the user can untick rows or use the header box.
  let deselected = new Set<string>();
  let shown = PAGE_ROWS;
  let query = "", screenFilter = "all", kindFilter: KindFilter = "work";
  let selectedLine: number | null = null;
  // Kept so a row whose layer was not found can be re-planned once the user picks a layer for it.
  let table: string[][] = [];
  let retarget = new Map<number, string>();
  let force = new Set<number>();

  const onlyApproved = () => $<HTMLInputElement>("io-only-approved").checked;
  /** Update rows the "Only apply approved proposals" option leaves out. */
  const excluded = (r: PlanRow) => r.kind === "update" && onlyApproved() && r.fromStatus !== "approved";
  const eligible = (): PlanRow[] => (plan ? plan.rows.filter((r) => r.kind === "update" && !excluded(r)) : []);
  const picked = (): PlanRow[] => eligible().filter((r) => !deselected.has(r.nodeId));
  const isProblem = (r: PlanRow) => r.kind === "error" || !!r.stale;

  function refreshExport() {
    const all = ctx.getItems();
    const onlyFiltered = $<HTMLInputElement>("io-only-filtered").checked;
    const n = onlyFiltered ? ctx.getVisible().length : all.length;
    $("io-export-info").textContent = all.length === 0
      ? "Scan a frame or page first. Export includes the layers from your last scan."
      : "";
    $("io-filter-label").textContent = `Only the current filter (${ctx.filterLabel()})`;
    const btn = $<HTMLButtonElement>("io-export");
    btn.textContent = `Export CSV (${n.toLocaleString()} record${n === 1 ? "" : "s"})`;
    btn.disabled = n === 0;
    $<HTMLButtonElement>("io-choose").disabled = all.length === 0 || ctx.isReadOnly();
    $("io-import-info").textContent = ctx.isReadOnly()
      ? "This editor is read-only, so changes cannot be imported."
      : all.length === 0 ? "Scan the same frame or page you exported from, then import." : "Nothing changes until you confirm.";
  }

  /**
   * One master file for the review round trip and the engineering handoff (SPEC.md §26).
   * `backup` = every loaded layer, every review column, no handoff columns and no history entry (used before closing).
   * Returns the row count.
   */
  function exportCsv(backup = false): number {
    const only = !backup && $<HTMLInputElement>("io-only-filtered").checked;
    const list = only ? ctx.getVisible() : ctx.getItems();
    const since = $<HTMLSelectElement>("io-eng-since").value;
    const base = backup || since === "all" ? null : hExports.find((e) => e.id === since) ?? null;
    if (!backup && since !== "all" && !base?.items) { ctx.toast("That earlier export cannot be used as a starting point."); return 0; }
    const now = new Date();
    const exportId = newExportId(now);
    const res = buildExport({
      items: list, fileKey: hFileKey, exportId, exportedAt: now.toISOString(), since: base,
      options: backup ? { refs: true, author: true, handoff: false } : { refs: $<HTMLInputElement>("io-inc-refs").checked, author: $<HTMLInputElement>("io-inc-author").checked, handoff: true },
    });
    const csv = toCsv(res.rows);
    if (!backup) {
      const check = validateHandoff(csv);
      if (!check.ok) { $("io-export-info").textContent = `The export did not pass its own check and was not downloaded: ${check.problems[0]}`; return 0; }
    }
    const day = now.toISOString().slice(0, 10);
    const safe = ctx.pageLabel().replace(/[^\w\-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "export";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = backup ? `content-buddy-${safe}-${day}.csv` : handoffFileName(exportId);
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    const written = res.rows.length - 1; // header excluded: the file must hold exactly the records that were selected
    if (backup) return written;
    if (res.approved + res.retracted > 0) ctx.handoff.record({ id: exportId, at: now.toISOString(), by: ctx.handoff.reviewer(), mode: base ? "since" : "all", count: res.approved + res.retracted, items: res.items });
    const eng: string[] = [];
    if (res.approved) eng.push(`${res.approved} approved to apply`);
    if (res.delivered) eng.push(`${res.delivered} already delivered`);
    if (res.retracted) eng.push(`${res.retracted} withdrawn`);
    const held = Object.entries(res.held).map(([k, n]) => `${n} ${HOLD_LABEL[k as keyof typeof HOLD_LABEL]}`);
    $("io-export-info").textContent = `${eng.length ? "For engineering: " + eng.join(", ") + "." : "No approved change for engineering in this file."}${held.length ? " Held back: " + held.join("; ") + "." : ""} (${exportId})`;
    ctx.toast(`Exported ${written.toLocaleString()} layer${written === 1 ? "" : "s"}${only ? " (current filter)" : ""}.`);
    return written;
  }

  // Engineering handoff (docs/ENGINEERING-HANDOFF.md)
  let hFileKey = "", hSource: "figma" | "stored" | "none" = "none", hExports: HandoffHistoryEntry[] = [];

  const ago = (iso: string) => fmtDate(iso) || iso;
  function refreshHandoff(error?: string) {
    const sel = $<HTMLSelectElement>("io-eng-since");
    const prev = sel.value;
    sel.replaceChildren();
    const add = (v: string, t: string, disabled = false) => { const o = document.createElement("option"); o.value = v; o.textContent = t; o.disabled = disabled; sel.append(o); };
    add("all", "All approved changes");
    for (const e of hExports) add(e.id, `Approved since ${ago(e.at)} (${e.id})${e.items ? "" : " — not available, too large"}`, !e.items);
    if ([...sel.options].some((o) => o.value === prev && !o.disabled)) sel.value = prev;
    $("io-eng-file").hidden = hSource === "figma";
    const link = $<HTMLInputElement>("io-eng-link");
    if (document.activeElement !== link) link.value = hSource === "stored" ? hFileKey : "";
    if (error) $("io-export-info").textContent = error;
    else if (ctx.getItems().length > 0) $("io-export-info").textContent = hSource === "none" ? "Without a file link the export cannot point to Figma, but every change is still identified by its change id and layer id." : "";
  }

  function toPlanItems(): PlanItem[] {
    return ctx.getItems().map((d) => ({
      nodeId: d.nodeId,
      ...(d.record ? { recordId: d.record.id } : {}),
      text: d.text,
      record: d.record && { originalCopy: d.record.originalCopy, proposedCopy: d.record.proposedCopy, status: d.record.status, appliedCopy: d.record.appliedCopy, baselineCopy: d.record.baselineCopy, notes: d.record.notes, ...(d.record.revHistory ? { revHistory: d.record.revHistory } : {}), reviewer: d.record.reviewer, updatedAt: d.record.updatedAt },
    }));
  }

  /** Old value, an arrow, the new value in green. Long text is clipped; the full text is in the tooltip. */
  function changeLine(from: string, to: string): HTMLElement {
    const clip = (s: string) => (s.length > 140 ? s.slice(0, 139) + "…" : s) || "(empty)";
    const row = el("div", "io-change");
    const a = el("span", "io-old", clip(from));
    a.title = from;
    const b = el("span", "io-new", clip(to));
    b.title = to;
    const arrow = el("span", "io-arrow", "→");
    arrow.setAttribute("aria-label", "changes to");
    row.append(a, arrow, b);
    return row;
  }

  const pill = (st: DisplayStatus): HTMLElement => el("span", `pill ${st}`, getStatusLabel(st));

  /** File chosen / cleared: the "N rows validated" line and the Preview button. */
  function renderFileCard() {
    const status = $("io-file-status");
    $("io-file-name").textContent = fileName || "No file chosen";
    status.classList.remove("bad");
    const btn = $<HTMLButtonElement>("io-preview-btn");
    if (!plan) { status.textContent = ""; btn.disabled = true; return; }
    if (plan.fatal) { status.textContent = plan.fatal; status.classList.add("bad"); btn.disabled = true; return; }
    const c = plan.counts;
    const total = c.update + c.unchanged + c.error;
    status.textContent = `${total.toLocaleString()} row${total === 1 ? "" : "s"} validated${c.error ? ` · ${c.error.toLocaleString()} with errors` : ""}`;
    btn.disabled = importing;
  }

  /** Keep the header box, the footer counts and the Import button in step with the ticked rows (no re-render). */
  function syncSelection() {
    const wrap = $("io-preview-wrap");
    if (!plan || plan.fatal || wrap.hidden) return;
    const el_ = eligible();
    const n = picked().length;
    const head = document.getElementById("io-all") as HTMLInputElement | null;
    if (head) { head.checked = n === el_.length && n > 0; head.indeterminate = n > 0 && n < el_.length; head.disabled = el_.length === 0 || importing; }
    const total = plan.rows.length;
    const listed = listedRows().length;
    $("io-bar-info").textContent = `Showing ${Math.min(shown, listed).toLocaleString()} of ${listed.toLocaleString()} records${listed !== total ? ` (${total.toLocaleString()} in the file)` : ""} · ${n.toLocaleString()} selected`;
    const go = $<HTMLButtonElement>("io-confirm");
    go.textContent = el_.length === 0 ? "Nothing to import" : n === 0 ? "Select changes to import" : `Import ${n.toLocaleString()} selected change${n === 1 ? "" : "s"}`;
    go.disabled = n === 0 || importing;
    const cancel = $("io-cancel");
    cancel.textContent = importing ? "Cancel import" : "Cancel";
  }

  /** Rows after the screen, kind and search filters. */
  function listedRows(): PlanRow[] {
    if (!plan) return [];
    const byId = new Map(ctx.getItems().map((d) => [d.nodeId, d]));
    const q = query.toLowerCase();
    return plan.rows.filter((r) => {
      const d = byId.get(r.nodeId);
      if (kindFilter === "work" && !(r.kind === "update" || isProblem(r))) return false;
      if (kindFilter === "changes" && r.kind !== "update") return false;
      if (kindFilter === "problems" && !isProblem(r)) return false;
      if (kindFilter === "unchanged" && (r.kind !== "unchanged" || r.stale)) return false;
      if (screenFilter !== "all" && (d?.screenId || d?.screenName || "") !== screenFilter) return false;
      if (q) {
        const hay = `${d?.text ?? ""} ${d?.location ?? ""} ${d?.nodeName ?? ""} ${r.copy?.to ?? ""} ${r.copy?.from ?? ""} ${r.line}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function fillFilters() {
    if (!plan || plan.fatal) return;
    const c = plan.counts;
    const kinds: [KindFilter, string][] = [
      ["work", `Changes and problems (${(c.update + c.error + (c.stale ?? 0)).toLocaleString()})`],
      ["changes", `Changes (${c.update.toLocaleString()})`],
      ["problems", `Problems (${(c.error + (c.stale ?? 0)).toLocaleString()})`],
      ["unchanged", `Unchanged (${(c.unchanged - (c.stale ?? 0)).toLocaleString()})`],
      ["all", `All rows (${plan.rows.length.toLocaleString()})`],
    ];
    const ks = $<HTMLSelectElement>("io-kind");
    ks.replaceChildren(...kinds.map(([v, l]) => { const o = el("option", "", l) as HTMLOptionElement; o.value = v; return o; }));
    ks.value = kindFilter;
    const screens = new Map<string, string>();
    for (const d of ctx.getItems()) screens.set(d.screenId || d.screenName || "", d.screenName || "(no screen)");
    const ss = $<HTMLSelectElement>("io-screen");
    ss.replaceChildren(...[["all", `All screens (${screens.size.toLocaleString()})`] as [string, string], ...screens].map(([v, l]) => { const o = el("option", "", l) as HTMLOptionElement; o.value = v; return o; }));
    ss.value = screenFilter;
  }

  function renderTable() {
    const box = $("io-preview");
    box.replaceChildren();
    if (!plan || plan.fatal) return;
    const rows = listedRows();
    const head = el("div", "io-tr head");
    const all = el("input") as HTMLInputElement;
    all.type = "checkbox";
    all.id = "io-all";
    all.title = "Select all changes in the file, shown or not";
    all.setAttribute("aria-label", "Select all changes in the file");
    all.addEventListener("change", () => {
      deselected = all.checked ? new Set() : new Set(eligible().map((r) => r.nodeId));
      for (const cb of box.querySelectorAll<HTMLInputElement>("input.io-pick:not(:disabled)")) cb.checked = all.checked;
      syncSelection();
    });
    head.append(all, el("span", "c-row", "CSV row"), el("span", "", "Copy change / Location"), el("span", "", "Status"), el("span", "c-by", "Proposed by"), el("span", "c-upd", "Updated"));
    box.append(head);
    if (rows.length === 0) box.append(el("div", "io-empty", plan.counts.update === 0 && plan.counts.error === 0 ? "Nothing in the file differs from what is saved. Only the “proposed”, “status” and “notes” columns are imported; the others are for reference." : "No rows match these filters."));
    const byId = new Map(ctx.getItems().map((d) => [d.nodeId, d]));
    for (const r of rows.slice(0, shown)) {
      const d = byId.get(r.nodeId);
      const out = excluded(r);
      const tr = el("div", `io-tr${isProblem(r) ? " problem" : ""}${out ? " dim" : ""}${r.line === selectedLine ? " sel" : ""}`);
      tr.dataset.line = String(r.line);
      tr.tabIndex = 0;
      tr.setAttribute("role", "row");
      tr.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).closest("input,select,button,a")) return; // checkbox and buttons keep their own meaning
        selectRow(r, tr);
      });
      if (r.kind === "update") {
        const cb = el("input") as HTMLInputElement;
        cb.type = "checkbox";
        cb.className = "io-pick";
        cb.checked = !out && !deselected.has(r.nodeId);
        cb.disabled = importing || out;
        cb.setAttribute("aria-label", `Import line ${r.line}`);
        cb.addEventListener("change", () => { if (cb.checked) deselected.delete(r.nodeId); else deselected.add(r.nodeId); syncSelection(); });
        tr.append(cb);
      } else tr.append(el("span"));
      tr.append(el("span", "c-row", String(r.line)));
      const copy = el("div", "io-copy");
      if (r.kind === "update") {
        if (!r.diffs?.length) copy.append(el("div", "", d?.text ?? ""));
        for (const df of r.diffs ?? []) { // the change first, then what it is compared with
          copy.append(changeLine(df.from, df.to));
          copy.append(el("div", "io-dlabel", df.label));
        }
      } else {
        if (r.stale && r.diffs?.length) { // held back (status column says Needs attention): still show what the file would change
          for (const df of r.diffs) { copy.append(changeLine(df.from, df.to)); copy.append(el("div", "io-dlabel", df.label)); }
        } else copy.append(el("div", "", d?.text ?? "(layer not found)"));
      }
      for (const m of r.errors) copy.append(el("div", "io-bad", m));
      for (const m of r.warnings) copy.append(el("div", "hint", `⚠ ${m}`));
      if (out) copy.append(el("div", "hint", "Not approved: left out by “Only apply approved proposals”."));
      if (d) copy.append(el("div", "loc", d.location));
      if (r.unmatched) copy.append(candidateChooser(r));
      if (r.stale) {
        const any = el("button", "btn btn-sm", "Import anyway") as HTMLButtonElement;
        any.type = "button";
        any.addEventListener("click", () => { force.add(r.line); plan = planImport(table, toPlanItems(), { retarget, force }); selectedLine = r.line; fillFilters(); renderTable(); });
        copy.append(any);
      }
      if (d) {
        const loc = el("button", "btn btn-ghost btn-sm io-locate", "Locate layer") as HTMLButtonElement;
        loc.type = "button";
        loc.addEventListener("click", () => { selectRow(r, tr); ctx.locate(r.nodeId); });
        copy.append(loc);
      }
      tr.append(copy);
      const st: DisplayStatus = isProblem(r) ? "attention" : (r.resultStatus ?? "not_reviewed");
      const sc = el("div"); sc.append(pill(st));
      tr.append(sc, el("span", "cell-muted c-by", r.reviewer ?? ""), el("span", "cell-muted c-upd", fmtDate(r.updated ?? "")));
      box.append(tr);
    }
    if (rows.length > shown) {
      const more = el("div", "io-more");
      const b = el("button", "btn btn-ghost btn-sm", `Show more (${(rows.length - shown).toLocaleString()} remaining)`) as HTMLButtonElement;
      b.type = "button";
      b.addEventListener("click", () => { shown += PAGE_ROWS; renderTable(); syncSelection(); });
      more.append(b);
      box.append(more);
    }
    syncSelection();
  }

  /** Rows whose id matches no scanned layer: offer layers with the same text, never choosing one automatically. */
  function candidateChooser(r: PlanRow): HTMLElement {
    const box = el("div", "io-cand");
    const text = r.unmatched?.text ?? "";
    const cands = text === "" ? [] : ctx.getItems().filter((d) => d.text === text).slice(0, 20);
    if (cands.length === 0) { box.append(el("div", "hint", "No scanned layer has the same text as this row.")); return box; }
    box.append(el("div", "hint", `${cands.length === 20 ? "20+" : cands.length} layer${cands.length === 1 ? "" : "s"} with the same text. Choose the one this row belongs to:`));
    const sel = el("select") as HTMLSelectElement;
    sel.setAttribute("aria-label", `Layer for line ${r.line}`);
    const ph = el("option", "", "Choose a layer…") as HTMLOptionElement; ph.value = "";
    sel.append(ph, ...cands.map((d) => { const o = el("option", "", `${d.screenName ? d.screenName + " › " : ""}${d.nodeName}`) as HTMLOptionElement; o.value = d.nodeId; return o; }));
    const use = el("button", "btn btn-sm", "Use this layer") as HTMLButtonElement;
    use.type = "button"; use.disabled = true;
    sel.addEventListener("change", () => { use.disabled = sel.value === ""; if (sel.value) ctx.select(sel.value); }); // preview the choice on the canvas
    use.addEventListener("click", () => {
      if (!sel.value) return;
      retarget.set(r.line, sel.value);
      plan = planImport(table, toPlanItems(), { retarget, force });
      selectedLine = r.line;
      fillFilters(); renderTable();
    });
    box.append(sel, use);
    return box;
  }

  /** Highlight the row and select its layer on the canvas (never zooms; "Locate layer" does). */
  function selectRow(r: PlanRow, tr: HTMLElement) {
    selectedLine = r.line;
    for (const x of $("io-preview").querySelectorAll(".io-tr.sel")) x.classList.remove("sel");
    tr.classList.add("sel");
    if (byIdHas(r.nodeId)) ctx.select(r.nodeId);
  }
  const byIdHas = (nodeId: string) => ctx.getItems().some((d) => d.nodeId === nodeId);

  // Up/Down move between rows; Enter locates; Space keeps toggling the focused checkbox only.
  $("io-preview").addEventListener("keydown", (e) => {
    const t = e.target as HTMLElement;
    if (!t.classList.contains("io-tr") || t.classList.contains("head")) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const next = (e.key === "ArrowDown" ? t.nextElementSibling : t.previousElementSibling) as HTMLElement | null;
      if (next?.classList.contains("io-tr") && !next.classList.contains("head")) { e.preventDefault(); next.focus(); next.click(); }
    } else if (e.key === "Enter") {
      const id = plan?.rows.find((r) => String(r.line) === t.dataset.line)?.nodeId;
      if (id) { e.preventDefault(); ctx.locate(id); }
    }
  });

  function showPreview() {
    if (!plan || plan.fatal) return;
    $("io-preview-wrap").hidden = false;
    fillFilters();
    renderTable();
    $("io-preview-wrap").scrollIntoView({ block: "nearest" });
  }

  function hidePreview() {
    $("io-preview-wrap").hidden = true;
    $("io-preview").replaceChildren();
  }

  function clearPlan() {
    plan = null;
    fileName = "";
    deselected = new Set();
    selectedLine = null;
    shown = PAGE_ROWS;
    query = ""; screenFilter = "all"; kindFilter = "work";
    $<HTMLInputElement>("io-search").value = "";
    $<HTMLInputElement>("io-file").value = "";
    hidePreview();
    renderFileCard();
  }

  function confirmImport() {
    if (!plan || importing) return;
    const rows = picked().map((r) => ({ nodeId: r.nodeId, patch: r.patch, line: r.line }));
    if (rows.length === 0) return;
    importing = true;
    batch = { id: "imp_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), at: new Date().toISOString() }; // one id for every batch of this import
    queue = rows;
    sentTotal = rows.length;
    savedTotal = 0;
    cancelled = false;
    failedAll = [];
    for (const cb of $("io-preview").querySelectorAll<HTMLInputElement>("input")) cb.disabled = true;
    renderFileCard();
    syncSelection();
    sendNext();
  }

  function sendNext() {
    const processed = sentTotal - queue.length;
    $("io-result").textContent = `Importing… ${processed.toLocaleString()} of ${sentTotal.toLocaleString()}`;
    inFlight = queue.splice(0, IMPORT_CHUNK);
    ctx.sendImport(inFlight, batch);
  }

  /** One summary for the whole import, including what was not attempted. */
  function finish(note = "") {
    const notDone = queue.length;
    const leftOut = plan ? eligible().length - picked().length : 0;
    importing = false;
    queue = [];
    clearPlan();
    const reasons = [...new Set(failedAll.map((f) => f.reason))].join(", ");
    const msg = `${savedTotal > 0 ? "Import complete. " : ""}${savedTotal.toLocaleString()} change${savedTotal === 1 ? "" : "s"} imported.`
      + (failedAll.length ? ` ${failedAll.length.toLocaleString()} could not be saved: ${reasons}.` : "")
      + (notDone ? ` ${notDone.toLocaleString()} row${notDone === 1 ? " was" : "s were"} not imported${cancelled ? " (cancelled)" : ""}.` : "")
      + (leftOut ? ` ${leftOut.toLocaleString()} change${leftOut === 1 ? " was" : "s were"} left unselected.` : "")
      + note;
    const res = $("io-result");
    res.replaceChildren(msg);
    if (savedTotal > 0) { // an immediate path into what was just imported
      const b = el("button", "btn btn-primary btn-sm", "Show imported changes") as HTMLButtonElement;
      b.type = "button";
      b.id = "io-show-imported";
      b.style.marginLeft = "10px";
      b.addEventListener("click", () => ctx.showImported());
      res.append(b);
    }
    ctx.toast(msg);
    if (savedTotal > 0) ctx.afterImport();
  }

  async function onFile(file: File) {
    $("io-result").textContent = "";
    hidePreview();
    fileName = file.name;
    deselected = new Set();
    shown = PAGE_ROWS;
    query = ""; screenFilter = "all"; kindFilter = "work";
    $<HTMLInputElement>("io-search").value = "";
    if (file.size > 25 * 1024 * 1024) { plan = { fatal: "The file is larger than 25 MB.", rows: [], counts: { update: 0, unchanged: 0, error: 0, warnings: 0 } }; renderFileCard(); return; }
    try {
      table = parseCsv(await file.text());
      retarget = new Map(); force = new Set();
      plan = planImport(table, toPlanItems());
    } catch (e) {
      plan = { fatal: e instanceof CsvError ? e.message : "The file could not be read as CSV.", rows: [], counts: { update: 0, unchanged: 0, error: 0, warnings: 0 } };
    }
    renderFileCard();
  }

  $("io-export").addEventListener("click", () => { exportCsv(); });
  const saveLink = () => {
    const v = $<HTMLInputElement>("io-eng-link").value.trim();
    if (v === "" || parseFileKey(v)) { if (v === "" ? hSource === "stored" : parseFileKey(v) !== hFileKey) ctx.handoff.setFile(v); else refreshHandoff(); }
    else refreshHandoff("That does not look like a Figma file link. Copy it from the browser address bar or Share, Copy link.");
  };
  $("io-eng-link").addEventListener("change", saveLink);
  $("io-only-filtered").addEventListener("change", refreshExport);
  $("io-choose").addEventListener("click", () => $<HTMLInputElement>("io-file").click());
  $("io-preview-btn").addEventListener("click", showPreview);
  $("io-confirm").addEventListener("click", confirmImport);
  $("io-cancel").addEventListener("click", () => {
    if (importing) { cancelled = true; $("io-result").textContent = "Stopping after the current batch…"; return; } // batches already saved stay saved
    clearPlan();
  });
  $("io-only-approved").addEventListener("change", () => { if (!$("io-preview-wrap").hidden) { renderTable(); } });
  $("io-search").addEventListener("input", (e) => { query = (e.target as HTMLInputElement).value.trim(); shown = PAGE_ROWS; renderTable(); });
  $("io-screen").addEventListener("change", (e) => { screenFilter = (e.target as HTMLSelectElement).value; shown = PAGE_ROWS; renderTable(); });
  $("io-kind").addEventListener("change", (e) => { kindFilter = (e.target as HTMLSelectElement).value as KindFilter; shown = PAGE_ROWS; renderTable(); });
  $<HTMLInputElement>("io-file").addEventListener("change", (e) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) void onFile(f);
  });

  return {
    /** Download everything as a backup; returns how many layers were written. */
    backup: () => exportCsv(true),
    open() { importing = false; clearPlan(); $("io-result").textContent = ""; refreshExport(); ctx.handoff.get(); refreshHandoff(); },
    handoffState(fileKey: string, source: "figma" | "stored" | "none", exports: HandoffHistoryEntry[], error?: string) {
      hFileKey = fileKey; hSource = source; hExports = exports;
      refreshHandoff(error);
    },
    failed(message: string) {
      if (importing) { queue.unshift(...inFlight); finish(` The import stopped: ${message}`); return; } // the failed batch counts as not imported
      $("io-result").textContent = message;
    },
    /** Sandbox finished one batch of the bulk import. */
    done(saved: number, failed: { nodeId: string; reason: string }[]) {
      savedTotal += saved;
      failedAll.push(...failed);
      if (queue.length > 0 && !cancelled) sendNext(); else finish();
    },
  };
}
