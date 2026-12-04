/** CSV for Excel / Google Sheets round-trips (SPEC.md §8). Pure, no DOM. */

export const BOM = "﻿";
const DANGEROUS = /^[=+\-@\t\r]/;

/** Prefix a quote so spreadsheets never evaluate a cell as a formula. Reversed by `unguardCell`. */
export function guardCell(v: string): string {
  return DANGEROUS.test(v) || (v.startsWith("'") && (v.length > 1 && (DANGEROUS.test(v.slice(1)) || v[1] === "'"))) ? "'" + v : v;
}

export function unguardCell(v: string): string {
  return v.startsWith("'") && v.length > 1 && (DANGEROUS.test(v.slice(1)) || v[1] === "'") ? v.slice(1) : v;
}

export function escapeCell(v: string): string {
  const g = guardCell(v);
  return /[",\r\n]|^\s|\s$/.test(g) ? `"${g.replace(/"/g, '""')}"` : g;
}

/** UTF-8 BOM (so Excel detects the encoding) + CRLF line endings. */
export function toCsv(rows: string[][]): string {
  return BOM + rows.map((r) => r.map(escapeCell).join(",")).join("\r\n") + "\r\n";
}

/** Node ids like "1:23" are turned into times by Excel; a text prefix keeps them verbatim. */
export const ID_PREFIX = "node:";
export const idCell = (nodeId: string): string => ID_PREFIX + nodeId;
export function parseIdCell(v: string): string | null {
  const s = v.trim();
  return s.startsWith(ID_PREFIX) && s.length > ID_PREFIX.length ? s.slice(ID_PREFIX.length) : null;
}

export class CsvError extends Error {}

/** RFC 4180 parser: quoted cells, escaped quotes, embedded newlines, CRLF/LF/CR, BOM. Does not unguard cells. */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  const endCell = () => { row.push(cell); cell = ""; };
  const endRow = () => { endCell(); rows.push(row); row = []; };
  while (i < text.length) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      cell += c; i++; continue;
    }
    if (c === '"' && cell === "") { quoted = true; i++; continue; }
    if (c === ",") { endCell(); i++; continue; }
    if (c === "\r") { endRow(); i += text[i + 1] === "\n" ? 2 : 1; continue; }
    if (c === "\n") { endRow(); i++; continue; }
    cell += c; i++;
  }
  if (quoted) throw new CsvError("A quoted cell is never closed. The file may be truncated or damaged.");
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}
