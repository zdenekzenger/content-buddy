import test from "node:test";
import assert from "node:assert/strict";
import { summarizeHistory } from "../src/shared/history.ts";
import { createRecord } from "../src/shared/ledger.ts";
import type { DiscoveredText, ReviewRecord } from "../src/shared/types.ts";

const disc = (): DiscoveredText => ({
  nodeId: "1:1", text: "Hi", nodeName: "t", screenId: "", screenName: "", screenContext: "", parentName: "Form", pageName: "Login", locationPath: ["Login screen", "Form"], location: "Login › Login screen",
  flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false },
});
const rec = (over: Partial<ReviewRecord>): ReviewRecord => ({ ...createRecord(disc(), { id: "x", now: "2026-01-01T00:00:00Z", reviewer: "" }), ...over });

test("summarizeHistory groups by page, buckets states, newest first", () => {
  const rows = summarizeHistory([
    rec({ id: "a", pageName: "Login", status: "approved", updatedAt: "2026-02-01T00:00:00Z" }),
    rec({ id: "b", pageName: "Login", status: "approved", appliedCopy: "Hi", proposedCopy: "Hi", updatedAt: "2026-03-01T00:00:00Z" }),
    rec({ id: "c", pageName: "Login", status: "proposed", proposedCopy: "x", syncState: "missing", updatedAt: "2026-01-05T00:00:00Z" }),
    rec({ id: "d", pageName: "Home", status: "proposed", proposedCopy: "Hello", locationPath: ["Home screen"], updatedAt: "2026-04-01T00:00:00Z" }),
  ]);
  assert.deepEqual(rows.map((r) => r.pageName), ["Home", "Login"]);
  const login = rows[1]!;
  assert.equal(login.total, 3);
  assert.deepEqual(login.buckets, { not_reviewed: 0, proposed: 0, approved: 1, applied: 1, attention: 1 });
  assert.equal(login.updatedAt, "2026-03-01T00:00:00Z");
  assert.deepEqual(login.screens, ["Login screen"]);
  assert.equal(rows[0]!.buckets.proposed, 1);
});

test("summarizeHistory caps screens and handles empty input", () => {
  assert.deepEqual(summarizeHistory([]), []);
  const many = ["A", "B", "C", "D", "E"].map((n, i) => rec({ id: String(i), locationPath: [n] }));
  const [e] = summarizeHistory(many, 2);
  assert.equal(e!.screens.length, 2);
  assert.equal(e!.screenCount, 5);
});
