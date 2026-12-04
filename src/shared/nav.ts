/**
 * Next index in `dir` from `from`, or null when there is nowhere to go.
 * With `skip`, indices for which skip(i) is true are passed over (e.g. already reviewed items).
 * `from` may be -1 (nothing selected): the first/last candidate is returned.
 */
export function stepIndex(len: number, from: number, dir: 1 | -1, skip?: (i: number) => boolean): number | null {
  let i = from === -1 ? (dir === 1 ? 0 : len - 1) : from + dir;
  for (; i >= 0 && i < len; i += dir) {
    if (!skip || !skip(i)) return i;
  }
  return null;
}

/** A proposal identical to the current design copy is no proposal at all. */
export function normalizeProposal(value: string, designText: string, applied: boolean): string {
  return !applied && value === designText ? "" : value;
}

/** Bounded in-memory history for plugin-level undo. */
export class UndoStack<T> {
  private items: T[] = [];
  private readonly max: number;
  constructor(max: number) { this.max = max; }
  push(v: T): void {
    this.items.push(v);
    if (this.items.length > this.max) this.items.shift();
  }
  pop(): T | undefined { return this.items.pop(); }
  clear(): void { this.items = []; }
  get size(): number { return this.items.length; }
}
