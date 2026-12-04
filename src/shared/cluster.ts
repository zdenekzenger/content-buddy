import type { PtKind } from "./markers.ts";

// Zoom-responsive marker layout (SPEC.md §15). Pure functions: no Figma API, fully testable.

/** Target on-screen sizes (px). Canvas size = px / zoom, so markers look the same size at any zoom. */
export const MARKER_PX = 12;
export const MARKER_PX_SELECTED = 18;
export const CLUSTER_PX = 22;
/** Two markers closer than this many screen pixels are combined. */
export const CLUSTER_RADIUS_PX = 26;
/** Zoom is quantised to steps of this factor so zooming does not rewrite every node on every wheel tick. */
export const ZOOM_STEP = 1.35;
export const ZOOM_MIN = 0.02;
export const ZOOM_MAX = 64;

export const zoomLevel = (zoom: number): number => Math.round(Math.log(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom))) / Math.log(ZOOM_STEP));
export const levelZoom = (level: number): number => Math.pow(ZOOM_STEP, level);

export interface Pt { id: string; x: number; y: number; kind: PtKind; /** the layer this marker is for: a status marker and an AI marker of one layer count once */ group?: string; /** place beside a status marker on the same layer (0 = normal, 1 = one slot further left) */ slot?: number; /** never merged into a cluster (the item selected in the plugin) */ pinned?: boolean }
export interface Cluster { key: string; x: number; y: number; members: Pt[]; kind: PtKind | "mixed" }

export function clusterKind(members: readonly Pt[]): PtKind | "mixed" {
  const first = members[0]?.kind;
  if (!first) return "mixed";
  return members.every((m) => m.kind === first) ? first : "mixed";
}

/**
 * Greedy leader clustering on a grid (O(n) for typical layouts): points are visited in a fixed order, each joins the
 * nearest cluster whose centroid is within `radius` (canvas units), else starts its own. Deterministic, so unchanged
 * input gives identical keys and the caller can skip rewriting nodes.
 */
export function clusterPoints(points: readonly Pt[], radius: number): Cluster[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : 1));
  const cell = Math.max(radius, 1e-6);
  type Acc = { sx: number; sy: number; members: Pt[]; open: boolean };
  const accs: Acc[] = [];
  const grid = new Map<string, Acc[]>();
  const keyOf = (x: number, y: number) => `${Math.floor(x / cell)}:${Math.floor(y / cell)}`;
  const r2 = radius * radius;
  for (const p of sorted) {
    if (!p.pinned) {
      const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell);
      let best: Acc | null = null, bd = Infinity;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const a of grid.get(`${cx + dx}:${cy + dy}`) ?? []) {
          if (!a.open) continue;
          const mx = a.sx / a.members.length, my = a.sy / a.members.length;
          const d = (mx - p.x) ** 2 + (my - p.y) ** 2;
          if (d <= r2 && d < bd) { best = a; bd = d; }
        }
      }
      if (best) { best.members.push(p); best.sx += p.x; best.sy += p.y; continue; }
    }
    const a: Acc = { sx: p.x, sy: p.y, members: [p], open: !p.pinned };
    accs.push(a);
    if (a.open) { const k = keyOf(p.x, p.y); const l = grid.get(k); if (l) l.push(a); else grid.set(k, [a]); }
  }
  return accs.map((a) => {
    const n = a.members.length;
    const ids = a.members.map((m) => m.id).sort();
    return { key: ids.join(","), x: a.sx / n, y: a.sy / n, members: a.members, kind: clusterKind(a.members) };
  });
}
