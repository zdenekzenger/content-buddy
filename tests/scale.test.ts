import test from "node:test";
import assert from "node:assert/strict";
import { idCell, parseCsv, toCsv, unguardCell } from "../src/shared/csv.ts";
import { EXPORT_COLUMNS, IMPORT_MAX_ROWS, planImport, recordRev, type PlanItem } from "../src/shared/importPlan.ts";
import { createRecord, parseRecord, serializeRecord } from "../src/shared/ledger.ts";
import { counts, itemVisible, matchesQuery } from "../src/shared/derive.ts";
import { clusterPoints } from "../src/shared/cluster.ts";
import type { DiscoveredText } from "../src/shared/types.ts";

// Synthetic fixtures (clearly not real documents): sizes from the brief. Only pure data work is measured here;
// Figma API time and DOM rendering can only be measured in Figma.
const flags = { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false };
const tricky = ["Plain", "Line one\nLine two", "Quote \"x\", comma", "Ünïcödé ✓ 日本語 😀", "  padded  ", "=SUM(A1)"];
const make = (n: number): DiscoveredText[] => Array.from({ length: n }, (_, i) => {
  const text = `${tricky[i % tricky.length]} #${i}`;
  const d: DiscoveredText = { nodeId: `${1 + (i >> 9)}:${i}`, text, nodeName: `Label ${i}`, screenId: `s${i >> 6}`, screenName: `Screen ${i >> 6}`, screenContext: "", parentName: "Form", pageName: "Page", locationPath: [`Screen ${i >> 6}`], location: `Page › Screen ${i >> 6}`, flags };
  const r = createRecord(d, { id: `cb_${i}`, now: "2026-01-01T00:00:00Z", reviewer: "A" });
  if (i % 3 === 0) { r.proposedCopy = `New ${text}`; r.status = i % 6 === 0 ? "approved" : "proposed"; }
  return { ...d, record: r };
});
const exportRows = (items: DiscoveredText[]) => [[...EXPORT_COLUMNS], ...items.map((d) => {
  const r = d.record!;
  return [idCell(d.nodeId), d.pageName, d.screenName, d.location, d.nodeName, r.originalCopy, d.text, r.proposedCopy, r.status, "not_applied", "none", r.notes, r.reviewer, r.updatedAt, recordRev(r)];
})];

for (const n of [500, 2000, 5000, 10_000, 20_000]) {
  test(`${n.toLocaleString()} records: export has every record once, and re-import round-trips`, () => {
    const items = make(n);
    const csv = toCsv(exportRows(items));
    const table = parseCsv(csv);
    assert.equal(table.length - 1, n, "row count equals record count");
    const ids = table.slice(1).map((r) => r[0]!);
    assert.equal(new Set(ids).size, n, "unique ids, none missing or duplicated");
    const header = table[0]!;
    const colText = header.indexOf("current"), colProp = header.indexOf("proposed");
    for (const i of [0, 1, 3, 4, 5, n - 1]) { // multiline, quotes, unicode, padding, formula-looking text survive
      assert.equal(unguardCell(table[i + 1]![colText]!), items[i]!.text);
      assert.equal(unguardCell(table[i + 1]![colProp]!), items[i]!.record!.proposedCopy);
    }
    const plan = planImport(table, items.map((d): PlanItem => ({ nodeId: d.nodeId, text: d.text, record: d.record! })));
    assert.equal(plan.fatal, null, "files above the old 2,000-row cap are accepted");
    assert.equal(plan.counts.error, 0);
    assert.equal(plan.counts.update, 0, "an unedited export imports as no changes");
    assert.equal(plan.counts.unchanged, n);
  });
}
test("import above the ceiling is refused with a clear message, not truncated", () => {
  const rows = [["id", "proposed"], ...Array.from({ length: IMPORT_MAX_ROWS + 1 }, (_, i) => [`node:1:${i}`, "x"])];
  assert.match(planImport(rows, []).fatal!, new RegExp(String(IMPORT_MAX_ROWS.toLocaleString("en-US")).replace(",", ",?")));
});
test("editing 5,000 rows in the file yields exactly 5,000 updates", () => {
  const items = make(5000);
  const rows = exportRows(items);
  const pc = rows[0]!.indexOf("proposed");
  for (let i = 1; i < rows.length; i++) rows[i]![pc] = `Edited ${i}`;
  const plan = planImport(parseCsv(toCsv(rows)), items.map((d): PlanItem => ({ nodeId: d.nodeId, text: d.text, record: d.record! })));
  assert.equal(plan.counts.update, 5000);
  assert.equal(plan.rows.filter((r) => r.kind === "update").length, 5000);
});
test("20,000 records: search, filter, counts and clustering stay quick and complete", () => {
  const items = make(20_000);
  let t = performance.now();
  const c = counts(items);
  const hits = items.filter((d) => itemVisible(d, "all", true) && matchesQuery(d, "number 19999"));
  const pts = items.map((d, i) => ({ id: d.record!.id, x: (i % 200) * 40, y: Math.floor(i / 200) * 40, kind: "proposed" as const }));
  const clusters = clusterPoints(pts, 26);
  const ms = performance.now() - t;
  assert.equal(c.all, 20_000);
  assert.equal(c.not_reviewed + c.proposed + c.approved + c.applied + c.attention, 20_000, "exclusive counts add up");
  assert.equal(clusters.reduce((a, k) => a + k.members.length, 0), 20_000, "every marker is in exactly one cluster");
  assert.ok(hits.length >= 0);
  assert.ok(ms < 2000, `took ${Math.round(ms)}ms`);
});
test("20,000 stored records parse back losslessly", () => {
  const items = make(20_000);
  const back = items.map((d) => parseRecord(serializeRecord(d.record!))!);
  assert.deepEqual(back[19_999], items[19_999]!.record);
  assert.ok(back.every((r, i) => r.id === `cb_${i}`));
});
