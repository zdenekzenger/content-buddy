import { parseIdCell, unguardCell } from "./csv.ts";
import type { ReviewStatus } from "./status.ts";
import type { RecordPatch } from "./types.ts";

export const EXPORT_COLUMNS = ["id", "page", "screen", "location", "layer", "original", "current", "proposed", "status", "application", "issue", "notes", "reviewer", "updated", "revision"] as const;
/**
 * Fingerprint of the editable state of a record, written to the export ("rev:" prefix keeps spreadsheets from reformatting it).
 * On import, a different value means the record changed in Content Buddy after the file was exported.
 */
export function recordRev(r: { proposedCopy: string; status: string; notes: string } | undefined): string {
  if (!r) return "rev:0";
  const s = `${r.proposedCopy}\u0001${r.status}\u0001${r.notes}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return "rev:" + h.toString(16);
}
export const EDITABLE_COLUMNS = ["proposed", "status", "notes"] as const;
/** Same safety ceiling as a scan (SCAN.maxItems): a file larger than anything the plugin can list is refused with a clear message. */
export const IMPORT_MAX_ROWS = 50_000;
export const MAX_PROPOSED = 5000;
export const MAX_NOTES = 2000;


/** What the planner needs to know about a scanned layer. */
export interface PlanItem {
  nodeId: string;
  /** The review record's stable id (the file's `change_id`), used to find the layer when its node id no longer matches. */
  recordId?: string;
  text: string;
  record?: { originalCopy: string; proposedCopy: string; status: ReviewStatus; appliedCopy?: string | null;
    /** Text the design had when the record was last in sync; used to tell a stale export from an edit. */
    baselineCopy?: string; notes: string; revHistory?: { rev: string; proposedCopy: string; status: string; notes: string }[]; reviewer?: string; updatedAt?: string };
}

export type RowKind = "update" | "unchanged" | "error";
export interface PlanRow {
  /** 1-based line in the file (header is line 1). */
  line: number;
  nodeId: string;
  kind: RowKind;
  patch: RecordPatch;
  /** Status in the file (or the saved one when the file has none) before this import. */
  fromStatus?: ReviewStatus;
  /** Status the record will have after this import (same rule as applyPatch). */
  resultStatus?: ReviewStatus;
  /** Who proposed it and when: the file's cells, else the saved record's. */
  reviewer?: string;
  updated?: string;
  /** True when the record changed in Content Buddy after the file was exported, so the row was skipped. */
  stale?: boolean;
  /** Human-readable list of what changes. */
  changes: string[];
  /** What the copy was and what it becomes, for the preview. `from` is the saved proposal, or the layer text when there is none. */
  copy?: { from: string; to: string };
  /** Every change with its before and after, labelled by what it is compared with (original text, saved proposal, saved status or notes). */
  diffs?: { label: string; from: string; to: string }[];
  warnings: string[];
  errors: string[];
  /** Set when the file's layer id is not among the scanned layers: the text the file shows for it, so the user can pick a layer. */
  unmatched?: { fileId: string; text: string };
  /** The user chose this layer for the row (the file's own id was not found). */
  retargeted?: boolean;
}
export interface ImportPlan {
  /** Set when the file as a whole cannot be imported. */
  fatal: string | null;
  rows: PlanRow[];
  counts: { update: number; unchanged: number; error: number; warnings: number; /** rows skipped because the layer changed in Content Buddy after the export */ stale?: number };
}

/** What an imported status cell means. "application" and "issue" columns are informational and never imported. */
export type ParsedStatus = { status: ReviewStatus; warning?: string } | { status: null; warning?: string } | null;

/**
 * Accepts current ids/labels and legacy ones. Legacy values are normalised, not rejected (SPEC.md §18):
 * "in review" becomes Proposed, "applied" becomes Approved (whether it is applied is derived from the design),
 * "follow-up" / "needs attention" leave the status alone. Unknown text returns null (an error for the row).
 */
export function parseStatus(v: string): ParsedStatus {
  const k = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (k === "") return { status: null };
  switch (k) {
    case "not_reviewed": return { status: "not_reviewed" };
    case "proposed": case "in_review": return { status: "proposed" };
    case "approved": return { status: "approved" };
    case "applied": return { status: "approved", warning: 'Status "applied" is derived from the design now; imported as Approved.' };
    case "follow_up": case "needs_follow_up": case "needs_attention": case "attention":
      return { status: null, warning: `Status "${v.trim()}" is not a review status; the status was left unchanged.` };
    default: return null;
  }
}

const norm = (s: string) => s.replace(/\r\n?/g, "\n");

export function planImport(table: string[][], items: PlanItem[], opts: { retarget?: ReadonlyMap<number, string>; /** lines the user chose to import although their revision is not recognised */ force?: ReadonlySet<number> } = {}): ImportPlan {
  const empty = (fatal: string): ImportPlan => ({ fatal, rows: [], counts: { update: 0, unchanged: 0, error: 0, warnings: 0 } });
  if (table.length === 0) return empty("The file is empty.");
  const header = table[0]!.map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const idCol = col("id");
  if (idCol < 0) return empty('The file has no "id" column. Export from Content Buddy and edit that file.');
  const editable = EDITABLE_COLUMNS.filter((c) => col(c) >= 0);
  if (editable.length === 0) return empty('The file has none of the editable columns ("proposed", "status", "notes").');
  if (table.length - 1 > IMPORT_MAX_ROWS) return empty(`The file has more than ${IMPORT_MAX_ROWS} rows. Split it and import in parts.`);

  const byId = new Map(items.map((d) => [d.nodeId, d]));
  const byRecord = new Map(items.filter((d) => d.recordId).map((d) => [d.recordId!, d]));
  const seen = new Set<string>();
  const rows: PlanRow[] = [];
  const get = (r: string[], name: string) => { const i = col(name); return i < 0 ? undefined : unguardCell(r[i] ?? ""); };

  for (let n = 1; n < table.length; n++) {
    const r = table[n]!;
    if (r.every((c) => c.trim() === "")) continue; // blank line
    const row: PlanRow = { line: n + 1, nodeId: "", kind: "unchanged", patch: {}, changes: [], warnings: [], errors: [] };
    const fileId = parseIdCell(r[idCol] ?? "");
    const chosen = opts.retarget?.get(n + 1);
    // The layer id only matches within one file; the change id survives a copy to another file or a recreated layer.
    const byChange = !chosen && !(fileId && byId.has(fileId)) ? byRecord.get((get(r, "change_id") ?? "").trim()) : undefined;
    if (byChange) row.warnings.push("Matched by change id: the layer id in the file no longer matches this layer.");
    const nodeId = chosen ?? (byChange ? byChange.nodeId : fileId);
    if (chosen) row.retargeted = true;
    if (!nodeId) row.errors.push('Missing or invalid id (expected "node:…").');
    else {
      row.nodeId = nodeId;
      if (seen.has(nodeId)) row.errors.push("Duplicate id: an earlier row already targets this layer.");
      seen.add(nodeId);
    }
    const item = nodeId ? byId.get(nodeId) : undefined;
    if (nodeId && !item) {
      row.errors.push("Layer not found. It may be on another page, outside the scanned scope, or deleted. Pick the matching layer below or scan the right scope.");
      row.unmatched = { fileId: nodeId, text: norm(get(r, "current") ?? get(r, "original") ?? "") };
    }

    let proposed: string | undefined;
    let status: ReviewStatus | null | undefined;
    let notes: string | undefined;
    if (col("proposed") >= 0) {
      proposed = norm(get(r, "proposed") ?? "");
      if (proposed.length > MAX_PROPOSED) row.errors.push(`Proposed copy is longer than ${MAX_PROPOSED} characters.`);
    }
    if (col("status") >= 0) {
      const raw = get(r, "status") ?? "";
      if (raw.trim() !== "") {
        const ps = parseStatus(raw);
        if (ps === null) row.errors.push(`Unknown status "${raw.trim()}".`);
        else { status = ps.status; if (ps.warning) row.warnings.push(ps.warning); }
      }
    }
    if (col("notes") >= 0) {
      notes = norm(get(r, "notes") ?? "");
      if (notes.length > MAX_NOTES) row.errors.push(`Notes are longer than ${MAX_NOTES} characters.`);
    }

    if (item && row.errors.length === 0) {
      const cur = { proposed: item.record?.proposedCopy ?? "", status: item.record?.status ?? "not_reviewed", notes: item.record?.notes ?? "" };
      // Was this row exported from an older version of the record? A file imported before still holds the old values; applying
      // them again would silently revert the work. "rev" (new exports) says so exactly; older files get a narrower check.
      const curCell = get(r, "current");
      const savedP = cur.proposed;
      row.fromStatus = status ?? cur.status;
      row.reviewer = (get(r, "reviewer") ?? "").trim() || item.record?.reviewer || "";
      row.updated = (get(r, "updated") ?? "").trim() || item.record?.updatedAt || "";
      const fileRev = col("revision") >= 0 && !row.retargeted && !opts.force?.has(n + 1) ? (get(r, "revision") ?? "").trim() : "";
      let skipRow = false, skipProposal = false;
      // Three-way: when the file was exported from an earlier state we still know, only the cells the user changed since
      // that export are applied (so editing the same column again and again keeps working); untouched cells keep the newer work.
      let edited: { p: boolean; s: boolean; n: boolean } | null = null;
      const snap = fileRev && fileRev !== recordRev(item.record) ? item.record?.revHistory?.find((h) => h.rev === fileRev) : undefined;
      if (snap) {
        edited = { p: proposed !== undefined && proposed !== snap.proposedCopy, s: !!status && status !== snap.status, n: notes !== undefined && notes !== snap.notes };
        if (!edited.p) proposed = undefined;
        if (!edited.s) status = undefined;
        if (!edited.n) notes = undefined;
        if ((edited.p && cur.proposed !== snap.proposedCopy && proposed !== cur.proposed) || (edited.n && cur.notes !== snap.notes && notes !== cur.notes) || (edited.s && cur.status !== snap.status && status !== cur.status)) row.warnings.push("This layer was also changed in Content Buddy after the file was exported; your edit in the file replaces that newer value.");
      } else if (fileRev && fileRev !== recordRev(item.record)) {
        skipRow = true;
        const alreadyThere = savedP !== "" && ((curCell !== undefined && norm(curCell) === savedP) || proposed === savedP);
        if (!alreadyThere) {
          // Show what the file would change (nothing is applied), so the held-back row reads like any other change.
          if (proposed !== undefined && proposed !== cur.proposed) { row.copy = { from: cur.proposed || item.text, to: proposed }; (row.diffs ??= []).push({ label: cur.proposed === "" ? "Original → proposal" : "Proposal → new proposal", from: cur.proposed || item.text, to: proposed }); }
          if (status && status !== cur.status) (row.diffs ??= []).push({ label: "Status", from: cur.status.replace("_", " "), to: status.replace("_", " ") });
          if (notes !== undefined && notes !== cur.notes) (row.diffs ??= []).push({ label: "Notes", from: cur.notes, to: notes });
          row.stale = true; row.warnings.push("Not imported: this layer was changed in Content Buddy after the file was exported, and the file is too old for the plugin to tell which cells you edited. Use “Import anyway” to apply the file’s cells (they replace the saved ones), or export again."); }
      } else if (!fileRev && savedP !== "" && curCell !== undefined && norm(curCell) === savedP && savedP !== item.text && proposed !== undefined && proposed !== savedP) {
        skipProposal = true;
        row.warnings.push("This file looks already imported for this layer (its “current” column holds the saved proposal), so the proposal was kept.");
      }
      if (!skipRow && !skipProposal && proposed !== undefined && proposed !== cur.proposed) { row.patch.proposedCopy = proposed; row.copy = { from: cur.proposed || item.text, to: proposed }; (row.diffs ??= []).push({ label: cur.proposed === "" ? "Original → proposal" : "Proposal → new proposal", from: cur.proposed || item.text, to: proposed }); row.changes.push(proposed === "" ? "Clear proposal" : cur.proposed === "" ? "Add proposal" : "Change proposal"); }
      if (!skipRow && status && status !== cur.status) { row.patch.status = status; (row.diffs ??= []).push({ label: "Status", from: cur.status.replace("_", " "), to: status.replace("_", " ") }); row.changes.push(`Status → ${status.replace("_", " ")}`); }
      if (!skipRow && notes !== undefined && notes !== cur.notes) { row.patch.notes = notes; (row.diffs ??= []).push({ label: "Notes", from: cur.notes, to: notes }); row.changes.push("Update notes"); }
      // A common mistake: editing a column that is only for reference. Say so instead of reporting "no changes".
      // Editing the "current" column is the natural thing to do in a sheet, so when "proposed" was left alone the edited
      // text becomes the proposal. A value that merely equals an older text of the layer is a stale export, not an edit.
      if (curCell !== undefined && !skipRow && !skipProposal && !edited) {
        const edited = norm(curCell);
        const proposedUntouched = proposed === undefined || proposed === cur.proposed;
        const stale = edited === item.record?.originalCopy || edited === item.record?.baselineCopy;
        if (edited !== item.text && edited !== cur.proposed && !stale && edited !== "" && proposedUntouched && edited.length <= MAX_PROPOSED) {
          row.patch.proposedCopy = edited;
          row.copy = { from: cur.proposed || item.text, to: edited };
          (row.diffs ??= []).push({ label: cur.proposed === "" ? "Original → proposal" : "Proposal → new proposal", from: cur.proposed || item.text, to: edited });
          row.changes.push(cur.proposed === "" ? "Add proposal (from the “current” column)" : "Change proposal (from the “current” column)");
          row.warnings.push('Taken from the "current" column because "proposed" was not changed.');
        } else if (edited !== item.text && edited !== cur.proposed && !stale && edited !== "") {
          row.warnings.push('The "current" column also differs from the layer; only "proposed" was imported.');
        }
      }
      const orig = get(r, "original");
      const ref = item.record?.originalCopy ?? item.text;
      if (orig !== undefined && norm(orig) !== ref && norm(orig) !== item.text) row.warnings.push("The original text in the file differs from the layer now; it may have changed since export.");
      if (item.record?.appliedCopy != null && item.record.appliedCopy === item.record.proposedCopy && row.patch.proposedCopy !== undefined) row.warnings.push("This layer was already applied; the new proposal is not applied to the design until you apply it.");
    }
    if (item) {
      const after = row.patch.proposedCopy ?? item.record?.proposedCopy ?? "";
      const base = row.patch.status ?? item.record?.status ?? "not_reviewed";
      row.resultStatus = row.patch.status === undefined && row.patch.proposedCopy !== undefined ? (after === "" ? "not_reviewed" : "proposed") : base === "proposed" && after === "" ? "not_reviewed" : base;
    }
    row.kind = row.errors.length ? "error" : row.changes.length ? "update" : "unchanged";
    rows.push(row);
  }
  const counts = { update: 0, unchanged: 0, error: 0, warnings: 0, stale: 0 };
  for (const r of rows) { counts[r.kind]++; counts.warnings += r.warnings.length; if (r.stale) counts.stale++; }
  return { fatal: rows.length === 0 ? "The file has a header but no data rows." : null, rows, counts };
}
