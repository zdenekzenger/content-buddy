export interface DiffSeg { op: "eq" | "del" | "ins"; text: string }

// Words, whitespace runs, and punctuation runs are separate tokens so
// "Submit request." -> "Send request." shows only the changed word.
const TOKEN = /\s+|[\p{L}\p{N}'’]+|[^\s\p{L}\p{N}'’]+/gu;
const MAX_TOKENS = 1500; // O(n*m) table; beyond this show a plain replace

export function wordDiff(a: string, b: string): DiffSeg[] {
  if (a === b) return a === "" ? [] : [{ op: "eq", text: a }];
  const x = a.match(TOKEN) ?? [];
  const y = b.match(TOKEN) ?? [];
  if (x.length > MAX_TOKENS || y.length > MAX_TOKENS) {
    return [...(a ? [{ op: "del" as const, text: a }] : []), ...(b ? [{ op: "ins" as const, text: b }] : [])];
  }
  // LCS length table
  const w = y.length + 1;
  const t = new Uint16Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1]! + 1 : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!);
  const out: DiffSeg[] = [];
  const push = (op: DiffSeg["op"], text: string) => {
    const last = out[out.length - 1];
    if (last && last.op === op) last.text += text; else out.push({ op, text });
  };
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { push("eq", x[i]!); i++; j++; }
    else if (t[(i + 1) * w + j]! >= t[i * w + j + 1]!) push("del", x[i++]!);
    else push("ins", y[j++]!);
  }
  while (i < x.length) push("del", x[i++]!);
  while (j < y.length) push("ins", y[j++]!);
  return out;
}
