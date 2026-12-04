import test from "node:test";
import assert from "node:assert/strict";
import { BOM, escapeCell, guardCell, idCell, parseCsv, parseIdCell, toCsv, unguardCell, CsvError } from "../src/shared/csv.ts";
import { recordRev, planImport, parseStatus, type PlanItem } from "../src/shared/importPlan.ts";

test("toCsv: BOM, CRLF, quoting", () => {
  const out = toCsv([["a", 'he said "hi"'], ["x,y", "line1\nline2"]]);
  assert.ok(out.startsWith(BOM));
  assert.equal(out, BOM + 'a,"he said ""hi"""\r\n"x,y","line1\nline2"\r\n');
});
test("round trip incl. unicode, commas, quotes, newlines, empty cells", () => {
  const rows = [["id", "t"], ["node:1:2", "Zoë, “quoted” \"x\"\r\nsecond"], ["", ""], ["a", " pad "]];
  const back = parseCsv(toCsv(rows));
  assert.deepEqual(back.map((r) => r.map(unguardCell)), rows);
});
test("formula injection guard is reversible", () => {
  for (const v of ["=1+1", "+5", "-5", "@SUM(A1)", "\tx", "'=x", "''y"]) {
    const g = guardCell(v);
    assert.ok(g.startsWith("'"), v);
    assert.equal(unguardCell(g), v);
  }
  assert.equal(guardCell("Hello"), "Hello");
  assert.equal(unguardCell("'Hello"), "'Hello"); // a plain leading apostrophe is data
  assert.ok(escapeCell("=cmd").startsWith("'"));
});
test("ids are Excel-safe and reversible", () => {
  assert.equal(parseIdCell(idCell("1:23")), "1:23");
  assert.equal(parseIdCell("1:23"), null);
  assert.equal(parseIdCell("node:"), null);
});
test("parseCsv: LF, CR, no trailing newline, unterminated quote", () => {
  assert.deepEqual(parseCsv("a,b\nc,d"), [["a", "b"], ["c", "d"]]);
  assert.deepEqual(parseCsv("a,b\rc,d\r"), [["a", "b"], ["c", "d"]]);
  assert.throws(() => parseCsv('a,"b'), CsvError);
});

const items: PlanItem[] = [
  { nodeId: "1:1", text: "Sign in" },
  { nodeId: "1:2", text: "Cancel", record: { originalCopy: "Cancel", proposedCopy: "Dismiss", status: "proposed", notes: "" } },
  { nodeId: "1:3", text: "Done", record: { originalCopy: "Finish", proposedCopy: "Done", status: "approved", appliedCopy: "Done", notes: "" } },
];
const H = ["id", "original", "proposed", "status", "notes"];

test("planImport: updates, unchanged, errors with line numbers", () => {
  const p = planImport([
    H,
    ["node:1:1", "Sign in", "Log in", "approved", "ok"],
    ["node:1:2", "Cancel", "Dismiss", "In review", ""],
    ["node:9:9", "x", "y", "", ""],
    ["node:1:1", "Sign in", "dup", "", ""],
    ["node:1:3", "Finish", "z", "applied", ""],
    ["bad", "", "", "", ""],
    ["node:1:2", "Cancel", "z", "wat", ""],
  ], items);
  assert.equal(p.fatal, null);
  assert.deepEqual(p.rows.map((r) => r.kind), ["update", "unchanged", "error", "error", "update", "error", "error"]);
  assert.deepEqual(p.rows[0]!.patch, { proposedCopy: "Log in", status: "approved", notes: "ok" });
  assert.equal(p.rows[0]!.line, 2);
  assert.ok(p.rows[4]!.warnings.some((e) => /derived/.test(e)), "legacy applied imports as Approved with a warning");
  assert.equal(p.rows[4]!.patch.status, undefined, "already approved: no status change");
  assert.equal(p.counts.error, 4);
});
test("planImport: fatal header problems", () => {
  assert.match(planImport([["a", "b"], ["1", "2"]], items).fatal!, /id/);
  assert.match(planImport([["id", "layer"], ["node:1:1", "x"]], items).fatal!, /editable/);
  assert.match(planImport([], items).fatal!, /empty/);
  assert.match(planImport([H], items).fatal!, /no data rows/);
});
test("planImport: warns when original changed, normalises CRLF, honours guards", () => {
  const p = planImport([H, ["node:1:1", "Old text", "'=A", "", ""], ["node:1:1x", "", "", "", ""]], items);
  assert.equal(p.rows[0]!.patch.proposedCopy, "=A");
  assert.equal(p.rows[0]!.warnings.length, 1);
  const q = planImport([H, ["node:1:1", "Sign in", "a\r\nb", "", ""]], items);
  assert.equal(q.rows[0]!.patch.proposedCopy, "a\nb");
});
test("parseStatus", () => {
  assert.deepEqual(parseStatus("In review"), { status: "proposed" });
  assert.equal(parseStatus("Applied")!.status, "approved");
  assert.equal(parseStatus("Follow-up")!.status, null);
  assert.deepEqual(parseStatus(""), { status: null });
  assert.equal(parseStatus("zzz"), null);
});

test("planImport: an edited current column becomes the proposal when proposed was left alone", () => {
  const p = planImport([["id", "current", "proposed"], ["node:1:2", "Changed in the sheet", "Dismiss"]], items);
  assert.equal(p.rows[0]!.kind, "update");
  assert.equal(p.rows[0]!.patch.proposedCopy, "Changed in the sheet");
  assert.ok(p.rows[0]!.warnings.some((w) => /current/.test(w)));
});
test("planImport: proposed wins when both columns were edited; a stale or unchanged current is ignored", () => {
  const both = planImport([["id", "current", "proposed"], ["node:1:2", "Sheet text", "Mine"]], items);
  assert.equal(both.rows[0]!.patch.proposedCopy, "Mine");
  const stale = planImport([["id", "current", "proposed"], ["node:1:2", "Cancel", "Dismiss"]], items); // equals the saved original
  assert.equal(stale.rows[0]!.kind, "unchanged");
  const same = planImport([["id", "current", "proposed"], ["node:1:2", "Cancel", "Dismiss"], ["node:1:1", "Sign in", ""]], items);
  assert.equal(same.counts.update, 0);
});

test("planImport: rows carry the old and new copy for the preview", () => {
  const a = planImport([["id", "proposed"], ["node:1:2", "Different"]], items);
  assert.deepEqual(a.rows[0]!.copy, { from: "Dismiss", to: "Different" });
  const b = planImport([["id", "proposed"], ["node:1:1", "Log in"]], items); // no saved proposal: from the layer text
  assert.deepEqual(b.rows[0]!.copy, { from: "Sign in", to: "Log in" });
});

// Re-importing a file that was already imported must not roll the work back.
const rec = (proposedCopy: string, status: "proposed" | "approved" = "proposed") => ({ originalCopy: "Sign in", proposedCopy, status, notes: "", baselineCopy: "Sign in" });
test("re-importing the same file after it was imported keeps the newer proposal (no revert)", () => {
  const exportedWith = rec("Old proposal");
  const file = [["id", "current", "proposed", "revision"], ["node:1:1", "New text from sheet", "Old proposal", recordRev(exportedWith)]];
  const first = planImport(file, [{ nodeId: "1:1", text: "Sign in", record: exportedWith }]);
  assert.equal(first.rows[0]!.patch.proposedCopy, "New text from sheet");
  const after = [{ nodeId: "1:1", text: "Sign in", record: rec("New text from sheet") }]; // the plugin now holds the imported proposal
  const again = planImport(file, after);
  assert.equal(again.counts.update, 0, "nothing is rolled back");
  assert.equal(again.rows[0]!.patch.proposedCopy, undefined);
});
test("a row whose layer changed in the plugin after export is skipped with a clear message", () => {
  const exportedWith = rec("A");
  const file = [["id", "proposed", "revision"], ["node:1:1", "Sheet edit", recordRev(exportedWith)]];
  const p = planImport(file, [{ nodeId: "1:1", text: "Sign in", record: rec("B (edited in the plugin later)") }]);
  assert.equal(p.counts.update, 0);
  assert.equal(p.counts.stale, 1);
  assert.match(p.rows[0]!.warnings.join(" "), /Import anyway/);
});
test("a current export imports normally when nothing changed since", () => {
  const r = rec("A");
  const p = planImport([["id", "proposed", "revision"], ["node:1:1", "Edited", recordRev(r)]], [{ nodeId: "1:1", text: "Sign in", record: r }]);
  assert.equal(p.counts.update, 1);
  assert.equal(p.counts.stale, 0);
});
test("older files without a revision column: an already-imported file does not revert the proposal", () => {
  const p = planImport([["id", "current", "proposed"], ["node:1:1", "Imported text", "Old proposal"]], [{ nodeId: "1:1", text: "Sign in", record: rec("Imported text") }]);
  assert.equal(p.counts.update, 0);
  assert.match(p.rows[0]!.warnings.join(" "), /already imported/);
});

test("unmatched id: 'Layer not found' reports the file text; a chosen layer re-plans the row", () => {
  const table = [["id", "current", "proposed"], [idCell("9:9"), "Sign in", "Log in"]];
  const first = planImport(table, items);
  const row = first.rows[0]!;
  assert.equal(row.kind, "error");
  assert.match(row.errors[0]!, /^Layer not found/);
  assert.deepEqual(row.unmatched, { fileId: "9:9", text: "Sign in" });
  assert.equal(row.retargeted, undefined);
  const second = planImport(table, items, { retarget: new Map([[2, "1:1"]]) });
  const r2 = second.rows[0]!;
  assert.equal(r2.kind, "update");
  assert.equal(r2.nodeId, "1:1");
  assert.equal(r2.retargeted, true);
  assert.equal(r2.patch.proposedCopy, "Log in");
});
test("retargeted rows skip the revision check (the file's revision belongs to another layer)", () => {
  const table = [["id", "proposed", "revision"], [idCell("9:9"), "Log in", "stale-rev"]];
  const r = planImport(table, items, { retarget: new Map([[2, "1:1"]]) }).rows[0]!;
  assert.equal(r.stale, undefined);
  assert.equal(r.patch.proposedCopy, "Log in");
});

test("editing the same column again after an import still applies (three-way against the exported revision)", () => {
  // The file was exported when "1:1" had no proposal; since then a first import set "Log in".
  const rec0 = { originalCopy: "Sign in", proposedCopy: "", status: "not_reviewed" as const, notes: "" };
  const exportedRev = recordRev(rec0);
  const after: PlanItem[] = [{ nodeId: "1:1", text: "Sign in", record: { ...rec0, proposedCopy: "Log in", status: "proposed", revHistory: [{ rev: exportedRev, proposedCopy: "", status: "not_reviewed", notes: "" }] } }];
  // Same file, user typed a different proposal in the proposed column.
  const edited = planImport([["id", "proposed", "revision"], [idCell("1:1"), "Sign on", exportedRev]], after).rows[0]!;
  assert.equal(edited.kind, "update");
  assert.equal(edited.patch.proposedCopy, "Sign on");
  assert.equal(edited.stale, undefined);
  // Same file, proposed cell untouched (still the exported empty value): the newer saved work is kept.
  const untouched = planImport([["id", "proposed", "revision"], [idCell("1:1"), "", exportedRev]], after).rows[0]!;
  assert.equal(untouched.kind, "unchanged");
  assert.equal(untouched.patch.proposedCopy, undefined);
});

test("a stale row of unknown revision can be imported anyway", () => {
  const table = [["id", "proposed", "revision"], [idCell("1:2"), "Other", "rev:unknown"]];
  assert.equal(planImport(table, items).rows[0]!.stale, true);
  const r = planImport(table, items, { force: new Set([2]) }).rows[0]!;
  assert.equal(r.stale, undefined);
  assert.equal(r.kind, "update");
  assert.equal(r.patch.proposedCopy, "Other");
});
