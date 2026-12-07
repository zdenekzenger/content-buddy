// Throwaway investigation plugin for Content Buddy's "connected content" and "design evolution" briefs (R0).
// It READS component, id and text-box facts and prints them as JSON. Two buttons write, and say so:
//   - Stamp / Check stamps: plugin data on text layers (namespace "cbspike") plus one root key. "Clear" removes both.
//   - Write test: changes one text layer inside an instance, then puts it back.
// No network, nothing is sent anywhere. Run it on a TEST file.

const NS = "cbspike";
const RID = "rid";
const LIST = "list";

figma.showUI(__html__, { width: 560, height: 680 });

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const send = (report: Json, title: string) => figma.ui.postMessage({ type: "report", title, report });
const mixedOr = (v: number | symbol): number | "mixed" => (typeof v === "symbol" ? "mixed" : v);

async function selectedTexts(): Promise<{ texts: TextNode[]; scope: string; total: number }> {
  const sel = figma.currentPage.selection;
  const out: TextNode[] = [];
  if (sel.length === 0) {
    for (const t of figma.currentPage.findAllWithCriteria({ types: ["TEXT"] })) out.push(t);
    return { texts: out.slice(0, 300), scope: "current page (nothing selected)", total: out.length };
  }
  for (const n of sel) {
    if (n.type === "TEXT") out.push(n);
    else if ("findAllWithCriteria" in n) for (const t of n.findAllWithCriteria({ types: ["TEXT"] })) out.push(t);
  }
  return { texts: out.slice(0, 300), scope: `selection (${sel.length} layer${sel.length === 1 ? "" : "s"})`, total: out.length };
}

const pathOf = (n: BaseNode): string[] => { const p: string[] = []; let c: BaseNode | null = n.parent; while (c && c.type !== "PAGE") { p.unshift(`${c.type}:${c.name}`); c = c.parent; } return p; };

async function describeText(t: TextNode): Promise<{ [k: string]: Json }> {
  let nearest: InstanceNode | null = null, outermost: InstanceNode | null = null;
  for (let p: BaseNode | null = t.parent; p && p.type !== "PAGE"; p = p.parent) if (p.type === "INSTANCE") { nearest ??= p; outermost = p; }
  const row: { [k: string]: Json } = {
    id: t.id, idSuffix: t.id.split(";").pop() ?? "", text: t.characters.slice(0, 60), path: pathOf(t),
    insideInstance: nearest !== null, nestedInstances: nearest !== null && outermost !== null && nearest.id !== outermost.id,
    propertyReferences: (t.componentPropertyReferences as unknown as Json) ?? null,
  };
  if (nearest) {
    row.instanceId = nearest.id;
    try {
      const main = await nearest.getMainComponentAsync();
      row.mainComponent = main ? { id: main.id, key: main.key, name: main.name, remote: main.remote, parentType: main.parent?.type ?? null, setName: main.parent?.type === "COMPONENT_SET" ? main.parent.name : null } : null;
    } catch (e) { row.mainComponent = `error: ${String(e)}`; }
    try { row.instanceProperties = Object.fromEntries(Object.entries(nearest.componentProperties).map(([k, v]) => [k, { type: v.type, value: typeof v.value === "string" ? v.value.slice(0, 60) : v.value }])) as Json; } catch (e) { row.instanceProperties = `error: ${String(e)}`; }
    try { row.overriddenFields = (nearest.overrides ?? []).filter((o) => o.id === t.id).map((o) => o.overriddenFields) as Json; } catch { /* older API */ }
  }
  // Text-box facts a "does it fit" check could use.
  const parent = t.parent && "width" in t.parent ? (t.parent as FrameNode) : null;
  const rb = t.absoluteRenderBounds, bb = t.absoluteBoundingBox;
  row.fit = {
    chars: t.characters.length, textAutoResize: t.textAutoResize, textTruncation: t.textTruncation, maxLines: t.maxLines,
    width: t.width, height: t.height, fontSize: mixedOr(t.fontSize), layoutSizingH: "layoutSizingHorizontal" in t ? t.layoutSizingHorizontal : null, layoutSizingV: "layoutSizingVertical" in t ? t.layoutSizingVertical : null,
    renderBounds: rb ? { w: Math.round(rb.width * 10) / 10, h: Math.round(rb.height * 10) / 10 } : null,
    boundingBox: bb ? { w: Math.round(bb.width * 10) / 10, h: Math.round(bb.height * 10) / 10 } : null,
    parent: parent ? { type: parent.type, w: parent.width, h: parent.height, layoutMode: "layoutMode" in parent ? parent.layoutMode : null, clipsContent: "clipsContent" in parent ? parent.clipsContent : null } : null,
    renderedWiderThanBox: rb && bb ? rb.width > bb.width + 0.5 : null,
    renderedTallerThanBox: rb && bb ? rb.height > bb.height + 0.5 : null,
  };
  return row;
}

async function probe(): Promise<void> {
  const t0 = Date.now();
  const { texts, scope, total } = await selectedTexts();
  const rows: { [k: string]: Json }[] = [];
  for (const t of texts) { try { rows.push(await describeText(t)); } catch (e) { rows.push({ id: t.id, error: String(e) }); } }
  // Which main components came up, and can their instances be listed (and how fast)?
  const comps = new Map<string, { id: string; name: string }>();
  for (const r of rows) { const m = r.mainComponent; if (m && typeof m === "object" && !Array.isArray(m)) comps.set(String(m.key), { id: String(m.id), name: String(m.name) }); }
  const instanceLists: Json[] = [];
  for (const [key, c] of comps) {
    const entry: { [k: string]: Json } = { key, name: c.name };
    try {
      const node = await figma.getNodeByIdAsync(c.id);
      const t1 = Date.now();
      if (node && node.type === "COMPONENT") {
        const fn = (node as unknown as { getInstancesAsync?: () => Promise<InstanceNode[]> }).getInstancesAsync;
        if (fn) { const list = await fn.call(node); entry.instanceCount = list.length; entry.ms = Date.now() - t1; entry.pages = [...new Set(list.map((i) => { let p: BaseNode | null = i; while (p && p.type !== "PAGE") p = p.parent; return p ? p.name : "?"; }))]; }
        else entry.getInstancesAsync = "NOT AVAILABLE on this node";
      } else entry.note = "main component not reachable by id (remote library component?)";
    } catch (e) { entry.error = String(e); }
    instanceLists.push(entry);
  }
  send({ scope, textLayersFound: total, described: rows.length, ms: Date.now() - t0, mainComponents: instanceLists, layers: rows }, "Probe: components, ids and text-box facts");
}

type Rec = { rid: string; nodeId: string; text: string; path: string[]; insideInstance: boolean };

async function stamp(): Promise<void> {
  const { texts } = await selectedTexts();
  if (texts.length === 0) return send({ error: "Select some text layers (or a frame, or a component instance) first." }, "Stamp");
  const recs: Rec[] = [];
  texts.slice(0, 50).forEach((t, i) => {
    const rid = `spike-${i + 1}`;
    t.setSharedPluginData(NS, RID, rid);
    recs.push({ rid, nodeId: t.id, text: t.characters.slice(0, 60), path: pathOf(t), insideInstance: pathOf(t).some((p) => p.startsWith("INSTANCE:")) });
  });
  figma.root.setSharedPluginData(NS, LIST, JSON.stringify(recs));
  send({ stamped: recs.length, note: "Now change the design (detach an instance, swap a component, rename, move, duplicate the frame), then press Check stamps.", records: recs as unknown as Json }, "Stamp (wrote plugin data)");
}

async function checkStamps(): Promise<void> {
  const raw = figma.root.getSharedPluginData(NS, LIST);
  if (!raw) return send({ error: "Nothing stamped yet. Press Stamp first." }, "Check stamps");
  const recs = JSON.parse(raw) as Rec[];
  await figma.loadAllPagesAsync();
  const byRid = new Map<string, { id: string; text: string; path: string[] }[]>();
  for (const page of figma.root.children) {
    for (const n of page.findAllWithCriteria({ types: ["TEXT"], sharedPluginData: { namespace: NS, keys: [RID] } })) {
      const rid = n.getSharedPluginData(NS, RID);
      (byRid.get(rid) ?? byRid.set(rid, []).get(rid)!).push({ id: n.id, text: n.characters.slice(0, 60), path: [page.name, ...pathOf(n)] });
    }
  }
  const rows: Json[] = [];
  for (const r of recs) {
    const orig = await figma.getNodeByIdAsync(r.nodeId);
    const alive = !!orig && !orig.removed;
    const holders = byRid.get(r.rid) ?? [];
    const verdict = holders.length === 0 ? "STAMP LOST (no layer carries it)" : holders.length > 1 ? "DUPLICATED (several layers carry it)" : holders[0]!.id === r.nodeId ? "SAME NODE keeps its stamp" : "STAMP MOVED to a different node id";
    rows.push({ rid: r.rid, was: { nodeId: r.nodeId, text: r.text, insideInstance: r.insideInstance }, originalNodeStillExists: alive, verdict, nowOn: holders as unknown as Json });
  }
  send({ checked: recs.length, records: rows }, "Check stamps");
}

async function clearStamps(): Promise<void> {
  await figma.loadAllPagesAsync();
  let n = 0;
  for (const page of figma.root.children) for (const t of page.findAllWithCriteria({ types: ["TEXT"], sharedPluginData: { namespace: NS, keys: [RID] } })) { t.setSharedPluginData(NS, RID, ""); n++; }
  figma.root.setSharedPluginData(NS, LIST, "");
  send({ cleared: n }, "Clear stamps");
}

/** Changes ONE text layer inside an instance two ways and puts it back, reporting what Figma did. */
async function writeTest(): Promise<void> {
  const { texts } = await selectedTexts();
  const t = texts.find((x) => pathOf(x).some((p) => p.startsWith("INSTANCE:")));
  if (!t) return send({ error: "Select a text layer (or a frame) that contains a component instance with text." }, "Write test");
  let inst: InstanceNode | null = null;
  for (let p: BaseNode | null = t.parent; p && p.type !== "PAGE"; p = p.parent) if (p.type === "INSTANCE") { inst = p; break; }
  const out: { [k: string]: Json } = { layer: t.id, textBefore: t.characters.slice(0, 60) };
  const original = t.characters;
  const overrides = (): Json => { try { return (inst?.overrides ?? []).filter((o) => o.id === t.id).map((o) => o.overriddenFields) as Json; } catch { return null; } };
  out.overridesBefore = overrides();
  try {
    await Promise.all(t.getRangeAllFontNames(0, Math.max(1, t.characters.length)).map((f) => figma.loadFontAsync(f)));
    t.characters = `${original} (spike)`;
    out.afterCharactersWrite = { text: t.characters.slice(0, 80), overrides: overrides() };
    t.characters = original;
    out.afterRestore = { text: t.characters.slice(0, 80), overrides: overrides(), textRestored: t.characters === original };
  } catch (e) { out.charactersWriteError = String(e); try { t.characters = original; } catch { /* leave as is */ } }
  const ref = (t.componentPropertyReferences as unknown as { characters?: string } | null)?.characters;
  out.textPropertyReference = ref ?? null;
  if (ref && inst && ref in inst.componentProperties) {
    const before = inst.componentProperties[ref]!.value;
    try {
      inst.setProperties({ [ref]: `${String(before)} (spike)` });
      out.afterSetProperties = { text: t.characters.slice(0, 80) };
      inst.setProperties({ [ref]: before });
      out.afterSetPropertiesRestore = { text: t.characters.slice(0, 80), restored: t.characters === original };
    } catch (e) { out.setPropertiesError = String(e); try { inst.setProperties({ [ref]: before }); } catch { /* leave as is */ } }
  } else if (ref) out.setPropertiesNote = "The text is bound to a property that is not on the nearest instance (nested instance or exposed property).";
  send(out, "Write test (changed and restored one text layer)");
}

figma.ui.onmessage = async (m: { type: string }) => {
  try {
    if (m.type === "probe") await probe();
    else if (m.type === "stamp") await stamp();
    else if (m.type === "check") await checkStamps();
    else if (m.type === "clear") await clearStamps();
    else if (m.type === "write") await writeTest();
    else if (m.type === "close") figma.closePlugin();
  } catch (e) {
    send({ error: String(e) }, "Error");
  }
};
