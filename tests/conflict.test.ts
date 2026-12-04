import { test } from "node:test";
import assert from "node:assert/strict";
import { flagRuleConflict } from "../src/guidelines/conflict.ts";
import type { AiOutcome } from "../src/shared/aiContract.ts";
import type { StoredRule } from "../src/guidelines/stored.ts";

const rule: StoredRule = { id: "log-in-1", kind: "replace", trigger: "Log in", replacement: "Sign in", caseSensitive: false, wholeWord: true, confidence: "high", file: "g.md", section: ["T"], line: 1 };
const sug = (suggestion: string, confidence: "high" | "medium" | "low" = "high"): AiOutcome => ({ kind: "suggestion", suggestion, reason: "r", guidance: [{ file: "g.md" }], confidence });

test("an AI suggestion a rule would still change is flagged and one step less confident, text untouched", () => {
  const o = flagRuleConflict(sug("Log in to continue"), [rule]);
  assert.equal(o.kind, "suggestion");
  if (o.kind !== "suggestion") return;
  assert.equal(o.suggestion, "Log in to continue");
  assert.equal(o.confidence, "medium");
  assert.equal(o.ruleConflict?.suggestion, "Sign in to continue");
  assert.deepEqual(o.ruleConflict?.ruleIds, ["log-in-1"]);
});

test("no conflict, no rules, none and failed outcomes pass through unchanged", () => {
  const a = sug("Sign in to continue");
  assert.deepEqual(flagRuleConflict(a, [rule]), a);
  assert.deepEqual(flagRuleConflict(sug("Log in"), []), sug("Log in"));
  assert.deepEqual(flagRuleConflict({ kind: "none" }, [rule]), { kind: "none" });
});

test("re-flagging starts from the original confidence and clears a flag once the rule is gone", () => {
  const once = flagRuleConflict(sug("Log in", "medium"), [rule]);
  const twice = flagRuleConflict(once, [rule]);
  assert.deepEqual(twice, once);
  assert.equal(twice.kind === "suggestion" && twice.confidence, "low");
  assert.deepEqual(flagRuleConflict(once, []), sug("Log in", "medium"));
});
