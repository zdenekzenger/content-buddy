import { NS, STAMP_KEY } from "../shared/config.ts";
import { CLUSTER_PX, CLUSTER_RADIUS_PX, MARKER_PX, MARKER_PX_SELECTED, clusterPoints, levelZoom, zoomLevel, type Pt } from "../shared/cluster.ts";
import { detectSync } from "../shared/ledger.ts";
import { getApplicationState } from "../shared/status.ts";
import {
  CLUSTER_MIXED_HEX, MARKER_COLOR, MARKER_GROUP_NAME, MARKER_LABEL,
  markerKind, markerShown, type MarkerFilter, type MarkerKind,
} from "../shared/markers.ts";
import type { ReviewRecord } from "../shared/types.ts";
import { loadLedger, readStamp } from "./store.ts";
import { post, tick } from "./util.ts";

// Canvas markers (SPEC.md §10, §15). Plugin-created nodes kept in ONE tagged container frame at the root of each
// page, siblings of the design, never children of it, so frames, auto layout, exports and styles are untouched.
// Individual markers are ellipses; nearby ones are merged into numbered cluster nodes that are recomputed when the
// zoom level changes. Sizes are authored in screen pixels and divided by the zoom, so they look constant on screen.

const GROUP_KEY = "mkgrp";
const MARKER_KEY = "mk";
const CLUSTER_KEY = "mkc";
const KIND_KEY = "mkk";
const MAX_MARKERS = 3000;

let cfg: { enabled: boolean; filter: MarkerFilter; skipApproved: boolean } = { enabled: true, filter: "all", skipApproved: false };
let emphasized: string | null = null;

/** Layout inputs for the current page: where each reviewed text layer is. Cheap to re-cluster, expensive to rebuild (needs a document query). */
let points = new Map<string, Pt & { title: string }>();
let renderedLevel: number | null = null;
let lastSig = "";
let fontName: FontName | null = null;
let fontLoading = false;
/** Pages we have drawn on, so markers can be removed from every one of them when the plugin closes or the page changes. */
const drawnPages = new Set<PageNode>();

export function setMarkerConfig(c: { showMarkers: boolean; markerFilter: MarkerFilter; skipApproved?: boolean }): void {
  cfg = { enabled: c.showMarkers, filter: c.markerFilter, skipApproved: c.skipApproved ?? false };
}

const alive = (n: BaseNode | null | undefined): n is SceneNode => !!n && !n.removed;
const zoomNow = (): number => { const z = (figma as unknown as { viewport?: { zoom: number } }).viewport?.zoom; return typeof z === "number" && z > 0 ? z : 1; };

function pageOf(n: BaseNode): PageNode | null {
  let p: BaseNode | null = n;
  while (p && p.type !== "PAGE") p = p.parent;
  return p as PageNode | null;
}

function isVisibleChain(n: BaseNode): boolean {
  let p: BaseNode | null = n;
  while (p && p.type !== "PAGE") {
    if ("visible" in p && p.visible === false) return false;
    p = p.parent;
  }
  return true;
}

/** True for nodes we created (marker container and everything in it). Used by scans so cluster labels are never "microcopy". */
export function isOwnedNode(n: BaseNode): boolean {
  let p: BaseNode | null = n;
  while (p && p.type !== "PAGE") {
    if (p.getSharedPluginData(NS, GROUP_KEY) === "1") return true;
    p = p.parent;
  }
  return false;
}

/** Every container we own on a page (a frame; an older version used a group, which is replaced). More than one means an interrupted run. */
function findContainers(page: PageNode): (FrameNode | GroupNode)[] {
  return page.children.filter((n): n is FrameNode | GroupNode => (n.type === "FRAME" || n.type === "GROUP") && n.getSharedPluginData(NS, GROUP_KEY) === "1");
}

/**
 * The container is a frame, not a group: in Figma a click on a group's child selects the group, while a click on a
 * frame's child selects the child. That is what lets a single click on a marker open its review.
 */
function ensureContainer(page: PageNode): FrameNode {
  const all = findContainers(page);
  let keep: FrameNode | null = null;
  for (const c of all) {
    if (!keep && c.type === "FRAME" && alive(c)) keep = c;
    else c.remove();
  }
  if (!keep) {
    keep = figma.createFrame();
    keep.name = MARKER_GROUP_NAME;
    keep.fills = [];
    keep.clipsContent = false;
    keep.resize(1, 1);
    keep.setSharedPluginData(NS, GROUP_KEY, "1");
    page.appendChild(keep);
  }
  if (keep.x !== 0) keep.x = 0;
  if (keep.y !== 0) keep.y = 0;
  // Frames added or brought forward after the markers were drawn would cover them: keep the container on top.
  const last = page.children[page.children.length - 1];
  if (last && last !== keep) page.appendChild(keep);
  return keep;
}

const setIf = <T extends object, K extends keyof T>(o: T, k: K, v: T[K]): void => { if (o[k] !== v) o[k] = v; };
const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;

function paint(kind: MarkerKind | "mixed"): { r: number; g: number; b: number } {
  const c = kind === "mixed" ? CLUSTER_MIXED_HEX : MARKER_COLOR[kind];
  return { r: c.r, g: c.g, b: c.b };
}

function styleNode(n: SceneNode & { fills: readonly Paint[] | typeof figma.mixed; name: string }, kind: MarkerKind | "mixed", name: string): void {
  if (n.getSharedPluginData(NS, KIND_KEY) !== kind) {
    n.fills = [{ type: "SOLID", color: paint(kind) }];
    n.setSharedPluginData(NS, KIND_KEY, kind);
  }
  if (n.name !== name) n.name = name;
}

function placeIndividual(m: EllipseNode, p: Pt & { title: string }, zq: number, selected: boolean, c: FrameNode): void {
  const size = (selected ? MARKER_PX_SELECTED : MARKER_PX) / zq;
  if (!near(m.width, size)) m.resize(size, size);
  const x = p.x - c.x - size - 3 / zq, y = p.y - c.y;
  if (!near(m.x, x)) m.x = x;
  if (!near(m.y, y)) m.y = y;
  const w = (selected ? 2.5 : 1.5) / zq;
  if (!near(m.strokeWeight as number, w)) m.strokeWeight = w;
}

function makeIndividual(rid: string, kind: MarkerKind, title: string): EllipseNode {
  const m = figma.createEllipse();
  m.resize(MARKER_PX, MARKER_PX);
  m.strokes = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
  m.strokeAlign = "OUTSIDE";
  m.setSharedPluginData(NS, MARKER_KEY, rid);
  styleNode(m, kind, `CB · ${MARKER_LABEL[kind]} · ${title.slice(0, 32)}`);
  return m;
}

/** Labels need a font. It is loaded once, in the background; until then clusters are plain coloured circles. */
function ensureFont(): void {
  if (fontName || fontLoading) return;
  fontLoading = true;
  (async () => {
    for (const style of ["Semi Bold", "Bold", "Regular"]) {
      try { await figma.loadFontAsync({ family: "Inter", style }); fontName = { family: "Inter", style }; break; } catch { /* try next */ }
    }
  })().finally(() => { fontLoading = false; if (fontName) { lastSig = ""; try { renderNow(); } catch { /* page closed */ } } });
}

function styleCluster(f: FrameNode, key: string, kind: MarkerKind | "mixed", count: number, zq: number): void {
  if (f.getSharedPluginData(NS, CLUSTER_KEY) !== key) f.setSharedPluginData(NS, CLUSTER_KEY, key);
  if (f.getSharedPluginData(NS, KIND_KEY) !== kind) {
    f.fills = [{ type: "SOLID", color: paint(kind) }];
    f.setSharedPluginData(NS, KIND_KEY, kind);
  }
  const name = `CB · ${count} reviews here`;
  if (f.name !== name) f.name = name;
  const d = CLUSTER_PX / zq;
  if (!near(f.width, d)) f.resize(d, d);
  setIf(f, "cornerRadius", d / 2);
  const sw = 1.5 / zq;
  if (!near(f.strokeWeight as number, sw)) { f.strokes = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }]; f.strokeWeight = sw; f.strokeAlign = "OUTSIDE"; }
  if (!fontName) return;
  let t = f.children.find((c): c is TextNode => c.type === "TEXT");
  if (!t) {
    t = figma.createText();
    t.fontName = fontName;
    f.appendChild(t);
    t.fills = [{ type: "SOLID", color: { r: 1, g: 1, b: 1 } }];
  }
  const label = String(count);
  if (t.characters !== label) t.characters = label;
  const fs = Math.max(1, 11 / zq);
  if (!near(t.fontSize as number, fs)) t.fontSize = fs;
}

function makeCluster(): FrameNode {
  const f = figma.createFrame();
  f.layoutMode = "HORIZONTAL";
  f.primaryAxisAlignItems = "CENTER";
  f.counterAxisAlignItems = "CENTER";
  f.primaryAxisSizingMode = "FIXED";
  f.counterAxisSizingMode = "FIXED";
  f.paddingLeft = f.paddingRight = f.paddingTop = f.paddingBottom = 0;
  f.clipsContent = false;
  return f;
}

/** Everything we drew on the page, keyed by what it stands for: "m:<recordId>" or "c:<member ids>". Duplicates are dropped. */
function ownedNodes(container: FrameNode): Map<string, SceneNode> {
  const map = new Map<string, SceneNode>();
  for (const c of [...container.children]) {
    const rid = c.getSharedPluginData(NS, MARKER_KEY);
    const cl = c.getSharedPluginData(NS, CLUSTER_KEY);
    const key = rid ? `m:${rid}` : cl ? `c:${cl}` : "";
    if (!key) continue;
    if (map.has(key)) c.remove(); // never keep two nodes for one thing
    else map.set(key, c);
  }
  return map;
}

export function removeAllMarkers(page: PageNode = figma.currentPage): void {
  for (const g of findContainers(page)) g.remove();
  points = new Map();
  renderedLevel = null;
  lastSig = "";
}

/**
 * Lay markers out for the current zoom and reconcile with the nodes on the page: unchanged nodes are left alone,
 * changed ones are updated in place, obsolete ones removed. Synchronous and cheap (no document queries).
 */
function renderNow(force = false): void {
  const page = figma.currentPage;
  if (!cfg.enabled || figma.editorType !== "figma") return;
  const level = zoomLevel(zoomNow());
  const zq = levelZoom(level);
  const pts = [...points.values()].map((p) => (p.id === emphasized ? { ...p, pinned: true } : p));
  const sig = `${level}|${emphasized ?? ""}|${pts.map((p) => `${p.id}:${p.kind}:${Math.round(p.x)}:${Math.round(p.y)}`).join(",")}|${fontName ? "f" : ""}`;
  const existingContainer = findContainers(page)[0];
  if (!force && sig === lastSig && existingContainer && alive(existingContainer)) { renderedLevel = level; return; }

  if (pts.length === 0) { if (existingContainer) removeAllMarkers(page); lastSig = sig; renderedLevel = level; return; }
  const container = ensureContainer(page);
  drawnPages.add(page);
  const existing = ownedNodes(container);
  const clusters = clusterPoints(pts, CLUSTER_RADIUS_PX / zq);
  const wanted = new Set<string>();

  for (const cl of clusters) {
    try {
      if (cl.members.length === 1) {
        const p = points.get(cl.members[0]!.id)!;
        const key = `m:${p.id}`;
        wanted.add(key);
        let m = existing.get(key) as EllipseNode | undefined;
        if (!m || !alive(m)) { m = makeIndividual(p.id, p.kind, p.title); container.appendChild(m); existing.set(key, m); }
        else styleNode(m, p.kind, `CB · ${MARKER_LABEL[p.kind]} · ${p.title.slice(0, 32)}`);
        placeIndividual(m, p, zq, p.id === emphasized, container);
      } else {
        const key = `c:${cl.key}`;
        wanted.add(key);
        let f = existing.get(key) as FrameNode | undefined;
        if (!f || !alive(f)) { f = makeCluster(); container.appendChild(f); existing.set(key, f); }
        styleCluster(f, cl.key, cl.kind, cl.members.length, zq);
        const d = CLUSTER_PX / zq;
        const x = cl.x - container.x - d / 2, y = cl.y - container.y - d / 2;
        if (!near(f.x, x)) f.x = x;
        if (!near(f.y, y)) f.y = y;
        if (!fontName) ensureFont();
      }
    } catch (e) { console.warn("[ContentBuddy] marker skipped", cl.key, e); }
  }
  for (const [key, n] of existing) if (!wanted.has(key) && alive(n)) n.remove();
  lastSig = sig;
  renderedLevel = level;
}

/**
 * Markers exist only while the plugin runs. Called when the plugin closes (and when the page changes): removes our
 * container from every page we drew on so nothing is left behind in the design. Synchronous, as Figma requires on close.
 */
export function cleanupMarkers(onlyOtherPages = false): void {
  for (const page of [...drawnPages]) {
    try {
      if (onlyOtherPages && page === figma.currentPage) continue;
      if (!page.removed) for (const g of findContainers(page)) g.remove();
    } catch { /* page no longer loaded */ }
    if (!onlyOtherPages || page !== figma.currentPage) drawnPages.delete(page);
  }
  if (!onlyOtherPages) { points = new Map(); renderedLevel = null; lastSig = ""; }
}

/** The user dragged a marker or cluster: put everything back where the layout says it belongs. */
export function resnapMarkers(): void {
  try { renderNow(true); } catch { /* ignore */ }
}

/** True when the current selection contains anything we drew. */
export function selectionHasOwned(): boolean {
  try { return figma.currentPage.selection.some((n) => n.parent !== null && isOwnedNode(n)); } catch { return false; }
}

let renderTimer: ReturnType<typeof setTimeout> | undefined;
/** Coalesce bursts (typing, quick status changes) into one layout pass. */
function scheduleRender(): void {
  if (renderTimer) clearTimeout(renderTimer);
  renderTimer = setTimeout(() => { renderTimer = undefined; try { renderNow(); } catch (e) { console.warn("[ContentBuddy] render failed", e); } }, 60);
}

/**
 * Figma has no viewport-change event, so zoom is polled: one number read every 250 ms, a layout pass only when the
 * quantised zoom level has changed and then stayed put for one more tick (the user stopped zooming).
 */
let pendingLevel: number | null = null;
export function startViewportWatch(): void {
  setInterval(() => {
    try {
      if (!cfg.enabled || figma.editorType !== "figma" || points.size === 0) { pendingLevel = null; return; }
      const level = zoomLevel(zoomNow());
      if (level === renderedLevel) { pendingLevel = null; return; }
      if (pendingLevel === level) { pendingLevel = null; renderNow(); } else pendingLevel = level;
    } catch (e) { console.warn("[ContentBuddy] viewport watch", e); }
  }, 250);
}

/** An approved change that cannot be written (locked, missing font, variable-bound) needs attention, same as in the list. */
function blockedNode(rec: ReviewRecord, node: TextNode): boolean {
  if (rec.status !== "approved" || rec.proposedCopy === "" || getApplicationState(rec) !== "not_applied") return false;
  try {
    let locked = false;
    for (let p: BaseNode | null = node; p && p.type !== "PAGE"; p = p.parent) if ("locked" in p && p.locked) { locked = true; break; }
    return locked || node.hasMissingFont || !!node.boundVariables?.characters;
  } catch { return false; }
}

/** The marker kind this record should show, before filters. null = no marker (Not reviewed). */
function kindOf(rec: ReviewRecord, node: TextNode): MarkerKind | null {
  return markerKind(rec, detectSync(rec, node.characters), blockedNode(rec, node));
}

/** Kind after the shared visibility rule (status filter + Skip approved): exactly what the Review list shows. */
function desiredKind(rec: ReviewRecord, node: TextNode): MarkerKind | null {
  const kind = kindOf(rec, node);
  return markerShown(kind, cfg.filter, cfg.skipApproved) ? kind : null;
}

export interface MarkerSyncResult { shown: number; attention: number }

let runPromise: Promise<void> | null = null;
let again = false;
/** Restore / refresh markers for the current page. Idempotent; coalesces overlapping requests. */
export function syncMarkers(): Promise<void> {
  if (runPromise) { again = true; return runPromise; }
  runPromise = (async () => {
    try { do { again = false; await syncOnce(); } while (again); }
    finally { runPromise = null; }
  })();
  return runPromise;
}

async function syncOnce(): Promise<void> {
  const page = figma.currentPage;
  try {
    cleanupMarkers(true); // markers left on a page we have since left
    if (!cfg.enabled || figma.editorType !== "figma") {
      if (figma.editorType === "figma") removeAllMarkers(page);
      post({ type: "MARKERS_STATE", enabled: cfg.enabled, filter: cfg.filter, shown: 0, attention: 0 });
      return;
    }
    const ledger = loadLedger();
    // One indexed query for stamped layers instead of walking every text node.
    const stamped = page.findAllWithCriteria({ types: ["TEXT"], sharedPluginData: { namespace: NS, keys: [STAMP_KEY] } });
    const chosen = new Map<string, TextNode>();
    for (const n of stamped) {
      const rid = readStamp(n);
      const rec = ledger.byId.get(rid);
      if (!rec) continue;
      const cur = chosen.get(rid);
      if (!cur || n.id === rec.nodeId) chosen.set(rid, n); // duplicates: the last-known layer wins; File health lists the rest
    }

    const next = new Map<string, Pt & { title: string }>();
    let attention = 0, i = 0, filteredOut = 0, unplaced = 0, capped = 0, seenCount = 0;
    for (const [rid, node] of chosen) {
      seenCount++;
      if (next.size >= MAX_MARKERS) { capped = chosen.size - seenCount + 1; break; } // reported, not silent
      try {
        const rec = ledger.byId.get(rid)!;
        const kind = desiredKind(rec, node);
        const bb = node.absoluteBoundingBox;
        if (!kind) { if (kindOf(rec, node) !== null) filteredOut++; continue; }
        if (!bb || !isVisibleChain(node)) { unplaced++; continue; }
        next.set(rid, { id: rid, x: bb.x, y: bb.y, kind, title: node.characters });
        if (kind === "attention") attention++;
      } catch (e) { console.warn("[ContentBuddy] marker skipped", rid, e); }
      if (++i % 40 === 0) await tick();
    }
    points = next;
    renderNow(true);
    post({ type: "MARKERS_STATE", enabled: true, filter: cfg.filter, shown: next.size, attention, filteredOut, unplaced, capped });
  } catch (e) {
    post({ type: "MARKERS_STATE", enabled: cfg.enabled, filter: cfg.filter, shown: 0, attention: 0, error: e instanceof Error ? e.message : "Could not update canvas markers." });
  }
}

/** Incremental update after one record changed (called from saveRecord). Synchronous and cheap. */
export function updateMarker(rec: ReviewRecord, node: SceneNode | null): void {
  try {
    if (!cfg.enabled || figma.editorType !== "figma" || !node || node.type !== "TEXT" || !alive(node)) return;
    const page = pageOf(node);
    if (!page || page.id !== figma.currentPage.id) return;
    const kind = desiredKind(rec, node);
    const bb = node.absoluteBoundingBox;
    if (!kind || !bb || !isVisibleChain(node)) points.delete(rec.id);
    else points.set(rec.id, { id: rec.id, x: bb.x, y: bb.y, kind, title: node.characters });
    renderNow();
  } catch (e) {
    console.warn("[ContentBuddy] marker update failed", e);
  }
}

export function removeMarker(recordId: string): void {
  try {
    if (points.delete(recordId)) renderNow();
  } catch { /* nothing to remove */ }
}

let emphasizedNodeId: string | null = null;
/** Emphasize the marker of the item selected in the plugin: it leaves any cluster and gets a larger ring. null clears it. */
export async function emphasizeMarker(nodeId: string | null): Promise<void> {
  emphasizedNodeId = nodeId;
  let rid: string | null = null;
  if (nodeId) {
    const n = await figma.getNodeByIdAsync(nodeId);
    if (n && !n.removed && n.type === "TEXT") rid = readStamp(n) || null;
  }
  if (emphasizedNodeId !== nodeId) return; // a newer selection superseded this one
  emphasized = rid;
  if (!cfg.enabled) return;
  scheduleRender();
}

export type MarkerHit = { kind: "marker"; nodeId: string } | { kind: "cluster"; members: ClusterMember[] };
export interface ClusterMember { recordId: string; nodeId: string; label: string; sub: string; marker: MarkerKind | null }

/** If the canvas selection is exactly one of our markers or clusters, say which, and (for a cluster) who is inside. */
export function markerSelection(): MarkerHit | null {
  const sel = figma.currentPage.selection;
  if (sel.length !== 1) return null;
  const n = sel[0]!;
  const ledger = loadLedger();
  const rid = n.getSharedPluginData(NS, MARKER_KEY);
  if (rid) {
    const nodeId = ledger.byId.get(rid)?.nodeId;
    return nodeId ? { kind: "marker", nodeId } : null;
  }
  const cl = n.getSharedPluginData(NS, CLUSTER_KEY);
  if (!cl) return null;
  const members: ClusterMember[] = [];
  for (const id of cl.split(",")) {
    const rec = ledger.byId.get(id);
    if (!rec) continue;
    const p = points.get(id);
    members.push({ recordId: id, nodeId: rec.nodeId, label: p?.title || rec.baselineCopy || rec.nodeName, sub: [rec.parentName, rec.locationPath[0]].filter(Boolean).join(" · "), marker: p?.kind ?? null });
  }
  return members.length ? { kind: "cluster", members } : null;
}
