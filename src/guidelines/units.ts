import { tidy } from "./hash.ts";

// Splits a Markdown file into "guidance units" with source line numbers (docs/guidelines-convention-provisional-v0.md).
// A unit is a table row, a list item, a paragraph under a heading, or a `cb-rule` block. Headings, front matter,
// HTML comments and other fenced code are not units, so they are not in any denominator.

export type UnitKind = "table-row" | "list-item" | "paragraph" | "rule-block";

export interface Table { index: number; section: string[]; line: number; header: string[]; rows: { line: number; cells: string[]; marks: Mark[] }[] }
/** A ✅ or ❌ at the start of a cell says which wording is right and which is wrong. */
export type Mark = "good" | "bad" | "";
export interface Heading { title: string; level: number; line: number; path: string[] }
export interface Unit {
  file: string;
  section: string[];
  /** 1-based line of the first line of the unit. */
  line: number;
  endLine: number;
  kind: UnitKind;
  /** Plain text: Markdown emphasis, links and code ticks removed. For a table row, the cells joined with " | ". */
  text: string;
  /** Table units: which table and its cells. */
  table?: number;
  cells?: string[];
  marks?: Mark[];
  /** Rule blocks: raw lines inside the fence. */
  block?: string[];
}
export interface Split { units: Unit[]; tables: Table[]; headings: Heading[] }

export function plain(s: string): string {
  return tidy(s.replace(/\\\|/g, "|").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(^|[^\w])[*_]([^*_]+)[*_](?=$|[^\w])/g, "$1$2").replace(/`([^`]*)`/g, "$1"));
}

const SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] { return splitRowFull(line).cells; }
function splitRowFull(line: string): { cells: string[]; marks: Mark[] } {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") { cur += "\\|"; i++; continue; }
    if (s[i] === "|") { cells.push(cur); cur = ""; continue; }
    cur += s[i];
  }
  cells.push(cur);
  const marks = cells.map((c): Mark => { const t = plain(c); return /^[✅✔✓]/u.test(t) ? "good" : /^[❌✖✗]/u.test(t) ? "bad" : ""; });
  return { cells: cells.map((c) => plain(c).replace(/^[✅❌✔✖✓✗]\uFE0F?\s*/u, "")), marks };
}

/** Removes HTML comments (also multi-line) but keeps line numbering. Comments never count as guidance and never change a version. */
function stripComments(lines: string[]): string[] {
  let inC = false;
  return lines.map((l) => {
    let out = "", i = 0;
    while (i < l.length) {
      if (inC) { const e = l.indexOf("-->", i); if (e < 0) { i = l.length; } else { inC = false; i = e + 3; } }
      else { const s = l.indexOf("<!--", i); if (s < 0) { out += l.slice(i); i = l.length; } else { out += l.slice(i, s); inC = true; i = s + 4; } }
    }
    return out;
  });
}

export function splitUnits(file: string, markdown: string): Split {
  const raw = markdown.replace(/^﻿/, "").split(/\r?\n/);
  const lines = stripComments(raw);
  const units: Unit[] = [], tables: Table[] = [], headings: Heading[] = [];
  const stack: string[] = [];
  let i = 0;
  if (lines[0]?.trim() === "---") { // front matter
    let j = 1;
    while (j < lines.length && lines[j]!.trim() !== "---") j++;
    if (j < lines.length) i = j + 1;
  }
  let para: { line: number; end: number; text: string[]; kind: "paragraph" | "list-item"; quote?: boolean } | null = null;
  const flush = () => {
    if (para) {
      const text = plain(para.text.join(" "));
      // Boilerplate banner ("Source: Confluence … working copy") is navigation/provenance, not guidance.
      if (text && !(para.quote && /^Source:/i.test(text))) units.push({ file, section: [...stack].filter(Boolean), line: para.line, endLine: para.end, kind: para.kind, text });
    }
    para = null;
  };
  for (; i < lines.length; i++) {
    const line = lines[i]!;
    const n = i + 1;
    if (line.trim() === "") { flush(); continue; }
    const fence = /^\s*(```+|~~~+)\s*([^\s`]*)/.exec(line);
    if (fence) {
      flush();
      const mark = fence[1]!, info = fence[2]!;
      const body: string[] = [];
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim().startsWith(mark.slice(0, 3))) { body.push(lines[j]!); j++; }
      if (info === "cb-rule") units.push({ file, section: [...stack].filter(Boolean), line: n, endLine: Math.min(j + 1, lines.length), kind: "rule-block", text: plain(body.join(" ")), block: body });
      i = j; // skip the closing fence
      continue;
    }
    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      const level = h[1]!.length, title = plain(h[2]!);
      stack.length = level - 1;
      for (let k = 0; k < level - 1; k++) stack[k] ??= "";
      stack[level - 1] = title;
      headings.push({ title, level, line: n, path: [...stack].filter(Boolean) });
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && SEP.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) { // table
      flush();
      const t: Table = { index: tables.length, section: [...stack].filter(Boolean), line: n, header: splitRow(line), rows: [] };
      let j = i + 2;
      while (j < lines.length && lines[j]!.trim() !== "" && lines[j]!.includes("|")) {
        const { cells, marks } = splitRowFull(lines[j]!);
        t.rows.push({ line: j + 1, cells, marks });
        units.push({ file, section: t.section, line: j + 1, endLine: j + 1, kind: "table-row", text: cells.join(" | "), table: t.index, cells, marks });
        j++;
      }
      tables.push(t);
      i = j - 1;
      continue;
    }
    const li = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li && /^\[[^\]]*\]\(#[^)]*\)$/.test(li[1]!.trim())) { flush(); continue; } // table-of-contents link
    if (li) { flush(); para = { line: n, end: n, text: [li[1]!], kind: "list-item" }; continue; }
    const text = line.replace(/^\s*>\s?/, "");
    if (para) { para.text.push(text.trim()); para.end = n; }
    else para = { line: n, end: n, text: [text.trim()], kind: "paragraph", ...(/^\s*>/.test(line) ? { quote: true } : {}) };
  }
  flush();
  return { units, tables, headings };
}
