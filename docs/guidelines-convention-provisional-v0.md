# Guideline Markdown convention: `provisional-v0`

> **Provisional.** This is the convention the Phase A0 analyzer reads so we can measure real guideline files. It is **not**
> the guideline specification. Real files → lint report → adjust the recognizers → rerun → only then finalize v1.
> Everything here may change.

The analyzer is tooling only: `npm run guidelines:analyze -- <files or folders> [--out dir] [--baseline rules.json] [--print] [--strict]`.
It writes `report.md`, `report.csv` and `rules.json`. The plugin does not use it yet (Phase B).

## Guidance units
A unit is one **table row**, **list item**, **paragraph** or **`cb-rule` fenced block**. Headings, front matter,
HTML comments and other code fences are not units, so they are in no denominator. Each unit keeps its file, section path
(heading stack) and source line.

## Recognized structures (become rules)
| Structure | Columns (case-insensitive) | Rule |
|---|---|---|
| Terminology table | `Don't use` / `Avoid` · `Use` / `Say` (optional note) | replace; `Use` = `Remove phrase` → remove |
| Acronym table | `Acronym` / `Abbreviation` · `Expansion` / `Spell out` | acronym |
| Capitalization table | `Term` · `Capitalize as` / `Write as` | capitalize |
| `cb-rule` block | keys `id type pattern replacement confidence case-sensitive whole-word note` | replace, remove, capitalize, acronym, regex |

A recognized table with unreadable rows (empty cells, replacement identical to the trigger, bad regex) makes those rows
**Invalid**. A table the analyzer does not know is reported under unknown tables.

### Adjusted after the first real files (26 Paylocity Markdown files)
- Header text is compared without emoji, bold or punctuation, so `✅ **Do**` / `❌ **Don't do**`, `✅ **New terms**` / `❌ **Deprecated**` and `✅ **American**` / `❌ **Canadian & British**` are terminology tables.
- A cell that lists several wrong forms (`life cycle, life-cycle`) makes one rule per form; the row still counts as one unit.
- A row where only the capitalization differs becomes a **capitalize** rule at **medium** confidence (the word may start a sentence).
- A row is **Invalid** (write a `cb-rule` block instead) when a cell has a parenthesized qualifier (`license (noun)`), stands for several forms (`onboard/-ing`), looks like an example rather than a pattern (contains digits), or lists several replacements.
- Not counted as guidance: table-of-contents links, the `> **Source:** …` banner, rows of `Term | Category` lookup lists, and `✅`/`❌` example lines (good/bad copy). They are reported as *reference rows*; the examples are useful later as test data.

### Added in 0.21.1 (more layouts, still no AI)
- **✅/❌ cell tables** (a row with one `✅ right` cell and `❌ wrong, wrong` cells, e.g. unit abbreviations): one **replace** rule per wrong form, medium confidence and **case-sensitive** (`MS` and `ms` differ). A row with only a ✅ cell is a reference example.
- **`What | Official name` tables:** only rows whose first cell says `(deprecated)` become a medium **replace** rule (old name → official name). Plain name rows are reference data. A name still marked `TBD` is Invalid.
- **Suffix forms:** `base/ing` and `base/-ing` (also `ed`, `es`, `s`, `er`, `ers`, `ly`) stand for the base and the base with that ending. When the same endings appear on both sides the forms are paired in order (`on board/ing | onboard/-ing` gives `on board → onboard` and `on boarding → onboarding`).

## Classification
Every unit is exactly one of: **Recognized** (valid rule), **Conversion candidate** (prose that looks mechanically
checkable, with a suggested table or block), **Needs judgment** (tone, clarity, intent…), **Invalid** (attempted rule that
cannot be used), **Unknown**. Conversion candidates are analysis only: **the parser never turns prose into a rule.**

## Rule IDs
`slug(trigger)-hash(file name | normalized section path | normalized trigger)[:8]`, or the explicit `id:` of a rule block.
**Renaming or moving a section, or renaming the file, changes the IDs under it and breaks suppression continuity.**
Give a block an explicit `id:` to keep it. Duplicate headings and rules above any heading are flagged as fragile.

## Guideline version
`rules-<12 hex>`: a hash of the convention name plus the normalized, de-duplicated, deterministically sorted executable
rules (kind, trigger, replacement, case-sensitivity, whole-word, confidence). Prose, comments, whitespace, notes, headings,
file names, rule IDs and row order do **not** change it. `--baseline rules.json` reports added / removed / idChanged /
behaviorChanged rules against an earlier run.

## Confidence
replace and capitalize: high. remove, regex, acronym: medium. A block may lower but never raise it.

## Validation findings
duplicate, conflict, overlap, self-trigger (replacement still contains the trigger; a case-only change is pointed to the
capitalization table), chain (one rule's output matches another; two rules that undo each other are errors), broad (common
single word, empty-matching regex, matches ≥30% of a probe corpus), regex-risk, capitalization inconsistency, id-collision,
id-fragile.

## Metrics
Structured coverage, conversion candidates, needs judgment, invalid, unknown and rule health (valid ÷ attempted). **All are
estimates of machine-checkability, not of guideline quality**: good guidance is often judgment. Files containing the word
`SYNTHETIC` get a banner: their numbers describe the analyzer, not real guidelines.

## Fixtures
`tests/fixtures/guidelines-synthetic-v0/` is invented test data and says so in each file.
