import { SYNC_DEBOUNCE_MS, SYNC_MAX_CHECK, SYNC_MAX_READ, foldChanges, type RawChange } from "../shared/sync.ts";
import type { DiscoveredText } from "../shared/types.ts";
import { describeNode } from "./describe.ts";
import { isOwnedNode, syncMarkers } from "./markers.ts";
import { loadLedger } from "./store.ts";
import { post, tick } from "./util.ts";

// Keeps the listed layers current while the design changes, without scanning again (SPEC.md §25). It only reads and
// posts: it never writes a record, so it cannot loop with Apply or the markers, and it never touches a proposal. A
// proposal whose layer text changed shows as a conflict because the item is described the way a scan describes it.

interface Scope { rootIds: Set<string>; page: boolean; includeInstanceText: boolean }

let scope: Scope | null = null;
const listed = new Set<string>();
let paused = false;
let bound: PageNode | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let pending: RawChange[] = [];
let flushing = false;

/** What the last scan looked at, and which layers it listed. New and removed layers are judged against this. */
export function setSyncScope(s: { rootIds: string[]; page: boolean; includeInstanceText: boolean }, ids: readonly string[]): void {
  scope = { rootIds: new Set(s.rootIds), page: s.page, includeInstanceText: s.includeInstanceText };
  listed.clear();
  for (const id of ids) listed.add(id);
  pending = [];
}
/** Layers the person opened from the canvas join the list; they are kept current like any other. */
export const watchIds = (ids: readonly string[]): void => { for (const id of ids) listed.add(id); };
/** A scan is reading the design itself: events during it are dropped, the scan sees the result. */
export const setSyncPaused = (on: boolean): void => { paused = on; if (on) { pending = []; if (timer) { clearTimeout(timer); timer = undefined; } } };

const onChange = (e: NodeChangeEvent): void => {
  if (paused || !scope) return;
  for (const c of e.nodeChanges) {
    try {
      const n = c.node;
      if (!n.removed && isOwnedNode(n as SceneNode)) continue; // our own markers
      pending.push({ type: c.type, id: n.id, nodeType: n.type, ...(c.type === "PROPERTY_CHANGE" ? { properties: c.properties as string[] } : {}) });
    } catch { /* a node removed while the event was being read */ }
  }
  if (pending.length > 5000) pending = pending.slice(-5000); // a runaway burst: the overflow notice covers it
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = undefined; void flush(); }, SYNC_DEBOUNCE_MS);
};

/** Follow the current page. Call at start and whenever the page changes: the old page's listener is removed. */
export function bindSync(): void {
  try {
    if (bound) bound.off("nodechange", onChange);
    bound = figma.currentPage;
    bound.on("nodechange", onChange);
  } catch (e) { console.warn("[ContentBuddy] could not follow document changes", e); }
}
export function resetSyncScope(): void { scope = null; listed.clear(); pending = []; }

function inScope(n: SceneNode): boolean {
  if (!scope) return false;
  if (scope.page) return true; // the listener is on the current page
  for (let p: BaseNode | null = n; p && p.type !== "PAGE"; p = p.parent) if (scope.rootIds.has(p.id)) return true;
  return false;
}

async function textNode(id: string): Promise<TextNode | null> {
  const n = await figma.getNodeByIdAsync(id);
  return n && !n.removed && n.type === "TEXT" ? n : null;
}

async function flush(): Promise<void> {
  if (flushing) { timer = setTimeout(() => { timer = undefined; void flush(); }, SYNC_DEBOUNCE_MS); return; }
  flushing = true;
  const batch = pending;
  pending = [];
  try {
    if (paused || !scope) return;
    const plan = foldChanges(batch, listed);
    const ledger = loadLedger();
    const changed: DiscoveredText[] = [], added: DiscoveredText[] = [], removed: string[] = [];
    let overflow = false;
    const describe = (n: TextNode): DiscoveredText | null => {
      const { item, insideInstance } = describeNode(n, figma.currentPage.id, ledger);
      return insideInstance && !scope!.includeInstanceText ? null : item;
    };
    const take = <T>(list: T[]): T[] => { if (list.length > SYNC_MAX_READ) overflow = true; return list.slice(0, SYNC_MAX_READ); };

    for (const id of take(plan.refresh)) {
      try {
        const n = await textNode(id);
        if (!n) { if (listed.has(id)) removed.push(id); continue; }
        const it = describe(n);
        if (it && listed.has(id)) changed.push(it);
        else if (it && inScope(n) && !isOwnedNode(n)) { added.push(it); listed.add(id); }
        else if (!it && listed.has(id)) removed.push(id); // now counts as instance text, e.g. after a swap
      } catch (e) { console.warn("[ContentBuddy] sync could not read", id, e); }
    }
    const fresh = new Set<string>();
    let read = 0;
    for (const id of take(plan.created)) {
      try {
        const n = await figma.getNodeByIdAsync(id);
        if (!n || n.removed || !("visible" in n) || isOwnedNode(n)) continue;
        const texts: TextNode[] = n.type === "TEXT" ? [n] : "findAllWithCriteria" in n ? n.findAllWithCriteria({ types: ["TEXT"] }) : [];
        for (const t of texts) {
          if (read++ >= SYNC_MAX_READ) { overflow = true; break; }
          if (fresh.has(t.id) || listed.has(t.id) || isOwnedNode(t) || !inScope(t)) continue;
          const it = describe(t);
          if (it) { fresh.add(t.id); added.push(it); listed.add(t.id); }
        }
      } catch (e) { console.warn("[ContentBuddy] sync could not read new node", id, e); }
    }
    for (const id of plan.deleted) { if (listed.delete(id)) removed.push(id); }
    if (plan.checkListed) { // text inside a deleted frame is not reported one by one: ask about each listed layer
      let i = 0;
      for (const id of [...listed].slice(0, SYNC_MAX_CHECK)) {
        try { const n = await figma.getNodeByIdAsync(id); if (!n || n.removed) { listed.delete(id); removed.push(id); } } catch { listed.delete(id); removed.push(id); }
        if (++i % 100 === 0) await tick();
      }
      if (listed.size > SYNC_MAX_CHECK) overflow = true;
    }
    if (changed.length + added.length + removed.length > 0 || overflow) {
      post({ type: "SYNC_UPDATE", changed, added, removed, overflow });
      if (changed.some((c) => c.record)) void syncMarkers(); // a conflict turns the dot to Needs attention
    }
  } catch (e) {
    console.warn("[ContentBuddy] sync failed", e);
  } finally {
    flushing = false;
  }
}
