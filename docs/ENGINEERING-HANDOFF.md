# Engineering handoff: approved copy to code (corrected draft)

Status: Phase 1 built in 0.25.0 as ONE master export for review and engineering (decided: two files would be exported and used in the wrong place; see the box below and SPEC.md §26). Phases 0, 2, 3, 4 open. Written 2026-12-07 against the code at v0.24.0, which it corrects the original draft against and the Figma MCP tool
definitions available to Claude Code. Nothing here is built yet. Items marked **UNVERIFIED** must be proven in a real
Figma file before they are relied on (same rule as the R0 spike).

> **Decision (0.25.0): one master file.** The plugin has a single Export CSV. `change_id` is the master key for Claude Code and for Figma, `id` is the Figma node id for the canvas, and a read-only handoff block is added after the review columns. The tables below were written for a separate engineering file: read the section 3 column names as the *handoff block* of the master, and these differences apply: (1) every layer is a row, and only rows with `handoff_state = approved` are for engineering (`delivered` = already received, `retracted` = withdrawn, empty = not for engineering); (2) the editable review columns `proposed` and `status` carry no authority, only `approved_copy` with a matching `copy_hash` does; (3) the review names are kept: `original`, `current` (was `design_copy_at_export`), `layer`, `page`, `screen`, `location`, `id`, `notes`; (4) `approval_status` is replaced by `handoff_state`; (5) backups carry no handoff block.

## 1. Principle (kept from the draft)

The CSV is the authoritative handoff. Figma MCP is optional enrichment. The CSV must be fully usable when MCP is
unavailable, and Claude must never treat text it sees in Figma as approved.

| System | Responsibility |
|---|---|
| Figma layer | Visual design, component context, designer co-op |
| Content Buddy | Proposals, decisions, approvals, stable change identity |
| CSV (snapshot) | The approved copy handed to engineering |
| Claude Code skill (in the product repo) | Matching and applying, with a report |
| Codebase | The real implementation |

## 2. What the draft got wrong or assumed

| Draft says | Reality | Correction |
|---|---|---|
| New stable `change_id` like `CB-001` | `ReviewRecord.id` is already a stable short random id, deliberately not the node id (SPEC §3). Sequential ids collide across files and exports. | Reuse the record id: `change_id = <record id>` (it already starts with `cb_`). Add a handoff `revision`. The existing `revision` column is NOT suitable: `recordRev` is an opaque FNV hash (`rev:1a2b…`) of proposed copy, status **and notes**, so a notes-only edit would look like a new approved change, and it is not ordered. Use a dedicated `approved_rev`: an integer that increments only when `approved_copy` changes while approved. |
| Build a new export | `src/shared/importPlan.ts` already exports id, page, screen, location, layer, original, current, proposed, status, application, issue, notes, reviewer, updated, revision, with CSV escaping, BOM and Excel formula guarding. Import accepts up to 50,000 rows (SPEC §8 said 2000: fixed in 0.25.0). | Phase 1 is an *extension* (an "Engineering" export profile), not a new exporter. The round-trip export for designers stays unchanged. |
| `approved_by`, `approved_at` | Not stored. The record has `reviewer` and `updatedAt` (any edit moves it, including notes and conflict resolution). `reviewer` comes from the Settings reviewer name (defaults to `figma.currentUser.name`), so it is editable text, not an identity. | Add `approvedBy` (the reviewer name at that moment) and `approvedAt`, set when status becomes approved. Cleared when approval is lost. Document that the name is as trustworthy as the setting. |
| `approved_copy` | A proposal can change after approval. Verified in `applyPatch` (`src/shared/ledger.ts`): editing the proposal without an explicit status moves an approved record back to *proposed*, so approval cannot silently attach to different text. | Export `proposedCopy` only when status is approved, and include `copy_hash` (see 3). One gap: import with an explicit `approved` status and a changed proposal is a deliberate re-approval, so it sets `approvedAt` and bumps `approved_rev` (done in 0.25.0). |
| `figma_file_key` always available | `figma.fileKey` is only available to private plugins (org-private release). **UNVERIFIED** for this plugin (id is `content-buddy-dev`). | Fallback: ask once for the file URL and store the key in root shared plugin data. Branch files use the branch key. |
| Claude reads Content Buddy metadata through MCP | Not possible as written: `use_figma` states `setPluginData` is unsupported; the MCP tools expose no plugin-data reader. Content Buddy uses `setSharedPluginData`, which other plugins can read, but whether `use_figma` can call `getSharedPluginData` is **UNVERIFIED**. | The draft already says do not depend on it. Make that a hard rule: the CSV carries every field the skill needs. |
| `get_metadata` shows the text and its component | It returns ids, layer types, names, positions and sizes only. Text content and component detail come from `get_design_context` (reference code plus screenshot, output can be large). | The skill uses `get_metadata` to confirm a node exists and to read its parent frame name, and `get_design_context` only when matching is ambiguous. |
| Code Connect resolves any node | `get_code_connect_map` accepts plain node ids only, not instance sublayer ids (`I12:3;45:6`). It maps *components*, not text layers. | Export the main component's node id and key, and map at component level. Library components resolve in the library file, not this one. |
| Dev Mode plugin "could help" | Real but narrow: Dev Mode plugins are read-only, and the manifest is `editorType: ["figma"]` today (SPEC, CLAUDE.md rule 10). | Optional Phase 4, see 7. Not on the critical path. |

What does hold: `get_metadata` and `get_design_context` accept instance-path ids (`I…;…`) per their schemas, so sublayer
ids from the export are at least syntactically resolvable. Whether they resolve for every detached or library case is
**UNVERIFIED** (spike item 3).

## 3. CSV contract: `content-buddy-handoff` v1

One row per approved change. Header row always present. UTF-8 with BOM, CRLF, RFC 4180 quoting (existing `toCsv`).

| Column | Source | Notes |
|---|---|---|
| `schema_version` | constant `1` | Repeated on every row so a single row is self-describing |
| `export_id` | generated per export | `exp_<yyyymmdd>_<4 chars>`; repeated on every row |
| `exported_at` | ISO 8601 UTC | |
| `change_id` | record id (`cb_…`) | Primary key |
| `approved_rev` | new integer on the record | Increments only when the approved copy changes. Notes edits do not move it. |
| `approval_status` | always `approved` in the default profile | |
| `approved_by`, `approved_at` | new fields (section 2) | Empty for records approved before this release; not invented |
| `original_copy` | `originalCopy` | First text ever seen |
| `design_copy_at_export` | current design text (kept fresh by live sync) | Lets the skill detect that code differs from design |
| `approved_copy` | `proposedCopy` | Verbatim |
| `copy_hash` | SHA-256 of `approved_copy` (hex, first 16) | Detects Excel or sheet edits that trimmed or "fixed" quotes |
| `figma_file_key` | file key or stored fallback | |
| `figma_node_id` | `nodeId`, with the existing `node:` prefix | Prefix stops Excel turning `1:23` into a time. Skill strips it. |
| `figma_url` | built from key and node id | `https://www.figma.com/design/<key>?node-id=12-345` (colon becomes hyphen) |
| `page_name`, `screen_name`, `layer_name` | record | `screen_name` is the top-level frame |
| `location_path` | `locationPath` joined with ` / ` | Gives the skill the full hierarchy without MCP |
| `component_name`, `component_set` | `component` ref | Empty for plain text |
| `component_key`, `component_node_id` | `component` ref | For Code Connect lookup. `component_key` is stable across files. |
| `component_layer_id` | `component.layerId` | Which text inside the component. Same value on every instance, which is what makes bulk and "same text in same component" safe. |
| `instance_count_in_export` | count of exported rows sharing component + layer | Warns that one component change may touch several screens |
| `content_key` | layer-name convention `[key=…]` | Built in 0.25.0; a stored, editable field is still open (see 6). Strongest matching signal when present. |
| `design_state` | present or deleted | From live sync (0.24.0) |
| `notes` | record notes | Designer context for the developer |

Dropped from the draft: `figma_node_id` as identity (it is a locator only). Added: `revision`, `copy_hash`,
`design_copy_at_export`, component columns, `location_path`.

Rules:
- Default profile: status approved (display status approved or applied-in-design; "applied" here means written to
  Figma, not to code). Exclude not reviewed, proposed, and rows with an empty `approved_copy`. Rows with an
  unresolved blocker (the `attention` state) are excluded and counted in the export summary, so the designer sees what
  was left out.
- Cells starting with `= + - @` are quote-prefixed by `guardCell` so Excel is safe. The spec and the validator must say
  consumers reverse this with the existing `unguardCell` rule; otherwise approved copy such as `-- ` or `+1 member`
  would reach code with a stray `'`.
- Multiline text is preserved inside quoted cells.
- The export is a snapshot. Nothing in the file changes after download.

### Incremental export
- Keep an export history in root shared plugin data (same chunked pattern as rules): `export_id`, time, and
  `change_id -> approved_rev` for every row. No backend.
- Options: **All approved**, **Approved since export X** (picker defaults to the latest, but is explicit, because
  history is per file and several designers may export). A change is included when it is new or its `approved_rev` differs.
- Withdrawn approvals (approved, exported, then un-approved) are rows in the incremental file with `approval_status`
  `retracted`, empty copy and the last exported `approved_rev`, so the skill can flag "already implemented, now
  withdrawn". Only layers in the scanned scope can be detected.

## 4. The skill (`content-buddy-copy-sync`)

It belongs in the **product repo** (`.claude/skills/content-buddy-copy-sync/`), not in Content Buddy. Content Buddy
ships a template under `handoff-skill/` and the README tells engineers to copy it. Proposed layout as in the draft,
plus a ledger:

```
SKILL.md
references/csv-schema.md        (generated from the same constant as the exporter)
scripts/validate-export.py      (no dependencies; run with python3 -I)
.content-buddy/applied.json     (in the product repo, committed: change_id -> revision, status, files)
```

Validator checks: header and `schema_version`; all rows share one `export_id`; required columns non-empty; status is
approved; `copy_hash` matches `approved_copy` after unguarding; duplicate `change_id`; same `figma_node_id` with two
different approved copies; BOM, CRLF and embedded newlines parse; reports every problem, applies nothing.

Matching order (corrected, MCP demoted from step 2 to enrichment):
1. Explicit mapping: `content_key` present and found in a localization file; or a Code Connect map for
   `component_node_id` / `component_key` (`get_code_connect_map`).
2. Component plus layer: Code Connect component source, then the text inside it (use `component_layer_id`,
   `layer_name`).
3. Screen or feature: `screen_name`, `location_path` against routes, folders, test ids.
4. Original copy, only as a narrowing signal. Also compare `design_copy_at_export`.
5. Surrounding UI context via `get_design_context` for the node, when step 1 to 4 leave more than one candidate.

A match is **confirmed** only when two independent signals agree (for example key plus original text, or Code Connect
source plus original text). One signal means *needs review*. No signal means *unmatched*. Identical text on several
screens is never replaced globally.

Outcomes per change: `updated`, `already-current` (code already equals approved copy, covers reprocessing),
`needs-review` (list candidates), `unmatched`, `conflict` (code differs from both original and approved copy, or the
ledger shows a different revision already applied), `retracted`, `skipped-not-approved`.

Reprocessing: before editing, look up `change_id` in the ledger. Same revision and code already current: no-op. Higher
revision: treat as an update and show old and new approved copy. Write the ledger only for `updated` and
`already-current`.

Safety (kept from the draft, plus): never edit with a value that fails `copy_hash`; never edit a file the match
reasoning did not name; one report, no silent fixes; with MCP unavailable, continue and mark enrichment as skipped.

Report columns: `change_id`, result, file and line, signals used, notes.

## 5. Figma MCP validation (spike, run in a real file)

Needs one test file with a component set, instances, a detached instance, a duplicated frame and a library component.
Run as read-only calls through Claude Code, and record results here:

1. `get_metadata` with `figma_node_id` from an export: found? Parent frame and component names visible? Does an instance
   sublayer id (`I…;…`) resolve?
2. `get_design_context` on a text layer and on its parent frame: is the approved or current text present, and is output
   size acceptable?
3. Renamed layer, moved layer, deleted layer, detached instance, duplicated frame: does the old id still resolve, and
   does it point where the CSV says?
4. `get_code_connect_map` on `component_node_id`: returns a source for a mapped component? For a library component?
5. `use_figma` with a read-only `getSharedPluginData("contentbuddy", "rid")`: allowed or blocked? If allowed it is a
   convenience for `change_id` lookup, still not a dependency.
6. Seat and desktop-app requirements for the engineers who will run this.
7. `figma.fileKey` in this plugin as a dev plugin and as a private org plugin.

Fallbacks when a node does not resolve: use `location_path`, `screen_name`, `component_*` and text signals from the CSV.
Deleted nodes are reported as `unresolved-in-figma`, never as a failure to apply.

## 6. Localization keys (the missing signal)

The draft's strongest signal is a localization key, and Figma does not know it. Cheapest options, in order:
1. Optional `content_key` field on the record, editable in the detail panel and importable via CSV (extend
   `EDITABLE_COLUMNS`).
2. Convention in the layer name, e.g. `Sign in button [key=login.cta]`, parsed by the exporter.
3. Skill-side search for the original text in locale files, as a fallback only.

## 7. Dev Mode (optional, Phase 4)

Possible: add `"dev"` to `editorType` plus Inspect support so engineers selecting a layer see the stamped record:
status, approved copy, `change_id`, revision, "newer than your last export", and a copy button. Codegen capability could
emit the approved string in the Code panel. Constraints from CLAUDE.md rule 10: read-only, no resize of the Inspect dock,
feature-gate on `figma.editorType`. Dev Mode shows live data, so label it clearly as *current, not a snapshot*; the CSV
remains what Claude applies. Both the Inspect panel and codegen behaviour for shared plugin data are **UNVERIFIED**.

## 8. Phases (revised)

| Phase | Deliverable | Depends on |
|---|---|---|
| 0 | MCP and `fileKey` spike (section 5), results recorded here | a test file |
| 1 (built in 0.25.0: `content_key` is the layer-name convention only, and retracted approvals are rows with `approval_status` retracted in the same file, not a second file) | Engineering export profile, `approvedBy/approvedAt`, `copy_hash`, export history and incremental choice, export summary (included, excluded by reason), `content_key` field, tests, SPEC §8 and CHANGELOG | none |
| 2 | Skill template, validator, schema doc generated from the exporter constant, ledger | Phase 1 schema frozen |
| 3 | MCP enrichment steps in the skill, tuned by Phase 0 findings | Phase 0 |
| 4 | Dev Mode Inspect view | Phase 0, Phase 1 |

Phases 1 and 2 are built together, as the draft recommends; Phase 0 can run in parallel and does not block them.

## 9. Edge cases, mapped

| Case | Handling |
|---|---|
| Same copy on several screens | Never global; confirmed match needs two signals; `instance_count_in_export` warns |
| Detached or duplicated instance | `change_id` is the record id; duplicated frames get new records (existing stamp-dedupe in `src/sandbox/health.ts`); component columns are a snapshot, so a later detach does not corrupt the export |
| Renamed layers or screens | Names are hints only; node id and `change_id` are the locators |
| Deleted Figma node | Live sync (0.24.0) keeps deleted layers as "Deleted", so the export has a `design_state` column (`present`, `deleted`) and the skill learns it from the CSV, not through MCP. Row still exports its snapshot; skill reports `unresolved-in-figma`. |
| Approved copy changed after export | New `approved_rev`; incremental export includes it; ledger flags revision change |
| Code differs from Figma text | `conflict` unless code equals approved copy |
| Localization resources | `content_key` first; edit the locale file, not the component, when a key exists |
| Several changes in one component | Grouped in the report, applied one by one, conflicts if two target one string |
| Reprocessing the same CSV | Ledger plus `already-current` makes it a no-op |

## 10. Acceptance criteria

Unchanged from the draft, plus: the export refuses to download an engineering CSV with zero approved rows and says why;
`validate-export.py` passes on every file the exporter produces (tested in CI with the same fixtures); and the skill
never needs MCP to complete a run.
