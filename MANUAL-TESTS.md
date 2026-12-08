# Manual tests in Figma (Phases 1–5)

Not automated: the Plugin API cannot run headless. Report results per row.

| # | Do | Expect |
|---|---|---|
| 1 | Open plugin with nothing selected | Prompt to select; Scan disabled; "Nothing selected" |
| 2 | Select one text layer, Scan | 1 row; click row selects it on canvas |
| 3 | Select a frame with several texts | All listed with Page › Frame location |
| 4 | Same copy in two frames | Two rows, different locations |
| 5 | Multiline text | Wrapped, clamped to 3 lines |
| 6 | Text with mixed fonts | "Mixed styles" tag |
| 7 | Layer with a missing font | "Missing font" tag |
| 8 | Locked / hidden layers | "Locked" / "Hidden" tags |
| 9 | Frame containing a library component instance | Instance text hidden + banner; checkbox shows it |
| 10 | Select an instance itself, Scan | Its own labels appear (not excluded) |
| 11 | Current page scan on a large page | Progress shows; UI stays responsive; plugin not killed |
| 12 | Delete a listed layer, click its row | "no longer exists" note, no crash |
| 13 | Click a row for a layer on another page (page scan) | Switches page and selects |
| 14 | Change selection while open | Scan button enables/disables |
| 15 | Reopen after rebuild | Version stamp matches |
| 16 | Open a row, type proposed copy, wait, go Back, reopen | Proposal persisted; pill = Proposed; footer note says design unchanged |
| 17 | Close and reopen the plugin, rescan | Records, status and notes still there |
| 18 | Edit a reviewed layer's text in Figma, rescan | Conflict pill; card offers Keep proposal / Keep design / Dismiss |
| 19 | Dismiss, rescan; then edit text again | Conflict hidden after Dismiss; returns after a new edit |
| 20 | Duplicate a reviewed frame, rescan | Record on the copy is linked (known gap: duplicate detection not built) |
| 21 | Status = Proposed / Approved | Pill and filter counts update; the status select only offers Not reviewed / Proposed / Approved |
| 22 | Settings: reviewer name, include instance text, Save, rescan | Persisted across reopen; instance text appears |
| 23 | Cancel during a large page scan | Returns to previous list or start state |
| 24 | Open the file as a view-only user and edit a proposal | Clear save error message, no crash |
| 25 | Approve a proposal, open it, Apply to design | Text changes; status Applied; diff compares against the old text; Revert button appears |
| 26 | Revert applied change (click twice) | Original text returns; status Proposed; proposal kept |
| 27 | Apply, edit the layer text by hand, try Revert | Revert refused with a reason |
| 28 | Approve 3 items incl. one locked and one conflicted; Apply approved | Confirmation lists 1 ready, 2 blocked with reasons; only the ready one changes |
| 29 | Mixed-style text: Apply is disabled; tick "Apply anyway" | Applies; check how formatting looks afterwards |
| 30 | Layer using a font you don't have | Blocked as missing font; nothing changes |
| 31 | Fixed-size text box, apply longer copy | Notes say the box is fixed / size changed; verify visually |
| 32 | Layer inside a component instance, apply | Works as an override; warning shown |
| 33 | Delete a layer after it appears in the batch preview, then confirm | That layer is skipped; the rest apply |
| 34 | Apply a long batch (50+) | Progress moves; UI responsive; summary counts match canvas |
| 35 | Scan, press ↓ ↓, Enter, type, Ctrl/⌘+Enter | Moves item to item with the editor focused each time; proposals saved without clicking |
| 36 | Press Ctrl/⌘+Enter, Ctrl/⌘+Shift+Enter, Ctrl/⌘+Alt+Enter, Ctrl/⌘+F | Each does its job and does NOT trigger a Figma action (note any that Figma swallows) |
| 37 | Type normally in the editor, including letters A R F J K / ? | Characters are typed, no shortcuts fire |
| 38 | Esc in the editor, then A | Back on the list; item marked Approved |
| 39 | Tick Skip approved, approve a few, Ctrl/⌘+Enter | Approved items leave the list and canvas; focus moves to the next visible item; at the end "All visible items reviewed" with Show all items / Review approved changes |
| 40 | Make 3 edits, press Ctrl/⌘+Z in the list three times | Edits undone in reverse order, jumping to each item |
| 41 | Close and reopen with a frame selected | Auto-scans the selection and resumes at the last item (canvas selection unchanged) |
| 42 | Arrow quickly through 20 items with canvas follow on | Viewport settles on the last item; plugin stays responsive |
| 43 | Press ? and the ⌨ button | Help opens; Esc closes and returns focus |
| 44 | Conflicted item: Expand, resolve, collapse | Works in the expanded editor |
| 45 | Pick a list row with the mouse | Editor opens focused, ready to type |
| 46 | Default window | Opens about 960×720 with list left, editor right. The footer shows the version and window size (e.g. v0.5.1 · 960×720). If it shows a size under 560 wide, the layout stacks. |
| 47 | Drag the right edge, bottom edge and corner; close and reopen | Window resizes smoothly; size remembered; cannot go below ~560 px wide |
| 48 | Scan a frame with 20+ items. Using only the keyboard: Tab, Enter, type, Enter, Tab… for 20 items | Each item saved; focus returns to the same row; the next Tab goes to the next row; mouse never needed |
| 49 | Shift+Enter in the editor | New line, nothing saved yet |
| 50 | Type a draft, press Esc, Tab to another item, come back | Draft kept (saved as the proposal) |
| 51 | Filter/search while a row has focus | Focus stays on the list; selected item stays visible if still listed |
| 52 | Tab inside the editor (status dropdown, notes, buttons) | Native behaviour; Enter on buttons activates them; Enter in the status dropdown does not save-and-return |
| 53 | Focus ring vs selection | A tabbed-to row shows a ring; the selected row shows tint + left bar; both visible together |
| 54 | Tab to the Approve / Apply buttons, press Esc | Focus returns to the selected list row; draft kept |

55. Click S / M / L in the header: window resizes to 860×640 / 1040×720 / 1280×860, the button is bold; close and reopen the plugin — size is kept.
56. Drag a grip: no preset is highlighted afterwards.
57. Click the minimize bar: only the header remains (canvas visible); click ▢ — previous size and preset return. Reopen the plugin — it opens at the last non-minimized size.
58. Drag the divider: columns resize, minimums respected; focus in the editor and unsaved text are unaffected. Close/reopen: split is restored.
59. Tab to the divider: ←/→ move it, Shift+←/→ bigger steps, Home/End limits, Enter resets to 35/65.
60. Drag the divider so the list is under 300px: chips become a Filter icon; choose "Issues" in the popover (↑/↓, Enter), Esc closes; the dot shows. Widen again: chips return with "Issues" still selected.
61. Resize the plugin window with a wide list column: chips stay; the window size alone does not collapse them.
62. Scan a frame, ⇅ → Download CSV: file downloads (Figma may need the browser download to be allowed). Open in Excel/Sheets: ids show as `node:…`, accents intact, no formula evaluated for copy like "=x".
63. Edit proposals/status in the CSV, re-import: preview lists updates; Import applies them; the list and editor show the new values; the design is untouched.
64. Import with a bad id / unknown status / "applied": rows flagged with line numbers, others still import.
65. Import a file after editing a layer's text: warning about changed original. Import without scanning: disabled with a hint.
66. Top nav shows the logo, version and four tabs; the active one is bold with an underline. Each tab opens its page; Review returns to the list with your selection and draft intact.
67. Help shows the shortcuts and About (version, author). `?` in the list opens it; Esc goes back. Narrow the window: tabs shrink, nothing overflows. Minimize: only the bar remains.
68. Review a few layers, delete one of them in Figma, Review → File health: it is listed as missing with its last location and proposal. Undo the delete (Cmd+Z in Figma) and Check again: it is linked again.
69. Delete a reviewed layer, create a new layer with the same text: it appears under possible matches; Locate selects it; Relink, then scan: the item shows the record's proposal/status.
70. Duplicate a frame with reviewed layers: File health lists them as copied; "Keep link here" on the copy moves the review to it; the original becomes unreviewed on next scan.
71. Delete record: first click arms the button, second deletes; blurring cancels. Verify on a large file the check completes (or shows the partial-scan warning).
72. Select items in the list, "Select on canvas": layers on the current page are selected and zoomed into; items on other pages are reported in the toast.
73. Review a few layers (one in review, one approved, apply one, give one a follow-up): colored dots appear left of each; unreviewed layers have none. Frame exports and layer properties are unchanged; the dots are in a "Content Buddy markers" group at the page root.
74. Close and reopen the plugin without scanning: dots are still there. Switch to another page that has reviewed layers: dots appear there.
75. Change a status in the plugin: the dot recolors immediately. Select an item: its dot gets larger. Click a dot on the canvas: the item is selected in the plugin (scan first).
76. Move a reviewed layer: the dot stays until ↻ or a scan, then follows. Delete the layer: the dot disappears after ↻ and the record shows in File health as missing.
77. Edit an applied layer's text in Figma, then ↻: its dot turns orange (conflict). Untick Canvas indicators: dots vanish, statuses are kept; tick again: they return. Try the filter options.
78. Duplicate a reviewed frame: only one dot per record (File health lists the copy). Hundreds of reviewed layers: opening stays responsive.
79. Compare the Review screen with the wireframe: tabs, Scan row, File health card (Check, click for details), filter dropdown with counts, funnel dot, pills colored like the canvas dots and the Help legend, chevrons, divider handle.
80. Move through the list with arrow keys: the layer is selected in Figma and the zoom does not change. "Locate layer" zooms. Pick "Approved" in the filter: the list narrows and only green dots stay on the canvas; reopen the plugin: the filter is remembered. Settings → Canvas toggles the dots.
81. Scan the whole page (Current page): results are grouped by screen with counts and context; nested frames stay inside their screen; the screen dropdown filters; groups collapse/expand; arrow keys move across groups and reopen a collapsed one.
82. "Locate screen" selects the frame and zooms to it. Moving through items selects the text layer but the zoom does not change.
83. Select a frame and scan with Auto: "Will scan: <frame> · selected layer". Navigate items in the plugin (this changes the Figma selection), then scan with Auto again: it still scans your frame. Click empty canvas (deselect), scan with Auto: current page.
84. Fresh start (no scan): "Start a content review" with the scope dropdown and Scan; after scanning, the scope controls sit at the bottom. Rescan after adding a text layer: a note says 1 new layer; proposals and statuses are unchanged.
85. Pick one screen in the dropdown: the list is flat (no group header) and Figma selects and zooms to that frame. Pick "All screens": collapsible groups return.
86. Close and reopen the plugin on a file with saved reviews: the start screen lists "Past reviews" per page with counts and a status bar. Click one: Figma switches to that page and the list loads.
87. Edit a layer's text in the design, then press ↻: the list shows the new text (conflict where relevant). Add a text layer and press ↻: it appears.
88. The summary bar above the list matches the counts after approving or applying an item.
89. Open the plugin in a file with no saved reviews: "Start a content review" with scope + Scan and "No saved reviews yet".
90. In a file with saved reviews: overview cards show counts, Last saved (hover for exact time) and Resume review; no editor is visible. "Scan for content" and "Check saved references" expand.
91. In a review: "← Review overview" returns to the overview; "…" opens scan scope and File health; Esc closes it.
92. Edit a proposal: footer goes Unsaved changes, Saving…, then "✓ Saved at HH:MM". Reopen the overview: that card's Last saved updated.
93. In a review, the gear icon sits right of "Apply approved"; it opens the scan scope and File health above it. Esc closes it.
94. Click a dot on the canvas: Review opens on that record (also from Settings/Help/Import tabs, and before any scan); the screen group is expanded. If Figma selects the container frame instead of the dot, see SPEC §15 limitations.
95. Zoom out on a page with nearby reviewed layers: after you stop zooming (~0.3 s) dots merge into numbered circles; zoom in: they separate. Dots look about the same size at every zoom.
96. Click a cluster: a list of its reviews appears; pick one to open it; "Zoom to group" frames them.
97. Select an item in the plugin list: its dot grows and leaves any cluster; the canvas zoom does not change unless "Follow selection" is on.
98. Turn "Show canvas indicators" off: all dots and clusters disappear, reviews stay. On: they return. Close and reopen the plugin: they are restored, no duplicates. Delete or move a layer, press ↻: its dot is removed / follows.
99. A page with a few hundred reviewed layers: zooming stays smooth; the layers panel shows one "Content Buddy markers" frame.
100. Close the plugin: all dots, clusters and the "Content Buddy markers" frame disappear from every page. Reopen: they return.
101. Drag a dot somewhere else, then click empty canvas or another layer: the dot returns to its place.
102. Approve an item without proposing new copy: a green dot appears beside it. Add a new frame over that area: after ↻ the dot is still on top. Settings → Canvas reports any layers hidden by the filter.
103. With the plugin window over part of the canvas, arrow through the list: a layer hidden under the window or off-screen slides into the free area; a visible layer causes no movement; zoom never changes. "Locate layer" still zooms.
104. (0.13.1: works for any selection, including frames/groups/instances.) Click a text layer on the canvas (plugin on Review, even on the overview): it appears in the list, is selected and open in the editor; the canvas selection and zoom are unchanged. Click another text layer: it is added and opened. Click one already listed: no reload, just focus. Select a frame: nothing changes. Turn the setting off: nothing happens.
105. Click a button or card (a frame/group) on one screen: the screen dropdown switches to that screen and the first text inside opens. Select two screens: "All screens". Select a screen frame: its texts are listed (loaded if needed) and the first opens. The canvas does not move.
106. (0.14.0) Filter shows All items / Not reviewed / Proposed / Approved / Applied / Needs attention; counts equal the pills and the canvas. Choose Approved with Skip approved on: approved items are listed (explicit filter wins) and their dots show.
107. Skip approved on: approve the open item: it disappears and the next visible one opens; canvas dot and cluster count drop it. Toggle off: all return.
108. Edit an approved, applied copy: it becomes Proposed, "Application: Not applied". Approve + Apply again: Applied. Change the text in the design: Needs attention.
109. Open a file reviewed with 0.13: In review items show Proposed (or Not reviewed without a proposal), Applied items show Applied, notes and copy intact.
110. (0.15.0) Scan a page with more than 2,000 text layers: no "truncated" banner; the screen/progress text counts up while scanning; the list header counts all layers. Check the plugin console line "[ContentBuddy] scan page: … ms=…" and send me the numbers.
111. Press Cancel while "Reading text layers…" is shown: the layers read so far are listed with a "Scan cancelled" banner.
112. Scroll a long list: "Showing N of M items" grows as you scroll; End jumps to the last item; search and filters still cover all items.
113. Export with and without "Only the current filter": the toast count equals the number of data rows in the file (open it in Excel). Re-import the unchanged file: "0 to update".
114. Edit the proposed copy of a few thousand rows in the CSV and import: progress "Importing… n of N", Cancel import stops after the current batch, and the summary lists imported / failed / not imported.
115. Import a few changes, then press "Show imported changes": the Review list shows only those items (Recently imported is ticked in Filters); untick it to see all.
116. In the import preview click a row: the layer is selected on the canvas without zooming; "Locate layer" zooms. Up/Down moves between rows; ticking a checkbox does not change the selected row.
117. Delete a layer after exporting, then import: the row says "Layer not found" and offers same-text layers; choosing one makes the row an update that imports to that layer.
118. After a scan press × (top bar): the dialog offers Download CSV / Close anyway / Keep working. Download CSV saves a file with every layer, then the button becomes Close. Before any scan, × shuts the plugin without asking.
119. Settings → Backups: tick "after each import", import a few changes: a CSV with every layer lands in Downloads. Tick "when the plugin closes", close with Figma's ×: a download may or may not appear (best effort, record what happens).
120. Scan the ten strings from docs/ai-test-set.md (plus the "Oops" string) and use the cog → **Analyze** (or the "✦ AI suggestion" button beside Original copy for one item): nine rows get an **✦ AI** tag, "Submit request" gets none, the chip says "9 AI suggestions". Nothing about the review status of any row changes.
121. Open row 1: **Suggestion (AI)** shows "Submit request", a reason, the references and "High confidence". **Use suggestion**: Proposed copy is filled, status is Proposed (not Approved), the facts line says "Proposal source: AI suggestion, accepted by <you>", the tag and the canvas marker disappear. Ctrl/⌘ Z undoes it. Editing the proposal by hand afterwards removes the source note.
122. **Dismiss** hides a suggestion and its canvas marker; **Show again** restores both. Filters → **AI suggestions (n)** (or the chip) lists only rows with an active suggestion; Reset clears it.
123. Canvas: active suggestions show teal rounded squares; on a layer that is also Proposed the two markers sit side by side and never merge into "2 reviews here"; zoom out and neighbouring layers merge into a numbered circle whose popup lists each layer once. Clicking an AI marker opens that layer's suggestion.
124. Edit the copy of an analysed layer in Figma: its detail block says "Outdated: the copy changed…" and its marker disappears; **Analyze again** re-sends only it. Nothing is re-sent for items that are still current ("0 to send").
125. Settings → Test service behavior = "Partial failures…": run again on a cleared file (Settings → Clear AI suggestions): some rows show **AI ✕**, the bar says "n of N analyzed. m could not be analyzed", **Retry failed** re-sends only the failed ones, the detail block shows the cause and **Retry**.
126. Test service behavior = "Never answers": press Analyze, see "Analyzing 0 of N…", press **Cancel** (note: "Cancelled. 0 of N analyzed"); run again and wait 30 s: the items fail with "did not answer within 30 seconds".
127. Tick "Show low-confidence suggestions", Save: the "Oops" suggestion appears (list tag, detail with "Low confidence", canvas marker); untick: it hides again.
128. Close and reopen the plugin: suggestions, dismissed/used decisions and the count are back without re-analyzing; Settings → Clear AI suggestions removes them and leaves every review status alone.
129. Set Service URL to an https address that is not in the manifest: Analyze fails visibly (batches "could not be reached"); the Review screens keep working. Empty the URL to return to the test service.
130. Settings → Guidance source = "Local guideline rules": the Service URL and test-service fields disappear and the rules panel shows "No guideline rules are loaded." Upload a .zip of guideline Markdown: it reads for a moment, then shows "Loaded … by <you> · N rules from F files · version rules-…", the coverage estimate table and the Download report buttons.
131. Upload a damaged zip, then a .md with only prose: each gives a plain message and the stored rules are unchanged. Upload a zip containing images or other files: they are listed as ignored, the Markdown loads.
132. With rules loaded, scan a page that has the guideline's wording (e.g. "Log in", "e-mail") and press Check (cog or overview): matching rows get **✦ Rule**; the detail box says **Suggestion (guideline rule)** with the rule's file and section as references; nothing says "AI". Use suggestion: Proposed (not Approved) and the facts line says "Proposal source: Guideline rule, accepted by …".
133. Already-correct copy: "No guideline rule applies to this copy…" (not a review). A string two rules disagree on gets no suggestion.
134. Upload a changed zip while suggestions are open: an inline "Replace the current guidelines?" box says how many suggestions become outdated; Cancel changes nothing, Replace updates the rules and those rows become Outdated. Uploading the same files again does not ask.
135. Close and reopen the plugin (or open the file as a colleague): the rules, who loaded them and the coverage numbers are still there. Remove deletes them; review statuses are untouched.
136. Switch source back to the AI service: old rule suggestions keep their "✦ Rule" tag and the new ones are AI; the overview says "Analyze with AI" again.
137. A rule suggestion's box lists **Rule used** with the rule (“Log in” → “Sign in”) and **Suppress rule**. Press it: a toast says the rule is suppressed, the row's ✦ Rule tag and its canvas marker disappear, the box says Outdated, the list shows "n outdated". **Check again** then gives no suggestion from that rule.
138. Settings → Guidance source lists the suppressed rule with **Restore**; after restoring, **Check again** brings the suggestion back. Upload new guidelines: suppressions of rules that still exist keep applying; ones whose rule is gone are named in the confirmation.
139. Switch to the AI service after a rules run: earlier AI suggestions are not marked outdated by the rule run (and the reverse).

140. Settings → Guidance source → "Local rules first, then AI" shows both the rules panel and the AI service panel; Save settings keeps the choice after reopening the plugin.
141. In that mode, Check on scanned items: rule-matched items say "Suggestion (guideline rule)", the rest "Suggestion (AI)"; the privacy line names the service and what is sent.
142. In that mode with no rules uploaded, Check sends everything to the AI service.
143. The filter menu lists All, Rule and AI suggestions with counts; each narrows the list correctly.
144. In "Local rules first, then AI", an AI suggestion containing wording a rule covers shows the conflict note with the rule result, one step lower confidence, and the text unchanged.
145. Settings: the four sections switch from the side navigation; changing any option shows "Unsaved changes", Cancel reverts the form, Save settings stores it and the marker clears.
146. Settings → Guidelines & AI: Demo / Connected service switch; Connected with an empty URL is refused; after saving a URL, reopening Settings shows Connected.
147. Upload guidelines containing a sentence like Use "Tap" instead of "Click": Settings → Guidelines & AI → Rules proposed from text lists it. Nothing is suggested from it until Accept rule.
148. Accept a proposal that needs wording: with the box empty an error appears; after typing a replacement the rule is listed under Accepted, and Check suggests it with "Rule used".
149. Upload updated guidelines: accepted and ignored proposals stay as they were; Undo and Reconsider move them back to waiting.
150. Save a proposal on text inside a component instance, then reopen it: the detail panel says "Inside a component instance of <component>" (variants show "Set › Variant"). Text outside instances shows no component line.
151. Copy a frame that holds a reviewed layer, scan the page: both layers show "looks copied" in the detail panel; File health lists the group. Detach an instance, save a proposal on its text: no error, no component line.
152. Rename or move a reviewed layer, then edit its proposal: reopening shows the new name and path.
153. Select nothing, scan with Auto: the current page is scanned and the scan screen says "Scanning the current page". Select a frame with no text, Auto: the page is scanned and a note says so. Same selection with Selection: an empty result, no page scan.
154. Set Skip approved on, approve an item, collapse its screen group, then click its indicator on the canvas: the group opens, the item is selected, a notice says it is shown although filters would hide it, and Skip approved is still on.
155. Edit a reviewed layer's text directly in Figma: its row updates within a second without Scan; if it had a proposal it shows Needs attention (conflict) and the proposal is untouched. Type in the plugin editor while doing this in another layer: the draft is not lost.
156. Paste a frame with text inside the scanned scope: the new layers appear in the list with a notice; delete a listed frame: its rows are tagged Deleted. Drag layers around: nothing changes in the list. Select-scan one frame, then add text to another frame: not added.
157. Approve a proposal, open Import & Export, press Export CSV: one file downloads, the card says "For engineering: 1 approved to apply" and names anything held back. Open it in Excel and a text editor: multiline copy, quotes and accents are intact; `id` starts with `node:`; `change_id` is first; the approved row has `handoff_state` approved.
158. Without a file link the card asks for one. Paste a design link (also try a branch link): the file key and `figma_url` fill in on the next export; a junk link shows the error and stores nothing. Open a `figma_url`: it lands on the right layer, including text inside a component instance.
159. Export, then approve one more item and reword another approved one. Choose "Only new since …" and export: the two are `approved`, the untouched earlier one is `delivered`. Withdraw an exported approval and export again the same way: it shows `retracted`.
160. In the CSV, edit `proposed` on an approved row and set `status` to approved on a draft row, then import the file: the first row drops to Proposed, the second becomes Approved only because you set status (that is the designers' flow). Before importing, check that `approved_copy` and `handoff_state` in the file were not changed by your edits.
161. Import the master file into a copy of the file (new node ids): rows are matched by change id with a warning.
