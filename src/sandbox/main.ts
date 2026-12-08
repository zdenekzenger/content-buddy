import { SCAN, UI, VERSION } from "../shared/config.ts";
import type { UiToSandbox } from "../shared/messages.ts";
import { aiSettingsChanged, clearAi, flushAi, saveAi, sendAi, setAiDecision } from "./ai.ts";
import { clearRules, decideProposal, saveRules, sendRules, setSuppressed } from "./rules.ts";
import { runApply } from "./apply.ts";
import { forgetRecord, keepStamp, relink, runHealthCheck, selectNodes } from "./health.ts";
import { openHistoryPage, sendHistory } from "./history.ts";
import { recordHandoffExport, sendHandoff, setHandoffFile } from "./handoff.ts";
import { importRecords, resolveNodeConflict, saveRecordPatch } from "./records.ts";
import { cancelScan, runScan } from "./scan.ts";
import { initSelection, markPluginSelection, onSelectionChanged, selectedTextIds, selectionSummary } from "./selection.ts";
import { loadNodes } from "./canvasSelect.ts";
import { cleanupMarkers, emphasizeMarker, markerSelection, resnapMarkers, selectionHasOwned, setMarkerConfig, startViewportWatch, syncMarkers } from "./markers.ts";
import { loadSettings, loadUiState, saveSettings, saveUiState } from "./settings.ts";
import { bindSync, resetSyncScope } from "./sync.ts";
import { post, withTimeout } from "./util.ts";
import { revealNode, setPluginSize } from "./viewport.ts";

figma.showUI(__html__, { width: UI.width, height: UI.height, title: "Content Buddy", themeColors: true });

const clampSize = (w: number, h: number) => ({
  w: Math.max(UI.minWidth, Math.min(UI.maxWidth, Math.round(w) || UI.width)),
  h: Math.max(UI.minHeight, Math.min(UI.maxHeight, Math.round(h) || UI.height)),
});

// Restore the user's preferred window size from the previous session (same approach as Design System Buddy).
(async () => {
  try {
    const saved = (await figma.clientStorage.getAsync(UI.storageKey)) as { w?: unknown; h?: unknown } | undefined;
    if (saved && typeof saved.w === "number" && typeof saved.h === "number") {
      const c = clampSize(saved.w, saved.h);
      figma.ui.resize(c.w, Math.max(c.h, UI.restoreMinHeight));
      setPluginSize(c.w, Math.max(c.h, UI.restoreMinHeight));
    }
  } catch { /* first run: keep defaults */ }
})();

initSelection();

post({
  type: "CONTEXT",
  editorType: figma.editorType,
  readOnly: figma.editorType !== "figma",
  version: VERSION,
  ...selectionSummary(),
});
// Settings first, then UI state: the UI auto-scans once it has both.
Promise.all([loadSettings(), loadUiState()]).then(([settings, state]) => {
  post({ type: "SETTINGS", settings });
  post({ type: "UI_STATE", state });
  // Restore canvas markers from the stored records: no scan needed.
  setMarkerConfig(settings);
  void syncMarkers();
  startViewportWatch();
  sendHistory();
});
bindSync();
figma.on("currentpagechange", () => {
  resetSyncScope(); // the list belongs to the page it was scanned on
  bindSync();
  sendHistory();
  initSelection();
  post({ type: "SELECTION_CHANGED", ...selectionSummary() });
  void syncMarkers();
});

// Markers are only on the canvas while the plugin runs: remove them when it closes (must be synchronous).
figma.on("close", () => { flushAi(); cleanupMarkers(); });

let ownedSelected = false;
let canvasTimer: ReturnType<typeof setTimeout> | undefined;
figma.on("selectionchange", () => {
  // The user may have dragged a marker: once the selection moves away from it, put it back.
  const nowOwned = selectionHasOwned();
  if (ownedSelected && !nowOwned) resnapMarkers();
  ownedSelected = nowOwned;
  if (onSelectionChanged()) {
    post({ type: "SELECTION_CHANGED", ...selectionSummary() });
    // Canvas → plugin: tell the UI which text layers the selection covers, once the selection settles (rubber-banding fires many changes).
    if (canvasTimer) clearTimeout(canvasTimer);
    canvasTimer = setTimeout(() => {
      try { const ids = selectedTextIds(); if (ids.length) post({ type: "CANVAS_SELECTION", nodeIds: ids }); } catch { /* selection changed again */ }
    }, 150);
  } // plugin-driven selections do not change the next Auto scan
  try {
    const hit = markerSelection(); // user clicked a marker or cluster on the canvas: open it in the plugin
    if (hit?.kind === "marker") post({ type: "MARKER_SELECTED", nodeId: hit.nodeId });
    else if (hit?.kind === "cluster") post({ type: "CLUSTER_SELECTED", members: hit.members });
  } catch { /* selection may be mid-change */ }
});

/** The timeout only stops waiting; also tell the scan to stop so it does not keep running behind an error message. */
const guardedScan = (mode: Parameters<typeof runScan>[0], inst: boolean) =>
  withTimeout(runScan(mode, inst), SCAN.timeoutMs, "scan").catch((e) => { cancelScan(); throw e; });

figma.ui.onmessage = async (msg: UiToSandbox) => {
  try {
    switch (msg.type) {
      case "SCAN":
        await guardedScan(msg.scope, msg.includeInstanceText);
        void syncMarkers(); // scanning is a natural moment to realign markers with moved layers
        sendHistory();
        break;
      case "LOAD_NODES":
        await loadNodes(msg.nodeIds);
        break;
      case "HANDOFF_GET":
        sendHandoff();
        break;
      case "HANDOFF_SET_FILE":
        setHandoffFile(msg.link);
        break;
      case "HANDOFF_RECORD":
        recordHandoffExport(msg.entry);
        break;
      case "HISTORY_GET":
        sendHistory();
        break;
      case "HISTORY_OPEN":
        if (await openHistoryPage(msg.pageName)) {
          await guardedScan("page", msg.includeInstanceText);
          void syncMarkers();
          sendHistory();
        } else post({ type: "ERROR", context: "history", message: `The page “${msg.pageName}” no longer exists in this file.` });
        break;
      case "CANCEL_SCAN":
        cancelScan();
        break;
      case "SAVE_RECORD":
        await saveRecordPatch(msg.nodeId, msg.patch);
        break;
      case "IMPORT_RECORDS":
        await importRecords(msg.rows, msg.batch);
        break;
      case "AI_GET":
        sendAi();
        break;
      case "AI_SAVE":
        saveAi(msg.entries, msg.guidelineVersion);
        break;
      case "AI_SET":
        setAiDecision(msg.nodeId, msg.decision);
        break;
      case "AI_CLEAR":
        clearAi();
        break;
      case "RULES_GET":
        sendRules();
        break;
      case "RULES_SAVE":
        saveRules(msg.stored, msg.summary, msg.confirmed, msg.proposals);
        break;
      case "RULES_PROPOSAL":
        decideProposal(msg.id, msg.action, msg.replacement);
        break;
      case "RULES_SUPPRESS":
        setSuppressed(msg.ruleId, msg.suppressed);
        break;
      case "RULES_CLEAR":
        clearRules();
        break;
      case "HEALTH_CHECK":
        await runHealthCheck();
        break;
      case "RELINK":
        await relink(msg.recordId, msg.nodeId);
        break;
      case "KEEP_STAMP":
        await keepStamp(msg.recordId, msg.nodeId);
        break;
      case "FORGET_RECORD":
        await forgetRecord(msg.recordId);
        break;
      case "SELECT_NODES":
        await selectNodes(msg.nodeIds);
        break;
      case "RESOLVE_CONFLICT":
        await resolveNodeConflict(msg.nodeId, msg.action);
        break;
      case "APPLY":
        await runApply("apply", [msg.nodeId], msg.flattenMixed);
        break;
      case "APPLY_BATCH":
        await runApply("batch", msg.nodeIds);
        break;
      case "REVERT":
        await runApply("revert", [msg.nodeId]);
        break;
      case "RESIZE_UI": {
        const { w, h } = clampSize(msg.w, msg.h);
        figma.ui.resize(w, h);
        setPluginSize(w, h);
        // Persist only deliberate choices (drag release), not every drag frame.
        if (msg.persist) figma.clientStorage.setAsync(UI.storageKey, { w, h }).catch(() => {});
        break;
      }
      case "SAVE_UI_STATE":
        await saveUiState(msg.state);
        break;
      case "GET_SETTINGS":
        post({ type: "SETTINGS", settings: await loadSettings() });
        break;
      case "SAVE_SETTINGS": {
        const saved = await saveSettings(msg.settings);
        setMarkerConfig(saved);
        post({ type: "SETTINGS", settings: saved });
        aiSettingsChanged();
        await syncMarkers();
        break;
      }
      case "MARKERS_SYNC":
        await syncMarkers();
        break;
      case "MARKER_EMPHASIZE":
        await emphasizeMarker(msg.nodeId);
        break;
      case "ZOOM_TO_NODE": {
        const n = await figma.getNodeByIdAsync(msg.nodeId);
        if (!n || n.removed || !("visible" in n)) { post({ type: "NODE_NOT_FOUND", nodeId: msg.nodeId }); break; }
        // The node may be on another page; dynamic-page needs it loaded before selecting.
        let p: BaseNode | null = n;
        while (p && p.type !== "PAGE") p = p.parent;
        if (p && p.type === "PAGE" && p !== figma.currentPage) await figma.setCurrentPageAsync(p);
        markPluginSelection([n as SceneNode]);
        figma.currentPage.selection = [n as SceneNode];
        if (msg.zoom !== false) figma.viewport.scrollAndZoomIntoView([n]);
        else if (msg.reveal) revealNode(n as SceneNode); // navigating: pan only if the layer is off-screen or under the plugin window
        break;
      }
      case "ZOOM_TO_NODES": {
        // Explicit zoom to a group of layers (cluster popup). Layers on other pages are ignored.
        const found: SceneNode[] = [];
        for (const id of msg.nodeIds.slice(0, 500)) {
          const n = await figma.getNodeByIdAsync(id);
          if (n && !n.removed && "visible" in n) { let p: BaseNode | null = n; while (p && p.type !== "PAGE") p = p.parent; if (p === figma.currentPage) found.push(n as SceneNode); }
        }
        if (found.length) figma.viewport.scrollAndZoomIntoView(found);
        break;
      }
      case "CLOSE":
        figma.closePlugin();
        break;
    }
  } catch (e) {
    console.error("[ContentBuddy]", e);
    // Writes can fail for view-only users; say so plainly instead of a raw API error.
    const raw = e instanceof Error ? e.message : String(e);
    const writes = msg.type === "SAVE_RECORD" || msg.type === "RESOLVE_CONFLICT" || msg.type === "APPLY" || msg.type === "APPLY_BATCH" || msg.type === "REVERT" || msg.type === "IMPORT_RECORDS" || msg.type === "HANDOFF_SET_FILE" || msg.type === "HANDOFF_RECORD" || msg.type === "RELINK" || msg.type === "KEEP_STAMP" || msg.type === "FORGET_RECORD" || msg.type === "AI_SAVE" || msg.type === "AI_SET" || msg.type === "AI_CLEAR" || msg.type === "RULES_SAVE" || msg.type === "RULES_PROPOSAL" || msg.type === "RULES_SUPPRESS" || msg.type === "RULES_CLEAR";
    const message = writes ? `Could not complete that change. You may not have edit access to this file. (${raw})` : raw;
    post({ type: "ERROR", context: msg.type, message });
  }
};

console.log(`[ContentBuddy] v${VERSION} loaded`);
