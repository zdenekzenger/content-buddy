import type { MarkerFilter, PtKind } from "./markers.ts";
import type { HealthReport } from "./health.ts";
import type { HistoryEntry } from "./history.ts";
import type { HandoffHistoryEntry } from "./handoff.ts";
import type { AiEntry, AiDecision } from "./aiState.ts";
import type { RuleSetState, ReplaceImpact, Proposal } from "./ruleSet.ts";
import type { RuleSetSummary, StoredRules } from "../guidelines/stored.ts";
import type { ApplyMode, ApplyResult, ConflictAction, DiscoveredText, LastImport, RecordPatch, ScanMode, ScanScope, Settings, UiState } from "./types.ts";

// Single source of truth for the UI <-> sandbox protocol (SPEC.md §4).
// Adding a message = UI sender + sandbox case + sandbox reply + UI handler + SPEC table.
export type UiToSandbox =
  | { type: "SCAN"; scope: ScanMode; includeInstanceText: boolean }
  | { type: "CANCEL_SCAN" }
  | { type: "ZOOM_TO_NODE"; nodeId: string; /** default true; false = select only, keep the viewport */ zoom?: boolean; /** with zoom:false: pan (not zoom) if the layer is off-screen or under the plugin window */ reveal?: boolean }
  | { type: "SAVE_RECORD"; nodeId: string; patch: RecordPatch }
  | { type: "RESOLVE_CONFLICT"; nodeId: string; action: ConflictAction }
  | { type: "APPLY"; nodeId: string; flattenMixed: boolean }
  | { type: "APPLY_BATCH"; nodeIds: string[] }
  | { type: "REVERT"; nodeId: string }
  | { type: "IMPORT_RECORDS"; rows: { nodeId: string; patch: RecordPatch; /** CSV line, kept as provenance */ line?: number }[]; /** one id for the whole import, shared by every batch of it */ batch: { id: string; at: string } }
  | { type: "AI_GET" }
  | { type: "AI_SAVE"; entries: AiEntry[]; guidelineVersion: string | null }
  | { type: "AI_SET"; nodeId: string; decision: AiDecision }
  | { type: "AI_CLEAR" }
  | { type: "RULES_GET" }
  | { type: "RULES_SAVE"; stored: StoredRules; summary: RuleSetSummary; /** the person confirmed the impact shown by RULES_IMPACT */ confirmed: boolean; /** rules proposed from prose in this upload: pending a decision, never run */ proposals?: Proposal[] }
  | { type: "RULES_PROPOSAL"; id: string; action: "accept" | "ignore" | "undo"; /** the wording to use instead, when the sentence did not say */ replacement?: string }
  | { type: "RULES_SUPPRESS"; ruleId: string; suppressed: boolean }
  | { type: "RULES_CLEAR" }
  | { type: "HEALTH_CHECK" }
  | { type: "RELINK"; recordId: string; nodeId: string }
  | { type: "KEEP_STAMP"; recordId: string; nodeId: string }
  | { type: "FORGET_RECORD"; recordId: string }
  | { type: "SELECT_NODES"; nodeIds: string[] }
  | { type: "LOAD_NODES"; nodeIds: string[] }
  | { type: "HANDOFF_GET" }
  | { type: "HANDOFF_SET_FILE"; /** a Figma file link or key; "" forgets it */ link: string }
  | { type: "HANDOFF_RECORD"; entry: HandoffHistoryEntry }
  | { type: "HISTORY_GET" }
  | { type: "HISTORY_OPEN"; pageName: string; includeInstanceText: boolean }
  | { type: "ZOOM_TO_NODES"; nodeIds: string[] }
  | { type: "MARKERS_SYNC" }
  | { type: "MARKER_EMPHASIZE"; nodeId: string | null }
  | { type: "SAVE_UI_STATE"; state: UiState }
  | { type: "RESIZE_UI"; w: number; h: number; persist: boolean }
  | { type: "GET_SETTINGS" }
  | { type: "SAVE_SETTINGS"; settings: Settings }
  | { type: "CLOSE" };

export type SandboxToUi =
  | { type: "CONTEXT"; editorType: string; readOnly: boolean; version: string; selectionCount: number; selectionNames: string[]; pageName: string }
  | { type: "SELECTION_CHANGED"; selectionCount: number; selectionNames: string[]; pageName: string;}
  | { type: "CANVAS_SELECTION"; nodeIds: string[] }
  | { type: "CANVAS_ITEMS"; items: DiscoveredText[]; pageName: string }
  | { type: "SETTINGS"; settings: Settings }
  | { type: "UI_STATE"; state: UiState }
  | { type: "SCAN_PROGRESS"; done: number; total: number; phase?: "finding" | "reading"; found?: number }
  | { type: "SCAN_CHUNK"; items: DiscoveredText[] }
  | { type: "SCAN_CANCELLED" }
  | {
      type: "SCAN_COMPLETE";
      scope: ScanScope;
      /** The last items of the scan; earlier ones arrived as SCAN_CHUNK messages. */
      items: DiscoveredText[];
      /** How many items the scan delivered in all (chunks + this tail): the UI checks it received them all. */
      total: number;
      /** Text layers found before instance filtering. */
      candidates: number;
      /** The user cancelled: items are the ones read so far. */
      cancelled: boolean;
      /** Nodes that threw during classification and were skipped. */
      skipped: number;
      /** True when the safety ceiling (SCAN.maxItems) was hit; more layers exist than were listed. */
      truncated: boolean;
      /** Text layers left out because they sit inside component instances. */
      instanceTextExcluded: number;
      rootNames: string[];
      pageName: string;
      /** Auto found nothing to review in the selection and scanned the current page instead. */
      fellBack?: boolean;
    }
  /** Changes made in Figma since the list was built: layers to refresh, new ones in scope, ids that were deleted (SPEC.md §25). */
  | { type: "SYNC_UPDATE"; changed: DiscoveredText[]; added: DiscoveredText[]; removed: string[]; overflow: boolean }
  /** The scope a scan resolved to, sent before reading starts (and again when Auto falls back to the page). */
  | { type: "SCAN_SCOPE"; scope: ScanScope; label: string; fellBack: boolean }
  | { type: "BATCH_PROGRESS"; done: number; total: number }
  | { type: "APPLY_RESULTS"; mode: ApplyMode; results: ApplyResult[] }
  | { type: "RECORD_SAVED"; item: DiscoveredText }
  | { type: "LAST_IMPORT"; lastImport: LastImport | null }
  | { type: "IMPORT_DONE"; items: DiscoveredText[]; failed: { nodeId: string; reason: string }[] }
  | { type: "AI_DATA"; entries: AiEntry[]; guidelineVersion: string | null }
  | { type: "RULES_DATA"; state: RuleSetState }
  | { type: "RULES_IMPACT"; guidelineVersion: string; impact: ReplaceImpact }
  | { type: "HEALTH_RESULT"; report: HealthReport; corruptKeys: number }
  | { type: "HEALTH_ACTION"; action: "relink" | "keep" | "forget"; recordId: string; ok: boolean; message: string }
  | { type: "SELECTED"; count: number; otherPages: number }
  | { type: "MARKERS_STATE"; enabled: boolean; filter: MarkerFilter; shown: number; attention: number; /** AI suggestion markers drawn */ ai?: number; /** reviewed layers hidden by the marker filter */ filteredOut?: number; /** reviewed layers that are hidden or have no position */ unplaced?: number; /** reviewed layers left without a marker because the canvas marker limit was reached */ capped?: number; error?: string }
  | { type: "MARKER_SELECTED"; nodeId: string }
  | { type: "CLUSTER_SELECTED"; members: { recordId: string; nodeId: string; label: string; sub: string; marker: PtKind | null }[] }
  | { type: "HANDOFF_STATE"; /** key from figma.fileKey (private plugins only) or the stored link; "" when unknown */ fileKey: string; source: "figma" | "stored" | "none"; exports: HandoffHistoryEntry[]; /** set when a link could not be read */ error?: string }
  | { type: "HISTORY"; entries: HistoryEntry[]; currentPage: string }
  | { type: "NODE_NOT_FOUND"; nodeId: string }
  | { type: "ERROR"; message: string; context?: string };
