import { strFromU8, unzipSync } from "fflate";
import { analyze, guidelineVersionOf, type Analysis } from "./analyze.ts";
import { proposalsFrom } from "./propose.ts";
import type { Proposal, RuleSetSummary, StoredRules } from "./stored.ts";

export type { RuleSetSummary };

// Reads an uploaded guideline package (a zip, or loose .md files) into {name, text} files and builds the rule set.
// Pure and bounded: runs in the plugin UI, never throws, and every refusal says why. Nothing here touches Figma.

export const LIMITS = {
  zipBytes: 10 * 1024 * 1024,
  mdBytes: 1024 * 1024,
  totalBytes: 8 * 1024 * 1024,
  files: 200,
} as const;

export interface GuidelineFile { name: string; text: string }
export interface Skipped { name: string; reason: string }
export interface Ingested { files: GuidelineFile[]; skipped: Skipped[]; error?: string }

const kb = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} kB`;
/** A forward-slash path without drive letters, leading slashes or "..". Only ever a label and an id ingredient. */
const clean = (n: string) => n.replace(/\\/g, "/").split("/").filter((p) => p && p !== "." && p !== "..").join("/");
const isMd = (n: string) => /\.(md|markdown)$/i.test(n);
const ignorable = (n: string) => n.split("/").some((p) => p.startsWith(".") || p === "__MACOSX");

/** Apply the shared limits to files that are already text (loose uploads). */
function bound(list: GuidelineFile[], skipped: Skipped[]): Ingested {
  const files: GuidelineFile[] = [];
  let total = 0;
  for (const f of list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) /* code-point order: the same on every machine */) {
    const size = f.text.length;
    if (files.length >= LIMITS.files) { skipped.push({ name: f.name, reason: `more than ${LIMITS.files} files` }); continue; }
    if (size > LIMITS.mdBytes) { skipped.push({ name: f.name, reason: `larger than ${kb(LIMITS.mdBytes)}` }); continue; }
    if (total + size > LIMITS.totalBytes) { skipped.push({ name: f.name, reason: `the package is larger than ${kb(LIMITS.totalBytes)} in total` }); continue; }
    total += size;
    files.push(f);
  }
  if (files.length === 0) return { files, skipped, error: "No Markdown (.md) guideline files were found." };
  return { files, skipped };
}

/** Loose files chosen in the picker. */
export function ingestFiles(list: readonly GuidelineFile[]): Ingested {
  const skipped: Skipped[] = [];
  const md: GuidelineFile[] = [];
  for (const f of list) {
    const name = clean(f.name);
    if (!name || ignorable(name)) continue;
    if (!isMd(name)) { skipped.push({ name, reason: "not a Markdown file" }); continue; }
    md.push({ name, text: f.text });
  }
  return bound(md, skipped);
}

/** A zip. Entries are judged by their declared size BEFORE anything is decompressed. */
export function ingestZip(bytes: Uint8Array): Ingested {
  const skipped: Skipped[] = [];
  if (bytes.length > LIMITS.zipBytes) return { files: [], skipped, error: `The zip is ${kb(bytes.length)}; the limit is ${kb(LIMITS.zipBytes)}.` };
  let entries: Record<string, Uint8Array>;
  let total = 0, count = 0;
  try {
    entries = unzipSync(bytes, {
      filter(f) {
        const name = clean(f.name);
        if (f.name.endsWith("/") || !name || ignorable(name)) return false;
        if (!isMd(name)) { skipped.push({ name, reason: "not a Markdown file" }); return false; }
        if (f.originalSize > LIMITS.mdBytes) { skipped.push({ name, reason: `larger than ${kb(LIMITS.mdBytes)}` }); return false; }
        if (count >= LIMITS.files) { skipped.push({ name, reason: `more than ${LIMITS.files} files` }); return false; }
        if (total + f.originalSize > LIMITS.totalBytes) { skipped.push({ name, reason: `the package is larger than ${kb(LIMITS.totalBytes)} in total` }); return false; }
        total += f.originalSize; count++;
        return true;
      },
    });
  } catch {
    return { files: [], skipped, error: "This does not look like a readable zip file (it may be damaged, encrypted or not a zip)." };
  }
  const list: GuidelineFile[] = [];
  for (const [raw, data] of Object.entries(entries)) {
    if (data.length > LIMITS.mdBytes) { skipped.push({ name: clean(raw), reason: `larger than ${kb(LIMITS.mdBytes)} once unpacked` }); continue; }
    list.push({ name: clean(raw), text: strFromU8(data) });
  }
  return bound(list, skipped);
}

export interface RuleSetBuild { stored: StoredRules; summary: RuleSetSummary; /** Kept in memory by the UI for the report download; never posted. */ analysis: Analysis; /** Rules proposed from prose for a person to accept or ignore (analysis only). */ proposals: Proposal[] }

/**
 * Parse the files into the rule set the plugin will store, plus a summary for the Settings page.
 * A rule that a validation ERROR points at (matches everything, rewrites its own output, undoes another rule) is left
 * out: running it would produce wrong suggestions. The report still lists it. Warnings do not exclude a rule.
 */
export function buildRuleSet(files: readonly GuidelineFile[], skipped: readonly Skipped[] = []): RuleSetBuild {
  const a = analyze([...files]);
  const blocked = new Set(a.findings.filter((f) => f.severity === "error").flatMap((f) => f.ruleIds));
  const kept = a.rules.filter((r) => !blocked.has(r.id));
  const stored: StoredRules = { convention: a.convention, guidelineVersion: guidelineVersionOf(kept), rules: kept.map((r) => ({ id: r.id, kind: r.kind, trigger: r.trigger, replacement: r.replacement, caseSensitive: r.caseSensitive, wholeWord: r.wholeWord, confidence: r.confidence, file: r.source.file, section: r.source.section, line: r.source.line })) };
  const errors = a.findings.filter((f) => f.severity === "error").length;
  const { structured, candidates, judgment, invalid, unknown, ruleHealth } = a.metrics;
  return { stored, analysis: a, proposals: proposalsFrom(a, stored.rules), summary: { convention: a.convention, guidelineVersion: stored.guidelineVersion, files: files.length, units: a.metrics.units, rules: kept.length, excluded: a.rules.length - kept.length, referenceRows: a.metrics.referenceRows, metrics: { structured, candidates, judgment, invalid, unknown, ruleHealth }, errors, warnings: a.findings.length - errors, skipped: [...skipped] } };
}
