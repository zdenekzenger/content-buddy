import type { Settings, UiState } from "../shared/types.ts";
import { sanitizeMockMode } from "../shared/mockService.ts";
import { sanitizeEndpoint, sanitizeSource } from "../shared/aiConfig.ts";
import { sanitizeMarkerFilter } from "../shared/markers.ts";
import { sanitizeSplit, SPLIT } from "../shared/layout.ts";

const KEY = "cb.settings.v1";
const UI_KEY = "cb.ui.v1";

const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);

export async function loadSettings(): Promise<Settings> {
  const defaults: Settings = { reviewerName: figma.currentUser?.name ?? "", includeInstanceText: false, autoScan: true, followSelection: true, canvasSelect: true, showMarkers: true, markerFilter: "all", skipApproved: true, backupAfterImport: false, backupOnClose: false, aiEndpoint: "", aiMockMode: "normal", aiShowLow: false, guidanceSource: "service" };
  try {
    const saved = (await figma.clientStorage.getAsync(KEY)) as Partial<Settings> | undefined;
    return {
      reviewerName: typeof saved?.reviewerName === "string" ? saved.reviewerName : defaults.reviewerName,
      includeInstanceText: bool(saved?.includeInstanceText, defaults.includeInstanceText),
      autoScan: bool(saved?.autoScan, defaults.autoScan),
      followSelection: bool(saved?.followSelection, defaults.followSelection),
      canvasSelect: bool(saved?.canvasSelect, defaults.canvasSelect),
      showMarkers: bool(saved?.showMarkers, defaults.showMarkers),
      markerFilter: sanitizeMarkerFilter(saved?.markerFilter),
      skipApproved: bool(saved?.skipApproved, defaults.skipApproved),
      backupAfterImport: bool(saved?.backupAfterImport, false),
      backupOnClose: bool(saved?.backupOnClose, false),
      aiEndpoint: sanitizeEndpoint(saved?.aiEndpoint),
      aiMockMode: sanitizeMockMode(saved?.aiMockMode),
      aiShowLow: bool(saved?.aiShowLow, false),
      guidanceSource: sanitizeSource(saved?.guidanceSource),
    };
  } catch {
    return defaults; // storage can throw; fall back rather than fail the plugin
  }
}

export async function saveSettings(s: Settings): Promise<Settings> {
  const clean: Settings = {
    reviewerName: s.reviewerName.trim().slice(0, 80),
    includeInstanceText: !!s.includeInstanceText,
    autoScan: !!s.autoScan,
    followSelection: !!s.followSelection,
    canvasSelect: s.canvasSelect !== false,
    showMarkers: s.showMarkers !== false,
    markerFilter: sanitizeMarkerFilter(s.markerFilter),
    skipApproved: s.skipApproved !== false,
    backupAfterImport: s.backupAfterImport === true,
    backupOnClose: s.backupOnClose === true,
    aiEndpoint: sanitizeEndpoint(s.aiEndpoint),
    aiMockMode: sanitizeMockMode(s.aiMockMode),
    aiShowLow: s.aiShowLow === true,
    guidanceSource: sanitizeSource(s.guidanceSource),
  };
  await figma.clientStorage.setAsync(KEY, clean);
  return clean;
}

export async function loadUiState(): Promise<UiState> {
  const defaults: UiState = { lastNodeId: null, scope: "auto", colSplit: SPLIT.default };
  try {
    const s = (await figma.clientStorage.getAsync(UI_KEY)) as Partial<UiState> | undefined;
    return {
      lastNodeId: typeof s?.lastNodeId === "string" ? s.lastNodeId : null,
      scope: s?.scope === "page" ? "page" : s?.scope === "selection" ? "selection" : "auto",
      colSplit: sanitizeSplit(s?.colSplit),
    };
  } catch {
    return defaults;
  }
}

export async function saveUiState(s: UiState): Promise<void> {
  await figma.clientStorage.setAsync(UI_KEY, {
    lastNodeId: typeof s.lastNodeId === "string" ? s.lastNodeId.slice(0, 200) : null,
    scope: s.scope === "page" ? "page" : s.scope === "selection" ? "selection" : "auto",
    colSplit: sanitizeSplit(s.colSplit),
  });
}
