import { UI } from "../shared/config.ts";
import type { HistoryEntry } from "../shared/history.ts";
import { MARKER_COLOR, MARKER_KINDS, MARKER_LABEL, MARKER_MEANING, type MarkerFilter } from "../shared/markers.ts";
import { initAi } from "./ai.ts";
import { initRules } from "./rules.ts";
import { MOCK_MODES, MOCK_MODE_LABEL, sanitizeMockMode } from "../shared/mockService.ts";
import { sanitizeEndpoint, sanitizeSource } from "../shared/aiConfig.ts";
import { AI_MARKER, AI_MARKER_LABEL, kindLabel } from "../shared/markers.ts";
import { initHealth } from "./health.ts";
import { initIo } from "./io.ts";
import { componentLabel } from "../shared/identity.ts";
import { clampSplit, SPLIT } from "../shared/layout.ts";
import { BUCKET_LABEL, BUCKETS, bucketCounts, counts, DISPLAY_LABEL, displayState, itemVisible, matchesQuery, type Bucket, type Filter } from "../shared/derive.ts";
import { APPLICATION_LABEL, getApplicationState, getIssueState, ISSUE_LABEL, REVIEW_LABEL } from "../shared/status.ts";
import { canRevert, isBatchCandidate, planApply } from "../shared/apply.ts";
import { summarize } from "../shared/batch.ts";
import { wordDiff } from "../shared/diff.ts";
import type { SandboxToUi, UiToSandbox } from "../shared/messages.ts";
import { normalizeProposal, stepIndex, UndoStack } from "../shared/nav.ts";
import type {
  ApplyMode, ApplyResult, ConflictAction, DiscoveredText, LastImport, RecordPatch, ReviewRecord, ScanMode, Settings, UiState,
} from "../shared/types.ts";

const $ = <T extends HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e as T;
};
const send = (m: UiToSandbox) => parent.postMessage({ pluginMessage: m }, "*");

const SCAN_TIMEOUT_MS = 120_000; // no sign of life from the sandbox for this long: the spinner is never permanent
const RENDER_BATCH = 60;
const SAVE_DEBOUNCE_MS = 500;
const ZOOM_DEBOUNCE_MS = 250; // fast arrowing must not thrash the Figma viewport
const UI_STATE_DEBOUNCE_MS = 400;
const UNDO_LIMIT = 100;

type View = "list" | "settings" | "batch" | "io" | "help" | "health";
type FocusTarget = "editor" | "list" | "none";
type Shadow = Pick<ReviewRecord, "proposedCopy" | "status" | "notes">;

let scope: ScanMode = "auto";
let pageName = "";
let items: DiscoveredText[] = [];
let visible: DiscoveredText[] = [];
let renderedCount = 0;
const rowEls = new Map<string, HTMLElement>();
let hasScanned = false;
let selectionCount = 0;
let selectionNames: string[] = [];
let readOnly = false;
let settings: Settings = { reviewerName: "", includeInstanceText: false, autoScan: true, followSelection: true, canvasSelect: true, showMarkers: true, markerFilter: "all", skipApproved: true, backupAfterImport: false, backupOnClose: false, aiEndpoint: "", aiMockMode: "normal", aiShowLow: false, guidanceSource: "service" };
let uiState: UiState = { lastNodeId: null, scope: "auto", colSplit: SPLIT.default };
let gotContext = false, gotSettings = false, gotUiState = false, autoScanned = false;
let scanning = false;
let scanTimer: ReturnType<typeof setTimeout> | undefined;
let renderToken = 0;
let filter: Filter = "all";
let query = "";
let view: View = "list";
let selectedId: string | null = null;
let renderedEditorId: string | null = null;
let version = "";
let applying = false;
let revertArmed = false;
let flattenChecked = false;
let batchStage: "confirm" | "running" | "results" = "confirm";
let batchProgress = { done: 0, total: 0 };
let batchResults: ApplyResult[] = [];

// Plugin-level undo for review edits (not design changes: those have Revert).
const undo = new UndoStack<{ nodeId: string; prev: RecordPatch }>(UNDO_LIMIT);
/** Last values we sent per node, so undo snapshots stay right even before the save round-trip returns. */
const shadow = new Map<string, Shadow>();

/** AI suggestions: separate state from review statuses. "Use suggestion" is the only bridge, and it goes through the normal save path. */
const rules = initRules({
  readOnly: () => readOnly,
  send: (m) => send(m),
  toast: (m) => toast(m),
  changed: () => { onAiChanged([]); renderChips(); }, // new or removed rules, or a suppression: results may now be outdated
});

const ai = initAi({
  items: () => items,
  inList: () => visible,
  selected: () => selectedItem(),
  settings: () => settings,
  readOnly: () => readOnly,
  send: (m) => send(m),
  toast: (m) => toast(m),
  changed: (ids) => onAiChanged(ids),
  use: (d, text, gv, src) => useAiSuggestion(d, text, gv, src),
  rules: () => rules.state(),
  closeTools: () => { toolsPop(false); if (document.getElementById("start-card") && hasScanned) setState(null); }, // from the overview: back to the list to watch progress
  filterToggled: () => { const before = visible; renderChips(); renderList(); reconcileSelection(before); markSelected(); },
});

function onAiChanged(ids: string[]) {
  const all = ids.length === 0;
  for (const id of all ? [...rowEls.keys()] : ids) {
    const d = items.find((x) => x.nodeId === id);
    const b = rowEls.get(id);
    if (d && b) fillRow(b, d);
  }
  if (ai.aiOnly && view === "list" && !$("list-wrap").hidden) { const before = visible; renderList(); reconcileSelection(before); markSelected(); }
  if (all || (selectedId && ids.includes(selectedId))) ai.refreshBlock();
  ai.renderBar();
}

/** The bridge from AI to review: the suggestion becomes the proposal (status Proposed). It is never approved or applied from here. */
function useAiSuggestion(d: DiscoveredText, text: string, gv: string | null, source: "ai" | "rule") {
  if (readOnly || d.nodeId !== selectedId) return;
  const ta = document.getElementById("proposed") as HTMLTextAreaElement | null;
  const had = (shadow.get(d.nodeId)?.proposedCopy ?? d.record?.proposedCopy ?? "") !== "";
  queueSave({ proposedCopy: normalizeProposal(text, d.text, isAppliedItem(d)), aiSource: { guidelineVersion: gv, kind: source } }, true);
  if (ta) ta.value = text;
  ai.setDecision(d.nodeId, "used");
  refreshDerived();
  toast(had ? "Suggestion replaced your proposal. Ctrl/⌘ Z undoes it." : "Added as a proposal. Review and approve it when ready.");
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text; // textContent only: copy comes from the document, never innerHTML
  return e;
}

const isField = (t: EventTarget | null): boolean =>
  t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement ||
  (t instanceof HTMLInputElement && t.type !== "checkbox" && t.type !== "button");

const selectedItem = (): DiscoveredText | undefined => items.find((x) => x.nodeId === selectedId);
const isAppliedItem = (d: DiscoveredText | undefined): boolean => getApplicationState(d?.record) === "applied";
const isReviewedState = (d: DiscoveredText): boolean => {
  const s = displayState(d);
  return s === "approved" || s === "applied";
};

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(msg: string) {
  $("toast").textContent = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $("toast").textContent = ""; }, 2500);
}

function show(v: View) {
  view = v;
  $("view-list").hidden = v !== "list";
  $("view-settings").hidden = v !== "settings";
  $("view-batch").hidden = v !== "batch";
  $("view-io").hidden = v !== "io";
  $("view-help").hidden = v !== "help";
  $("view-health").hidden = v !== "health";
  const tab = v === "batch" || v === "list" || v === "health" ? "review" : v;
  document.querySelectorAll<HTMLElement>(".topnav-tab").forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle("active", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  });
}

/* ───────────── persisted UI state ───────────── */

let uiStateTimer: ReturnType<typeof setTimeout> | undefined;
function saveUiStateSoon() {
  if (uiStateTimer) clearTimeout(uiStateTimer);
  uiStateTimer = setTimeout(() => {
    uiState = { ...uiState, lastNodeId: selectedId ?? uiState.lastNodeId, scope };
    send({ type: "SAVE_UI_STATE", state: uiState });
  }, UI_STATE_DEBOUNCE_MS);
}

/* ───────────── scan controls ───────────── */

const SCOPE_OPTIONS: [ScanMode, string][] = [["auto", "Auto"], ["selection", "Selection"], ["page", "Current page"]];
const SCOPE_HELP = "Auto: your selection, otherwise the current page. Selection: selected layers only. Current page: ignores selection.";

function scopeSelect(): HTMLSelectElement {
  const sel = el("select", "field scope-select");
  sel.setAttribute("aria-label", "Scan scope");
  sel.title = SCOPE_HELP;
  for (const [v, l] of SCOPE_OPTIONS) { const o = el("option", "", l); o.value = v; sel.append(o); }
  sel.value = scope;
  return sel;
}

function setScope(s: ScanMode) {
  scope = s;
  refreshControls();
  saveUiStateSoon();
}

/** "Will scan: …" describes the NEXT scan only; it never changes the results on screen. */
function willScanText(): string {
  const page = pageName || "this page";
  const sel = selectionCount === 0 ? "" : selectionCount === 1 ? `${selectionNames[0] ?? "Layer"} · selected layer` : `${selectionNames.join(", ")}${selectionCount > selectionNames.length ? ` +${selectionCount - selectionNames.length}` : ""} · ${selectionCount} selected layers`;
  if (scope === "page") return `Will scan: ${page} · current page`;
  if (selectionCount === 0) return scope === "selection" ? "Nothing selected. Select layers to scan." : `Will scan: ${page} · current page`;
  return `Will scan: ${sel}`;
}

function refreshControls() {
  const blocked = scanning || (scope === "selection" && selectionCount === 0);
  for (const b of document.querySelectorAll<HTMLButtonElement>(".scan-go")) { b.disabled = blocked; b.textContent = scanning ? "Scanning…" : "Scan"; }
  for (const sel of document.querySelectorAll<HTMLSelectElement>(".scope-select")) sel.value = scope;
  for (const t of document.querySelectorAll<HTMLElement>(".will-scan")) t.textContent = willScanText();
  $("status").textContent = readOnly ? "Read-only" : "";
}

/** Review overview (wireframes 01/02): the landing screen. Saved reviews, then scan and file-health tools. It hides the editor. */
function showStart() {
  flushSave();
  const c = el("div", "start");
  c.id = "start-card";
  setState(c);
  renderOverview();
}

const ICON_DOC = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';

function scanControls(): HTMLElement[] {
  const row = el("div", "scan-row");
  const go = el("button", "btn scan-go", "Scan");
  go.type = "button";
  row.append(scopeSelect(), go);
  return [row, el("div", "hint will-scan")];
}

function collapsible(title: string, sub: string, body: HTMLElement[]): HTMLElement {
  const d = el("details", "ov-tool");
  const s = el("summary");
  const ico = el("span", "ov-ico"); ico.innerHTML = ICON_DOC;
  const t = el("span", "ov-tool-t"); t.append(el("b", "", title), el("span", "hint", sub));
  s.append(ico, t, el("span", "chev", "⌄"));
  const inner = el("div", "ov-tool-body"); inner.append(...body);
  d.append(s, inner);
  return d;
}

/** Overview block: bulk AI analysis (the same controls as in the Review tools popup). */
function aiTool(): HTMLElement {
  const host = el("div", "scan-area ai-tools");
  return collapsible(ai.isBoth() ? "Check with rules, then AI" : ai.useRules() ? "Check guideline rules" : "Analyze with AI", ai.isBoth() ? "Rules first; only items no rule covers go to the AI service." : ai.useRules() ? "Check scanned items against your uploaded rules." : "Get suggestions for scanned items.", [el("div", "hint", "Scan first. Suggestions are drafts: you decide what becomes a proposal."), host]);
}

function ioTool(): HTMLElement {
  const go = el("button", "btn btn-secondary btn-sm", "Open Import & Export");
  go.type = "button";
  go.addEventListener("click", () => { flushSave(); io.open(); show("io"); });
  return collapsible("Import & Export", "Export for review or import revisions.", [el("div", "hint", "Create a CSV of your review, or import a reviewed CSV and preview the changes first."), go]);
}

function healthTool(): HTMLElement {
  const go = el("button", "btn btn-secondary btn-sm", "Check file");
  go.type = "button";
  go.addEventListener("click", () => { show("health"); health.open(); });
  return collapsible("Check saved references", "Find missing or copied layers.", [el("div", "hint", "Looks for reviewed text that was deleted, or links copied into other layers."), go]);
}

function reviewCard(h: HistoryEntry): HTMLElement {
  const card = el("div", "ov-card");
  const ico = el("span", "ov-ico"); ico.innerHTML = ICON_DOC;
  const info = el("div", "ov-info");
  const reviewed = h.total - h.buckets.not_reviewed;
  info.append(el("b", "ov-name", h.pageName));
  if (h.screens.length) info.append(el("span", "hint", `${h.screens.join(" / ")}${h.screenCount > h.screens.length ? ` +${h.screenCount - h.screens.length}` : ""}`));
  info.append(el("span", "hint", `${h.total} item${h.total === 1 ? "" : "s"} · ${reviewed} reviewed · ${h.buckets.approved} approved`));
  const saved = el("span", "hint ov-saved", `Last saved: ${savedLabel(h.updatedAt)}`);
  saved.title = fullDate(h.updatedAt);
  info.append(saved, bucketLegend(h.buckets));
  const go = el("button", "btn ov-resume", "Resume review");
  go.type = "button";
  go.title = `Scan “${h.pageName}” and continue where you left off`;
  go.addEventListener("click", () => { if (!scanning) startScan(h.pageName); });
  card.append(ico, info, go);
  if (h.pageName === historyPage) card.classList.add("current");
  return card;
}

function renderOverview() {
  const c = document.getElementById("start-card");
  if (!c) return;
  const kids: HTMLElement[] = [];
  if (history.length === 0) {
    const big = el("div", "ov-big"); big.innerHTML = ICON_DOC;
    const empty = el("div", "ov-empty");
    empty.append(el("b", "", "No saved reviews yet."), el("span", "hint", "Your scans and reviews will appear here for easy access."));
    kids.push(el("h2", "ov-h", "Start a content review"), el("p", "ov-p", "Scan selected layers or the current page to discover microcopy."), big, el("div", "scan-label", "Scan scope"), ...scanControls(), empty, aiTool(), ioTool());
  } else {
    kids.push(el("h2", "ov-h", "Your content reviews"), el("p", "ov-p", "Resume a review or scan for more content."));
    for (const h of history) kids.push(reviewCard(h));
    kids.push(collapsible("Scan for content", "Find microcopy in a selection or on a page.", scanControls()), aiTool(), ioTool(), healthTool());
  }
  if (hasScanned) {
    const back = el("button", "btn btn-secondary btn-sm ov-back", "Back to current review");
    back.type = "button";
    back.addEventListener("click", () => setState(null));
    kids.push(back);
  }
  c.replaceChildren(...kids);
  refreshControls();
  ai.renderBar(); // fill the overview's AI controls
}

/* ───────────── past reviews (from the records stored in the file) ───────────── */

let history: HistoryEntry[] = [];
let historyPage = "";

function bucketBar(b: Record<Bucket, number>, total: number): HTMLElement {
  const bar = el("span", "bbar");
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", BUCKETS.map((k) => `${b[k]} ${BUCKET_LABEL[k].toLowerCase()}`).join(", "));
  if (total > 0) for (const k of BUCKETS) if (b[k] > 0) { const s = el("span", `seg ${k}`); s.style.flexGrow = String(b[k]); bar.append(s); }
  return bar;
}

function bucketLegend(b: Record<Bucket, number>): HTMLElement {
  const wrap = el("span", "blegend");
  for (const k of BUCKETS) if (b[k] > 0) { const i = el("span", `bchip ${k}`); i.append(el("i", "dot"), document.createTextNode(`${b[k]} ${BUCKET_LABEL[k].toLowerCase()}`)); wrap.append(i); }
  return wrap;
}

const dateFmt: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false };
const fullDate = (iso: string): string => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, dateFmt) : ""; };
/** Relative within a day (easy to scan), full date and time beyond that. The exact time is always in the tooltip. */
function savedLabel(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "unknown";
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return fullDate(iso);
}
/** Editor footer: time only when saved today, else the date too. */
function savedAt(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false }) : fullDate(iso);
}


function setState(content: HTMLElement | null) {
  $("state").replaceChildren(...(content ? [content] : []));
  const showList = content === null && hasScanned;
  $("list-wrap").hidden = !showList;
  $("left-foot").hidden = !showList;
  // The overview takes the whole width: no editor, no divider.
  const overview = content?.id === "start-card";
  $("view-list").classList.toggle("overview", overview);
  if (overview) toolsPop(false);
}

function centerState(msg: string, opts: { spinner?: boolean; progress?: number; action?: [string, () => void] } = {}) {
  const c = el("div", "center");
  if (opts.spinner) c.append(el("div", "spinner"));
  c.append(el("div", "", msg));
  if (opts.progress !== undefined) {
    const bar = el("div", "progress");
    const fill = el("div");
    fill.style.width = `${Math.round(opts.progress * 100)}%`;
    bar.append(fill);
    c.append(bar);
  }
  if (opts.action) {
    const b = el("button", "btn btn-secondary sm", opts.action[0]);
    b.type = "button";
    b.addEventListener("click", opts.action[1]);
    c.append(b);
  }
  setState(c);
}

function banner(kind: "warn" | "error" | "info", msg: string) { return el("div", `banner ${kind}`, msg); }

function endScan() {
  scanning = false;
  if (scanTimer) clearTimeout(scanTimer);
  refreshControls();
}

/** Results arrive in chunks while a scan runs; they become the list when SCAN_COMPLETE confirms the count. */
let scanBuffer: DiscoveredText[] = [];
/** What the running scan resolved its scope to ("the current page “X”", "“Frame”"); shown while it runs. */
let scanLabel = "";

/** The stall guard restarts on every sign of life, so a big page that keeps reporting progress is never cut off. */
function armScanTimer() {
  if (scanTimer) clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    endScan();
    centerState("The scan stopped responding and was stopped. Try a smaller selection.", { action: ["Retry", startScan] });
  }, SCAN_TIMEOUT_MS);
}

function startScan(historyPage?: string) {
  scanning = true;
  scanBuffer = [];
  scanLabel = "";
  refreshControls();
  centerState("Scanning…", { spinner: true, action: ["Cancel", () => send({ type: "CANCEL_SCAN" })] });
  armScanTimer();
  if (historyPage !== undefined) send({ type: "HISTORY_OPEN", pageName: historyPage, includeInstanceText: settings.includeInstanceText });
  else send({ type: "SCAN", scope, includeInstanceText: settings.includeInstanceText });
}

/** Auto-scan the selection on open, once everything it depends on has arrived. */
function maybeAutoScan() {
  if (autoScanned || !gotContext || !gotSettings || !gotUiState) return;
  autoScanned = true;
  setScope(uiState.scope);
  if (settings.autoScan && selectionCount > 0 && uiState.scope !== "page") startScan(); // Auto/Selection both pick up the selection
}

/* ───────────── list ───────────── */

const rowId = (nodeId: string) => "opt-" + nodeId.replace(/[^\w-]/g, "_");

function fillRow(btn: HTMLElement, d: DiscoveredText) {
  const st = displayState(d);
  const top = el("span", "top");
  top.append(el("span", "ctext", d.text === "" ? "(empty)" : d.text.replace(/\s*\n\s*/g, " ↵ ")));
  if (d.removed) { const t = el("span", "ai-tag warn", "Deleted"); t.title = "This layer was deleted in Figma. Its review is kept; File health can relink it."; top.append(t); }
  const av = ai.isAnalyzing(d.nodeId) ? "analyzing" : ai.view(d);
  const byRule = ai.isRuleEntry(d.nodeId);
  if (av === "suggestion") { const t = el("span", "ai-tag", byRule ? "✦ Rule" : "✦ AI"); t.title = byRule ? "Has a suggestion from a guideline rule" : "Has an AI suggestion"; top.append(t); }
  else if (av === "analyzing") { const t = el("span", "ai-tag busy", "…"); t.title = "Analyzing"; top.append(t); }
  else if (av === "failed") { const t = el("span", "ai-tag warn", byRule ? "Rule ✕" : "AI ✕"); t.title = byRule ? "The rule check failed" : "AI analysis failed"; top.append(t); }
  top.append(el("span", `pill ${st}`, DISPLAY_LABEL[st]));
  btn.replaceChildren(top, el("span", "cloc", `${d.parentName} / ${d.nodeName}`));
}

/**
 * Every row is a real button in the tab order: Tab / Shift+Tab walk the list, Enter activates the row.
 * Focusing a row selects it, so the editor on the right always shows the item that has focus.
 */
function rowEl(d: DiscoveredText): HTMLElement {
  const li = el("li");
  const btn = el("button", "crow");
  btn.type = "button";
  btn.dataset.id = d.nodeId;
  if (d.nodeId === selectedId) { btn.classList.add("sel"); btn.setAttribute("aria-current", "true"); }
  fillRow(btn, d);
  btn.addEventListener("focus", () => { if (selectedId !== d.nodeId) selectItem(d.nodeId, { focus: "none" }); });
  btn.addEventListener("click", () => selectItem(d.nodeId, { focus: "editor" })); // Enter, Space and mouse all land here
  li.append(btn);
  rowEls.set(d.nodeId, btn);
  return li;
}

const FILTER_DEFS: [Filter, string][] = [["all", "All items"], ["not_reviewed", "Not reviewed"], ["proposed", "Proposed"], ["approved", "Approved"], ["applied", "Applied"], ["attention", "Needs attention"]];

/** One filter for the list and the canvas indicators. Counts are shown in every option. */
function renderChips() {
  const inScreen = (d: DiscoveredText) => screenFilter === "all" || groupKeyOf(d) === screenFilter;
  const scoped = items.filter(inScreen); // counts describe the screen chosen in the dropdown, matching the list below
  const c = counts(recentOnly ? scoped.filter(isRecent) : scoped); // with Recently imported on, the counts describe that import
  updateRecentUi();
  const sel = $<HTMLSelectElement>("filter-select");
  sel.replaceChildren(...FILTER_DEFS.map(([f, label]) => { const o = el("option", "", `${label} (${c[f]})`); o.value = f; return o; }));
  const aiOpt = (v: string, label: string, n: number) => { const o = el("option", "", `${label} (${n})`); o.value = v; return o; }; // independent of review status, listed with the filters
  if (ai.isBoth()) {
    const all = scoped.filter((d) => ai.view(d) === "suggestion").length, rl = scoped.filter((d) => ai.view(d) === "suggestion" && ai.isRuleEntry(d.nodeId)).length;
    const aiN = Math.max(0, all - rl);
    // Split by source only when both sources have results: otherwise "All" and the one source would be the same list twice.
    if (rl > 0 && aiN > 0) sel.append(aiOpt("ai", "All suggestions", all), aiOpt("rule", "Rule suggestions", rl), aiOpt("aionly", "AI suggestions", aiN));
    else sel.append(aiOpt("ai", rl > 0 ? "Rule suggestions" : "AI suggestions", all));
  } else sel.append(aiOpt("ai", ai.useRules() ? "Guideline rule suggestions" : "AI suggestions", scoped.filter((d) => ai.view(d) === "suggestion").length));
  sel.value = ai.aiFilter === "off" ? filter : ai.aiFilter === "any" ? "ai" : ai.aiFilter === "rule" ? "rule" : "aionly";
  if (sel.selectedIndex < 0 || sel.value !== (ai.aiFilter === "off" ? filter : sel.value)) sel.value = ai.aiFilter === "off" ? filter : "ai"; // the source split is hidden when only one source has results
  const byScreen = buildGroups(items);
  if (screenFilter !== "all" && !byScreen.some((g) => g.key === screenFilter)) screenFilter = "all";
  const ss = $<HTMLSelectElement>("screen-select");
  const opt = (label: string, v: string) => { const o = el("option", "", label); o.value = v; return o; };
  ss.replaceChildren(opt(`All screens (${byScreen.length})`, "all"), ...byScreen.map((g) => opt(`${g.name} (${g.items.length})`, g.key)));
  ss.value = screenFilter;
  const active = filter !== "all" || recentOnly || ai.aiOnly;
  $("filter-dot").hidden = !active;
  $("filter-btn").title = active ? "Filters (active)" : "Filters";
  $("filter-btn").setAttribute("aria-label", active ? "Filters, one is active" : "Filters");
}

/* ───────────── Recently imported (SPEC.md §20) ───────────── */

/** Recently imported = records written by the latest CSV import, identified by batch id (never by time). It is not a status. */
let lastImport: LastImport | null = null;
let recentOnly = false;
const isRecent = (d: DiscoveredText): boolean => !!lastImport && d.record?.importBatchId === lastImport.id;

function updateRecentUi() {
  const n = lastImport ? items.filter(isRecent).length : 0;
  const cb = $<HTMLInputElement>("recent-only");
  cb.checked = recentOnly;
  cb.disabled = n === 0 && !recentOnly;
  $("recent-label").textContent = `Recently imported (${n.toLocaleString()})`;
  const at = lastImport ? new Date(lastImport.at) : null;
  $("recent-hint").textContent = !lastImport
    ? "Nothing imported yet."
    : `Latest import${at && !Number.isNaN(at.getTime()) ? ` ${at.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : ""}: ${lastImport.count.toLocaleString()} change${lastImport.count === 1 ? "" : "s"}${n !== lastImport.count ? `, ${n.toLocaleString()} in this scan` : ""}.`;
}

function setRecentOnly(on: boolean) {
  const before = visible;
  recentOnly = on && !!lastImport;
  renderChips();
  renderList();
  reconcileSelection(before);
  markSelected();
}

function filterPop(open?: boolean) {
  const pop = $("filter-pop");
  const show = open ?? pop.hidden;
  pop.hidden = !show;
  $("filter-btn").setAttribute("aria-expanded", String(show));
  if (show) $<HTMLInputElement>("recent-only").focus();
}

function setFilter(f: Filter) {
  filter = f;
  renderList();
  if (settings.markerFilter !== f) { settings = { ...settings, markerFilter: f }; send({ type: "SAVE_SETTINGS", settings }); } // canvas dots follow the list filter
}

/* ───────────── canvas → plugin ───────────── */

let pendingFocus: string | null = null;
/** A canvas indicator whose layer is not listed yet: its layer was requested and opens when it arrives. */
let pendingOpen: string | null = null;

/** A marker was clicked on the canvas: open the Review workspace on that record, whatever the plugin was showing. */
function openFromCanvas(nodeId: string) {
  flushSave(); // never lose an unsaved draft
  if (view !== "list") show("list");
  if (!items.some((d) => d.nodeId === nodeId)) {
    // Not in the current list (nothing scanned yet, or outside the scanned scope): load just this layer, never the whole page.
    if (scanning) return;
    pendingOpen = nodeId;
    send({ type: "LOAD_NODES", nodeIds: [nodeId] });
    return;
  }
  focusItem(nodeId, "list");
}

/** Make an item that is in the list the selected one: leave the overview, undo filters that hide it, open it in the editor. */
function focusItem(nodeId: string, focus: FocusTarget) {
  if (document.getElementById("start-card")) setState(null); // leave the overview
  if (!visible.some((d) => d.nodeId === nodeId)) { // hidden by search, screen or status filter, or Skip approved
    revealedId = nodeId; // shown on its own account: no filter is changed
    renderList();
    toast("Shown although your filters would hide it");
  }
  selectItem(nodeId, { focus, zoom: false });
}

/* ───────────── canvas selection → plugin ───────────── */

let pendingCanvas: string[] | null = null;

/**
 * The user selected something in the design. `ids` are the text layers it covers (the selection itself, or the text
 * inside selected frames/groups). Layers we do not list yet are loaded, then the screen filter follows the selection and
 * the first matching layer opens in the editor. Focus and the canvas are left alone.
 */
function canvasSelected(ids: string[]) {
  if (!settings.canvasSelect || !gotSettings || ids.length === 0 || scanning || applying || view !== "list") return;
  const known = new Set(items.map((d) => d.nodeId));
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length > 0) { pendingCanvas = ids; send({ type: "LOAD_NODES", nodeIds: unknown }); }
  else focusCanvas(ids);
}

function focusCanvas(ids: string[]) {
  const byId = new Map(items.map((d) => [d.nodeId, d]));
  const present = ids.map((id) => byId.get(id)).filter((d): d is DiscoveredText => !!d);
  const first = present[0];
  if (!first) return;
  const keys = new Set(present.map(groupKeyOf));
  const target = keys.size === 1 ? groupKeyOf(first) : "all"; // one screen: show just that screen; several: all screens
  if (document.getElementById("start-card")) setState(null); // leave the overview
  const changed = screenFilter !== target || query !== "";
  screenFilter = target;
  query = ""; $<HTMLInputElement>("search").value = "";
  if (changed || !visible.some((d) => d.nodeId === first.nodeId)) renderList();
  if (!visible.some((d) => d.nodeId === first.nodeId)) setFilter("all");
  selectItem(first.nodeId, { focus: "none", zoom: false });
}

function canvasItems(loaded: DiscoveredText[], page: string) {
  if (pendingOpen) {
    const id = pendingOpen;
    pendingOpen = null;
    const it = loaded.find((d) => d.nodeId === id);
    if (!it) { toast("That layer is no longer on this page"); return; }
    if (!hasScanned) { hasScanned = true; items = []; $("notes").replaceChildren(); setState(null); }
    $("rv-title").textContent = page;
    if (items.some((d) => d.nodeId === id)) replaceItem(it); else items.push(it);
    renderedEditorId = null;
    renderList();
    focusItem(id, "list");
    return;
  }
  const ids = pendingCanvas ?? loaded.map((d) => d.nodeId);
  pendingCanvas = null;
  if (loaded.length === 0 && !items.some((d) => ids.includes(d.nodeId))) return;
  if (!hasScanned) { // nothing listed yet: the selected layers become the list (like a Selection scan)
    hasScanned = true;
    items = [];
    $("notes").replaceChildren();
    setState(null);
  }
  $("rv-title").textContent = page;
  const known = new Set(items.map((d) => d.nodeId));
  for (const it of loaded) { if (known.has(it.nodeId)) replaceItem(it); else items.push(it); }
  renderedEditorId = null;
  renderList();
  focusCanvas(ids);
}

interface ClusterMember { recordId: string; nodeId: string; label: string; sub: string; marker: keyof typeof MARKER_LABEL | "ai" | null }
function closeClusterPop() { $("cluster-pop").hidden = true; }

/** A cluster was clicked: list the records inside so one can be opened without zooming. */
function showClusterPop(members: ClusterMember[]) {
  const pop = $("cluster-pop");
  const head = el("div", "cp-head");
  const close = el("button", "icon-btn", "×");
  close.type = "button";
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", closeClusterPop);
  head.append(el("b", "", `${members.length} reviews here`), close);
  const list = el("ul", "cp-list");
  for (const mem of members) {
    const li = el("li");
    const b = el("button", "cp-item");
    b.type = "button";
    const st = mem.marker ?? "proposed";
    b.append(el("span", "cp-txt", mem.label || "(empty)"), el("span", `pill ${st}`, kindLabel(st)));
    if (mem.sub) b.append(el("span", "cp-sub", mem.sub));
    b.addEventListener("click", () => { closeClusterPop(); openFromCanvas(mem.nodeId); send({ type: "ZOOM_TO_NODE", nodeId: mem.nodeId, zoom: false }); });
    li.append(b);
    list.append(li);
  }
  const zoom = el("button", "btn btn-secondary btn-sm", "Zoom to group");
  zoom.type = "button";
  zoom.addEventListener("click", () => { send({ type: "ZOOM_TO_NODES", nodeIds: members.map((x) => x.nodeId) }); closeClusterPop(); });
  pop.replaceChildren(head, list, zoom);
  pop.hidden = false;
  (list.querySelector("button") as HTMLElement | null)?.focus();
}
$("cluster-pop").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closeClusterPop(); } });

function updateProgress() {
  const reviewed = items.filter((d) => isReviewedState(d) && (screenFilter === "all" || groupKeyOf(d) === screenFilter)).length;
  const selD = visible.find((d) => d.nodeId === selectedId);
  const grp = selD ? groups.find((g) => g.key === groupKeyOf(selD)) : undefined;
  const gi = grp ? grp.items.findIndex((d) => d.nodeId === selectedId) : -1;
  const pos = grp && gi >= 0 ? `${grp.name} · Item ${gi + 1} of ${grp.items.length}` : `${visible.length} item${visible.length === 1 ? "" : "s"}`;
  const attention = items.filter((d) => displayState(d) === "attention" && (screenFilter === "all" || groupKeyOf(d) === screenFilter)).length;
  const hidden = settings.skipApproved && filter === "all" ? items.filter((d) => isReviewedState(d) && matchesQuery(d, query) && (screenFilter === "all" || groupKeyOf(d) === screenFilter)).length : 0;
  const bc = bucketCounts(items);
  $("summary").replaceChildren(bucketBar(bc, items.length), bucketLegend(bc));
  $("progress").textContent = `${visible.length} item${visible.length === 1 ? "" : "s"} across ${groups.length} screen${groups.length === 1 ? "" : "s"} ${hidden ? ` · ${hidden} approved hidden` : ` · ${reviewed} approved`}${attention ? ` · ${attention} need${attention === 1 ? "s" : ""} attention` : ""}`;
  const ctr = document.getElementById("item-counter");
  if (ctr) ctr.textContent = pos;
  const eligible = items.filter(isBatchCandidate).length;
  const ab = $<HTMLButtonElement>("apply-approved");
  ab.textContent = `Apply approved (${eligible})`;
  ab.disabled = readOnly || applying || eligible === 0;
  renderChips();
  ai.renderBar();
}

/* ───────────── screen groups ───────────── */

interface Group { key: string; screenId: string; name: string; context: string; items: DiscoveredText[] }
let groups: Group[] = [];
let screenFilter = "all";
const collapsed = new Set<string>();
const groupEls = new Map<string, { li: HTMLElement; ul: HTMLElement; toggle: HTMLButtonElement }>();
const groupKeyOf = (d: DiscoveredText): string => d.screenId || "page";

function buildGroups(list: DiscoveredText[]): Group[] {
  const map = new Map<string, Group>();
  for (const d of list) {
    const key = groupKeyOf(d);
    let g = map.get(key);
    if (!g) { g = { key, screenId: d.screenId, name: d.screenName || d.pageName, context: d.screenContext, items: [] }; map.set(key, g); }
    g.items.push(d);
  }
  return [...map.values()];
}

const LOCATE_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="7.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';

function setGroupCollapsed(key: string, on: boolean) {
  if (on) collapsed.add(key); else collapsed.delete(key);
  const ge = groupEls.get(key);
  if (!ge) return;
  ge.ul.hidden = on;
  ge.toggle.setAttribute("aria-expanded", String(!on));
}

function makeGroupEl(g: Group): { li: HTMLElement; ul: HTMLElement; toggle: HTMLButtonElement } {
  const li = el("li", "grp");
  li.dataset.screen = g.key;
  const head = el("div", "grp-head");
  const toggle = el("button", "grp-toggle");
  toggle.type = "button";
  toggle.append(el("span", "grp-chev", "›"));
  const text = el("span", "grp-text");
  text.append(el("span", "grp-name", `${g.name} (${g.items.length})`));
  if (g.context) text.append(el("span", "grp-ctx", g.context));
  toggle.append(text);
  const ul = el("ul", "grp-items");
  ul.id = `grp-${g.key.replace(/[^\w-]/g, "_")}`;
  toggle.setAttribute("aria-controls", ul.id);
  toggle.setAttribute("aria-expanded", String(!collapsed.has(g.key)));
  toggle.addEventListener("click", () => setGroupCollapsed(g.key, !collapsed.has(g.key)));
  head.append(toggle);
  if (g.screenId) {
    // Locating a screen is explicit: select it AND zoom. Navigating items only selects.
    const loc = el("button", "grp-locate");
    loc.type = "button";
    loc.innerHTML = LOCATE_ICON;
    loc.title = `Locate screen: ${g.name}`;
    loc.setAttribute("aria-label", `Locate screen ${g.name}`);
    loc.addEventListener("click", () => { setGroupCollapsed(g.key, false); send({ type: "ZOOM_TO_NODE", nodeId: g.screenId }); });
    head.append(loc);
  }
  ul.hidden = collapsed.has(g.key);
  li.append(head, ul);
  $("list").append(li);
  return { li, ul, toggle };
}

/** Keep the selected item visible: open its group if it was collapsed. */
function openGroupOf(nodeId: string) {
  const d = items.find((x) => x.nodeId === nodeId);
  if (d && collapsed.has(groupKeyOf(d))) setGroupCollapsed(groupKeyOf(d), false);
}

function renderRows(upTo: number) {
  const end = Math.min(upTo, visible.length);
  for (; renderedCount < end; renderedCount++) {
    const d = visible[renderedCount]!;
    // One screen chosen in the dropdown: a flat list. Collapsible groups only make sense across several screens.
    if (screenFilter !== "all") { $("list").append(rowEl(d)); continue; }
    const key = groupKeyOf(d);
    let ge = groupEls.get(key);
    if (!ge) { ge = makeGroupEl(groups.find((g) => g.key === key)!); groupEls.set(key, ge); }
    ge.ul.append(rowEl(d));
  }
}

/** Navigation can target an item beyond what has been rendered so far: render up to it synchronously. */
function ensureRendered(index: number) { renderRows(index + 1); armMore(renderToken); }

/**
 * Rows are built on demand: only what is near the viewport exists as DOM, however many items are loaded. All items stay in
 * memory (search, filters, counts, navigation and export use them); a sentinel at the end of the list builds the next
 * batch when it is scrolled close.
 */
let moreObserver: IntersectionObserver | undefined;
function armMore(token: number) {
  moreObserver?.disconnect();
  document.getElementById("list-more")?.remove();
  if (token !== renderToken || renderedCount >= visible.length || typeof IntersectionObserver === "undefined") {
    if (renderedCount < visible.length && token === renderToken) renderRows(visible.length); // no observer (very old host): fall back to rendering all
    return;
  }
  const s = el("li", "list-more hint", `Showing ${renderedCount.toLocaleString()} of ${visible.length.toLocaleString()} items · scroll for more`);
  s.id = "list-more";
  $("list").append(s);
  moreObserver = new IntersectionObserver((entries) => {
    if (token !== renderToken || !entries.some((e) => e.isIntersecting)) return;
    renderRows(renderedCount + RENDER_BATCH * 2);
    armMore(token);
  }, { rootMargin: "800px" });
  moreObserver.observe(s);
}

/**
 * An item opened from the canvas that the filters would hide is shown anyway, for as long as it stays selected. The
 * person's search, screen and status filters (and Skip approved) are left exactly as they were.
 */
let revealedId: string | null = null;

/** The one list rule: search, screen, status filter and Skip approved (the canvas uses the same status rule). */
const inList = (d: DiscoveredText): boolean =>
  d.nodeId === revealedId || ((!recentOnly || isRecent(d)) && ai.filterMatches(d) && itemVisible(d, filter, settings.skipApproved) && matchesQuery(d, query) && (screenFilter === "all" || groupKeyOf(d) === screenFilter));

function setSkipApproved(on: boolean) {
  const before = visible;
  settings = { ...settings, skipApproved: on };
  $<HTMLInputElement>("skip-reviewed").checked = on;
  send({ type: "SAVE_SETTINGS", settings }); // canvas markers and clusters follow
  renderList();
  reconcileSelection(before);
  markSelected();
}

/** Nothing to show: everything left is approved and hidden by Skip approved (a completion state), or the filters match nothing. */
function emptyList(): HTMLElement {
  const hiddenDone = settings.skipApproved && filter === "all" && items.some((d) => isReviewedState(d) && matchesQuery(d, query) && (screenFilter === "all" || groupKeyOf(d) === screenFilter));
  const li = el("li", "center done");
  if (!hiddenDone) { li.textContent = "No copy matches your filters."; return li; }
  li.append(el("b", "", "All visible items reviewed"), el("span", "hint", "You've completed the items currently included in your review."));
  const row = el("div", "done-actions");
  const all = el("button", "btn btn-secondary btn-sm", "Show all items");
  all.type = "button";
  all.addEventListener("click", () => setSkipApproved(false));
  const appr = el("button", "btn btn-secondary btn-sm", "Review approved changes");
  appr.type = "button";
  appr.addEventListener("click", () => setFilter("approved"));
  row.append(all, appr);
  li.append(row);
  return li;
}

/** After a status change or a Skip approved toggle: if the open item left the list, move to the next visible one. */
function reconcileSelection(prevOrder: DiscoveredText[] = visible) {
  const sel = selectedId;
  if (!sel || visible.some((d) => d.nodeId === sel)) return;
  const at = prevOrder.findIndex((d) => d.nodeId === sel);
  const after = new Set(prevOrder.slice(at + 1).map((p) => p.nodeId));
  const next = visible.find((d) => after.has(d.nodeId)) ?? visible[Math.max(0, Math.min(at, visible.length - 1))];
  if (next) { ensureRendered(visible.indexOf(next)); selectItem(next.nodeId, { focus: "none" }); }
  else { selectedId = null; renderEditor(undefined); markSelected(); }
}

/** Rows are built in batches per animation frame so large scans never block the UI. */
function renderList() {
  const token = ++renderToken;
  groups = buildGroups(items.filter(inList));
  visible = groups.flatMap((g) => g.items); // list order = group order, so arrow keys follow what is on screen
  groupEls.clear();
  const hadFocus = $("list").contains(document.activeElement); // search/filter rebuilds rows: don't lose the user's place
  rowEls.clear();
  renderedCount = 0;
  const ul = $("list");
  ul.replaceChildren();
  if (visible.length === 0) {
    ul.append(items.length === 0 ? el("li", "center", "No text layers found in this scope.") : emptyList());
    updateProgress();
    return;
  }
  const selIdx = visible.findIndex((d) => d.nodeId === selectedId);
  renderRows(Math.max(RENDER_BATCH, selIdx + 1));
  armMore(token);
  updateProgress();
  if (hadFocus) focusList();
}

function markSelected() {
  for (const b of $("list").querySelectorAll(".sel")) { b.classList.remove("sel"); b.removeAttribute("aria-current"); }
  const btn = selectedId ? rowEls.get(selectedId) : undefined;
  if (btn) {
    btn.classList.add("sel");
    btn.setAttribute("aria-current", "true");
    btn.scrollIntoView({ block: "nearest" }); // keyboard-focused item always stays visible
  }
}

function replaceItem(updated: DiscoveredText) {
  const i = items.findIndex((d) => d.nodeId === updated.nodeId);
  if (i >= 0) items[i] = updated;
  const vi = visible.findIndex((d) => d.nodeId === updated.nodeId);
  if (vi >= 0) visible[vi] = updated;
  const li = rowEls.get(updated.nodeId);
  if (li) fillRow(li, updated); // rows are refreshed in place: the list never reshuffles under the user's cursor
}

/* ───────────── selection + navigation ───────────── */

let emphTimer: ReturnType<typeof setTimeout> | undefined;
/** Larger ring on the canvas marker of the selected item (touches at most two markers). */
function emphasizeSoon(nodeId: string | null) {
  if (emphTimer) clearTimeout(emphTimer);
  emphTimer = setTimeout(() => send({ type: "MARKER_EMPHASIZE", nodeId }), 200);
}

let zoomTimer: ReturnType<typeof setTimeout> | undefined;
function zoomSoon(nodeId: string) {
  if (zoomTimer) clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => send({ type: "ZOOM_TO_NODE", nodeId, zoom: false, reveal: true }), ZOOM_DEBOUNCE_MS); // navigating selects the layer and, if needed, pans (never zooms) so it is not hidden under the plugin window
}

/** Focus the selected row (or the first one). Rows are the only focus targets in the list. */
function focusList() {
  const btn = (selectedId && rowEls.get(selectedId)) || $("list").querySelector<HTMLElement>(".crow");
  btn?.focus({ preventScroll: true });
  btn?.scrollIntoView({ block: "nearest" });
}

function focusEditor() {
  const ta = document.getElementById("proposed") as HTMLTextAreaElement | null;
  const d = selectedItem();
  if (!ta || !d || ta.disabled) return;
  // Start from the original copy so the writer edits instead of retyping. Nothing is saved
  // until they type: a proposal identical to the design is normalised to "no proposal".
  if (ta.value === "" && !isAppliedItem(d)) { ta.value = d.text; refreshDerived(); ta.focus({ preventScroll: true }); ta.select(); }
  else { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); }
}

function selectItem(nodeId: string, opts: { focus?: FocusTarget; zoom?: boolean } = {}) {
  const d = items.find((x) => x.nodeId === nodeId);
  if (!d) return;
  const same = nodeId === selectedId && renderedEditorId === nodeId;
  flushSave(); // auto-save the item we are leaving
  if (revealedId !== null && revealedId !== nodeId) revealedId = null; // the filters apply to it again at the next redraw
  selectedId = nodeId;
  if (!same) { // re-selecting the current item must not rebuild the editor under the user's cursor
    revertArmed = false;
    flattenChecked = false;
    renderEditor(d);
  }
  const vi = visible.findIndex((x) => x.nodeId === nodeId);
  if (vi >= 0) { ensureRendered(vi); openGroupOf(nodeId); }
  markSelected();
  updateProgress();
  saveUiStateSoon();
  if (!same && opts.zoom !== false && settings.followSelection) zoomSoon(nodeId);
  if (!same) emphasizeSoon(nodeId);
  if (opts.focus === "editor") focusEditor();
  else if (opts.focus === "list") focusList();
}

/** Hidden items are not in `visible`, so arrows and Tab skip them without extra logic. */
function moveBy(dir: 1 | -1, focus: FocusTarget) {
  const idx = visible.findIndex((d) => d.nodeId === selectedId);
  const n = stepIndex(visible.length, idx, dir);
  if (n === null) { toast(dir === 1 ? "Last item" : "First item"); return; }
  ensureRendered(n);
  selectItem(visible[n]!.nodeId, { focus });
}

/* ───────────── editing + auto-save ───────────── */

let pendingPatch: RecordPatch = {};
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function baseFor(nodeId: string): Shadow {
  const s = shadow.get(nodeId);
  if (s) return s;
  const r = items.find((x) => x.nodeId === nodeId)?.record;
  return { proposedCopy: r?.proposedCopy ?? "", status: r?.status ?? "not_reviewed", notes: r?.notes ?? "" };
}

function queueSave(p: RecordPatch, immediate = false) {
  if (!selectedId) return;
  pendingPatch = { ...pendingPatch, ...p };
  document.getElementById("save-indicator")?.replaceChildren(immediate ? "Saving…" : "Unsaved changes");
  if (saveTimer) clearTimeout(saveTimer);
  if (immediate) flushSave(); else saveTimer = setTimeout(flushSave, SAVE_DEBOUNCE_MS);
}

/** Footer indicator: shows the actual time of the last successful save of this item (the record's updatedAt). */
function setSaveIndicator(iso: string | undefined, node: HTMLElement | null = document.getElementById("save-indicator")) {
  if (!node) return;
  node.textContent = iso ? `✓ Saved at ${savedAt(iso)}` : "";
  node.title = iso ? `Last saved ${fullDate(iso)}` : "";
}

function flushSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!selectedId || Object.keys(pendingPatch).length === 0) return;
  const base = baseFor(selectedId);
  const prev: RecordPatch = {};
  if (pendingPatch.proposedCopy !== undefined && pendingPatch.proposedCopy !== base.proposedCopy) prev.proposedCopy = base.proposedCopy;
  if (pendingPatch.status !== undefined && pendingPatch.status !== base.status) prev.status = base.status;
  if (pendingPatch.notes !== undefined && pendingPatch.notes !== base.notes) prev.notes = base.notes;
  if (Object.keys(prev).length) undo.push({ nodeId: selectedId, prev });
  shadow.set(selectedId, { ...base, ...pendingPatch });
  document.getElementById("save-indicator")?.replaceChildren("Saving…");
  send({ type: "SAVE_RECORD", nodeId: selectedId, patch: pendingPatch });
  pendingPatch = {};
}

function undoLast() {
  flushSave(); // a just-typed burst should be the thing that gets undone
  const e = undo.pop();
  if (!e) { toast("Nothing to undo"); return; }
  const target = items.find((x) => x.nodeId === e.nodeId);
  if (!target) { toast("That layer is no longer in the list"); return; }
  shadow.set(e.nodeId, { ...baseFor(e.nodeId), ...e.prev }); // before selectItem so the editor/toolbar render the undone state
  selectItem(e.nodeId, { focus: "list" });
  send({ type: "SAVE_RECORD", nodeId: e.nodeId, patch: e.prev });
  toast(`Undid change to ${target.nodeName}`);
}

function setStatus(status: Exclude<RecordPatch["status"], undefined>) {
  const d = selectedItem();
  if (!d || readOnly) return;
  if (status === "proposed" && !(shadow.get(d.nodeId)?.proposedCopy ?? d.record?.proposedCopy)) { toast("Add a proposed change first"); return; }
  queueSave({ status }, true);
  const st = document.getElementById("status-select") as HTMLSelectElement | null;
  if (st) st.value = status;
  toast(`Marked ${REVIEW_LABEL[status]}`);
  refreshApply();
}

function toggleApprove() {
  const d = selectedItem();
  if (!d) return;
  const approved = (shadow.get(d.nodeId)?.status ?? d.record?.status) === "approved";
  setStatus(approved ? ((shadow.get(d.nodeId)?.proposedCopy ?? d.record?.proposedCopy) ? "proposed" : "not_reviewed") : "approved");
}

function approveAndNext() {
  setStatus("approved");
  moveBy(1, "editor");
}

/** Enter in the proposed-copy field: save, then put focus back on the same list row. */
function saveAndReturn() {
  flushSave();
  if ($("view-list").classList.contains("expanded")) toggleExpand(false);
  focusList();
  toast("Saved");
}

function leaveEditor() {
  flushSave(); // Esc keeps the draft: it is saved as the proposal, never discarded
  if ($("view-list").classList.contains("expanded")) toggleExpand(false);
  focusList();
}

function toggleExpand(force?: boolean) {
  const v = $("view-list");
  const on = force ?? !v.classList.contains("expanded");
  v.classList.toggle("expanded", on);
  const b = document.getElementById("expand-btn");
  if (b) { b.textContent = on ? "⤡" : "⤢"; b.setAttribute("aria-label", on ? "Collapse editor" : "Expand editor"); }
}

function field(label: string, node: HTMLElement) {
  const w = el("div");
  w.append(el("label", "label", label), node);
  return w;
}

function readonlyBox(text: string) {
  const t = el("textarea", "field compact");
  t.readOnly = true;
  t.tabIndex = -1; // reference copy: keep it out of the tab path so Tab goes editor → status
  t.rows = Math.min(3, Math.max(1, text.split("\n").length));
  t.value = text;
  t.setAttribute("aria-readonly", "true");
  return t;
}

function renderEditor(d: DiscoveredText | undefined) {
  const root = $("editor");
  root.replaceChildren();
  renderedEditorId = d?.nodeId ?? null;
  if (!d) { root.append(el("div", "ed-empty", hasScanned ? "Select an item to review its copy." : "Scan a frame to start reviewing microcopy.")); return; }
  const r = d.record;
  const body = el("div", "ed-body");

  const title = el("div", "ed-title");
  title.append(el("div", "h3", d.nodeName));
  const exp = el("button", "icon-btn", $("view-list").classList.contains("expanded") ? "⤡" : "⤢");
  exp.id = "expand-btn";
  exp.type = "button";
  exp.title = "Expand editor (narrow windows)";
  exp.setAttribute("aria-label", "Expand editor");
  exp.addEventListener("click", () => toggleExpand());
  title.append(exp);

  const counter = el("div", "counter");
  const mkNav = (label: string, aria: string, dir: 1 | -1) => {
    const b = el("button", "icon-btn", label);
    b.type = "button";
    b.title = aria;
    b.setAttribute("aria-label", aria);
    b.addEventListener("click", () => moveBy(dir, "editor"));
    return b;
  };
  const ctrText = el("span");
  ctrText.id = "item-counter";
  counter.append(mkNav("‹", "Previous item (Ctrl/⌘ Shift Enter)", -1), ctrText, mkNav("›", "Next item (Ctrl/⌘ Enter)", 1));
  body.append(title, counter, el("div", "detail-path", d.location.split(" › ").join(" / ")));

  const loc = el("button", "link", "◎ Locate layer");
  loc.type = "button";
  loc.addEventListener("click", () => send({ type: "ZOOM_TO_NODE", nodeId: d.nodeId }));
  body.append(loc);

  const conflictBox = el("div");
  conflictBox.id = "conflict-box";
  body.append(conflictBox);

  body.append(field("Original copy", readonlyBox(r?.originalCopy ?? d.text)));
  body.append(ai.block(d));

  const proposed = el("textarea", "field");
  proposed.id = "proposed";
  proposed.value = r?.proposedCopy ?? "";
  proposed.rows = 3;
  proposed.disabled = readOnly;
  proposed.setAttribute("aria-label", "Proposed copy");
  proposed.addEventListener("input", () => {
    const cur = selectedItem();
    if (!cur) return;
    queueSave({ proposedCopy: normalizeProposal(proposed.value, cur.text, isAppliedItem(cur)) });
    refreshDerived();
  });
  proposed.addEventListener("blur", flushSave);
  body.append(field("Proposed copy", proposed));
  const kh = el("div", "kbd-hint");
  kh.append("Enter: save & return · Shift + Enter: new line");
  body.append(kh);

  const diff = el("div", "diff");
  diff.id = "diff";
  body.append(field("Word-level diff", diff));

  const status = el("select", "field compact");
  status.id = "status-select";
  for (const v of ["not_reviewed", "proposed", "approved"] as const) { const o = el("option", "", REVIEW_LABEL[v]); o.value = v; status.append(o); }
  status.value = r?.status ?? "not_reviewed";
  status.disabled = readOnly;
  status.addEventListener("change", () => { queueSave({ status: status.value as Exclude<RecordPatch["status"], undefined> }, true); refreshApply(); });
  body.append(field("Review status", status));
  const facts = el("div", "status-facts hint");
  facts.id = "status-facts";
  facts.textContent = factsText(r);
  body.append(facts);

  const nd = el("details", "notes-d");
  if (r?.notes) nd.open = true;
  nd.append(el("summary", "", "Notes"));
  const notes = el("textarea", "field");
  notes.value = r?.notes ?? "";
  notes.rows = 3;
  notes.disabled = readOnly;
  notes.setAttribute("aria-label", "Notes");
  notes.addEventListener("input", () => queueSave({ notes: notes.value }));
  notes.addEventListener("blur", flushSave);
  nd.append(notes);
  body.append(nd);

  const pre = el("div");
  pre.id = "preflight";
  const box = el("div", "apply-box");
  box.id = "apply-box";
  const saved = el("div", "saved");
  saved.id = "save-indicator";
  saved.setAttribute("aria-live", "polite");
  setSaveIndicator(d.record?.updatedAt, saved);
  body.append(pre, box, saved);

  const bar = el("div", "ed-bar");
  bar.id = "ed-bar";
  root.append(body, bar);
  refreshDerived();
  renderConflict(d);
}

/** Updates diff + preflight from current inputs without touching the inputs themselves (keeps focus). */
function refreshDerived() {
  const d = selectedItem();
  const proposed = document.getElementById("proposed") as HTMLTextAreaElement | null;
  if (!d || !proposed) return;
  const p = proposed.value;

  // After Apply the design already shows the proposal, so compare against the pre-apply text.
  const from = isAppliedItem(d) && d.record!.revertCopy !== null ? d.record!.revertCopy! : d.text;
  const diff = $("diff");
  diff.replaceChildren();
  if (p === "") diff.append(el("span", "hint", "Enter proposed copy to compare."));
  else if (p === from) diff.append(el("span", "hint", "No change from the current design copy."));
  else for (const s of wordDiff(from, p)) {
    const n = s.op === "del" ? el("del") : s.op === "ins" ? el("ins") : el("span");
    n.textContent = s.text;
    diff.append(n);
  }

  const rows: { block: boolean; text: string }[] = [];
  const f = d.flags;
  if (f.locked) rows.push({ block: true, text: "Locked layer — unlock to edit" });
  if (f.missingFont) rows.push({ block: true, text: "Missing font — apply blocked" });
  if (f.boundToVariable) rows.push({ block: true, text: "Variable-bound text — review binding" });
  if (f.mixedFonts) rows.push({ block: false, text: "Mixed styles — review formatting" });
  if (f.hidden) rows.push({ block: false, text: "Hidden layer" });
  if (f.insideInstance) rows.push({ block: false, text: d.record?.component ? `Inside a component instance of ${componentLabel(d.record.component)}${d.record.component.remote ? " (library)" : ""}` : "Inside a component instance" });
  if (d.duplicateStamp) rows.push({ block: false, text: "This layer looks copied: another layer shares its review record. Open File health to keep or split the link" });
  if (p !== "" && p !== from) {
    const delta = p.length - from.length;
    rows.push({ block: false, text: `Length: ${from.length} → ${p.length} characters (${delta > 0 ? "+" : delta < 0 ? "−" : "±"}${Math.abs(delta)})` });
  }
  const pre = $("preflight");
  pre.replaceChildren();
  if (!rows.some((r) => r.block)) {
    const okLine = rows.find((r) => r.text.startsWith("Length"));
    const line = el("div", "preflight-ok");
    line.append(el("span", "ico info", "i"), el("span", "", `No blocking issues${okLine ? ` · ${okLine.text}` : ""}`));
    pre.append(line);
    const rest = rows.filter((r) => r !== okLine);
    if (rest.length) {
      const ul = el("ul", "checks");
      for (const r of rest) { const li = el("li"); li.append(el("span", "ico info", "i"), el("span", "", r.text)); ul.append(li); }
      pre.append(ul);
    }
  } else if (rows.length) {
    pre.append(el("div", "label", "Preflight checks"));
    const ul = el("ul", "checks");
    for (const r of rows) {
      const li = el("li");
      li.append(el("span", `ico ${r.block ? "block" : "info"}`, r.block ? "!" : "i"), el("span", "", r.text));
      ul.append(li);
    }
    pre.append(ul);
  }
  refreshApply();
}

/** Application and issues, plus a quiet provenance note when the record came from a CSV import. */
function factsText(r: ReviewRecord | undefined): string {
  const src = r?.proposalSource ? ` · Proposal source: ${r.proposalSource.kind === "rule" ? "Guideline rule" : "AI suggestion"}, accepted by ${r.proposalSource.acceptedBy || "a reviewer"}` : "";
  const base = r ? `Application: ${APPLICATION_LABEL[getApplicationState(r)]} · Issues: ${ISSUE_LABEL[getIssueState(r, { sync: r.syncState })]}` : "Application: Not applied · Issues: None";
  const at = r?.importedAt ? new Date(r.importedAt) : null;
  return (at && !Number.isNaN(at.getTime()) ? `${base} · Imported ${at.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : base) + src;
}

function syncStatusSelect(d: DiscoveredText) {
  const st = document.getElementById("status-select") as HTMLSelectElement | null;
  if (!st) return;
  const facts = document.getElementById("status-facts");
  if (facts) facts.textContent = factsText(d.record);
  st.value = d.record?.status ?? "not_reviewed";
  st.disabled = readOnly;
}

/** Sticky toolbar (navigate, approve, apply/revert) + the reasons/flatten/result area in the body. */
function refreshApply() {
  const d = selectedItem();
  const box = document.getElementById("apply-box");
  const bar = document.getElementById("ed-bar");
  const proposed = document.getElementById("proposed") as HTMLTextAreaElement | null;
  if (!d || !box || !bar || !proposed) return;
  const prevResult = box.querySelector(".result");
  box.replaceChildren();
  bar.replaceChildren();
  const isApplied = isAppliedItem(d);
  const saving = normalizeProposal(proposed.value, d.text, isApplied) !== (d.record?.proposedCopy ?? "");
  const plan = planApply(d, { flattenMixed: flattenChecked });

  const approved = (shadow.get(d.nodeId)?.status ?? d.record?.status) === "approved";
  const ap = el("button", "btn btn-secondary", approved ? "Approved ✓" : "Approve");
  ap.type = "button";
  ap.title = "Approve (Ctrl/⌘ Alt Enter approves and moves on)";
  ap.disabled = readOnly || isApplied;
  ap.setAttribute("aria-pressed", String(approved));
  ap.addEventListener("click", toggleApprove);
  const grow = el("span", "hint grow", "Saving a proposal does not change the Figma design.");

  if (d.flags.mixedFonts && !isApplied) {
    const lab = el("label", "check");
    const cb = el("input"); cb.type = "checkbox";
    cb.checked = flattenChecked;
    cb.addEventListener("change", () => { flattenChecked = cb.checked; refreshApply(); });
    lab.append(cb, el("span", "", "Apply anyway: formatting will be flattened to one style"));
    box.append(lab);
  }

  let main: HTMLButtonElement;
  const rev = canRevert(d.record, d.text);
  if (isApplied) {
    main = el("button", "btn btn-secondary", revertArmed ? "Confirm revert" : "Revert applied change");
    main.type = "button";
    main.disabled = readOnly || applying || !rev.ok;
    main.addEventListener("click", () => {
      if (!revertArmed) { revertArmed = true; refreshApply(); setTimeout(() => { if (revertArmed) { revertArmed = false; refreshApply(); } }, 4000); return; }
      revertArmed = false;
      applying = true;
      refreshApply();
      send({ type: "REVERT", nodeId: d.nodeId });
    });
    if (!rev.ok && rev.reason) box.append(el("div", "hint", rev.reason));
  } else {
    main = el("button", "btn btn-secondary", applying ? "Applying…" : "Apply to design");
    main.type = "button";
    main.disabled = readOnly || applying || saving || !plan.ready;
    main.addEventListener("click", () => {
      flushSave();
      applying = true;
      revertArmed = false;
      refreshApply();
      send({ type: "APPLY", nodeId: d.nodeId, flattenMixed: flattenChecked });
    });
    if (saving) box.append(el("div", "hint", "Saving your changes…"));
    else if (!plan.ready && (d.record?.proposedCopy ?? "") !== "") {
      const ul = el("ul", "reasons");
      for (const r of plan.reasons) ul.append(el("li", "", r));
      box.append(el("div", "hint", "Cannot apply yet:"), ul);
    }
  }
  const save = el("button", "btn btn-primary", "Save proposal & return");
  save.type = "button";
  save.title = "Save and return to the item list (Enter)";
  save.append(el("kbd", "", "Enter"));
  save.disabled = readOnly;
  save.addEventListener("click", saveAndReturn);
  const row1 = el("div", "bar-row btns");
  row1.append(save, ap, main); // the three buttons stay on one row; the explanation goes below, never between them
  const row2 = el("div", "bar-note");
  const esc = el("div", "kbd-hint");
  esc.append("Esc: return to list; keep draft");
  row2.append(grow, esc);
  bar.append(row1, row2);
  if (prevResult) box.append(prevResult);
}

function showSingleResult(mode: ApplyMode, r: ApplyResult) {
  const box = document.getElementById("apply-box");
  if (!box) return;
  box.querySelector(".result")?.remove();
  const ok = r.outcome === "applied";
  const res = el("div", `result ${ok ? "ok" : "bad"}`);
  res.append(el("strong", "", ok ? (mode === "revert" ? "Reverted to the previous copy." : "Applied to the design.") : r.outcome === "skipped" ? "Not applied." : "Apply failed."));
  const lines = [...r.reasons, ...r.notes];
  if (lines.length) { const ul = el("ul"); for (const l of lines) ul.append(el("li", "", l)); res.append(ul); }
  box.append(res);
}

function renderConflict(d: DiscoveredText) {
  const box = document.getElementById("conflict-box");
  if (!box) return;
  box.replaceChildren();
  const r = d.record;
  if (!r || r.syncState !== "conflict") return;
  const card = el("div", "card warn");
  card.style.margin = "0 0 8px";
  card.append(el("strong", "", "Design changed since review"), el("div", "", "The text in this layer has been modified in Figma since you reviewed it."));
  const grid = el("div");
  const line = (k: string, v: string) => { const p = el("div", "", ""); p.append(el("span", "hint", `${k}: `), document.createTextNode(v)); return p; };
  grid.append(line("Original", r.originalCopy), line("Proposed", r.proposedCopy === "" ? "(none)" : r.proposedCopy), line("In Figma (current)", d.text));
  card.append(grid);
  const act = (label: string, action: ConflictAction, cls: string) => {
    const b = el("button", `btn sm ${cls}`, label);
    b.type = "button";
    b.disabled = readOnly;
    b.addEventListener("click", () => send({ type: "RESOLVE_CONFLICT", nodeId: d.nodeId, action }));
    return b;
  };
  const row2 = el("div", "btn-row");
  row2.append(act("Keep proposal", "keep_proposal", "btn-primary"), act("Keep design", "keep_design", "btn-secondary"), act("Dismiss", "dismiss", "btn-ghost"));
  card.append(row2, el("div", "hint", "Keep proposal: retain proposal, recheck before apply. Keep design: update baseline, discard proposal. Dismiss: defer; exclude from apply."));
  box.append(card);
}

/* ───────────── Settings ───────────── */

/** Puts the saved settings into the form; also what Cancel does. */
function fillSettingsForm() {
  $<HTMLInputElement>("reviewer").value = settings.reviewerName;
  $<HTMLInputElement>("include-instances").checked = settings.includeInstanceText;
  $<HTMLInputElement>("auto-scan").checked = settings.autoScan;
  $<HTMLInputElement>("follow-selection").checked = settings.followSelection;
  $<HTMLInputElement>("canvas-select").checked = settings.canvasSelect;
  $<HTMLInputElement>("show-markers").checked = settings.showMarkers;
  $<HTMLInputElement>("backup-after-import").checked = settings.backupAfterImport;
  $<HTMLInputElement>("backup-on-close").checked = settings.backupOnClose;
  $<HTMLInputElement>("ai-endpoint").value = settings.aiEndpoint;
  $<HTMLSelectElement>("ai-mock-mode").value = settings.aiMockMode;
  $<HTMLInputElement>("ai-show-low").checked = settings.aiShowLow;
  $<HTMLSelectElement>("guidance-source").value = settings.guidanceSource;
  showSource(settings.guidanceSource);
  rules.render();
  setAiMode(settings.aiEndpoint !== "" ? "connected" : "demo");
  updateSwitches();
  updateDirty();
  $("settings-msg").textContent = "";
}

function openSettings() {
  flushSave();
  fillSettingsForm();
  show("settings");
}

/** From the import completion state: back to the Review list, showing only the records of the latest import (statuses unchanged). */
function showImportedChanges() {
  if (!lastImport) return;
  query = ""; $<HTMLInputElement>("search").value = ""; screenFilter = "all";
  recentOnly = true;
  filter = "all";
  if (settings.markerFilter !== "all") { settings = { ...settings, markerFilter: "all" }; send({ type: "SAVE_SETTINGS", settings }); }
  show("list");
  renderChips();
  renderList();
  const first = visible[0];
  if (first) selectItem(first.nodeId, { focus: "list" }); else { selectedId = null; renderEditor(undefined); }
}

function backToList() {
  show("list");
  renderList();
  markSelected();
  if (selectedId && renderedEditorId === null) selectItem(selectedId, { focus: "list" }); // rebuild the editor after an import changed stored values
  else focusList();
}

/* ───────────── 08 Batch confirmation ───────────── */

function openBatch() {
  flushSave();
  batchStage = "confirm";
  renderBatch();
  show("batch");
}

function renderBatch() {
  const root = $("view-batch");
  root.replaceChildren();
  const pad = el("div", "pad");
  const back = el("button", "link", "← Review");
  back.type = "button";
  back.disabled = batchStage === "running";
  back.addEventListener("click", backToList);
  pad.append(back);

  if (batchStage === "confirm") {
    const cands = items.filter(isBatchCandidate).map((d) => ({ d, plan: planApply(d) }));
    const ready = cands.filter((c) => c.plan.ready);
    const blocked = cands.filter((c) => !c.plan.ready);
    pad.append(el("h2", "h2", `Apply ${cands.length} approved change${cands.length === 1 ? "" : "s"}?`));
    pad.append(el("div", "counts", `${ready.length} ready · ${blocked.length} blocked`));
    const tbl = el("div", "tbl");
    for (const { d, plan } of ready.slice(0, 200)) {
      const row = el("div", "tbl-row");
      row.append(el("div", "name", d.nodeName), el("div", "from", d.text), el("div", "to", d.record?.proposedCopy ?? ""));
      for (const w of plan.warnings) row.append(el("div", "hint", w));
      tbl.append(row);
    }
    if (ready.length > 200) tbl.append(el("div", "hint", `+${ready.length - 200} more ready changes not listed.`));
    pad.append(tbl);
    if (blocked.length) {
      pad.append(el("div", "label", "Blocked (excluded)"));
      const t2 = el("div", "tbl");
      for (const { d, plan } of blocked) {
        const row = el("div", "tbl-row");
        row.append(el("div", "name", d.nodeName));
        const ul = el("ul", "reasons");
        for (const r of plan.reasons) ul.append(el("li", "", r));
        row.append(ul);
        t2.append(row);
      }
      pad.append(t2);
    }
    const go = el("button", "btn btn-primary", `Apply ${ready.length} ready change${ready.length === 1 ? "" : "s"}`);
    go.type = "button";
    go.style.cssText = "width:100%;margin-top:14px";
    go.disabled = ready.length === 0 || readOnly;
    go.addEventListener("click", () => {
      batchStage = "running";
      batchProgress = { done: 0, total: ready.length };
      applying = true;
      renderBatch();
      send({ type: "APPLY_BATCH", nodeIds: ready.map((c) => c.d.nodeId) });
    });
    const cancel = el("button", "btn btn-secondary", "Cancel");
    cancel.type = "button";
    cancel.style.cssText = "width:100%;margin-top:8px";
    cancel.addEventListener("click", backToList);
    pad.append(go, cancel, el("div", "hint", "Nothing changes in the design until you confirm."));
  } else if (batchStage === "running") {
    const c = el("div", "center");
    c.append(el("div", "spinner"), el("div", "", `Applying… ${batchProgress.done} of ${batchProgress.total}`));
    const bar = el("div", "progress"); const fill = el("div");
    fill.style.width = `${batchProgress.total ? Math.round((batchProgress.done / batchProgress.total) * 100) : 0}%`;
    bar.append(fill); c.append(bar);
    pad.append(c);
  } else {
    const sum = summarize(batchResults);
    pad.append(el("h2", "h2", "Apply complete"));
    pad.append(el("div", "counts", `${sum.applied} applied · ${sum.skipped} skipped · ${sum.failed} failed`));
    const tbl = el("div", "tbl");
    for (const r of batchResults) {
      if (r.outcome === "applied" && r.notes.length === 0) continue;
      const row = el("div", "tbl-row");
      row.append(el("div", "name", `${r.label} — ${r.outcome}`));
      const ul = el("ul", "reasons");
      for (const l of [...r.reasons, ...r.notes]) ul.append(el("li", "", l));
      row.append(ul);
      tbl.append(row);
    }
    pad.append(tbl);
    if (sum.applied) pad.append(el("div", "hint", "Applied changes can be reverted from each item."));
    const done = el("button", "btn btn-primary", "Done");
    done.type = "button";
    done.style.cssText = "width:100%;margin-top:14px";
    done.addEventListener("click", backToList);
    pad.append(done);
  }
  root.append(pad);
}

/* ───────────── help ───────────── */

function openHelp() {
  flushSave();
  show("help");
}

/* ───────────── keyboard ───────────── */

/**
 * Shortcuts live in the plugin iframe, so they only fire while the plugin has focus.
 * Plain keys are only used while the item list itself has focus (never in a text field),
 * so normal typing is never intercepted. Everything else needs Ctrl/⌘.
 */
function onKeyDown(e: KeyboardEvent) {
  if (e.isComposing) return; // IME composition: leave it alone
  const t = e.target;
  const mod = e.metaKey || e.ctrlKey;

  if ((view === "help" || view === "io" || view === "health") && e.key === "Escape") { e.preventDefault(); backToList(); return; }
  if (view === "help" && e.key === "?") { e.preventDefault(); backToList(); return; }
  if (view !== "list" || $("list-wrap").hidden) return;

  // Enter in the proposed-copy field saves and returns to the item; Shift+Enter keeps its native newline.
  if (e.key === "Enter" && !mod && !e.shiftKey && !e.altKey && t instanceof HTMLTextAreaElement && t.id === "proposed") {
    e.preventDefault();
    saveAndReturn();
    return;
  }
  if (mod && e.key === "Enter") {
    e.preventDefault();
    if (e.altKey) approveAndNext();
    else moveBy(e.shiftKey ? -1 : 1, "editor");
    return;
  }
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f") {
    e.preventDefault();
    const sInput = $<HTMLInputElement>("search");
    sInput.focus();
    sInput.select();
    return;
  }
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z" && !isField(t)) {
    e.preventDefault();
    undoLast();
    return;
  }

  if (e.key === "Escape") {
    if (t === $("search")) {
      e.preventDefault();
      if (query !== "") { $<HTMLInputElement>("search").value = ""; query = ""; renderList(); markSelected(); }
      else focusList();
    } else if (!(t instanceof HTMLElement && t.classList.contains("crow"))) {
      // From anywhere that is not a list row (editor fields, toolbar buttons, filters, bare page): back to the list, draft kept.
      e.preventDefault();
      leaveEditor();
    }
    return;
  }

  if (t === $("search")) {
    if (e.key === "ArrowDown" || e.key === "Enter") {
      e.preventDefault();
      const inView = visible.some((d) => d.nodeId === selectedId);
      if (!inView && visible[0]) selectItem(visible[0].nodeId, { focus: e.key === "Enter" ? "editor" : "list" });
      else if (e.key === "Enter") focusEditor();
      else focusList();
    }
    return;
  }
  if (isField(t) || mod || e.altKey) return; // never hijack typing or other chords

  // Plain keys act only on a list row (or the bare page). Buttons elsewhere keep native Enter/Space.
  const onRow = t instanceof HTMLElement && t.classList.contains("crow");
  if (!onRow && t !== document.body) return;
  switch (e.key) {
    case "ArrowDown": case "j": e.preventDefault(); moveBy(1, "list"); break;
    case "ArrowUp": case "k": e.preventDefault(); moveBy(-1, "list"); break;
    case "Home": e.preventDefault(); if (visible[0]) selectItem(visible[0].nodeId, { focus: "list" }); break;
    case "End": e.preventDefault(); if (visible.length) { ensureRendered(visible.length - 1); selectItem(visible[visible.length - 1]!.nodeId, { focus: "list" }); } break;
    case "F2": e.preventDefault(); focusEditor(); break;
    case "a": e.preventDefault(); setStatus("approved"); break;
    case "p": e.preventDefault(); setStatus("proposed"); break;
    case "n": e.preventDefault(); setStatus("not_reviewed"); break;
    case "/": e.preventDefault(); $<HTMLInputElement>("search").focus(); break;
    case "?": e.preventDefault(); openHelp(); break;
  }
}

/* ───────────── messages ───────────── */

function onMessage(m: SandboxToUi) {
  switch (m.type) {
    case "CONTEXT":
      gotContext = true;
      selectionCount = m.selectionCount;
      selectionNames = m.selectionNames;
      pageName = m.pageName;
      readOnly = m.readOnly;
      version = m.version;
      showVersion();
      send({ type: "AI_GET" });
      send({ type: "RULES_GET" });
      $("readonly-note").hidden = !m.readOnly;
      refreshControls();
      if (!hasScanned) showStart();
      maybeAutoScan();
      break;
    case "SELECTION_CHANGED":
      selectionCount = m.selectionCount;
      selectionNames = m.selectionNames;
      pageName = m.pageName;
      refreshControls();
      break;
    case "CANVAS_SELECTION":
      canvasSelected(m.nodeIds);
      break;
    case "CANVAS_ITEMS":
      canvasItems(m.items, m.pageName);
      break;
    case "SETTINGS":
      if (!gotSettings) filter = m.settings.markerFilter; // restore the last filter (it also drives the canvas dots)
      { const sourceChanged = gotSettings && settings.guidanceSource !== m.settings.guidanceSource; settings = m.settings; if (sourceChanged) { renderOverview(); ai.renderBar(); onAiChanged([]); } } // wording follows the source
      gotSettings = true;
      $<HTMLInputElement>("skip-reviewed").checked = settings.skipApproved;
      if (view === "settings") { $("settings-msg").textContent = "Settings saved."; updateDirty(); }
      maybeAutoScan();
      break;
    case "UI_STATE":
      uiState = m.state;
      gotUiState = true;
      applySplit(uiState.colSplit);
      maybeAutoScan();
      break;
    case "SCAN_PROGRESS":
      if (scanning) {
        armScanTimer();
        const n = (v: number) => v.toLocaleString();
        // No percentage while the total is unknown (finding); a real one once the layers are being read.
        const where = scanLabel ? ` in ${scanLabel}` : "";
        const msg = m.phase === "finding" ? `Finding text layers${where}… ${n(m.found ?? 0)} found` : `Reading text layers${where}… ${n(m.done)} of ${n(m.total)}`;
        centerState(msg, { spinner: true, ...(m.phase === "finding" ? {} : { progress: m.total ? m.done / m.total : 0 }), action: ["Cancel", () => send({ type: "CANCEL_SCAN" })] });
      }
      break;
    case "SCAN_SCOPE":
      if (scanning) {
        scanLabel = m.label;
        armScanTimer();
        centerState(m.fellBack ? `Nothing to review in the selection. Scanning ${m.label}…` : `Scanning ${m.label}…`, { spinner: true, action: ["Cancel", () => send({ type: "CANCEL_SCAN" })] });
      }
      break;
    case "SCAN_CHUNK":
      if (scanning) { scanBuffer.push(...m.items); armScanTimer(); }
      break;
    case "SCAN_CANCELLED":
      endScan();
      if (hasScanned) setState(null); else centerState("Scan cancelled. Select layers or scan the current page to get started.");
      break;
    case "SCAN_COMPLETE": {
      endScan();
      const before = new Set(items.map((d) => d.nodeId)); // for "new since last scan"; review records themselves are never replaced by a scan
      const wasScanned = hasScanned;
      hasScanned = true;
      $("rv-title").textContent = m.pageName;
      toolsPop(false);
      const arrived = scanBuffer.concat(m.items);
      scanBuffer = [];
      if (m.cancelled && arrived.length === 0) { // cancelled before anything was read: keep what was listed before
        hasScanned = wasScanned;
        if (wasScanned) setState(null); else centerState("Scan cancelled. Select layers or scan the current page to get started.");
        break;
      }
      items = arrived;
      const received = items.length;
      shadow.clear(); // records were just re-read from the file
      undo.clear();
      renderedEditorId = null; // items were replaced: force the editor to rebuild
      const notes: HTMLElement[] = [];
      if (received !== m.total) notes.push(banner("error", `Only ${received.toLocaleString()} of ${m.total.toLocaleString()} text layers arrived. Scan again before exporting.`));
      if (m.fellBack) notes.push(banner("info", "Nothing to review in the selection, so the current page was scanned. Choose Selection to limit a scan to what you select."));
      if (m.truncated) notes.push(banner("warn", `Stopped at the safety limit of ${m.total.toLocaleString()} listed layers; this scope has more (${m.candidates.toLocaleString()} found). Narrow the selection to review the rest.`));
      if (m.cancelled) notes.push(banner("warn", `Scan cancelled: showing the ${m.total.toLocaleString()} layers read so far (${m.candidates.toLocaleString()} found). Scan again to list everything.`));
      if (m.skipped) notes.push(banner("warn", `${m.skipped} layer${m.skipped === 1 ? "" : "s"} could not be read and ${m.skipped === 1 ? "was" : "were"} skipped.`));
      if (m.instanceTextExcluded) notes.push(banner("warn", `${m.instanceTextExcluded} text layer${m.instanceTextExcluded === 1 ? "" : "s"} inside component instances hidden. Turn on “Include instance text” in Settings to see them.`));
      if (wasScanned && before.size > 0) {
        const fresh = items.filter((d) => !before.has(d.nodeId)).length;
        if (fresh > 0) notes.push(banner("info", `${fresh} new text layer${fresh === 1 ? "" : "s"} since your last scan.`));
      }
      $("notes").replaceChildren(...notes);
      setState(null);
      if (items.length === 0) {
        const why = m.instanceTextExcluded
          ? ` ${m.instanceTextExcluded} text layer${m.instanceTextExcluded === 1 ? " is" : "s are"} inside component instances. Turn on “Include instance text” in Settings, then scan again.`
          : m.skipped ? ` ${m.skipped} layer${m.skipped === 1 ? "" : "s"} could not be read.` : "";
        centerState(`No text layers found in this scope.${why}`);
        renderEditor(undefined);
        break;
      }
      // Resume where the reviewer left off, else start at the top. Never moves the canvas on open.
      const want = pendingFocus;
      pendingFocus = null;
      const resume = (want ? items.find((d) => d.nodeId === want) : undefined) ?? items.find((d) => d.nodeId === uiState.lastNodeId) ?? items[0]!;
      selectedId = resume.nodeId;
      renderList();
      selectItem(resume.nodeId, { focus: "list", zoom: false });
      break;
    }
    case "HANDOFF_STATE":
      io.handoffState(m.fileKey, m.source, m.exports, m.error);
      break;
    case "LAST_IMPORT":
      lastImport = m.lastImport;
      if (!lastImport) recentOnly = false;
      if (items.length > 0 && hasScanned) { renderChips(); if (view === "list" && !$("list-wrap").hidden) renderList(); } else updateRecentUi();
      break;
    case "HISTORY":
      history = m.entries;
      historyPage = m.currentPage;
      renderOverview();
      break;
    case "AI_DATA":
      ai.onData(m);
      break;
    case "RULES_DATA":
      rules.onData(m);
      break;
    case "RULES_IMPACT":
      rules.onImpact(m);
      break;
    case "MARKERS_STATE":
      $("marker-msg").textContent = m.error
        ? `Indicators could not be updated: ${m.error}`
        : !m.enabled ? "" : [
          m.shown === 0 ? "No indicators on this page yet." : `${m.shown} indicator${m.shown === 1 ? "" : "s"} on this page${m.attention ? ` · ${m.attention} need attention` : ""}`,
          m.filteredOut ? `${m.filteredOut} hidden by the “${FILTER_DEFS.find(([f]) => f === m.filter)?.[1] ?? m.filter}” filter or Skip approved (choose All items and turn Skip approved off to show every status)` : "",
          m.ai ? `${m.ai} suggestion marker${m.ai === 1 ? "" : "s"}` : "",
          m.unplaced ? `${m.unplaced} on hidden layers` : "",
          m.capped ? `${m.capped.toLocaleString()} more reviewed layers have no indicator (canvas limit reached; use filters or Skip approved)` : "",
        ].filter(Boolean).join(" · ");
      break;
    case "MARKER_SELECTED":
      closeClusterPop();
      openFromCanvas(m.nodeId);
      break;
    case "CLUSTER_SELECTED":
      showClusterPop(m.members);
      break;
    case "HEALTH_RESULT": {
      health.result(m.report, m.corruptKeys);
      const miss = m.report.missing.length, dup = m.report.duplicates.length;
      $("health-sub").textContent = miss + dup === 0
        ? `All ${m.report.linked} reviewed layer${m.report.linked === 1 ? "" : "s"} linked`
        : [miss ? `${miss} missing` : "", dup ? `${dup} copied reference${dup === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ");
      $("health-card").classList.toggle("issues", miss + dup > 0);
      break;
    }
    case "HEALTH_ACTION":
      health.action(m.action, m.recordId, m.ok, m.message);
      if (m.ok) $("health-sub").textContent = "Changed: check again to refresh";
      break;
    case "SELECTED":
      toast(m.count === 0 ? "None of the listed layers are on this page." : `Selected ${m.count} layer${m.count === 1 ? "" : "s"}${m.otherPages ? ` (${m.otherPages} on other pages skipped)` : ""}.`);
      break;
    case "IMPORT_DONE": {
      for (const it of m.items) { replaceItem(it); shadow.delete(it.nodeId); }
      renderChips(); // the Recently imported count follows the records just written
      renderedEditorId = null; // stored values changed under the editor: rebuild it from the saved record on return
      io.done(m.items.length, m.failed);
      break;
    }
    case "BATCH_PROGRESS":
      batchProgress = { done: m.done, total: m.total };
      if (view === "batch" && batchStage === "running") renderBatch();
      break;
    case "APPLY_RESULTS": {
      applying = false;
      for (const r of m.results) if (r.item) replaceItem(r.item);
      for (const r of m.results) if (r.item) shadow.delete(r.nodeId); // applied records are now the source of truth
      if (m.mode === "batch") {
        batchResults = m.results;
        batchStage = "results";
        updateProgress();
        if (view === "batch") renderBatch();
      } else {
        const r = m.results[0];
        const d = selectedItem();
        updateProgress();
        if (r && d && view === "list") {
          syncStatusSelect(d);
          renderConflict(d);
          const proposed = document.getElementById("proposed") as HTMLTextAreaElement | null;
          if (proposed && d.record && document.activeElement !== proposed && Object.keys(pendingPatch).length === 0) proposed.value = d.record.proposedCopy;
          refreshDerived();
          showSingleResult(m.mode, r);
        }
      }
      break;
    }
    case "SYNC_UPDATE": {
      if (!hasScanned || scanning) break;
      const before = visible;
      let n = 0, moved = false;
      for (const it of m.changed) {
        const old = items.find((d) => d.nodeId === it.nodeId);
        if (!old || JSON.stringify({ ...old, removed: undefined }) === JSON.stringify(it)) continue; // nothing new (our own save echoing back)
        const wasListed = visible.some((d) => d.nodeId === it.nodeId);
        replaceItem(it);
        n++;
        if (wasListed !== inList(it)) moved = true; // e.g. an approved item whose layer changed now needs attention
        if (it.nodeId === selectedId && view === "list") { renderConflict(it); syncStatusSelect(it); refreshDerived(); }
      }
      for (const id of m.removed) { const d = items.find((x) => x.nodeId === id); if (d && !d.removed) { replaceItem({ ...d, removed: true }); n++; } }
      const fresh = m.added.filter((it) => !items.some((d) => d.nodeId === it.nodeId));
      if (fresh.length > 0) { items.push(...fresh); }
      if (fresh.length > 0 || m.removed.length > 0 || n > 0) {
        if (moved || fresh.length > 0) { if (view === "list" && !$("list-wrap").hidden) { renderList(); reconcileSelection(before); } }
        updateProgress();
      }
      if (m.overflow) toast("Many layers changed in Figma. Scan again to refresh the whole list.");
      else if (fresh.length > 0) toast(`${fresh.length} new text layer${fresh.length === 1 ? "" : "s"} added to the list`);
      else if (m.removed.length > 0) toast(`${m.removed.length} layer${m.removed.length === 1 ? "" : "s"} deleted in Figma`);
      break;
    }
    case "RECORD_SAVED": {
      const before = visible;
      const wasListed = visible.some((d) => d.nodeId === m.item.nodeId);
      replaceItem(m.item);
      if (view === "list" && !$("list-wrap").hidden && wasListed !== inList(m.item)) {
        renderList(); // its status moved it out of (or into) the list: Skip approved / filter
        reconcileSelection(before);
      }
      updateProgress();
      if (m.item.nodeId === selectedId && view === "list") {
        setSaveIndicator(m.item.record?.updatedAt);
        renderConflict(m.item);
        // Resolving a conflict or undoing can change stored values: sync inputs unless the user is typing.
        const proposed = document.getElementById("proposed") as HTMLTextAreaElement | null;
        const notesEl = document.querySelector("#editor details textarea") as HTMLTextAreaElement | null;
        const idle = Object.keys(pendingPatch).length === 0;
        if (proposed && idle && document.activeElement !== proposed) proposed.value = m.item.record?.proposedCopy ?? "";
        if (notesEl && idle && document.activeElement !== notesEl) notesEl.value = m.item.record?.notes ?? "";
        syncStatusSelect(m.item);
        refreshDerived();
      }
      break;
    }
    case "NODE_NOT_FOUND":
      toast("That layer no longer exists in the file.");
      document.getElementById("save-indicator")?.replaceChildren("This layer no longer exists, so nothing was saved.");
      break;
    case "ERROR":
      if (m.context?.startsWith("RULES_")) { rules.failed(m.message); toast(m.message); break; }
      if (m.context?.startsWith("AI_")) { toast(m.message); break; } // AI storage problems never disturb the review screen
      endScan();
      if (applying) {
        applying = false;
        if (view === "batch") { batchStage = "results"; batchResults = [{ nodeId: "", label: "Apply", outcome: "failed", reasons: [m.message], notes: [] }]; renderBatch(); break; }
        if (view === "list" && selectedId) { refreshApply(); showSingleResult("apply", { nodeId: "", label: "", outcome: "failed", reasons: [m.message], notes: [] }); break; }
      }
      if (view === "settings") { $("settings-msg").textContent = m.message; break; }
      if (view === "health") { health.failed(); toast(m.message); break; }
      if (view === "io") { io.failed(m.message); break; }
      if (m.context === "scan" || m.context === "SCAN") { centerState(m.message, { action: ["Retry", startScan] }); break; }
      if (view === "list" && !$("list-wrap").hidden) {
        // A failed save must not blow away the whole review screen.
        toast("Something went wrong. See the note under the editor.");
        document.getElementById("save-indicator")?.replaceChildren(m.message);
        break;
      }
      centerState(m.message);
      break;
  }
}

document.addEventListener("change", (e) => {
  const t = e.target;
  if (t instanceof HTMLSelectElement && t.classList.contains("scope-select")) setScope(t.value as ScanMode);
});
document.addEventListener("click", (e) => {
  if ((e.target as HTMLElement | null)?.closest(".scan-go")) startScan();
});
/** Closing: offer a CSV backup first (only when there is something to lose). Figma's own window close cannot be intercepted by a plugin. */
const closeDlg = $("close-dlg");
function requestClose() {
  if (items.length === 0) { send({ type: "CLOSE" }); return; }
  $("close-text").textContent = "Your review work is saved in this Figma file, but we recommend downloading a CSV backup in case changes are lost.";
  ($("close-download") as HTMLButtonElement).textContent = "Download CSV";
  closeDlg.hidden = false;
  $("close-download").focus();
}
const io = initIo({
  getItems: () => items,
  getVisible: () => visible,
  filterLabel: () => (FILTER_DEFS.find(([f]) => f === filter)?.[1] ?? filter) + (settings.skipApproved && filter === "all" ? ", approved hidden" : ""),
  isReadOnly: () => readOnly,
  pageLabel: () => items[0]?.pageName ?? "",
  sendImport: (rows, batch) => send({ type: "IMPORT_RECORDS", rows, batch }),
  back: () => backToList(),
  showImported: () => showImportedChanges(),
  afterImport: () => { if (settings.backupAfterImport) io.backup(); },
  select: (nodeId) => send({ type: "ZOOM_TO_NODE", nodeId, zoom: false, reveal: true }),
  locate: (nodeId) => send({ type: "ZOOM_TO_NODE", nodeId }),
  toast,
  handoff: {
    get: () => send({ type: "HANDOFF_GET" }),
    setFile: (link) => send({ type: "HANDOFF_SET_FILE", link }),
    record: (entry) => send({ type: "HANDOFF_RECORD", entry }),
    reviewer: () => settings.reviewerName,
  },
});
const health = initHealth({
  isReadOnly: () => readOnly,
  checkFile: () => send({ type: "HEALTH_CHECK" }),
  locate: (nodeId) => send({ type: "ZOOM_TO_NODE", nodeId }),
  relink: (recordId, nodeId) => send({ type: "RELINK", recordId, nodeId }),
  keepStamp: (recordId, nodeId) => send({ type: "KEEP_STAMP", recordId, nodeId }),
  forget: (recordId) => send({ type: "FORGET_RECORD", recordId }),
  toast,
});
// ↻ re-reads the list from the file (new, edited and moved layers) and realigns the canvas indicators.
$("marker-refresh").addEventListener("click", () => {
  if (hasScanned && !scanning && !readOnly) startScan();
  else send({ type: "MARKERS_SYNC" });
});
$("back-overview").addEventListener("click", () => { if (!scanning) showStart(); });
function toolsPop(open?: boolean) {
  const pop = $("tools-pop");
  const on = open ?? pop.hidden;
  pop.hidden = !on;
  $("tools-btn").setAttribute("aria-expanded", String(on));
}
$("tools-btn").addEventListener("click", (e) => { e.stopPropagation(); toolsPop(); });
document.addEventListener("click", (e) => { if (!$("tools-pop").hidden && !(e.target as Element).closest("#tools-pop")) toolsPop(false); });
$("tools-pop").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); toolsPop(false); $("tools-btn").focus(); } });
$<HTMLSelectElement>("screen-select").addEventListener("change", (e) => {
  screenFilter = (e.target as HTMLSelectElement).value;
  renderList();
  if (screenFilter === "all") { markSelected(); return; }
  // The chosen screen IS the context: select it on the canvas and zoom to it, and keep the editor on an item from it.
  const screenId = items.find((d) => groupKeyOf(d) === screenFilter)?.screenId;
  if (screenId) send({ type: "ZOOM_TO_NODE", nodeId: screenId });
  if (!visible.some((d) => d.nodeId === selectedId) && visible[0]) selectItem(visible[0].nodeId, { focus: "none", zoom: false });
  else markSelected();
});
$<HTMLSelectElement>("filter-select").addEventListener("change", (e) => {
  const v = (e.target as HTMLSelectElement).value;
  if (v === "ai" || v === "rule" || v === "aionly") {
    if (filter !== "all") setFilter("all");
    // Suggestions elsewhere in the file must not look like "nothing happens": leave a screen that has none.
    if (screenFilter !== "all" && !items.some((d) => groupKeyOf(d) === screenFilter && ai.view(d) === "suggestion") && items.some((d) => ai.view(d) === "suggestion")) { screenFilter = "all"; toast("Showing all screens: this screen has no suggestions"); }
    ai.setAiFilter(v === "ai" ? "any" : v === "rule" ? "rule" : "ai");
    renderChips(); renderList();
    return;
  }
  ai.setAiOnly(false);
  setFilter(v as Filter);
});
$("filter-btn").addEventListener("click", (e) => { e.stopPropagation(); filterPop(); });
document.addEventListener("click", (e) => { if (!$("filter-pop").hidden && !(e.target as Element).closest("#filter-pop")) filterPop(false); });
$("filter-pop").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); filterPop(false); $("filter-btn").focus(); } });
$<HTMLInputElement>("recent-only").addEventListener("change", (e) => setRecentOnly((e.target as HTMLInputElement).checked));
$("filter-reset").addEventListener("click", () => { recentOnly = false; if (ai.aiOnly) ai.setAiOnly(false); if (filter !== "all") setFilter("all"); else { renderChips(); renderList(); } markSelected(); });
/** A legend row: the name in bold, its meaning under it. */
function legendText(name: string, meaning: string): HTMLElement { const t = el("span", "legend-t"); t.append(el("b", "", name), el("span", "hint", meaning)); return t; }
$("marker-legend").replaceChildren(...MARKER_KINDS.map((k) => {
  const s = el("span");
  const dot = el("i");
  dot.style.background = MARKER_COLOR[k].hex;
  s.append(dot, legendText(MARKER_LABEL[k], MARKER_MEANING[k]));
  return s;
}));
{
  const s = el("span");
  const dot = el("i");
  dot.style.background = "linear-gradient(135deg, #8b5cf6, #f97316)";
  dot.style.borderRadius = "3px"; // the canvas marker is a rounded square, unlike the round status dots
  s.append(dot, legendText(AI_MARKER_LABEL, "Draft guidance, not a review status."));
  $("marker-legend").append(s);
}
// One color source: the pills in the list use the same hues as the canvas dots and the legend.
for (const k of MARKER_KINDS) document.documentElement.style.setProperty(`--mk-${k}`, MARKER_COLOR[k].hex);
$("indicator-settings").addEventListener("click", () => { if (!applying) openSettings(); });
$("health-check").addEventListener("click", () => { $("health-sub").textContent = "Checking…"; send({ type: "HEALTH_CHECK" }); });
$("health-open").addEventListener("click", () => { flushSave(); show("health"); health.open(); });
document.querySelectorAll<HTMLElement>(".topnav-tab").forEach((b) => b.addEventListener("click", () => {
  if (applying) return; // never navigate away from a running apply
  switch (b.dataset.tab) {
    case "review": if (view !== "list") backToList(); break;
    case "io": flushSave(); io.open(); show("io"); break;
    case "settings": openSettings(); break;
    case "help": openHelp(); break;
  }
}));
$("apply-approved").addEventListener("click", openBatch);
/** The settings as the form currently shows them. */
function formSettings(): Settings {
  return {
    ...settings,
    reviewerName: $<HTMLInputElement>("reviewer").value,
    includeInstanceText: $<HTMLInputElement>("include-instances").checked,
    autoScan: $<HTMLInputElement>("auto-scan").checked,
    followSelection: $<HTMLInputElement>("follow-selection").checked,
    canvasSelect: $<HTMLInputElement>("canvas-select").checked,
    showMarkers: $<HTMLInputElement>("show-markers").checked,
    backupAfterImport: $<HTMLInputElement>("backup-after-import").checked,
    backupOnClose: $<HTMLInputElement>("backup-on-close").checked,
    aiEndpoint: aiMode === "connected" ? sanitizeEndpoint($<HTMLInputElement>("ai-endpoint").value) : "",
    aiMockMode: sanitizeMockMode($<HTMLSelectElement>("ai-mock-mode").value),
    aiShowLow: $<HTMLInputElement>("ai-show-low").checked,
    guidanceSource: sanitizeSource($<HTMLSelectElement>("guidance-source").value),
  };
}
let aiMode: "demo" | "connected" = "demo";
function setAiMode(m: "demo" | "connected") {
  aiMode = m;
  document.querySelectorAll<HTMLElement>(".seg-btn").forEach((b) => { const on = b.dataset.mode === m; b.classList.toggle("on", on); b.setAttribute("aria-checked", String(on)); });
  $("ai-url-row").hidden = m !== "connected";
  $("ai-mock-row").hidden = m !== "demo";
  $("ai-mode-pill").textContent = m === "demo" ? "Demo mode" : "Connected";
  $("ai-mode-hint").textContent = m === "demo" ? "Using simulated responses. No live AI connection." : "Suggestions come from the service URL below. Open Connection & test settings to set it.";
  if (m === "connected") ($("ai-conn") as HTMLDetailsElement).open = true;
}
function updateSwitches() { document.querySelectorAll<HTMLInputElement>("input.switch").forEach((i) => { const t = i.nextElementSibling; if (t) t.textContent = i.checked ? "On" : "Off"; }); }
function updateDirty() {
  const f = formSettings();
  $("set-dirty").hidden = JSON.stringify(f) === JSON.stringify(settings); // formSettings() spreads settings first, so key order matches
}
$("save-settings").addEventListener("click", () => {
  if (aiMode === "connected" && sanitizeEndpoint($<HTMLInputElement>("ai-endpoint").value) === "") { $("settings-msg").textContent = "Enter an https service URL, or choose Demo."; return; }
  send({ type: "SAVE_SETTINGS", settings: formSettings() });
});
$("cancel-settings").addEventListener("click", () => { fillSettingsForm(); $("settings-msg").textContent = ""; });
$("view-settings").addEventListener("input", () => { updateSwitches(); updateDirty(); });
$("view-settings").addEventListener("change", () => { updateSwitches(); updateDirty(); });
document.querySelectorAll<HTMLButtonElement>(".seg-btn").forEach((b) => b.addEventListener("click", () => { setAiMode(b.dataset.mode === "connected" ? "connected" : "demo"); updateDirty(); }));
document.querySelectorAll<HTMLButtonElement>(".set-nav-btn").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll<HTMLElement>(".set-nav-btn").forEach((x) => { const on = x === b; x.classList.toggle("on", on); if (on) x.setAttribute("aria-current", "true"); else x.removeAttribute("aria-current"); });
  document.querySelectorAll<HTMLElement>(".set-sec").forEach((sec) => { sec.hidden = sec.dataset.sec !== b.dataset.sec; });
  $("settings-msg").textContent = "";
}));
$("about-indicators").addEventListener("click", () => show("help"));
$<HTMLSelectElement>("ai-mock-mode").replaceChildren(...MOCK_MODES.map((m) => { const o = el("option", "", MOCK_MODE_LABEL[m]); o.value = m; return o; }));
$("ai-clear").addEventListener("click", () => { ai.cancel(); ai.clear(); toast("Stored suggestions cleared. Review statuses are unchanged."); });
function showSource(v: string) { $("rules-panel").hidden = v === "service"; $("ai-service-panel").hidden = v === "rules"; $("source-both-note").hidden = v !== "both"; }
$<HTMLSelectElement>("guidance-source").addEventListener("change", (e) => showSource((e.target as HTMLSelectElement).value));
$<HTMLInputElement>("search").addEventListener("input", (e) => { query = (e.target as HTMLInputElement).value.trim(); renderList(); markSelected(); });
$<HTMLInputElement>("skip-reviewed").addEventListener("change", (e) => setSkipApproved((e.target as HTMLInputElement).checked));
document.addEventListener("keydown", onKeyDown, true); // capture: run before any control handles the key

// Footer stamp: version + current window size, so "is my build loaded / why is the layout stacked?" is answerable at a glance.
function showVersion() {
  $("version").textContent = `${version ? `v${version} · ` : ""}${window.innerWidth}×${window.innerHeight}`;
  $("nav-version").textContent = version ? `v${version}` : "";
  $("about-version").textContent = version ? `v${version}` : "";
  $("adv-version").textContent = version ? `v${version}` : "";
  $("adv-size").textContent = `${window.innerWidth}×${window.innerHeight}`;
}
new ResizeObserver(showVersion).observe(document.documentElement);

/* ───────────── resizable column divider + width-driven filter layout ───────────── */
function applySplit(pct: number, persist = false) {
  const view = $("view-list");
  const w = view.clientWidth;
  const clamped = clampSplit(pct, w);
  view.style.setProperty("--col-left", `${clamped}%`);
  const div = $("col-divider");
  div.setAttribute("aria-valuenow", String(Math.round(clamped)));
  div.setAttribute("aria-valuemin", String(Math.ceil(clampSplit(0, w))));
  div.setAttribute("aria-valuemax", String(Math.floor(clampSplit(100, w))));
  if (persist) { uiState = { ...uiState, colSplit: Math.round(clamped * 10) / 10 }; saveUiStateSoon(); }
  return clamped;
}
{
  const div = $("col-divider");
  const view = $("view-list");
  let dragging = false;
  const current = () => parseFloat(view.style.getPropertyValue("--col-left")) || uiState.colSplit || SPLIT.default;
  const pctAt = (clientX: number) => { const r = view.getBoundingClientRect(); return ((clientX - r.left) / r.width) * 100; };
  // preventDefault keeps focus where it was (e.g. in the editor) while dragging.
  div.addEventListener("mousedown", (e) => e.preventDefault());
  div.addEventListener("pointerdown", (e) => {
    dragging = true;
    div.setPointerCapture(e.pointerId);
    div.classList.add("dragging");
    document.body.classList.add("col-dragging");
    e.preventDefault();
  });
  div.addEventListener("pointermove", (e) => { if (dragging) applySplit(pctAt(e.clientX)); });
  const end = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    div.classList.remove("dragging");
    document.body.classList.remove("col-dragging");
    if (div.hasPointerCapture(e.pointerId)) div.releasePointerCapture(e.pointerId);
    applySplit(pctAt(e.clientX), true);
  };
  div.addEventListener("pointerup", end);
  div.addEventListener("pointercancel", end);
  div.addEventListener("dblclick", () => applySplit(SPLIT.default, true));
  div.addEventListener("keydown", (e) => {
    const step = e.shiftKey ? SPLIT.keyStepBig : SPLIT.keyStep;
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = current() - step;
    else if (e.key === "ArrowRight") next = current() + step;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = 100;
    else if (e.key === "Enter") next = SPLIT.default;
    if (next === null) return;
    e.preventDefault();
    applySplit(next, true);
  });
  // Window resize: keep both columns usable (does not change the stored preference).
  new ResizeObserver(() => applySplit(uiState.colSplit)).observe(view);
}

/* ───────────── window resize grips (pattern from Design System Buddy) ───────────── */
{
  let mode: "x" | "y" | "xy" | null = null;
  let raf: number | null = null;
  let pending: { w: number; h: number } | null = null;
  const resize = (w: number, h: number, persist: boolean) => send({ type: "RESIZE_UI", w, h, persist });
  // Header presets + minimize (ported from Design System Buddy). The active preset is tracked by
  // intent, not by reading innerWidth: the plugin iframe has no reliable resize event.
  const presets = UI.presets;
  type PresetKey = keyof typeof presets;
  const matchPreset = (w: number, h: number): PresetKey | null => {
    for (const k of Object.keys(presets) as PresetKey[]) {
      if (Math.abs(presets[k].w - w) <= 2 && Math.abs(presets[k].h - h) <= 2) return k;
    }
    return null;
  };
  let activePreset: PresetKey | null = matchPreset(window.innerWidth, window.innerHeight);
  const markSizes = () => document.querySelectorAll<HTMLElement>(".size-btn").forEach((b) => b.classList.toggle("active", b.dataset.size === activePreset));
  markSizes();
  document.querySelectorAll<HTMLButtonElement>(".size-btn").forEach((b) => b.addEventListener("click", () => {
    const p = presets[b.dataset.size as PresetKey];
    if (!p) return;
    if (minimized) setMinimized(false, false);
    activePreset = b.dataset.size as PresetKey;
    markSizes();
    resize(p.w, p.h, true);
    b.blur();
  }));
  let minimized = false;
  let preMin: { w: number; h: number; preset: PresetKey | null } | null = null;
  $("btn-close").addEventListener("click", requestClose);
  // Best effort only: browsers often drop downloads that start while a window unloads.
  window.addEventListener("pagehide", () => { if (settings.backupOnClose && items.length > 0) { try { io.backup(); } catch { /* closing anyway */ } } });
  $("close-cancel").addEventListener("click", () => { closeDlg.hidden = true; });
  $("close-anyway").addEventListener("click", () => send({ type: "CLOSE" }));
  $("close-download").addEventListener("click", () => {
    const btn = $("close-download") as HTMLButtonElement;
    if (btn.dataset.done === "1") { send({ type: "CLOSE" }); return; }
    const n = io.backup();
    $("close-text").textContent = `Downloaded ${n.toLocaleString()} layer${n === 1 ? "" : "s"}. You can close the plugin now.`;
    btn.textContent = "Close";
    btn.dataset.done = "1";
  });
  closeDlg.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); closeDlg.hidden = true; } });
  const minBtn = document.getElementById("btn-minimize") as HTMLButtonElement | null;
  const setMinimized = (on: boolean, doResize = true) => {
    if (on === minimized || !minBtn) return;
    minimized = on;
    document.body.classList.toggle("minimized", on);
    minBtn.classList.toggle("active", on);
    if (on) {
      preMin = { w: window.innerWidth, h: window.innerHeight, preset: activePreset };
      minBtn.textContent = "▢";
      minBtn.title = "Restore";
      minBtn.setAttribute("aria-label", "Restore");
      activePreset = null;
      if (doResize) resize(Math.max(window.innerWidth, UI.minWidth), UI.minimizedHeight, false);
    } else {
      const s = preMin ?? { ...presets.s, preset: "s" as PresetKey };
      minBtn.innerHTML = '<span class="min-bar"></span>';
      minBtn.title = "Minimize to header — see the canvas without closing the plugin";
      minBtn.setAttribute("aria-label", "Minimize to header");
      activePreset = s.preset;
      if (doResize) resize(s.w, s.h, false);
    }
    markSizes();
  };
  minBtn?.addEventListener("click", () => { setMinimized(!minimized); minBtn.blur(); });
  const size = (ev: PointerEvent) => ({
    w: mode === "y" ? window.innerWidth : Math.round(ev.clientX + 10),
    h: mode === "x" ? window.innerHeight : Math.round(ev.clientY + 10),
  });
  const start = (m: "x" | "y" | "xy") => (ev: PointerEvent) => { mode = m; ev.preventDefault(); document.body.style.userSelect = "none"; };
  window.addEventListener("pointermove", (ev) => {
    if (!mode) return;
    pending = size(ev);
    if (raf === null) raf = requestAnimationFrame(() => { raf = null; if (pending) { resize(pending.w, pending.h, false); pending = null; } });
  });
  window.addEventListener("pointerup", (ev) => {
    if (!mode) return;
    const { w, h } = size(ev);
    mode = null;
    document.body.style.userSelect = "";
    resize(w, h, true); // persist the final size once
    activePreset = null; // a hand-dragged size matches no preset
    markSizes();
  });
  for (const [id, m] of [["rz-corner", "xy"], ["rz-right", "x"], ["rz-bottom", "y"]] as const) {
    document.getElementById(id)?.addEventListener("pointerdown", start(m));
  }
}
window.addEventListener("message", (e: MessageEvent) => {
  const m = (e.data as { pluginMessage?: SandboxToUi } | null)?.pluginMessage;
  if (m) onMessage(m);
});
{
  const bottom = $<HTMLSelectElement>("scope-select");
  for (const [v, l] of SCOPE_OPTIONS) { const o = el("option", "", l); o.value = v; bottom.append(o); }
  bottom.title = SCOPE_HELP;
}
refreshControls();
renderEditor(undefined);
if (!hasScanned) showStart();
