# Changelog

## 0.25.0 — One master export for review and engineering (handoff phase 1)

- **One CSV for designers and engineers.** The existing Export CSV now also carries what a coding agent needs, so there is no second export to pick by mistake. Review columns are unchanged; a new first column `change_id` is the stable id of each change (it survives copying to another file), `id` stays the Figma node id, and a read-only block adds `handoff_state`, the approved copy and its hash, the approval revision, approver and time, Figma file key and link, component and the text layer's id in it, whether the layer was deleted. Details: SPEC.md §26.
- **Only plugin-marked approvals count.** Engineering acts only on rows marked `approved` whose approved copy matches its hash. Editing `proposed` or `status` in a spreadsheet changes nothing for engineering; re-importing such an edit withdraws the approval in the plugin.
- **Approvals are recorded.** Approving stores who, when, and an approval revision that moves only when the approved wording changes (not for notes). Earlier approvals have no author or time; they are not invented.
- **Approved since an earlier export.** Each export is remembered in the file (newest 8). Choose "Only new since …": unchanged earlier approvals are marked `delivered`, new or reworded ones `approved`, withdrawn ones `retracted`.
- **Import finds a layer by change id** when its layer id no longer matches (file copied, layer recreated).
- The card says what engineering gets and what was held back and why (no new copy, copy unchanged, design changed under the proposal). Every file is read back and checked before it downloads. Backups carry no handoff columns.
- Paste a Figma file link when the plugin cannot read the file key itself; without one the links are empty and the rest still works.
- **Filter dropdown fixes.** Its counts (and the progress line's approved / attention counts) follow the screen chosen in the screen dropdown instead of the whole file. The suggestion entries are no longer listed twice when only one source has results, and choosing a suggestion filter on a screen with none switches to all screens with a notice.
- Not verified in Figma: `figma.fileKey`, the link form for text inside component instances, Figma MCP resolving the exported ids, the export card layout. Verified: build and tests (approval logic, master export, validator, incremental, spreadsheet-edit safety, round-trip and re-import, rematch by change id).

## 0.24.0 — Scan scope, canvas indicators and live sync (S1)

- **Auto scope.** Auto scans your selection when it holds text to review, and falls back to the current page when nothing is selected or the selection has nothing to list (no text, or only instance text that is switched off). The scan screen now says what it is scanning ("Scanning the current page “X”…", "Scanning “Frame”…") and, after a fallback, a note explains it. **Selection** is unchanged and strict: it never widens to the page.
- **Canvas indicators.** Clicking an indicator opens its item and expands its group as before, but no longer clears your search, screen or status filters or Skip approved: an item they would hide is shown while it stays selected, with a short notice. An item that is not in the list is loaded on its own instead of scanning the whole page.
- **Live sync.** After a scan, edits made in Figma update the list without scanning again: changed text refreshes in place, new text layers in the scanned scope (including a pasted or duplicated frame) are added, deleted layers are tagged "Deleted" and kept. Changes are debounced, only text edits, new nodes and deletions are processed, nothing is written to your reviews, and a design change under a proposal shows as a conflict as before. Large bursts ask you to scan again.
- Not verified in Figma: the `nodechange` event on the current page (shape, timing, volume in big files) and detach/replace behaviour. Verified: build, 279 tests, browser harness for the indicator reveal and the sync messages.

## 0.23.0 — Component identity and fresher records (R1)

- A review record now remembers the component instance its text sits in: the main component (id, key, name, variant set, library or local) and the text layer's id inside it. It is read when the record is written, never during a scan, and a failure to read it never blocks a save.
- Every record write also refreshes where the layer is (page, parent, layer name, path) and when it was last seen, so a record no longer describes a place the layer left.
- A scan flags layers whose review record is shared with another layer in the scan (a copied frame). The detail panel says so and points to File health; the flag is not stored.
- The detail panel names the component for text inside an instance ("Inside a component instance of Primary Button › Desktop") once the record has been saved.
- Records saved by earlier versions load unchanged. SPEC.md and package.json now agree with the code (stale "not implemented" lines and version).
- Not verified in Figma: the instance sublayer id format and `getMainComponentAsync` on detached or library components are assumptions the R0 spike was built to confirm (results not yet received). Verified: build, 264 tests.

## 0.22.1 — Help page redesign

- Help follows the new layout: About and a Canvas legend (name in bold, meaning under it, "Indicator settings" link) on the left; keyboard shortcuts in grouped cards on the right, with a note that proposals save automatically and applying always needs an explicit action. Stacks into one column in narrow windows.
- The shortcuts listed are unchanged and match the key handler; the wording follows the wireframe ("Save and return to list").
- Verified: build, tests and the browser harness at 1040×720; not in Figma.

## 0.22.0 — Rules proposed from text, accepted by you (layer 2)

- Sentences in the guidelines that name the wording ("Use “Tap” instead of “Click”", "Capitalize “X”", "Don’t use “login”") are offered as proposed rules in Settings → Guidelines & AI → "Rules proposed from text". Nothing runs until you press **Accept rule**. If a sentence says what to avoid but not what to write instead, you type the replacement. **Ignore** hides a proposal; **Reconsider** and **Undo** bring it back.
- Accepted rules run next to the uploaded ones (medium confidence), appear in "Rule used", can be suppressed like any rule, and change the suggestion version so earlier results read as outdated. They are stored separately from the uploaded rules (`g:pend`, `g:ign`, `g:acc`), so uploading updated guidelines keeps your decisions. Wording that an uploaded rule now covers is dropped; an uploaded rule wins over an accepted one for the same wording.
- Limits: 60 waiting, 60 ignored, 200 accepted. Accepted rules apply only while a rule set is loaded.
- On your 26 real files only a handful of the 36 prose candidates qualify, so expect a short list.
- Verified: build, typecheck, tests (sandbox storage and the engine merge included) and the Settings layout in the browser harness with fake data; not in Figma.

## 0.21.1 — More guideline layouts recognised (layer 1)

- The parser now also reads ✅/❌ cell tables (unit abbreviations), "What | Official name" tables (deprecated names only) and `base/-ing` suffix forms. On the 26 real files: 40 → 53 rules, structured coverage 4.3% → 5.5%.
- Re-uploading the same files changes the guideline version, so the usual replace confirmation appears if suggestions exist. Findings now include one conflict (`m` → `min` vs `mo`, both left out) and a few warnings about very short triggers.
- Not built: accepting rules proposed from prose (layer 2). On the real files only about one of 36 prose candidates names a concrete replacement.
- Verified: build, typecheck, tests and the CLI against the real files; not in Figma.

## 0.21.0 — Settings redesign

- Settings has a side navigation: General, Guidelines & AI, Backups, Advanced. Options are grouped in cards, checkboxes became On/Off switches, and a footer shows "Unsaved changes" with Cancel and Save settings.
- Guidelines & AI: Suggestion source, a Local guidelines card (Loaded badge, Upload, Remove, collapsed coverage & validation report) and an AI review service card with a Demo / Connected service switch. The URL and the test-service behavior are under "Connection & test settings"; "Data sent to the service" is collapsed. Choosing Connected without a URL is refused with a message.
- Advanced shows the plugin version and window size. No stored settings changed meaning: Demo = empty service URL.
- Verified: build, tests and the browser harness at 1040×720; not in Figma.

## 0.20.4 — Item action bar

- Save proposal & return, Approve and Apply to design stay on one row; "Saving a proposal does not change the Figma design." and the Esc hint sit below them instead of squeezing the buttons.
- Verified: build and tests; layout not yet checked in a browser or Figma.

## 0.20.3 — Suggestion colour corrected

- Suggestions are purple to orange, not pink to orange (0.20.2).

## 0.20.2 — Suggestion colour

- Suggestions are pink to orange (gradient on chips, progress bar, canvas markers and the filter dot) instead of teal, which read as "approved". Existing markers are restyled on the next refresh.
- Verified: build, typecheck and tests; look not seen in Figma.

## 0.20.1 — Rule conflict note on AI suggestions (Phase C4)

- In "Local rules first, then AI", an AI suggestion that a guideline rule would still change is kept as written, shows "Conflicts with a guideline rule…" with what the rule would produce, and its confidence is lowered one step. The AI text is never rewritten. Rules are re-checked on every run, including reused results.
- Verified: build, typecheck and tests (3 new); not run in Figma.

## 0.20.0 — Local rules first, then AI (Phase C3)

- Settings → Guidance source has a third option, **Local rules first, then AI**. Rules check every item on this device; only items no rule covers go to the AI service. Both the rules panel and the AI service panel show in this mode.
- With no rules uploaded the option behaves as AI only.
- Wording follows the mode (Check, "Checking: x of y…", "✦ Get suggestion", privacy line naming what is sent). Filter lists All, Rule and AI suggestions separately.
- Verified: build, typecheck and tests only; not run in Figma.

### Earlier in Phase C (C1/C2, no visible change)
- **C1, two-phase runner** (`src/shared/aiCombined.ts`): `runCombined` lets local rules answer every item first, then sends only the items without a rule suggestion to the service, with the normal batching, timeout and cancel. Rule results are delivered before the service is called, so a failing, slow or cancelled service never costs a rule result. Not wired to the UI yet; the "Local rules first, then AI" setting comes in C3.

- **C2, combined run in the UI module** (`src/ui/ai.ts`, `analyzeBoth`; setting value `guidanceSource: "both"`, no Settings option until C3): rules re-check every item on every run (free, instant); only items with no rule suggestion go to the service, and a still-valid earlier service answer is reused instead of asked again. One entry per item, labelled by who answered (**✦ Rule** / **✦ AI**). A rule result replaces an AI one; nothing replaces a suggestion the person already used. The note says "N checked: x by rules · y by AI · z no suggestion. k sent to the service." Wording elsewhere in the UI is not yet adapted to this mode (C3).

## 0.19.1
- **Suppress a rule from its suggestion (Phase B5).** A rule suggestion lists **Rule used** with **Suppress rule** per rule. A suppressed rule is skipped from then on, earlier suggestions made with it become **Outdated** (rows, list count and canvas markers follow at once), and **Restore rule** brings it back; Settings → Guidance source also lists suppressed rules. Suppressions are stored apart from the rules and apply only to this Figma file; they never edit your guideline files.
- Rule suggestions are judged outdated against the rule set's own version, separately from the AI service's: a new upload, a suppression or removing the rules outdates only rule suggestions, and a rule run no longer outdates AI suggestions (or the other way round).
- The review contract gets an optional `ruleIds` on suggestions (docs/CONTENT-REVIEW-SERVICE.md).

## 0.19.0
- **Settings → Guidance source (Phase B4).** Choose **Content review service (AI)** or **Local guideline rules (uploaded Markdown)**. With local rules you **upload a .zip (or .md files)** of your guidelines: they are read and parsed in the plugin window, nothing is sent anywhere, and the rules are stored in the Figma file so everyone who opens it shares them. Settings shows who loaded them and when, the rule count, the version, a **coverage estimate** (valid rules, prose that could become a rule, needs judgment, unknown, invalid rows, rule health; all labelled estimates of machine-checkability, not quality), skipped files, and **report downloads (.md / .csv)** right after an upload. Replacing guidelines that would invalidate open or dismissed suggestions, or orphan suppressions, asks first and says how many; the first upload and an unchanged version never ask. **Remove** deletes the rules; suppressed rules are listed with **Restore**.
- **Rule suggestions are never called AI.** With local rules the bar, tools, overview block and filter say "guideline rule"; the detail box is **Suggestion (guideline rule)**; the row tag is **✦ Rule**; using one records "Proposal source: Guideline rule". Each result remembers where it came from, so switching source later never relabels old ones. Canvas markers and their popup say plain "Suggestion".
- Rules that the validation flags as errors (a pattern that matches everything, a rule that rewrites its own output, conflicting rules) are **left out** of the stored set and the Settings page says how many; the report lists them. Suppressing or restoring a rule marks earlier results outdated.
- Not yet: a **Suppress** button on a suggestion (rules can be restored in Settings but not yet suppressed from a suggestion), and combining both sources (Phase C).
- Under the hood, from the earlier steps of this change:
- **Phase B3, stored rule set** (`src/shared/ruleSet.ts`, `src/sandbox/rules.ts`, SPEC §22): the rule set is kept in the Figma file (chunked `g:<n>`, `g:meta`) with suppressions stored separately in `g:sup`. Replacing a rule set that would invalidate open or dismissed suggestions, or orphan suppressions, is refused by the sandbox until confirmed; the first upload and an unchanged version never ask. New messages `RULES_GET/SAVE/SUPPRESS/CLEAR` and `RULES_DATA/IMPACT` are wired in the sandbox; the UI side comes in B4, so nothing is visible yet. `compareBaseline` and the stored-rule types moved to `src/guidelines/stored.ts` so the sandbox bundle stays small.
- **Phase B2, guideline ingest** (`src/guidelines/ingest.ts`): reads an uploaded zip (or loose `.md` files) with `fflate` 0.8.3, keeping only Markdown and skipping hidden/macOS entries. Bounded: zip 10 MB, 1 MB per file, 8 MB total, 200 files; entries are judged by declared size before unpacking; a bad zip gives a clear error instead of throwing. `buildRuleSet` returns the rules to store plus a small summary for Settings. Not yet reachable from the plugin UI.
- **Phase B1, rule engine** (`src/guidelines/engine.ts`): applies a stored rule set to copy (replace, remove, capitalize, acronym, regex; single pass; overlapping or conflicting fixes give no recommendation; confidence = lowest rule used) and answers the content review contract as `rulesProvider`, so it runs through the same runner as any provider. Not yet reachable from the plugin UI.
- **Guideline analyzer, Phase A0** (`provisional-v0`, not the guideline specification): `npm run guidelines:analyze -- <files>` reads Markdown guidelines, classifies every guidance unit (recognized / conversion candidate / needs judgment / invalid / unknown), validates the rules (duplicates, conflicts, self-triggering, broad patterns, capitalization, fragile ids) and writes `report.md`, `report.csv` and `rules.json`. Rule ids come from file + section + trigger (renaming a section changes them; the report warns). The guideline version hashes only the sorted executable rules, so prose edits don't change it. Metrics are estimates of machine-checkability, not quality. Prose is never turned into a rule. Synthetic fixtures in `tests/fixtures/guidelines-synthetic-v0/`. See `docs/guidelines-convention-provisional-v0.md`. Recognizers were adjusted against the first real guideline files (emoji headers, several wrong forms per cell, qualifier/example rows, lookup lists and examples kept out of the percentages).

## 0.18.3
- The per-item AI button moved into the **Suggestion (AI)** box (no duplicate beside Original copy). Not analyzed: the box shows **✦ Get AI suggestion**; no suggestion: the note with **Analyze again**; with a suggestion: text, reason, references, Use suggestion / Dismiss.

## 0.18.2
- **Review overview has two new blocks:** **Analyze with AI** (same scope choice and Analyze button as in the Review tools popup; pressing it returns to the list to show progress) and **Import & Export** (opens the Import & Export page).
- **Fix:** the Analyze button in the Review tools popup shared the Scan button's class, so pressing it also started a scan and its label was reset to "Scan". It now has its own class.

## 0.18.1
- **AI suggestions is now an option in the filter dropdown** (after Needs attention, with its count). The separate checkbox is gone; Reset filters clears it.
- **Bulk "Analyze" moved into the Review tools popup** (the cog), under Scan, with its own scope (items in the list / selected item). The list side only shows progress, Cancel, the result note and Retry failed.
- **Per-item "✦ AI suggestion" button next to Original copy** (becomes "✦ Ask AI again" once asked). The Suggestion (AI) box appears only after an item has been asked.

## 0.18.0
- **AI suggestions (against a service contract, with a built-in test service).** After a scan, **Analyze with AI** (above the list) sends the copy of the listed items, or of the selected item, to a *content review service* in batches of 25 and shows what comes back as **Suggestion (AI)** in the detail view: the suggested text, the reason, the guideline references (file › section) and a confidence label. A suggestion is shown only if it has text, a reason and at least one guideline reference; anything else is shown as failed with the cause. Low-confidence suggestions are hidden unless Settings → Show low-confidence suggestions is on.
- **Use suggestion** puts the text into Proposed copy (status Proposed; the detail view notes *Proposal source: AI suggestion, accepted by <you>*). The AI never approves, applies or edits the design. **Dismiss** hides a suggestion; **Show again** brings it back. Editing the proposal by hand removes the AI source note.
- **AI state is separate from review status**: Suggested, Dismissed, Used, Outdated, Failed and "no suggestion" are stored on their own and never change Not reviewed / Proposed / Approved / Applied / Needs attention. Stored in the file as `a:<n>` chunks (cache of what the service said), removable with Settings → Clear AI suggestions.
- **List:** an **✦ AI** tag on rows with a suggestion, an "**n AI suggestions**" chip and an **AI suggestions (n)** filter in Filters. **Canvas:** teal rounded-square markers (a different shape and colour from the status dots) for active suggestions, beside the status marker of the same layer; they take part in clustering, a layer's pair never forms a cluster of two, and clicking one opens that layer's suggestion. Markers disappear when a suggestion is dismissed, used, outdated or low confidence.
- **Progress, cancel, partial failure, retry:** "Analyzing n of N…" with **Cancel** (what already arrived is kept), per-batch 30 s timeout, failed items counted with **Retry failed**.
- **Cache:** results are reused for the same copy + type + component + screen + guideline version; identical copy in several layers is sent once; failures are never cached. A changed copy, context or guideline version makes a suggestion **Outdated** (shown as such, no canvas marker) and it is re-sent on the next run.
- **Contract, not a vendor:** the plugin depends only on `docs/CONTENT-REVIEW-SERVICE.md` (schema 1: request items `{id, copy, type, component, screen}`, results `suggestion | no_suggestion | failed` with `reason`, `guidance[]`, optional `confidence`). Settings → AI suggestions has a **Service URL** (https; empty = built-in test service) and a **Test service behavior** switch (normal, partial failures/malformed/incomplete, every second request fails, never answers). Pointing at a real gateway needs only the URL and its domain in `manifest.json → networkAccess`. The plugin holds no Microsoft, Direct Line or model credentials.
- Docs: `docs/CONTENT-REVIEW-SERVICE.md` (contract and agent instructions), `docs/ai-test-set.md` (ten test strings with expected results).

## 0.17.0
- **Backups (Settings → Backups, both off by default).** *Download a CSV backup after each import* saves every loaded layer when an import finishes. *Try to download a CSV backup when the plugin closes* is best effort: Figma's own window × cannot be intercepted and browsers often block downloads started while a window unloads, so it may do nothing. The × in Content Buddy's top bar always asks first.

## 0.16.8
- The **Close** tab is now an **×** button at the right end of the top bar (same backup prompt).

## 0.16.7
- **Close button with a backup prompt.** A **Close** tab at the right of the top bar asks first (when layers are loaded): "we recommend downloading a CSV backup". **Download CSV** saves every loaded layer with all columns and then offers **Close**; **Close anyway** closes straight away; **Keep working** (or Esc) cancels. Figma's own window close (its × or Esc on the canvas) cannot be intercepted by a plugin, so the prompt only covers closing from inside Content Buddy.

## 0.16.6
- The **Shortcuts** tab is now **Help** and sits after Settings.

## 0.16.5
- Change rows lead with the old → new value, with what it is compared with (Original → proposal, Proposal → new proposal, Status, Notes) beneath it. The duplicate "Needs attention · not imported" tag is gone from held-back rows (the Status column already says it).

## 0.16.4
- **Held-back rows show the change too.** A row that is not imported because the layer changed after the export (needs attention) now carries a "Needs attention · not imported" tag, the same labelled before → after lines as any change (marked "in the file"), then the explanation and **Import anyway**.

## 0.16.3
- **Every imported change shows its before and after, and what it was compared with.** Each change row lists the layer's current text, then labelled lines: **Original → proposal** (the layer had no proposal yet) or **Proposal → new proposal** (the saved proposal is compared with the file's), plus **Status** and **Notes** changes as old → new.

## 0.16.2
- **Older files can be imported anyway.** A row marked "Needs attention" with “Not imported: this layer was changed in Content Buddy after the file was exported…” now has an **Import anyway** button. It applies the file's cells (replacing the saved ones). The message explains why the row was held back: the file was exported before the plugin kept change history, so it cannot tell which cells you edited. Exporting again avoids this.

## 0.16.1
- **Fixed: editing the same column again was skipped.** A file exported before an earlier import was skipped entirely as "changed after export", so repeatedly updating the proposed column did nothing. Records now keep their last few earlier states, and the import compares each cell with what the file was exported from: cells you changed are applied, untouched cells keep newer work. Files from a state no longer remembered are still skipped (stale file protection). If the layer also changed in Content Buddy, the row warns that your file edit replaces it.

## 0.16.0
- **Import traceability.** Every imported record remembers which import wrote it (batch id, time, CSV row) next to, never inside, its review status. The latest import is stored in the file (`m:lastimport`).
- **Recently imported filter** (Filters popover): shows only the records of the latest import. It combines with status, search, screen and "Skip approved"; chip counts follow it. The editor's facts line says "Imported <date>".
- **Show imported changes**: after an import, the result line offers a button that returns to the Review list with Recently imported on and the first imported record selected. Statuses are untouched.
- **Preview rows are selectable.** Click (or Up/Down) selects the row and its layer on the canvas without zooming; **Locate layer** (or Enter) zooms to it. Clicking the checkbox, select or buttons does not select the row.
- **"Layer not found"** replaces the old wording. For such rows the preview lists scanned layers with the same text as the file's "current"/"original" cell; the user chooses one (never automatic), the row is re-planned against it and its revision check is skipped.

## 0.15.0
- **No more 2,000-layer limit.** The scan lists every text layer. A safety ceiling of 50,000 remains, and if it is hit the plugin says so ("Stopped at the safety limit … N found") instead of cutting results silently.
- **Scanning large pages**: the page is walked one top-level frame at a time, so progress is live ("Finding text layers… 4,250 found", then "Reading text layers… 1,200 of 4,250") and **Cancel** works at any point. Cancelling while reading keeps the layers read so far and says so. Results stream to the plugin in batches of 500 (one count check at the end; a mismatch is reported). The "took too long" guard now restarts on every sign of progress.
- **Faster saves and imports**: the review ledger is read from the file once and kept in memory (it was re-read, record by record, on every save and every imported row). It is re-read on every scan, so edits made by teammates show up on the next scan.
- **Long lists**: all items stay loaded (search, filters, counts, navigation and export cover everything) but rows are built only as you scroll ("Showing 600 of 8,000 items").
- **Import** accepts up to 50,000 rows (was 2,000), validates the whole file, and applies it in batches of 500 with progress, **Cancel import** between batches, and one summary (imported / failed / not imported). Files up to 25 MB.
- **Export** always uses every loaded item (or the current filter when ticked, now labeled including "approved hidden") and reports the exact count.
- **Import reads the "current" column too.** Editing the "current" text in the sheet now counts as a new proposal when the "proposed" cell was not changed (the preview says "from the current column"). If both were edited, "proposed" wins. A "current" value that equals an older text of the layer (a stale export) is ignored. The preview explains when nothing differs.
- **Re-importing a file no longer reverts your work.** Exports have a new last column, `revision`, a fingerprint of each layer's proposal, status and notes. If a layer changed in Content Buddy after the file was exported (for example you already imported it), that row is skipped with "Changed in Content Buddy after this file was exported … Export again", and the preview counts them. Older files without the column get a narrower check: if their "current" cell already holds the saved proposal, the proposal is kept. The preview shows the old copy, an arrow, and the new copy in green.
- **Choose what to import.** Every change in the import preview has a checkbox, and a **Select all (n of N selected)** box sits right above the Import button (with a partial state). The button counts only what is ticked ("Import 248 changes"), and the summary mentions how many were left unselected. The preview lists 100 rows at a time with **Show more**; Select all covers every change in the file, shown or not.
- **Import & Export screen redesigned** (from the wireframe): an *Export content* card (options: include proposal author and date, include screen and layer references, current filter only; the button shows the record count) and an *Import revisions* card (Choose CSV, "N rows validated", **Only apply approved proposals**, **Preview import**). The preview is a table with a select-all box in the header, CSV row, old → new copy with location, status pill, proposed by, updated, plus search, screen and row-type filters, a footer with "Showing X of Y records · N selected", Cancel and "Import N selected changes". Rows that are errors or were changed after the export show as Needs attention and cannot be selected. "Only apply approved proposals" is off by default (leaves out rows that are not Approved in the file). Unticking the export options removes those columns; the import reads columns by name, so such files still import.
- Canvas indicators report layers left without a marker because of the 3,000 marker limit; the file health check covers up to 100,000 layers.

## 0.14.0
- **Unified review statuses.** You can set only three review statuses: **Not reviewed**, **Proposed**, **Approved**. *Applied* and *Needs attention* are derived, never edited: Applied = the design currently shows the approved proposal; Needs attention = conflict, missing layer, blocked apply, or a follow-up flag. Approving never applies. Editing an approved proposal returns it to Proposed (the old applied text is kept as history). The editor shows **Application** and **Issues** next to the status.
- **Filter**: All items · Not reviewed · Proposed · Approved · Applied · Needs attention, with exclusive counts that match the pills, the summary bar and the canvas.
- **Skip reviewed → Skip approved** (on by default, remembered, shared with the canvas). Approved and Applied items disappear from the list, from arrow/Tab navigation, from canvas markers and from cluster counts; no record changes. An explicit Approved/Applied filter overrides it. When the open item is approved it moves to the next visible one; when nothing is left you see **All visible items reviewed** with *Show all items* and *Review approved changes*.
- Shortcuts: **A** Approved, **P** Proposed, **N** Not reviewed (R/F removed).
- CSV export has separate `status`, `application` and `issue` columns (the last two are informational); legacy statuses are normalised on import.
- **Migration** (schema 2, automatic, lossless): In review → Proposed (or Not reviewed without a proposal); Applied → Approved + Applied; Needs follow-up → previous review state + follow-up flag (Needs attention). Copy, notes, timestamps and apply info are kept.

## 0.13.1
- **Canvas selection now works with normal clicks.** In Figma a click usually selects the frame or group around the text, not the text itself, so 0.13.0 often did nothing. Now the plugin takes every text layer **inside** whatever you select (up to 300) and matches it against the list: the **screen dropdown switches to that screen** (several screens: All screens), the first match opens in the editor, and layers not listed yet are loaded and added. Selecting a whole screen lists that screen. The canvas is not moved or re-selected; focus stays on the canvas; selections are processed once they settle (150 ms).
- Setting renamed to **Open what I select on the canvas**.

## 0.13.0
- **Canvas selection opens in the plugin.** Click a text layer in your design and it is listed and opened in the editor, ready to edit, with no scan or button. Layers not yet in the list are added to it (if nothing was scanned yet, they become the list, like a Selection scan; the overview closes). The editor takes the first layer when several are selected. Focus stays on the canvas, the canvas is not moved or re-selected, and an unsaved draft is saved first. Frames and other non-text selections do nothing (use Scan). Markers and cluster labels are ignored.
- New setting **Open text layers I select on the canvas** (on by default).

## 0.12.3
- **Navigating keeps the layer in view.** Moving through the list (arrows, Tab, shortcuts, Next/Previous) now pans the canvas when the selected layer is off-screen or hidden under the plugin window, so you no longer have to press "Locate layer". Zoom is never changed, and nothing moves when the layer is already clearly visible. The plugin window is assumed to sit at the bottom right (Figma does not report its position) and its size is tracked, so a minimised window does not trigger panning.

## 0.12.2
- Approved or in-review items whose copy is **left unchanged** (no proposal) are covered by a test and do get a green or blue marker; the marker logic never depended on a proposal. I could not reproduce them missing, so two likely causes are fixed or made visible:
  - The marker container is now **brought back on top** on every layout pass, so frames added or moved forward after the dots were drawn can no longer cover them.
  - **Settings → Canvas** now says how many reviewed layers are hidden by the marker filter (the list filter also filters the dots, and is remembered) and how many are on hidden layers, so a "missing" dot is explained.

## 0.12.1
- **Indicators only exist while the plugin runs.** Closing the plugin removes every marker and cluster from the canvas (and from any page left behind), so nothing lingers in the design. Reviews are untouched, and the dots are rebuilt from them the next time the plugin opens. If Figma ever kills the plugin without a clean close, the leftovers are tidied or reused on the next open.
- **Dragged markers snap back.** Markers cannot be locked (a locked layer cannot be clicked, which would break click-to-open), so when you drag one and then select something else it is put back where it belongs.

## 0.12.0
- **Interactive canvas indicators** (SPEC §15). Hybrid design: plugin-created marker nodes, selection as the click, zoom polling for responsiveness, plugin UI for the cluster list.
- **Click a marker** → the Review workspace opens on that record from any tab: the screen group expands, filters that would hide it are cleared, unsaved edits are saved first. If the page was not scanned yet, it is scanned and the record opened.
- **Zoom-responsive size**: markers keep roughly the same on-screen size (authored in screen px, divided by zoom, re-laid out only when the zoom level changes by a step and settles).
- **Clustering**: markers closer than ~26 screen px merge into a numbered circle (grey when kinds are mixed). Zooming in separates them. Clicking a cluster opens a list of its reviews (name, status, location) with "Zoom to group". The item selected in the plugin leaves its cluster and shows larger.
- Markers now live in a tagged container **frame** instead of a group, so a single click selects the marker itself (a group would capture the click). Old groups are replaced automatically. Scans ignore the plugin's own cluster labels.

## 0.11.1
- The review tools menu is now a **settings (gear) icon** at the bottom of the list, on the same line right after "Apply approved". It opens upward and still holds Scan for content and File health.

## 0.11.0
- **Three review states** from the wireframe. **Overview** (landing, no editor): with no saved reviews, "Start a content review" with scan scope and a "No saved reviews yet" note; with saved reviews, "Your content reviews" cards (page, screens, items · reviewed · approved, status legend, **Last saved**, Resume review) plus collapsible "Scan for content" and "Check saved references". **Focused review**: "← Review overview" breadcrumb, review title, screen/search/filter, summary bar, list and editor. The **…** button holds Scan for content and File health (the old bottom rows moved there).
- **Last saved**: each card shows the newest actual save time of its records (relative within a day, full date after; exact time on hover). The editor footer shows "✓ Saved at HH:MM" (date too if not today) and moves through "Unsaved changes", "Saving…", "Saved". Per-item `updatedAt` is the source; a review's last-saved is the latest of its items, so no new stored field is needed.
- The clock button is gone; use the breadcrumb to return to the overview.
