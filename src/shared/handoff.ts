// Engineering handoff: the approved-copy snapshot as a machine-readable CSV (docs/ENGINEERING-HANDOFF.md).
// Pure. The CSV carries every field a coding agent needs; nothing here depends on Figma MCP exposing plugin data.

import { CsvError, idCell, parseCsv, parseIdCell, toCsv, unguardCell } from "./csv.ts";
import { sameComponentLayer } from "./identity.ts";
import { EXPORT_COLUMNS, recordRev } from "./importPlan.ts";
import { getApplicationState, getIssueState } from "./status.ts";
import { sha256Hex } from "./sha256.ts";
import type { DiscoveredText } from "./types.ts";

export const HANDOFF_SCHEMA = 1;
/** Exports remembered for "approved since…"; older ones are dropped. */
export const HANDOFF_HISTORY_LIMIT = 8;
/** One shared-plugin-data entry holds at most 100 KB; a history entry bigger than this keeps its summary but not its rows. */
export const HANDOFF_ITEMS_MAX_CHARS = 80_000;

/**
 * One master file serves the plugin round trip and the engineering handoff. Existing review columns keep their names and
 * meaning (`id` is the Figma node id, "node:" prefixed); `change_id` is the stable id of the change; the columns after
 * `revision` are a read-only snapshot written by the plugin and ignored by import.
 */
export const HANDOFF_EXTRA_COLUMNS = [
  "schema_version", "export_id", "exported_at", "handoff_state", "approved_rev", "approved_by", "approved_at", "approved_copy", "copy_hash",
  "figma_file_key", "figma_url", "component_name", "component_set", "component_key", "component_node_id", "component_layer_id",
  "instance_count_in_export", "content_key", "design_state",
] as const;
export type HandoffColumn = (typeof HANDOFF_EXTRA_COLUMNS)[number];
/** Columns a consumer cannot work without. Optional groups (author, references) may be switched off at export. */
export const HANDOFF_REQUIRED = ["change_id", "id", "schema_version", "export_id", "handoff_state", "approved_rev", "approved_copy", "copy_hash"] as const;

/** What a row means for engineering. Only the plugin writes this; spreadsheets edit `proposed` and `status`, never this. */
export type HandoffState = "approved" | "delivered" | "retracted" | "";
export const STATE_LABEL: Record<Exclude<HandoffState, "">, string> = {
  approved: "approved, apply",
  delivered: "approved, already in the earlier export",
  retracted: "approval withdrawn since the earlier export",
};

export type HoldReason = "no_copy" | "no_change" | "conflict";
export const HOLD_LABEL: Record<HoldReason, string> = {
  no_copy: "approved without new copy",
  no_change: "approved copy equals the original",
  conflict: "design changed under the proposal (resolve it first)",
};

/** What an export remembers: change id to the approved revision that engineering received. */
export type HandoffItems = Record<string, number>;
export interface HandoffHistoryEntry {
  id: string;
  at: string;
  by: string;
  mode: "all" | "since";
  /** Approved and withdrawn rows in the file. */
  count: number;
  /** Cumulative: everything engineering has received as of this export. Absent when it was too large to keep. */
  items?: HandoffItems;
}

export interface ExportOptions {
  /** page, screen, location, layer */
  refs: boolean;
  /** reviewer, updated, approved_by, approved_at */
  author: boolean;
  /** false for a backup: review columns only, so a backup cannot be mistaken for a handoff. */
  handoff: boolean;
}
export interface ExportInput {
  items: readonly DiscoveredText[];
  options: ExportOptions;
  fileKey: string;
  exportId: string;
  exportedAt: string;
  /** Baseline for "new since"; null = every approved change is new. */
  since: HandoffHistoryEntry | null;
}
export interface ExportResult {
  rows: string[][];
  approved: number;
  delivered: number;
  retracted: number;
  held: Partial<Record<HoldReason, number>>;
  /** Cumulative state to store as the new history entry's `items`. */
  items: HandoffItems;
}

export function exportColumns(o: ExportOptions): string[] {
  const refs = new Set(["page", "screen", "location", "layer"]);
  const author = new Set(["reviewer", "updated", "approved_by", "approved_at"]);
  const all: string[] = ["change_id", ...EXPORT_COLUMNS, ...(o.handoff ? HANDOFF_EXTRA_COLUMNS : [])];
  return all.filter((c) => (o.refs || !refs.has(c)) && (o.author || !author.has(c)));
}

export const newExportId = (now: Date, rand: () => number = Math.random): string => {
  const a = "23456789abcdefghjkmnpqrstuvwxyz";
  let s = "";
  for (let i = 0; i < 4; i++) s += a[Math.floor(rand() * a.length)];
  return `exp_${now.toISOString().slice(0, 10).replace(/-/g, "")}_${s}`;
};

/** `figma.com/design/KEY/…`, `/file/KEY/…`, `/board/…`, or `/design/KEY/branch/BRANCHKEY/…` (the branch key wins). */
export function parseFileKey(input: string): string | null {
  const s = input.trim();
  if (/^[0-9a-zA-Z]{22,128}$/.test(s)) return s;
  const m = /figma\.com\/(?:design|file|board|slides|make)\/([0-9a-zA-Z]{22,128})(?:\/branch\/([0-9a-zA-Z]{22,128}))?/.exec(s);
  return m ? (m[2] ?? m[1]!) : null;
}

/** Colons become hyphens as Figma writes them in links; the rest is URL-encoded (instance sublayer ids contain ";"). */
export function figmaUrl(fileKey: string, nodeId: string): string {
  if (!fileKey || !nodeId) return "";
  return `https://www.figma.com/design/${fileKey}?node-id=${encodeURIComponent(nodeId.replace(/:/g, "-"))}`;
}

/** Optional localization key written in the layer name: `Sign in [key=login.cta]`. */
export function contentKeyFromName(name: string): string {
  const m = /\[\s*key\s*[=:]\s*([^\]\s]+)\s*\]/i.exec(name);
  return m ? m[1]! : "";
}

export const copyHash = (s: string): string => sha256Hex(s).slice(0, 16);

const approvedRev = (d: DiscoveredText): number => d.record?.approvedRev ?? 1;

/** Row state for engineering, or why an approved change is held back. */
function classify(d: DiscoveredText, baseline: HandoffItems | null): { state: HandoffState; hold?: HoldReason } {
  const r = d.record;
  if (!r) return { state: "" };
  if (r.status !== "approved") return { state: baseline?.[r.id] !== undefined ? "retracted" : "" };
  if (r.proposedCopy === "") return { state: "", hold: "no_copy" };
  if (r.proposedCopy === r.originalCopy) return { state: "", hold: "no_change" };
  if (r.syncState === "conflict") return { state: "", hold: "conflict" };
  return { state: baseline && baseline[r.id] === approvedRev(d) ? "delivered" : "approved" };
}

export function buildExport(input: ExportInput): ExportResult {
  const { options: o } = input;
  const baseline = input.since?.items ?? null;
  const cls = input.items.map((d) => ({ d, ...(o.handoff ? classify(d, baseline) : { state: "" as HandoffState }) }));
  const handedOver = cls.filter((c) => c.state === "approved" || c.state === "delivered");
  const header = exportColumns(o);
  const rows: string[][] = [header];
  const items: HandoffItems = { ...(baseline ?? {}) };
  const held: Partial<Record<HoldReason, number>> = {};
  let approved = 0, delivered = 0, retracted = 0;
  for (const { d, state, hold } of cls) {
    const r = d.record;
    const c = r?.component;
    if (hold) held[hold] = (held[hold] ?? 0) + 1;
    if (state === "approved") approved++;
    else if (state === "delivered") delivered++;
    else if (state === "retracted") retracted++;
    const hasCopy = state === "approved" || state === "delivered";
    const cell: Record<string, string> = {
      change_id: r?.id ?? "", id: idCell(d.nodeId), page: d.pageName, screen: d.screenName, location: d.location, layer: d.nodeName,
      original: r?.originalCopy ?? d.text, current: d.text, proposed: r?.proposedCopy ?? "", status: r?.status ?? "not_reviewed",
      application: getApplicationState(r) === "applied" ? "applied" : "not_applied", issue: getIssueState(r, { sync: r?.syncState }),
      notes: r?.notes ?? "", reviewer: r?.reviewer ?? "", updated: r?.updatedAt ?? "", revision: recordRev(r),
    };
    if (o.handoff) {
      Object.assign(cell, {
        schema_version: String(HANDOFF_SCHEMA), export_id: input.exportId, exported_at: input.exportedAt, handoff_state: state,
        approved_rev: state === "retracted" ? String(baseline![r!.id]) : hasCopy ? String(approvedRev(d)) : "",
        approved_by: hasCopy ? r?.approvedBy ?? "" : "", approved_at: hasCopy ? r?.approvedAt ?? "" : "",
        approved_copy: hasCopy ? r!.proposedCopy : "", copy_hash: hasCopy ? copyHash(r!.proposedCopy) : "",
        figma_file_key: input.fileKey, figma_url: figmaUrl(input.fileKey, d.nodeId),
        component_name: c?.componentName ?? "", component_set: c?.setName ?? "", component_key: c?.componentKey ?? "", component_node_id: c?.componentId ?? "",
        component_layer_id: c?.layerId ?? "",
        instance_count_in_export: c && hasCopy ? String(handedOver.filter((h) => h.d.record?.component && sameComponentLayer(c, h.d.record.component)).length) : "",
        content_key: contentKeyFromName(d.nodeName), design_state: d.removed ? "deleted" : "present",
      });
    }
    rows.push(header.map((h) => cell[h] ?? ""));
    if (state === "approved" || state === "delivered") items[r!.id] = approvedRev(d);
    else if (state === "retracted") delete items[r!.id];
  }
  return { rows, approved, delivered, retracted, held, items };
}

export const handoffFileName = (exportId: string): string => `content-buddy-${exportId}.csv`;

/** Whether a history entry's rows fit in one stored value. */
export const itemsFit = (items: HandoffItems): boolean => JSON.stringify(items).length <= HANDOFF_ITEMS_MAX_CHARS;

export interface ParsedHandoffRow { [column: string]: string }
export interface HandoffCheck { ok: boolean; problems: string[]; rows: ParsedHandoffRow[]; /** rows with state approved */ apply: ParsedHandoffRow[] }

/**
 * Reads the master file the way a consumer must (BOM, quoting, Excel guards reversed) and checks it. Used on every export
 * before download, in tests, and mirrored by the skill's validator. Only rows whose `handoff_state` is `approved`
 * are for engineering to apply; `proposed` and `status` are the designers' editable columns and carry no authority.
 */
export function validateHandoff(csv: string): HandoffCheck {
  const problems: string[] = [];
  let table: string[][];
  try { table = parseCsv(csv); } catch (e) { return { ok: false, problems: [e instanceof CsvError ? e.message : "Not readable as CSV."], rows: [], apply: [] }; }
  const header = table[0] ?? [];
  const missing = HANDOFF_REQUIRED.filter((c) => !header.includes(c));
  if (missing.length) return { ok: false, problems: [`Missing columns: ${missing.join(", ")}.`], rows: [], apply: [] };
  const rows: ParsedHandoffRow[] = [];
  const seen = new Set<string>();
  const exportIds = new Set<string>();
  for (let i = 1; i < table.length; i++) {
    const cells = table[i]!;
    if (cells.every((c) => c.trim() === "")) continue;
    if (cells.length !== header.length) { problems.push(`Line ${i + 1}: ${cells.length} cells, expected ${header.length}.`); continue; }
    const row: ParsedHandoffRow = {};
    header.forEach((h, j) => { row[h] = h === "id" ? (parseIdCell(cells[j]!) ?? "") : unguardCell(cells[j]!); });
    rows.push(row);
    exportIds.add(row.export_id!);
    if (row.schema_version !== String(HANDOFF_SCHEMA)) problems.push(`Line ${i + 1}: unknown schema_version "${row.schema_version}".`);
    const state = row.handoff_state!;
    if (state !== "" && state !== "approved" && state !== "delivered" && state !== "retracted") { problems.push(`Line ${i + 1}: unknown handoff_state "${state}".`); continue; }
    if (state === "") continue;
    const id = row.change_id!;
    if (!id) problems.push(`Line ${i + 1}: a ${state} row has no change_id.`);
    else if (seen.has(id)) problems.push(`Line ${i + 1}: change_id ${id} appears twice.`);
    seen.add(id);
    if (state === "retracted") continue;
    if (row.approved_copy === "") problems.push(`Line ${i + 1}: ${id} is ${state} but has no approved_copy.`);
    if (row.copy_hash !== copyHash(row.approved_copy!)) problems.push(`Line ${i + 1}: ${id} approved_copy does not match copy_hash (changed after export?).`);
    if (!row.id) problems.push(`Line ${i + 1}: ${id} has no layer id.`);
  }
  if (exportIds.size > 1) problems.push("Rows come from more than one export_id.");
  return { ok: problems.length === 0, problems, rows, apply: rows.filter((r) => r.handoff_state === "approved") };
}

