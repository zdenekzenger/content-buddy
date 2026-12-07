import test from "node:test";
import assert from "node:assert/strict";
import { analyze, toStored } from "../src/guidelines/analyze.ts";
import { makeEntry } from "../src/shared/aiState.ts";
import type { DiscoveredText } from "../src/shared/types.ts";
import type { RuleSetSummary } from "../src/guidelines/stored.ts";

const rootData = new Map<string, string>();
const posted: { type: string; [k: string]: unknown }[] = [];
(globalThis as unknown as { figma: unknown }).figma = {
  editorType: "figma", currentUser: { name: "Zed" },
  clientStorage: { getAsync: async () => undefined, setAsync: async () => {} },
  root: {
    getSharedPluginDataKeys: () => [...rootData.keys()],
    getSharedPluginData: (_n: string, k: string) => rootData.get(k) ?? "",
    setSharedPluginData: (_n: string, k: string, v: string) => { if (v === "") rootData.delete(k); else rootData.set(k, v); },
  },
  ui: { postMessage: (m: { type: string }) => posted.push(m) },
  currentPage: { children: [], selection: [], findAllWithCriteria: () => [] },
  getNodeByIdAsync: async () => null, viewport: { zoom: 1 },
};
const { saveRules, sendRules, setSuppressed, clearRules } = await import("../src/sandbox/rules.ts");
const { saveAi } = await import("../src/sandbox/ai.ts");

const md = (use: string) => `# G\n\n## Wording\n\n| Don't use | Use |\n|---|---|\n| Log in | ${use} |\n`;
const build = (use: string) => { const s = toStored(analyze([{ name: "g.md", text: md(use) }]).rules); return { stored: s, summary: { guidelineVersion: s.guidelineVersion, rules: s.rules.length } as unknown as RuleSetSummary }; };
const last = (type: string) => [...posted].reverse().find((m) => m.type === type) as { type: string; state?: { stored: { rules: unknown[]; guidelineVersion: string } | null; meta: { by: string } | null; suppressions: { ruleId: string }[] }; impact?: { needsConfirm: boolean; openSuggestions: number } } | undefined;
const keys = () => [...rootData.keys()].sort();

test("nothing stored: RULES_DATA is empty", () => {
  sendRules();
  assert.equal(last("RULES_DATA")!.state!.stored, null);
});

test("the first upload is stored in chunks plus meta, with who and when", () => {
  const a = build("Sign in");
  saveRules(a.stored, a.summary, false);
  assert.deepEqual(keys(), ["g:0", "g:meta"]);
  const st = last("RULES_DATA")!.state!;
  assert.equal(st.stored!.rules.length, 1);
  assert.equal(st.meta!.by, "Zed");
});

test("replacing a rule set that has an open suggestion asks first and writes nothing until confirmed", async () => {
  const a = build("Sign in");
  const dt: DiscoveredText = { nodeId: "1:1", text: "Log in", nodeName: "n", screenId: "", screenName: "", screenContext: "", parentName: "p", pageName: "P", locationPath: [], location: "P", flags: { hidden: false, locked: false, insideInstance: false, missingFont: false, mixedFonts: false, boundToVariable: false } };
  saveAi([makeEntry(dt, { kind: "suggestion", suggestion: "Sign in", reason: "r", guidance: [{ file: "g.md" }], confidence: "high" }, a.stored.guidelineVersion, "t")], a.stored.guidelineVersion);
  const before = rootData.get("g:meta");
  const b = build("Log on");
  posted.length = 0;
  saveRules(b.stored, b.summary, false);
  assert.equal(last("RULES_IMPACT")!.impact!.needsConfirm, true);
  assert.equal(last("RULES_IMPACT")!.impact!.openSuggestions, 1);
  assert.equal(rootData.get("g:meta"), before);
  saveRules(b.stored, b.summary, true);
  assert.equal(last("RULES_DATA")!.state!.stored!.guidelineVersion, b.stored.guidelineVersion);
  assert.notEqual(rootData.get("g:meta"), before);
});

test("suppressions are stored apart, survive a replace and a clear, and can be lifted", () => {
  const cur = last("RULES_DATA")!.state!.stored!;
  const id = (cur.rules[0] as { id: string }).id;
  setSuppressed(id, true);
  assert.deepEqual(last("RULES_DATA")!.state!.suppressions.map((s) => s.ruleId), [id]);
  assert.ok(rootData.has("g:sup"));
  clearRules();
  assert.equal(last("RULES_DATA")!.state!.stored, null);
  assert.deepEqual(keys().filter((k) => k !== "g:sup" && !k.startsWith("a:")), []);
  assert.equal(last("RULES_DATA")!.state!.suppressions.length, 1);
  setSuppressed(id, false);
  assert.equal(last("RULES_DATA")!.state!.suppressions.length, 0);
});

const { decideProposal } = await import("../src/sandbox/rules.ts");
const { proposalsFrom } = await import("../src/guidelines/propose.ts");

test("proposals: pending is stored, accept needs wording, decisions survive a new upload, undo puts it back", () => {
  clearRules();
  const text = `${md("Sign in")}\nUse "Tap" instead of "Click".\n\nDon't use "login" as a noun.\n`;
  const an = analyze([{ name: "g.md", text }]);
  const s = toStored(an.rules);
  const props = proposalsFrom(an, s.rules);
  saveRules(s, { guidelineVersion: s.guidelineVersion, rules: s.rules.length } as unknown as RuleSetSummary, true, props);
  let st = last("RULES_DATA")!.state as unknown as { proposals: { pending: { id: string; trigger: string }[]; ignored: unknown[]; accepted: { trigger: string }[] } };
  assert.equal(st.proposals.pending.length, 2);
  const tap = st.proposals.pending.find((p) => p.trigger === "Click")!, login = st.proposals.pending.find((p) => p.trigger === "login")!;
  posted.length = 0;
  decideProposal(login.id, "accept"); // no wording given
  assert.equal((posted.find((m) => m.type === "ERROR") as { context?: string } | undefined)?.context, "RULES_PROPOSAL");
  decideProposal(login.id, "accept", "account");
  decideProposal(tap.id, "ignore");
  st = last("RULES_DATA")!.state as unknown as typeof st;
  assert.deepEqual([st.proposals.pending.length, st.proposals.ignored.length, st.proposals.accepted.map((r) => r.trigger)], [0, 1, ["login"]]);
  // a new upload of the same files does not propose them again
  saveRules(s, { guidelineVersion: s.guidelineVersion, rules: s.rules.length } as unknown as RuleSetSummary, true, props);
  st = last("RULES_DATA")!.state as unknown as typeof st;
  assert.equal(st.proposals.pending.length, 0);
  decideProposal(login.id, "undo");
  decideProposal(tap.id, "undo");
  st = last("RULES_DATA")!.state as unknown as typeof st;
  assert.deepEqual([st.proposals.pending.length, st.proposals.ignored.length, st.proposals.accepted.length], [2, 0, 0]);
});
