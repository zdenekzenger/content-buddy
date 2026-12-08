# Content Buddy — spec

Status: Phases 1–3 implemented (foundation, scan, review workflow, apply/revert). Later phases are specified here so the data model is stable.

## 1. Assumptions (decided before implementation)

| # | Assumption |
|---|---|
| A1 | Design editor only (`editorType: ["figma"]`). Dev Mode is read-only and this plugin writes text. |
| A2 | No network. `networkAccess.allowedDomains = ["none"]`. All data stays in the Figma file. |
| A3 | Scanning is read-only. Nothing is written to the file until the user edits a record (Phase 2). |
| A4 | Scope: selection (default) or current page. Never the whole document. |
| A5 | Text inside component instances is excluded by default (toggle). |
| A6 | CSV (not XLSX) for export/import: DSB has no XLSX implementation. |
| A7 | "Last updated" is plugin-tracked; Figma has no node modified timestamp. |
| A8 | Reviewer name comes from `figma.currentUser` (manifest permission `currentuser`). |
| A9 | Mixed-style text is skipped on apply with a warning; flattening to the first style is an explicit per-item opt-in (Phase 3). |
| A10 | "Temporary" canvas indicators do not exist in the Plugin API. Phase 1–4: select + zoom only. Phase 5: optional locked, clearly named marker layer, or native annotations if verified. |

## 2. Architecture

- `src/shared/` — pure TypeScript, no Figma or DOM: types, config, messages, `classify` (ancestry/flags), `ledger` (records).
- `src/sandbox/` — Figma main thread: `main.ts` (message router, top-level try/catch), `scan.ts`, `store.ts`.
- `src/ui/` — iframe UI, vanilla TypeScript, Citrus tokens copied from Design System Buddy (`tokens.css`).
- `build/build.mjs` — esbuild: `dist/code.js` and a single inlined `dist/ui.html`. `dist/` is git-ignored; run `npm run build`.
- Deviations from Design System Buddy: strict TypeScript, modules + esbuild instead of one 4.8k-line `code.ts` and a concatenation build, pinned typings, tests.

## 3. Data model (`src/shared/types.ts`)

Two independent axes:
- **WorkflowStatus** (set by people): `not_reviewed`, `in_review`, `approved`, `applied`, `follow_up`.
- **SyncState** (detected on refresh, Phase 5): `ok`, `missing`, `conflict`, `candidate`. "Missing from design" is a SyncState, shown as a status in the UI.

`ReviewRecord`: `id` (short random, CSV identity), `nodeId` (may go stale), page/parent/node names, `locationPath`, `originalCopy` (immutable), `baselineCopy` (last copy known to be in the design), `proposedCopy`, `revertCopy` (text before Apply), status, syncState, notes, reviewer, timestamps.

Conflict example: baseline "Submit request", proposed "Send request", design now "Submit form" → `conflict`; user chooses keep proposal / update baseline / dismiss.

## 4. Message protocol

| Type | Direction | Payload | Action |
|---|---|---|---|
| `SCAN` | UI → sandbox | scope, includeInstanceText | Scan selection/page, link ledger records |
| `ZOOM_TO_NODE` | UI → sandbox | nodeId | Select node, switch page if needed, scroll into view |
| `HANDOFF_GET` | UI → sandbox | — | Reply `HANDOFF_STATE` |
| `HANDOFF_SET_FILE` | UI → sandbox | link | Store the file key parsed from a Figma link ("" forgets it), reply `HANDOFF_STATE` (with `error` for a bad link) |
| `HANDOFF_RECORD` | UI → sandbox | entry | Store an export in the history (newest 8 kept), reply `HANDOFF_STATE` |
| `HANDOFF_STATE` | sandbox → UI | fileKey, source, exports, error? | Fill the baseline list and file link in the export card |
| `CLOSE` | UI → sandbox | — | Close plugin |
| `CONTEXT` | sandbox → UI | editorType, readOnly, version, selectionCount | Initial state |
| `SELECTION_CHANGED` | sandbox → UI | selectionCount | Enable/disable Scan |
| `SCAN_PROGRESS` | sandbox → UI | done, total | Progress text |
| `SCAN_COMPLETE` | sandbox → UI | items, skipped, truncated, instanceTextExcluded, fellBack?, … | Render list |
| `SCAN_SCOPE` | sandbox → UI | scope, label, fellBack | Show what the running scan looks at (sent again when Auto falls back to the page) |
| `SYNC_UPDATE` | sandbox → UI | changed, added, removed, overflow | Refresh listed layers changed in Figma, add new ones in scope, mark deleted ones (§25) |
| `CANCEL_SCAN` | UI → sandbox | — | Stop the running scan at the next yield |
| `SAVE_RECORD` | UI → sandbox | nodeId, patch (proposedCopy, status, notes) | Create/update record, stamp node |
| `RESOLVE_CONFLICT` | UI → sandbox | nodeId, action | Keep proposal / keep design / dismiss |
| `APPLY` | UI → sandbox | nodeId, flattenMixed | Re-validate, load fonts, replace text, record baseline + revert copy |
| `APPLY_BATCH` | UI → sandbox | nodeIds | Sequential apply, per-node isolation |
| `REVERT` | UI → sandbox | nodeId | Restore pre-apply text if the layer still shows the applied copy |
| `BATCH_PROGRESS` | sandbox → UI | done, total | Progress |
| `APPLY_RESULTS` | sandbox → UI | mode, results[] | Outcome per layer (applied / skipped / failed) with reasons and notes |
| `SAVE_UI_STATE` | UI → sandbox | lastNodeId, scope, skipReviewed | Persist position and view state |
| `UI_STATE` | sandbox → UI | same | Restore on open |
| `AI_GET` / `AI_DATA` | UI → sandbox / sandbox → UI | — / `{entries, guidelineVersion}` | Load stored AI results (§21) |
| `AI_SAVE` | UI → sandbox | `{entries, guidelineVersion}` | Upsert results; persisted in chunks; AI markers resync |
| `AI_SET` | UI → sandbox | `{nodeId, decision}` | active / dismissed / used |
| `AI_CLEAR` | UI → sandbox | — | Delete stored AI results (replies `AI_DATA`) |
| `RULES_GET` / `RULES_DATA` | UI → sandbox / sandbox → UI | — / `{state:{stored,meta,suppressions}}` | Load the stored guideline rule set (§22); handled by `src/ui/rules.ts` |
| `RULES_SAVE` | UI → sandbox | `{stored, summary, confirmed}` | Replace the rule set. Without `confirmed`, a replacement that would invalidate work is not written and `RULES_IMPACT` is sent |
| `RULES_IMPACT` | sandbox → UI | `{guidelineVersion, impact}` | What replacing would invalidate: open suggestions, dismissals, orphaned suppressions |
| `RULES_PROPOSAL` | UI → sandbox | `{id, action: accept\|ignore\|undo, replacement?}` | Decide a rule proposed from prose (stored apart: `g:pend`, `g:ign`, `g:acc`); answered by `RULES_DATA` |
| `RULES_SUPPRESS` | UI → sandbox | `{ruleId, suppressed}` | Suppress or restore one rule (stored apart from the rules) |
| `RULES_CLEAR` | UI → sandbox | — | Delete the stored rule set; suppressions are kept |
| `GET_SETTINGS` / `SAVE_SETTINGS` | UI → sandbox | settings | Per-user settings in clientStorage |
| `SETTINGS` | sandbox → UI | reviewerName, includeInstanceText | Current settings |
| `RECORD_SAVED` | sandbox → UI | item | Updated item with record |
| `SCAN_CANCELLED` | sandbox → UI | — | Leave loading state |
| `NODE_NOT_FOUND` | sandbox → UI | nodeId | Status note |
| `ERROR` | sandbox → UI | message, context | Leave loading, show error |

Adding a message touches four places (UI sender, sandbox `case`, sandbox reply, UI handler) plus this table.

## 5. Persistence

- **Ledger**: `figma.root.setSharedPluginData("contentbuddy", "r:<recordId>", json)`, one key per record.
- **Stamp**: `node.setSharedPluginData("contentbuddy", "rid", recordId)` on each reviewed text node.
- Shared plugin data is used so it does not depend on the plugin id each teammate's dev import has.

| Scenario | Behaviour |
|---|---|
| File sharing / multiplayer | Works; same-record concurrent edits are last-write-wins, different records merge |
| View-only users | Cannot write; UI must show read-only state |
| Duplicated frame | Stamp is copied → two nodes claim one record; detect and offer to create a new record |
| Frame copied to another file | Only the stamp travels; ledger does not → unlinked candidates |
| Node deleted/recreated | Ledger survives; record becomes `missing`, rematch by user confirmation |
| Other plugins | Can read shared data (acceptable for microcopy; documented) |
| Size | Per-entry limit applies to each key; verify the current Figma limit before Phase 2 |

## 5b. UI (from the revised wireframes)

Screens: 01 Review (scope switch, Scan text, counts, search, filter chips with counts, rows with pills), 02 Detail & preflight, 03 Conflict detail, 04 Settings (reviewer name, include instance text), 05 Import validation, 06 Missing layer / relink, 07 Everyday states, 08 Batch confirmation.

Decisions:
- **Pills are derived** (see §18): Needs attention > Applied > Approved > Proposed > Not reviewed.
- **Filter**: All items, Not reviewed, Proposed, Approved, Applied, Needs attention (exclusive; see §18).
- **Conflict** (design text differs from baseline, and equals neither the proposal nor a dismissed value): Keep proposal = baseline becomes the current design text, proposal retained; Keep design = baseline becomes the current text, proposal discarded, status reset; Dismiss = exclude from apply and hide the conflict until the design text changes again.
- **Status select** offers Not reviewed, Proposed, Approved. Applied and Needs attention are derived.
- **Autosave** on edit (debounced) and on leaving the detail. "Saved" means review data only; the design is unchanged until Apply.
- No `exportAsync` canvas preview. Row click opens the detail and selects the layer.
- Shown only when their phase lands: Apply approved, Export CSV (4), Import/Export tab (4), Show canvas markers (5), Missing/relink (5), batch confirmation (3).
- Preflight rows: locked, missing font (blockers); mixed styles, variable-bound, hidden, length change (info).

## 5c. Two-column review and keyboard loop

Layout: left 35% (scope, search, chips, list, Apply approved), right 65% (editor, pinned action bar). Each column scrolls independently. Below 560 px wide a stacked fallback applies; the window minimum is 560 px, default 960×720, max 1600×1200. Resizing uses three grips (right, bottom, corner); the final size is persisted (`cb.uiSize`).

Acceptance loop: Tab (next row) → Enter (edit) → type → Enter (save, focus returns to that row) → Tab. Shift+Enter = newline; Esc = back to the row, draft kept (it is auto-saved as the proposal). Rows are real buttons in the tab order, so Tab/Shift+Tab move between items only while focus is in the list; inside the editor, native Tab order and controls are untouched.

Earlier Quick Review notes (still true except where the loop above overrides them):

One screen: item list (listbox, arrow-key navigation) + persistent editor + sticky toolbar. Expand turns the editor into a full-height view for conflicts, warnings and formatting issues.

| Where | Key | Action |
|---|---|---|
| List focused | ↑ ↓ (or j k), Home, End | Move through all items |
| List focused | Enter / F2 | Focus proposed copy (starts from original, selected) |
| List focused | A / P / N | Approved / Proposed / Not reviewed |
| List focused | `/`, `?` | Search, help |
| List focused | Ctrl/⌘ Z | Undo last review change (any item) |
| Anywhere in the review screen | Ctrl/⌘ Enter | Save, next item (hidden items are skipped when "Skip approved" is on) |
| | Ctrl/⌘ Shift Enter | Save, previous item |
| | Ctrl/⌘ Alt Enter | Approve, next item |
| | Ctrl/⌘ F | Search |
| | Esc | Leave editor/search, back to list; collapses Expand |

Rules: shortcuts fire only while the plugin iframe has focus; plain keys act only when the list itself has focus (never inside a text field); IME composition is ignored; Enter inside the editor inserts a newline (microcopy can be multiline). Autosave runs 500 ms after typing and on every navigation. Applying to the design is never keyboard-triggered by navigation; it stays a button.

Undo covers proposal, status and notes (last 100 changes, this session, cleared on rescan). It does not undo design changes; those use Revert. Native text undo still works inside a field.

Persisted per user (clientStorage): last item, scope, plus settings for auto-scan on open (selection only) and following the selection on the canvas (debounced 250 ms).

## 6. Phases

1. **Foundation** — done: repo, build, tokens, messaging, scope selection, scan, ledger read, tests.
2. **Review workflow** — list/detail/settings UI, proposed copy, word diff, statuses, notes, ledger writes, basic conflict detection and resolution, preflight display, cancelable scan.
3. **Apply** — done: font loading, safe replace, batch with confirmation, revert, compare against pre-apply text.
4. CSV export/import — BOM + CRLF, formula-injection guard, Excel-safe ids, preview and confirm.
5. Resilience — missing/changed detection, conflicts, rematching, marker layer.

## 6b. Apply rules

- Ready = a proposal exists, differs from the design, no conflict, not locked, no missing font, not variable-bound, and not mixed-style (unless flatten is chosen).
- Batch takes Approved items only; blocked ones are listed with reasons and excluded. Max 500 per batch.
- After apply: baseline = applied text, `revertCopy` = text before apply, status = Applied.
- Revert: only while the layer still shows the applied text; sets status back to Proposed and keeps the proposal.
- Setting `characters` can rename an auto-named text layer; the record's layer name is not refreshed.
- Truncation is only estimated (fixed-size box and ending-truncation notes); Figma exposes no overflow flag.

## 7. Known limitations (after Phase 3 + Quick Review)

- Keyboard behaviour is verified in a browser harness only. Whether Figma itself captures Ctrl/⌘+F, Ctrl/⌘+Enter or Ctrl/⌘+Alt+Enter before the plugin sees them is unverified; `/` is the search fallback. Windows/Linux (Ctrl) is untested.
- The list does not yet follow the canvas selection (selecting a layer in Figma does not highlight its row).
- No redo; undo is per session.
- Start-from-original selects the whole text, so the first keystroke replaces it; press → or ← to edit in place.

- Not yet run inside Figma (see MANUAL-TESTS.md); write behaviour for view-only users is unverified: a failed save shows a plain "may not have edit access" message.
- Apply/Revert are untested in real Figma, including font loading for fonts missing from your machine.
- Mixed-style flatten assumes Figma gives the new text the first run's style; verify visually. Records whose layer is outside the current scan scope are not checked.
- Conflict detection runs only for layers inside the scanned scope.
- Duplicate stamps (copied frames) are detected in File health (§9) and, since 0.23.0, flagged during a scan.
- Per-entry plugin-data size limit not verified; very long copy/notes are untested.

### Phase 1 limitations still true

- Not yet run inside Figma (see MANUAL-TESTS.md).
- Scan is read-only; no records are created yet.
- `findAllWithCriteria` is synchronous; a very large page may pause before the first progress message.
- Items are capped at 2000 per scan.
- No lint beyond `tsc --noEmit` (strict).

## Window sizing (header controls)
Same as Design System Buddy: header holds minimize + S/M/L presets (S 860×640, M 1040×720, L 1280×860). `RESIZE_UI {w,h,persist}`; sandbox clamps width 420–1600, height 40–1200. Presets and grip releases persist (`cb.uiSize`); minimize does not. Stacked layout below 560px wide.

## Column divider and responsive filters
`#col-divider` (role=separator) is a 6px grid track: `grid-template-columns: var(--col-left) 6px 1fr`. Split is a percentage (default 35), clamped to min 220px left / 360px right, persisted in `UiState.colSplit`. Filter chips vs. popover is decided by a ResizeObserver on `#col-left` (compact < 300px), independent of window width. Stacked layout (<560px window) hides the divider.

## 8. CSV import / export
Columns: `id, page, location, layer, original, current, proposed, status, notes, reviewer, updated`. `id` = `node:<figma node id>` (matches only within the same file; rematching is Phase 5). Editable on import: `proposed` (present column is authoritative, empty clears), `status` (empty = no change; `applied` rejected), `notes`. Statuses accept ids or labels. Limits: 50,000 rows, 5000 chars proposed, 2000 notes, 25 MB file. The master export for review and engineering: see §26.

| Message | Direction | Payload | Action |
|---|---|---|---|
| IMPORT_RECORDS | UI→sandbox | rows `{nodeId, patch}[]` | validate, write sequentially, yield |
| IMPORT_DONE | sandbox→UI | `items[]`, `failed[]` | replace items, rebuild editor, show summary |

## Main navigation
`#topnav`: Review (list + batch), Import / Export, Settings, Help; views are `list | batch | io | settings | help` and `show(v)` syncs the active tab. Help replaces the old shortcuts overlay and carries the About block.

## 9. Resilience (file health)
Link resolution (`findRecord`): stamp (`rid`) first, then last-known node id. `analyzeHealth` (pure) classifies each record: **linked** (one stamped layer, or an unstamped layer at the last node id), **copied** (>1 layer with the same stamp; primary = last-known node), **missing** (neither). Candidates: exact text match against baseline, proposal, original; excludes layers linked to any record; max 5. Check is read-only and capped at 30000 text layers (`truncated` disables deletion). Actions write plugin data only; no scene nodes are created. Canvas "markers" are implemented as selection (no shapes are added to the file).

| Message | Direction | Payload | Action |
|---|---|---|---|
| HEALTH_CHECK | UI→sandbox | – | load all pages, analyze |
| HEALTH_RESULT | sandbox→UI | report, corruptKeys | render |
| RELINK | UI→sandbox | recordId, nodeId | restamp, set nodeId |
| KEEP_STAMP | UI→sandbox | recordId, nodeId | clear stamp on other layers |
| FORGET_RECORD | UI→sandbox | recordId | delete ledger key |
| HEALTH_ACTION | sandbox→UI | action, recordId, ok, message | update list, toast |
| SELECT_NODES / SELECTED | UI↔sandbox | nodeIds / count, otherPages | select on current page |

## 10. Canvas indicators
**Approach.** Plugin-created ellipses (12px, white 1.5px outside stroke) in one group `Content Buddy markers` at the root of each page, tagged `contentbuddy/mk = <recordId>` (group: `mkgrp`). Alternatives rejected: outlines/strokes on the text layer (modifies design properties), per-frame children (pollute frames and exports), annotations API (not available to plugins). Plugin data cannot style existing nodes without touching them.

**Two dimensions → one color** (`markerKind`): conflict/missing or follow-up → attention (orange); applied → purple; approved → green (with or without a proposal); proposal or in review → blue; otherwise none. Conflict beats applied, so an applied change edited elsewhere is not shown as applied.

**Persistence/restore.** Stamps (`rid`) + ledger are the source of truth; markers are derived and disposable. `syncMarkers` (current page): one `findAllWithCriteria` on stamped TEXT layers → desired set → create/update/remove by diff, yielding every 40. Runs on open, on `currentpagechange`, after a scan, on ↻ and when settings change. `saveRecord` calls `updateMarker` for one record. Duplicate stamps: the last-known layer gets the marker.

**Limits.** Markers do not follow moved/resized layers live (no `documentchange` listener by design); they realign on refresh/scan/open/page change. Only the current page is synced; other pages update when visited. Markers are visible to everyone who opens the file and can be moved by hand until the next sync. Text inside instances is marked only if its plugin data could be stamped. View-only users cannot create markers (the plugin shows the error). Grouping dense markers is not implemented.

| Message | Direction | Payload | Action |
|---|---|---|---|
| MARKERS_SYNC | UI→sandbox | – | resync current page |
| MARKER_EMPHASIZE | UI→sandbox | nodeId or null | enlarge one dot |
| MARKERS_STATE | sandbox→UI | enabled, filter, shown, attention, error? | status line |
| MARKER_SELECTED | sandbox→UI | nodeId | select item |
Settings gained `showMarkers` and `markerFilter` (SAVE_SETTINGS).

## 11. Wireframe update (0.8.1)
Single filter (list = canvas dots, persisted as `Settings.markerFilter`); canvas toggle in Settings; `ZOOM_TO_NODE.zoom=false` for list navigation; pills colored from `MARKER_COLOR` via `--mk-*` CSS variables.

## 12. Screens and scan scope (0.9.0)
**Screen** = `analyzeAncestry.screenId`: walking down from the page, the first ancestor that is not a SECTION; sections become the group's context (else the page name). Text sitting directly on the page/section has `screenId ""` (one "page" group, no Locate). Groups are keyed by node id.

**Scan scope** (`ScanMode`): `auto | selection | page`, persisted in `UiState.scope`. Resolution happens in the sandbox (`runScan`): auto → remembered user selection if any, else page. `selection.ts` keeps `userSel`; `markPluginSelection` records the selection the plugin sets (ZOOM_TO_NODE, canvas select) so the matching `selectionchange` is ignored; clicking a canvas marker is ignored too. SELECTION_CHANGED (and CONTEXT) report the user selection and the page name for the "Will scan" line.

**Navigation vs locate**: item navigation sends `ZOOM_TO_NODE {zoom:false}` (select only); Locate layer / Locate screen send it with zoom.

**Single screen (0.9.1).** Choosing one screen in the dropdown renders a flat list (no group header) and sends `ZOOM_TO_NODE` for that screen, so the canvas selects and zooms to the frame; the editor moves to the screen's first item if the current item is elsewhere (no canvas change). "All screens" keeps the collapsible groups.

## 13. History and summary (0.10.0)

Reviews persist in the file's record ledger (§5); only the item list is transient. `HISTORY` (sandbox to UI) carries `summarizeHistory(ledger)`: one entry per page with `total`, bucket counts (`not_reviewed`, `in_review`, `approved`, `applied`, `attention`), top screens (first location-path segment) and the latest `updatedAt`. Sent on startup, page change and after scans. The start screen lists entries; clicking one sends `HISTORY_OPEN {pageName, includeInstanceText}`: the sandbox switches page and runs a page scan. `HISTORY_GET` re-requests. The ↻ button sends a normal `SCAN` when a list exists (else `MARKERS_SYNC`). Buckets come from `shared/derive.ts` (`bucketOf`), also driving the stacked bar above the list.

## 14. Review states and last saved (0.11.0)

Three states in the Review tab. (1) Overview, shown while `#start-card` is the left-column content (`view-list.overview`: one column, editor and divider hidden): empty state or review cards from `HISTORY` (§13), plus collapsible Scan and Check-references tools. (2) Focused review: after `SCAN_COMPLETE`; header = "← Review overview" + page name; the gear button next to "Apply approved" opens a popover (upwards) that hosts the scan scope and file-health rows. (3) The editor is shown only inside a focused review.

Persistence feedback: a review's "Last saved" is `max(record.updatedAt)` over its page; it is the real save time (records are written only on save/apply/import), not the last open time. The editor footer reflects the selected item's `record.updatedAt` and cycles Unsaved changes (debounce pending) / Saving… / "✓ Saved at HH:MM".

## 15. Interactive canvas indicators (0.12.0)

### Feasibility assessment

| Wanted | Figma Plugin API reality | Decision |
|---|---|---|
| A true overlay (not part of the document) | **Not available.** The plugin UI is a separate iframe window; it cannot draw on or receive events from the canvas, and has no viewport coordinates. | Use real nodes. |
| Detect a click on a marker | No pointer events. **A click that selects a node fires `selectionchange`.** | Selection is the click. |
| React to zoom / pan | `figma.viewport.zoom` is readable, but **there is no viewport event**. | Poll one number every 250 ms; lay out only when the quantised level changes and settles. Pan needs nothing (nodes move with the canvas). |
| Constant on-screen size | Nodes scale with the canvas. | Author sizes as px / zoom and rewrite them per zoom step (×1.35), so size stays within ~±16 % of target. |
| Clustering | Not native. | Pure TypeScript on canvas coordinates (`shared/cluster.ts`), radius = 26 screen px / zoom. |
| Cluster interaction | No popovers on canvas. | Click selects the cluster node, UI shows a list (preferred) with "Zoom to group". |
| Hover tooltips | **Not possible** on canvas. | Status is in the layer name and the legend; clusters show the count. |
| Non-destructive | Any node is a document change (undo history, multiplayer). | One tagged container frame, siblings of the design; incremental updates only; removable. |

Rejected: UI-side overlay (cannot align to canvas, no events); per-zoom `exportAsync` bitmaps (heavy); continuous polling of the document (only the viewport number is polled).

### Interaction specification
- **Individual marker**: ellipse left of the text layer's top-left corner, colour by kind (blue in review, green approved, purple applied, orange attention); the layer name carries the status. Click → `MARKER_SELECTED` → `openFromCanvas`: leaves any tab for Review, expands its group, selects it, saves a pending draft first. An item the filters would hide (search, screen, status, Skip approved) is shown anyway while it stays selected (`revealedId`); no filter is changed (0.24.0). Not in the current list → only that layer is loaded (`LOAD_NODES`, `pendingOpen`), never a page scan.
- **Cluster**: frame with the member count (grey when kinds are mixed), tagged `mkc` = sorted member record ids. Click → `CLUSTER_SELECTED {members}` → popup list; choosing one does the marker flow and selects the text layer without zooming; "Zoom to group" sends `ZOOM_TO_NODES`.
- **Zoom**: `zoomLevel(zoom)` = round(log₁.₃₅ zoom); layout is recomputed when it changes and is stable for one 250 ms tick. Unchanged layouts (same signature) are skipped; nodes are updated in place, never recreated unnecessarily.
- **Plugin → canvas**: selecting an item emphasises its marker (larger, pulled out of its cluster, via `pinned`) and selects the text layer; zoom changes only if "Follow selection" is on.
- **Visibility**: Settings "Show canvas indicators" and the list filter drive what is drawn; off removes the container frame; records are untouched. Missing layers get no marker (shown in File health).
- **Lifecycle (0.12.1)**: markers exist only while the plugin runs. They are drawn on open (rebuilt from the records; a container left by a crash is reconciled), and removed synchronously on the `close` event and from any page that was left. Scans skip the plugin's own nodes. Dragging a marker is not preventable (locked layers cannot be clicked); it is re-snapped when the selection leaves it.

### Known limitations
- **Click vs. select**: clicking a marker works because selecting it fires `selectionchange`. If Figma were to select the container frame instead of the marker (not observed in the logic, but not verified in real Figma), double-click the marker. The container is a frame precisely because a group would capture the click.
- If Figma terminates the plugin abnormally, the `close` event may not run and markers stay until the next open.
- Markers are real nodes: they appear in the layers panel (inside one frame), in undo history, and in other people's view of the file. Switch them off before exporting if the frame at the page root matters.
- Clusters/markers do not follow moves live; they realign on open, page change, scan, ↻, save or settings change. Zoom is detected within ~0.5 s, not instantly.
- No hover tooltips. Cluster labels need the Inter font (falls back to a plain circle without a number if it cannot load).
- Markers are page-scoped: only the current page is drawn.

## 16. Keeping the selected layer in view (0.12.3)

Navigation sends `ZOOM_TO_NODE {zoom:false, reveal:true}` (debounced, only with "Follow selection"). The sandbox selects the layer and calls `revealNode`, which uses `shared/viewport.ts#revealCenter`: the plugin window is assumed at the bottom right of the viewport with the size reported by `RESIZE_UI`; if the layer is outside the viewport (24 px margin) or intersects that window, the viewport centre is moved so the layer sits in the middle of the free area left of the window. Zoom is unchanged. Limits: Figma does not expose the window position, so a window dragged elsewhere is not accounted for; very large layers are only moved when their centre is covered; below 240 px of free width, or when minimised, the window is ignored. `Locate layer` keeps using `scrollAndZoomIntoView`.

## 17. Canvas selection → plugin (0.13.0, reworked 0.13.1)

A normal click in Figma selects the container around a text layer, so matching works on the **text layers inside the selection**. Sandbox: after a user-driven selection change settles (150 ms) it posts `CANVAS_SELECTION {nodeIds}`: selected TEXT layers plus every TEXT inside selected frames/groups/components/instances (`findAllWithCriteria`, document order, de-duplicated, max 300, never the plugin's own nodes). Plugin-driven selections are filtered as in §12. UI (setting `canvasSelect`, Review view, not while scanning/applying): ids missing from the list are requested with `LOAD_NODES` and answered by `CANVAS_ITEMS {items, pageName}` (instance text included), merged into the list; then `focusCanvas`: one screen among the matches sets the screen dropdown to it (flat list), several screens set "All screens"; search is cleared, the overview closed, a hiding status filter reset, the first match opened with `focus:"none"` and no canvas message. Limits: non-text-only selections do nothing; a huge selection is capped at its first 300 text layers.

## 18. Unified review statuses and filtering (0.14.0)
Source of truth: `src/shared/status.ts`. Nothing else derives or colors a status.

**Review status (stored, editable)**: Not reviewed, Proposed (needs a proposal), Approved.
**Application state (derived)**: Applied iff a proposal exists and `appliedCopy` equals it; otherwise Not applied. Approval never applies.
**Issue state (derived)**: none, conflict, missing layer, blocked (approved + proposal + not applied + apply blockers), follow-up (legacy flag, cleared on the next review change). Warnings (locked, hidden, instance) are not issues.
**Display status** = Needs attention > Applied > Approved > Proposed > Not reviewed. Colors: neutral (no canvas marker), blue, green, purple, orange; same in pills, summary bar, legend and canvas.

**Transitions**: typing a proposal → Proposed; clearing it → Not reviewed; editing an approved proposal → Proposed (new proposal not applied, `appliedCopy` kept as history); Approve → Approved; Apply → Applied (status stays Approved); Revert → Proposed; conflict resolution clears `appliedCopy`.

**Filter and Skip approved**: one rule `isVisible(display, filter, skipApproved)` shared by the list, keyboard navigation, canvas markers and cluster counts. "All items" with Skip approved hides Approved and Applied; an explicit Approved/Applied filter overrides Skip approved. Skip approved is a setting (default on) so the canvas follows it. When the open item leaves the list it moves to the next visible item; with none left the list shows the completion state "All visible items reviewed" (actions: Show all items, Review approved changes). Filters are never cleared automatically.

**Migration (schema 2, on read, idempotent)**: in_review → Proposed (proposal present) or Not reviewed; applied → Approved + `appliedCopy` = proposal; follow_up → previous review state + `followUp` flag. Records written by 0.14 are read unchanged by 0.14. Older plugin versions will not read schema-2 records.

**Import/export**: columns `status`, `application`, `issue`; only `status`, `proposed`, `notes` are imported. Legacy values normalise (in review → Proposed; applied → Approved with a warning; follow-up/needs attention → status unchanged with a warning).

**Limitations**: a legacy "applied" record whose design text changed later shows Needs attention (conflict), not Applied. Marker counts are per current page.

## 19. Large files (0.15.0)
**Four limits, separately.**
| Limit | Value | Notes |
|---|---|---|
| Discovery | `SCAN.maxItems` = 50,000 | Safety ceiling; reaching it is reported with the number found. |
| Storage | one ledger entry per reviewed record (about 510 bytes) | Figma's limit is 100 kB per entry, so it is not a constraint. |
| Display | rows built on demand | All items stay in memory; only rows near the viewport exist as DOM. |
| Export / import | export: every loaded item; import: `IMPORT_MAX_ROWS` = 50,000 | Import batches of 500. |
Other caps: canvas markers 3,000 (reported), apply batch 500, file health check 100,000 (reported).

**Messages.** `SCAN_PROGRESS` {phase: finding|reading, found, done, total}; `SCAN_CHUNK` {items} (500 each); `SCAN_COMPLETE` {items (tail), total, candidates, cancelled, truncated, ...}. The UI keeps the chunks in a buffer and only replaces the list on `SCAN_COMPLETE`; if the received count differs from `total` it shows an error banner. `IMPORT_RECORDS` is sent in batches of 500; each is answered by `IMPORT_DONE`.

**Ledger cache** (`sandbox/store.ts`): read once, kept current by `saveRecord`, re-read by `reloadLedger()` at each scan and health check, dropped by `invalidateLedger()` after a record is deleted. Edits made by someone else in the file while the plugin is open are seen from the next scan.

**Tested headless** (synthetic fixtures, `tests/scale.test.ts`, `tests/scan.sandbox.test.ts`, `tests/store.sandbox.test.ts`): 500 / 2,000 / 5,000 / 10,000 / 20,000 records for export, CSV round trip (multiline, quotes, Unicode, formula-looking text), re-import, filter, search and clustering; chunked scan, cancel and the ceiling against a fake page; ledger read counts. **Not measured outside Figma**: Figma API time per node, memory in the plugin iframe, and DOM scrolling at 20,000 items. Do not treat any size as supported until it has been run in Figma.

**Limitations.** The walk of one huge top-level frame is a single host call and cannot be interrupted until it returns. A page whose layers are all inside one frame therefore shows no progress until that frame is read. A cancelled scan lists only what was read.

**Import of the `current` column (0.15.0).** An edited `current` cell (different from the layer, the saved proposal, and the record's original/baseline text) becomes the proposal when `proposed` is unchanged; `proposed` wins when both changed.

**Revision column (0.15.0).** `revision` = `rev:` + FNV-1a hash of proposal, status and notes at export. On import a different value means the record changed after the export: the row is skipped (counted as "stale") unless the file already holds the saved proposal (already imported, nothing to do). Files without the column are accepted; an already-imported file is detected when its "current" cell equals the saved proposal.

**Import & Export screen (0.15.0).** Export columns are `exportColumns({refs, author})`: refs = page, screen, location, layer; author = reviewer, updated; always id, original, current, proposed, status, application, issue, notes, revision. Plan rows carry `fromStatus` (status in the file, else the saved one), `resultStatus` (after the import, same rule as `applyPatch`), `reviewer` and `updated`. "Only apply approved proposals" leaves out update rows whose `fromStatus` is not approved.

## 20. Import traceability and canvas context (0.16.0)
- `ReviewRecord` gains optional `importBatchId`, `importedAt`, `importRow` (provenance, independent of `status`). Document key `m:lastimport` = `{id, at, count}`; `IMPORT_RECORDS` carries `batch:{id,at}`; the sandbox replies `LAST_IMPORT` (also sent with history) before `IMPORT_DONE`.
- Recently imported = records whose `importBatchId` equals the latest batch id (not time-based).
- Import completion offers **Show imported changes** (Review list, Recently imported on, filters reset, first record selected). "Skip approved" still hides approved items; the progress text reports how many.
- Preview row selection sends `ZOOM_TO_NODE {zoom:false, reveal:true}`; **Locate layer**/Enter sends `ZOOM_TO_NODE {nodeId}`.
- `planImport(table, items, {retarget})`: unmatched rows carry `unmatched {fileId,text}`; a user-chosen layer sets `retargeted` and skips the revision check. Candidates are scanned layers whose text equals the file text (max 20).

## 21. AI suggestions (0.18.0)
**Principle.** AI suggestions are drafts. They never change a review status, never approve, never apply. The only bridge is the person pressing **Use suggestion**, which goes through the normal `SAVE_RECORD` path (status follows the proposal: Proposed) with `aiSource` set so the record keeps `proposalSource {kind:"ai", acceptedBy, at, guidelineVersion}`. `applyPatch` clears `proposalSource` whenever the proposal changes without `aiSource` and when it is emptied.

**Contract.** `docs/CONTENT-REVIEW-SERVICE.md`, validated by `shared/aiContract.ts` (`parseResponse` never throws; every requested item ends with `suggestion | none | failed`). Providers implement `ReviewProvider.review(request, signal)`: the built-in test service (`shared/mockService.ts`, modes normal / mixed / batch_error / timeout) or an HTTPS endpoint (`ui/ai.ts#httpProvider`: POST JSON, no credentials, no auth header). Nothing outside those two places knows which one is in use.

**State.** `AiEntry {nodeId, textHash, cacheKey, guidelineVersion, at, outcome, decision}`; `aiView()` derives what is shown: none, suggestion, no_suggestion, failed, outdated, dismissed, used, low. Precedence: failed > used > outdated (copy hash or guideline version differs) > none > dismissed > low (confidence low and Settings.aiShowLow off) > suggestion. Review status is never an input.

**Run.** `planRun` (cache hits, borrowing from another layer with identical copy + context, in-run de-duplication, empty copy skipped; failed entries never cached; `force` ignores the cache) → `runAnalysis` (batches of `AI.batchSize` = 25, `AI.concurrency` = 2, `AI.timeoutMs` = 30 s per batch, cancel via AbortSignal; a batch that throws, times out or is malformed fails only its own items; results are reported per batch so cancel keeps them). Each batch is saved with `AI_SAVE` as it arrives.

**Storage.** Document root plugin data: `a:0…a:n` (JSON arrays of entries, ≤ 40,000 characters each, only changed chunks rewritten; at most 3,000 entries, evicting oldest non-open first) and `a:meta` (`{guidelineVersion}`), flushed after 500 ms and on close. Damaged chunks lose their entries only. Never touches `r:` keys.

**Canvas.** Points of kind `"ai"` (id `ai:<nodeId>`, `group` = layer id) are added by `markers.ts#syncOnce` for active suggestions whose copy still matches; teal rounded squares; `slot` 1 puts one next to the status marker of the same layer; points of one layer are never merged into a cluster and clusters count layers; clicking an AI marker selects the layer (`MARKER_SELECTED`), cluster popups list one row per layer.

**UI.** `#ai-bar` (Analyze with AI, scope list/selected item, progress, Cancel, chips, Retry failed, note), `#ai-block` in the detail view (state-specific copy and actions), row tag, `AI suggestions (n)` filter (independent of the status filter; `inList` = status rule AND AI rule), Settings → AI suggestions (Service URL, test behavior, show low confidence, Clear).

**Verified:** build and typecheck; headless tests (`tests/ai.test.ts`, `tests/ai.sandbox.test.ts`: contract validation, every mock response kind, batching, partial failure, timeout, cancel, cache planning, storage round trip, eviction, markers, clustering, provenance); the UI in a browser harness with a faked sandbox (list tag, detail block, Use suggestion, mixed and timeout/cancel states). **Not verified in Figma:** canvas markers and clustering with real nodes, plugin-data limits at several thousand suggestions, and any real service (CORS from the plugin iframe, latency, the manifest domain).

## 22. Guideline rule set (0.19.0)

The local-rules provider runs rules parsed from uploaded guideline Markdown (convention `provisional-v0`, docs/guidelines-convention-provisional-v0.md). This section covers how they are kept.

- **Where:** document root shared plugin data: chunked JSON `g:<n>` (≤40,000 characters each, ≤5,000 rules), `g:meta` (convention, guideline version, when, who, summary for Settings) and `g:sup` (suppressions, ≤2,000). Separate from review records (`r:`) and AI results (`a:`). Everyone who opens the file shares it.
- **It is a copy** of what the uploaded guidelines said. Deleting it changes no review record; a suggestion already used keeps its text and provenance.
- **Suppressions** reference stable rule ids and are stored apart from the rules, so a new upload never deletes a person's decision. Renaming or moving a section changes the ids under it: its suppressions stop applying and the confirmation says how many.
- **Replacing** needs confirmation only when the new guideline version would invalidate work: open or dismissed suggestions made under the current version, or suppressions whose rule is gone. The first upload, and an upload with the same version, never ask. The check runs in the sandbox, so the UI cannot skip it by accident: without `confirmed`, nothing is written.
- **Clearing** removes the rules and meta, keeps suppressions.
- Damaged chunks lose only their own rules; they never stop the plugin.

**UI (`src/ui/rules.ts`, Settings → Guidance source).** `Settings.guidanceSource` = `service` (default) or `rules`. With `rules`, `ui/ai.ts` builds `rulesProvider` from `activeRules(stored, suppressions)` and stamps results with `effectiveVersion` (guideline version plus a short mark of the suppressed rules, so suppressing or restoring marks earlier results outdated). If no rule set is stored, Analyze says so instead of failing. Uploading reads a zip (or .md files) in the window with `fflate`, parses with the shared analyzer (`buildRuleSet`), and sends `RULES_SAVE`; `RULES_IMPACT` opens an inline confirmation. The full report can be downloaded only from the parse in the current session (the source files are not kept).

**Left out of the stored set.** A rule a validation *error* points at (a pattern that matches everything, a replacement that still contains its trigger, rules that undo each other, conflicting rules) is not stored: running it would give wrong suggestions. Warnings do not exclude. `summary.excluded` says how many; the report lists them. (`rules.json` from the command line lists every valid rule; the plugin loads only those without errors.)

**Proposed rules (0.22.0).** `proposalsFrom` (src/guidelines/propose.ts) turns candidate prose that names its wording into `Proposal`s (replace or capitalize; `replacement: null` = the person must type it). `RULES_SAVE` may carry them; the sandbox keeps pending / ignored / accepted separately from the rule set, so a new upload never deletes a decision and never re-proposes one. Only accepted rules (`proposals.accepted`, medium confidence) run: `activeRules` and `effectiveVersion` take them as a third argument, an uploaded rule for the same wording wins, and accepting or undoing changes the version.

**Suppress (0.19.1).** A rule suggestion's outcome carries `ruleIds` (optional in the contract). The detail box lists the rules behind it with Suppress / Restore, which send `RULES_SUPPRESS`. Entries made by a rule are judged against `AiMeta.rulesVersion` (the stored rule set's `effectiveVersion` right now, or none), not the service's version; rule runs do not move the service's `guidelineVersion`. The sandbox uses the same rule for canvas markers (`setRulesVersionSource`, `aiRulesChanged`). Replacing the rule set treats results stamped `<version>~<mark>` as made under `<version>`.

**Wording.** `AiEntry.source` is absent for the content review service and `"rules"` for a local rule; the detail box title, row tag, "Proposal source" line (`ProposalSource.kind` `ai` / `rule`) and the "Use suggestion" hint follow the entry, not the current setting. Canvas markers and the cluster popup say plain "Suggestion".

## 23. Local rules first, then AI (Phase C, C3 done in 0.20.0)

C4 (0.20.1): `flagRuleConflict` (src/guidelines/conflict.ts) runs the active rules on each AI suggestion in `both` mode; a hit sets `outcome.ruleConflict {suggestion, ruleIds, originalConfidence}` and lowers confidence one step. Local only, never sent to the service.

C3: `guidanceSource: "both"` is only in effect when a rule set is stored (`ai.isBoth()`); otherwise the AI service handles everything. The filter has `off | any | rule | ai` (`ai.aiFilter`, `filterMatches`).


`Settings.guidanceSource` may be `both` (the Settings option and its wording arrive in C3). One Analyze does `runCombined` (`src/shared/aiCombined.ts`): the rules provider answers every representative item (identical copy + context share one answer) in one local pass; items without a rule suggestion go to the service in the normal batches (25, concurrency 2, 30 s, cancel). Rule results are reported before the service is called, so a failing, slow or cancelled service never costs a rule result. Items where rules conflict give no rule suggestion and are therefore sent to the service. A still-valid service answer (`serviceCache`: same copy + context + service version, not failed, not a rule result) is reused instead of asked again (`cached`). One `AiEntry` per item with `source` `"rules"` or absent (service); a new result replaces the stored one unless its decision is `used` (`canReplace`). Rule runs do not move `AiMeta.guidelineVersion` (see §22).


## 25. Scan scope and live sync (0.24.0)

**Auto scope.** Auto scans the user's selection when it holds something to list, otherwise the current page: nothing selected, or a selection with no text layers (or only instance text while "Include instance text" is off), falls back to the page. The sandbox posts `SCAN_SCOPE` before reading (and again on a fallback); `SCAN_COMPLETE.fellBack` makes the UI say so. **Selection** stays strict: nothing selected is refused with a message, and a selection with no text is an empty result, never a page scan.

**Live sync** (`src/sandbox/sync.ts`, `src/shared/sync.ts`). After a scan the plugin follows the scanned page with `page.on("nodechange")` (not `figma.on("documentchange")`, which needs every page loaded under `dynamic-page`). Changes are debounced (300 ms) and folded: only text edits (characters, name, visible, locked, font, parent), new nodes and deletions matter; moving or resizing is ignored. Then, with no document scan:
- a listed text layer that changed is described again and posted as `changed` (a changed layer under a proposal shows as a conflict, because the item is described like a scan describes it; no record is written);
- new nodes (a pasted frame included) are searched for text layers; those inside the scanned scope (page, or the selected roots) join the list as `added`;
- a deleted text layer, or a deleted container, is checked against the listed ids and posted as `removed`; the UI keeps the item, tagged "Deleted", so its review is not lost silently (File health can relink it);
- instance text follows the "Include instance text" setting; our own markers are ignored; events during a scan are dropped (the scan reads the result).
Limits: at most 200 layers read and 3,000 listed layers checked per flush; beyond that `overflow` asks the user to scan again. Renaming or moving a parent frame does not refresh the location of its text (next scan does). Changing page drops the sync scope until the next scan. Sync only reads and posts, so it cannot loop with Apply or the markers.


## 26. One master export for review and engineering (0.25.0)

Full proposal and reasoning: `docs/ENGINEERING-HANDOFF.md`. Phase 1 only (the file); the Claude Code skill is Phase 2.

**One file, one button.** Import & Export has a single Export CSV. The same file is the designers' round-trip file and the engineers' handoff, so nobody has to choose the right export. `src/shared/handoff.ts` (pure) builds it.
- **Rows:** every layer in the export scope (the last scan, or the current filter). Never-reviewed layers have an empty `change_id`.
- **Review columns** keep their names and meaning: `id` is the Figma node id (`node:` prefix, matches within one file), `page, screen, location, layer, original, current, proposed, status, application, issue, notes, reviewer, updated, revision`. Editable on import: `proposed, status, notes`.
- **`change_id`** (first column) is the record id (`cb_…`), the master key across files and exports. Import finds the layer by `id` first and, when that is not in the scan, by `change_id` (warning "Matched by change id"), so a file survives a copy to another file or a recreated layer.
- **Handoff columns** (`HANDOFF_EXTRA_COLUMNS`, schema 1) are a read-only snapshot the plugin writes and import ignores: `schema_version, export_id, exported_at, handoff_state, approved_rev, approved_by, approved_at, approved_copy, copy_hash, figma_file_key, figma_url, component_name, component_set, component_key, component_node_id, component_layer_id, instance_count_in_export, content_key, design_state`.
- **Authority rule.** Engineering acts only on rows with `handoff_state = approved` whose `approved_copy` matches `copy_hash`. `proposed` and `status` are editable and carry no authority: a spreadsheet edit to them cannot change what is applied (tested). Re-importing an edited `proposed` withdraws approval in the plugin, and the next export marks the row `retracted`.
- **`handoff_state`:** `approved` (new or reworded since the chosen baseline, apply), `delivered` (approved, unchanged since the baseline, skip), `retracted` (approval withdrawn since the baseline), empty (not for engineering). An approved layer is held back (empty state, counted and named in the card) when it has no new copy, its copy equals the original, or the design changed under the proposal.
- **Approval fields** on the record (`approvedBy`, `approvedAt`, `approvedCopy`, `approvedRev`, set by `nextApproval` inside `applyPatch`). `approvedRev` moves only when the approved text differs from the text last approved; notes edits and approve, withdraw, approve of the same words do not move it. Withdrawing clears who and when, keeps the last text and revision. Records approved before 0.25.0 count as revision 1 with no author or time (never invented). `approved_by` is the Settings reviewer name.
- **Baseline ("Approved changes for engineering"):** All approved, or Only new since a previous export. History entries (`x:<export id>` on the document root, newest 8) are cumulative: everything engineering has received as of that export. An entry too large for one stored value (about 80,000 characters) keeps its summary but cannot be a baseline. A filtered export records only the approvals it contains.
- **Options:** the author checkbox also drops `approved_by, approved_at`; the references checkbox drops page, screen, location and layer. `change_id`, `id`, the Figma link and the handoff columns always stay. A **backup** (before closing, after import) has the review columns and `change_id` only: no handoff columns, no history entry, so a backup is never mistaken for a handoff.
- **Cells** use the existing Excel guard; consumers reverse it (`unguardCell`, `parseIdCell`). `validateHandoff` reads the file as a consumer must and checks required columns, schema version, states, duplicate change ids on handoff rows, approved copy against `copy_hash`, and one export id. Every export is validated before download; a failure downloads nothing.
- **File link:** `figma.fileKey` when the plugin has it (private plugins), else a pasted Figma link is parsed and stored (`m:filekey`). Without either, `figma_file_key` and `figma_url` are empty and everything else is still present. Branch links use the branch key.
- **content_key** comes from the layer-name convention `[key=login.cta]`; a stored, editable field is not built.
- Not verified in Figma: `figma.fileKey` availability, the exact URL form for instance sublayer ids, whether Figma MCP resolves the exported ids, the card layout.
