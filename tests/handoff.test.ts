import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { applyPatch, createRecord, nextApproval, parseRecord, serializeRecord } from "../src/shared/ledger.ts";
import { sha256Hex } from "../src/shared/sha256.ts";
import { buildExport, contentKeyFromName, copyHash, exportColumns, figmaUrl, newExportId, parseFileKey, validateHandoff, type HandoffHistoryEntry } from "../src/shared/handoff.ts";
import { planImport, type PlanItem } from "../src/shared/importPlan.ts";
import { parseCsv } from "../src/shared/csv.ts";
import { toCsv } from "../src/shared/csv.ts";
import type { DiscoveredText, ReviewRecord } from "../src/shared/types.ts";

const flags = { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false };
const KEY = "AbCdEfGhIjKlMnOpQrStUv";
let n = 0;
function item(text: string, patch: Partial<ReviewRecord> = {}, over: Partial<DiscoveredText> = {}): DiscoveredText {
  n++;
  const d: DiscoveredText = { nodeId: `1:${n}`, text, nodeName: "Label", screenId: "s", screenName: "Login", screenContext: "", parentName: "Form", pageName: "App", locationPath: ["Login", "Form"], location: "App › Login", flags, ...over };
  const base = createRecord(d, { id: `cb_test${String(n).padStart(4, "0")}`, now: "2026-01-01T00:00:00Z", reviewer: "Ana" });
  return { ...d, record: { ...base, ...patch } };
}
const approve = (text: string, proposed: string, extra: Partial<ReviewRecord> = {}, over: Partial<DiscoveredText> = {}) =>
  item(text, { proposedCopy: proposed, status: "approved", approvedBy: "Ana", approvedAt: "2026-02-01T00:00:00Z", approvedRev: 1, approvedCopy: proposed, ...extra }, over);
const run = (items: DiscoveredText[], since: HandoffHistoryEntry | null = null) =>
  buildExport({ items, fileKey: KEY, exportId: "exp_20260101_abcd", exportedAt: "2026-03-01T00:00:00Z", since, options: { refs: true, author: true, handoff: true } });

test("sha256 matches node:crypto, including multi-block and unicode input", () => {
  for (const s of ["", "abc", "Sign in", "é — “quoted”\nline two", "x".repeat(55), "x".repeat(56), "x".repeat(64), "x".repeat(1000), "日本語 😀"]) {
    assert.equal(sha256Hex(s), createHash("sha256").update(s, "utf8").digest("hex"), JSON.stringify(s.slice(0, 20)));
  }
});

test("approval: first approval sets who, when and revision 1", () => {
  const d = item("Sign in now");
  const r = applyPatch(d.record!, { proposedCopy: "Sign in", status: "approved" }, "2026-02-01T00:00:00Z", "Bo");
  assert.equal(r.approvedBy, "Bo");
  assert.equal(r.approvedAt, "2026-02-01T00:00:00Z");
  assert.equal(r.approvedRev, 1);
  assert.equal(r.approvedCopy, "Sign in");
});

test("approval: notes edits and re-saving do not move the revision or the approval time", () => {
  const a = applyPatch(item("A").record!, { proposedCopy: "B", status: "approved" }, "t1", "Bo");
  const b = applyPatch(a, { notes: "see ticket" }, "t2", "Cy");
  assert.equal(b.approvedRev, 1);
  assert.equal(b.approvedAt, "t1");
  assert.equal(b.approvedBy, "Bo");
});

test("approval: editing an approved proposal withdraws approval; approving new text is revision 2", () => {
  const a = applyPatch(item("A").record!, { proposedCopy: "B", status: "approved" }, "t1", "Bo");
  const edited = applyPatch(a, { proposedCopy: "C" }, "t2", "Bo");
  assert.equal(edited.status, "proposed");
  assert.equal(edited.approvedBy, undefined);
  assert.equal(edited.approvedAt, undefined);
  assert.equal(edited.approvedRev, 1);
  const again = applyPatch(edited, { status: "approved" }, "t3", "Cy");
  assert.equal(again.approvedRev, 2);
  assert.equal(again.approvedBy, "Cy");
});

test("approval: approve, withdraw, approve the same words keeps the revision", () => {
  const a = applyPatch(item("A").record!, { proposedCopy: "B", status: "approved" }, "t1", "Bo");
  const w = applyPatch(a, { status: "proposed" }, "t2", "Bo");
  assert.equal(w.approvedRev, 1);
  const back = applyPatch(w, { status: "approved" }, "t3", "Bo");
  assert.equal(back.approvedRev, 1);
  assert.equal(back.approvedAt, "t3");
});

test("approval: records approved before 0.25.0 count as revision 1 and get no invented author", () => {
  const legacy = item("A", { proposedCopy: "B", status: "approved" }).record!;
  assert.equal(legacy.approvedBy, undefined);
  assert.deepEqual(nextApproval(legacy, "approved", "B", "t", "Bo"), { approvedCopy: "B", approvedRev: 1 });
  assert.equal(nextApproval(legacy, "approved", "C", "t", "Bo").approvedRev, 2);
  assert.equal(nextApproval(legacy, "proposed", "B", "t", "Bo").approvedRev, 1);
});

test("approval fields survive a store round trip and bad values are dropped", () => {
  const r = approve("A", "B").record!;
  assert.deepEqual(parseRecord(serializeRecord(r)), r);
  const bad = parseRecord(JSON.stringify({ ...r, approvedRev: -2, approvedBy: 5 }));
  assert.equal(bad?.approvedRev, undefined);
  assert.equal(bad?.approvedBy, undefined);
});

const COLS = (o = { refs: true, author: true, handoff: true }) => exportColumns(o);
const cellOf = (r: { rows: string[][] }, row: number, col: string) => r.rows[row]![r.rows[0]!.indexOf(col)]!;
const states = (r: { rows: string[][] }) => r.rows.slice(1).map((x) => x[r.rows[0]!.indexOf("handoff_state")]);

test("master file: every scanned layer is a row; only approved changes are marked for engineering", () => {
  const items = [
    approve("Sign in now", "Sign in"),
    item("Forgot?", { proposedCopy: "Reset password", status: "proposed" }),
    item("Untouched"),
    approve("Same", "Same"),
    item("Moved", { proposedCopy: "Moved on", status: "approved", syncState: "conflict" }),
    item("Empty", { proposedCopy: "", status: "approved" }),
  ];
  const r = run(items);
  assert.equal(r.rows.length, 7);
  assert.deepEqual(states(r), ["approved", "", "", "", "", ""]);
  assert.equal(r.approved, 1);
  assert.deepEqual(r.held, { no_change: 1, conflict: 1, no_copy: 1 });
  assert.deepEqual(r.rows[0], COLS());
  assert.equal(cellOf(r, 2, "proposed"), "Reset password", "designers' proposals stay in the file");
  assert.equal(cellOf(r, 2, "approved_copy"), "", "but are not approved copy");
});

test("master file: one row carries identity, locators, hash and design state", () => {
  const d = approve("Sign in now", "Sign in", { notes: "Legal OK" }, { nodeName: "CTA [key=login.cta]", removed: true });
  const r = run([d]);
  const c = (col: string) => cellOf(r, 1, col);
  assert.equal(c("change_id"), d.record!.id);
  assert.equal(c("id"), "node:" + d.nodeId);
  assert.equal(c("approved_copy"), "Sign in");
  assert.equal(c("proposed"), "Sign in");
  assert.equal(c("copy_hash"), copyHash("Sign in"));
  assert.equal(c("original"), "Sign in now");
  assert.equal(c("current"), "Sign in now");
  assert.equal(c("figma_url"), `https://www.figma.com/design/${KEY}?node-id=${d.nodeId.replace(":", "-")}`);
  assert.equal(c("figma_file_key"), KEY);
  assert.equal(c("location"), "App › Login");
  assert.equal(c("content_key"), "login.cta");
  assert.equal(c("design_state"), "deleted");
  assert.equal(c("approved_by"), "Ana");
  assert.equal(c("notes"), "Legal OK");
  assert.equal(c("handoff_state"), "approved");
  assert.equal(c("export_id"), "exp_20260101_abcd");
});

test("master file: component columns and instance count", () => {
  const comp = { instanceId: "I1:1", componentId: "9:9", componentKey: "key123", componentName: "Primary", setName: "Button", remote: false, layerId: "5:5" };
  const a = approve("Go", "Continue", { component: comp });
  const b = approve("Go", "Continue", { component: { ...comp, instanceId: "I2:2" } });
  const c = approve("Go", "Continue", { component: { ...comp, layerId: "6:6" } });
  const r = run([a, b, c]);
  assert.deepEqual([1, 2, 3].map((i) => cellOf(r, i, "instance_count_in_export")), ["2", "2", "1"]);
  assert.equal(cellOf(r, 1, "component_key"), "key123");
  assert.equal(cellOf(r, 1, "component_set"), "Button");
});

test("master file: optional groups can be left out, and a backup carries no handoff columns", () => {
  const d = approve("a", "b");
  const lean = buildExport({ items: [d], fileKey: KEY, exportId: "e", exportedAt: "t", since: null, options: { refs: false, author: false, handoff: true } });
  for (const gone of ["page", "screen", "location", "layer", "reviewer", "updated", "approved_by", "approved_at"]) assert.ok(!lean.rows[0]!.includes(gone), gone);
  for (const kept of ["change_id", "id", "figma_url", "handoff_state", "approved_copy", "copy_hash"]) assert.ok(lean.rows[0]!.includes(kept), kept);
  assert.equal(validateHandoff(toCsv(lean.rows)).ok, true);
  const backup = buildExport({ items: [d], fileKey: KEY, exportId: "e", exportedAt: "t", since: null, options: { refs: true, author: true, handoff: false } });
  assert.ok(!backup.rows[0]!.includes("handoff_state"));
  assert.equal(backup.approved, 0);
  assert.equal(validateHandoff(toCsv(backup.rows)).ok, false, "a backup is not accepted as a handoff");
});

test("master file: round trips awkward text through CSV and the validator", () => {
  const texts = ["- not a formula", "=SUM(A1)", "+1 member", "@mention", "'quoted", "Say \"hi\",\nthere", " padded ", "日本語 — é 😀", "line1\r\nline2"];
  const items = texts.map((t) => approve("old " + t, t));
  const check = validateHandoff(toCsv(run(items).rows));
  assert.deepEqual(check.problems, []);
  assert.deepEqual(check.apply.map((x) => x.approved_copy), texts);
  assert.deepEqual(check.apply.map((x) => x.id), items.map((d) => d.nodeId));
});

test("a designer editing proposed or status in a spreadsheet cannot change what engineering applies", () => {
  const r = run([item("Old", { proposedCopy: "Draft", status: "proposed" }), approve("Old2", "Final")]);
  const csv = toCsv(r.rows);
  const t = parseCsv(csv);
  const h = t[0]!;
  t[1]![h.indexOf("status")] = "approved"; // sheet edit: marks a draft approved
  t[2]![h.indexOf("proposed")] = "Something else"; // sheet edit: rewords the approved row
  const check = validateHandoff(toCsv(t));
  assert.deepEqual(check.problems, []);
  assert.deepEqual(check.apply.map((x) => x.approved_copy), ["Final"], "only the plugin-written approval counts, with its original wording");
});

test("validator catches edited copy, duplicates, missing columns, unknown schema and state", () => {
  const r = run([approve("a", "b"), approve("c", "d")]);
  assert.equal(validateHandoff(toCsv(r.rows)).ok, true);
  const t = () => r.rows.map((x) => [...x]);
  const col = (n: string) => r.rows[0]!.indexOf(n);
  const edited = t(); edited[1]![col("approved_copy")] = "changed in a spreadsheet";
  assert.match(validateHandoff(toCsv(edited)).problems[0]!, /copy_hash/);
  assert.match(validateHandoff(toCsv([r.rows[0]!, r.rows[1]!, r.rows[1]!])).problems.join(" "), /twice/);
  assert.match(validateHandoff(toCsv([["change_id"], ["x"]])).problems[0]!, /Missing columns/);
  const sv = t(); sv[1]![col("schema_version")] = "2";
  assert.match(validateHandoff(toCsv(sv)).problems[0]!, /schema_version/);
  const st = t(); st[1]![col("handoff_state")] = "maybe";
  assert.match(validateHandoff(toCsv(st)).problems[0]!, /handoff_state/);
});

test("incremental: unchanged approvals are marked delivered, new or reworded ones approved", () => {
  const a = approve("a", "b");
  const b = approve("c", "d");
  const first = run([a, b]);
  assert.equal(first.approved, 2);
  const since: HandoffHistoryEntry = { id: "exp_1", at: "t", by: "Ana", mode: "all", count: 2, items: first.items };
  const bChanged = { ...b, record: { ...b.record!, proposedCopy: "e", approvedRev: 2 } };
  const c = approve("f", "g");
  const second = run([a, bChanged, c], since);
  assert.deepEqual(states(second), ["delivered", "approved", "approved"]);
  assert.equal(second.approved, 2);
  assert.equal(second.delivered, 1);
  assert.equal(cellOf(second, 1, "approved_copy"), "b", "delivered rows stay self-contained");
  assert.deepEqual(Object.keys(second.items).sort(), [a, b, c].map((d) => d.record!.id).sort());
  assert.equal(second.items[b.record!.id], 2);
  assert.deepEqual(validateHandoff(toCsv(second.rows)).apply.map((x) => x.approved_copy), ["e", "g"]);
});

test("incremental: an approval withdrawn since the earlier export is a retracted row", () => {
  const a = approve("a", "b");
  const first = run([a]);
  const since: HandoffHistoryEntry = { id: "exp_1", at: "t", by: "", mode: "all", count: 1, items: first.items };
  const withdrawn = { ...a, record: { ...a.record!, status: "proposed" as const, approvedBy: undefined, approvedAt: undefined } };
  const second = run([withdrawn], since);
  assert.equal(second.approved, 0);
  assert.equal(second.retracted, 1);
  const check = validateHandoff(toCsv(second.rows));
  assert.deepEqual(check.problems, []);
  assert.equal(check.rows[0]!.handoff_state, "retracted");
  assert.equal(check.rows[0]!.approved_copy, "");
  assert.equal(check.rows[0]!.approved_rev, "1");
  assert.equal(check.apply.length, 0);
  assert.equal(Object.keys(second.items).length, 0);
});

test("a full export never inherits earlier state", () => {
  const a = approve("a", "b");
  assert.deepEqual(run([a], null).items, { [a.record!.id]: 1 });
});

test("import: the master file re-imports; handoff columns are ignored; a changed layer id is rematched by change id", () => {
  const a = item("Old", { proposedCopy: "Draft", status: "proposed" });
  const b = approve("Old2", "Final");
  const table = parseCsv(toCsv(run([a, b]).rows));
  const h = table[0]!;
  table[1]![h.indexOf("proposed")] = "Draft 2";
  const toItem = (d: DiscoveredText): PlanItem => ({ nodeId: d.nodeId, recordId: d.record!.id, text: d.text, record: d.record! });
  const plan = planImport(table, [a, b].map(toItem));
  assert.equal(plan.fatal, null);
  assert.deepEqual(plan.rows.map((x) => x.kind), ["update", "unchanged"]);
  assert.equal(plan.rows[0]!.patch.proposedCopy, "Draft 2");
  assert.equal(plan.rows[1]!.patch.proposedCopy, undefined);
  // the same records in another file: new node ids, same change ids
  const moved = [a, b].map((d) => toItem({ ...d, nodeId: "9:" + d.nodeId.split(":")[1] }));
  const plan2 = planImport(table, moved);
  assert.deepEqual(plan2.rows.map((x) => x.kind), ["update", "unchanged"]);
  assert.equal(plan2.rows[0]!.nodeId, moved[0]!.nodeId);
  assert.match(plan2.rows[0]!.warnings.join(" "), /change id/);
});

test("file links: key from design, file, board and branch links; junk is refused", () => {
  assert.equal(parseFileKey(`https://www.figma.com/design/${KEY}/My-File?node-id=1-2`), KEY);
  assert.equal(parseFileKey(`https://www.figma.com/file/${KEY}/My-File`), KEY);
  assert.equal(parseFileKey(`https://www.figma.com/design/${KEY}/branch/ZyXwVuTsRqPoNmLkJiHgFe/My-File`), "ZyXwVuTsRqPoNmLkJiHgFe");
  assert.equal(parseFileKey(KEY), KEY);
  assert.equal(parseFileKey("https://example.com/design/" + KEY), null);
  assert.equal(parseFileKey("hello"), null);
});

test("urls, content keys and export ids", () => {
  assert.equal(figmaUrl(KEY, "I12:3;45:6"), `https://www.figma.com/design/${KEY}?node-id=I12-3%3B45-6`);
  assert.equal(figmaUrl("", "1:2"), "");
  assert.equal(contentKeyFromName("Title [ key = home.title ]"), "home.title");
  assert.equal(contentKeyFromName("Title"), "");
  assert.match(newExportId(new Date("2026-03-01T10:00:00Z")), /^exp_20260301_[2-9a-hjkmnp-z]{4}$/);
});
