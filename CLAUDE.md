---
name: figma-plugin-dev
description: >-
  Build, extend, debug, and ship Figma plugins (design editor and Dev Mode) in
  TypeScript, with a sandbox (code.ts) + iframe UI (ui.html) architecture. Use
  whenever the user mentions a Figma plugin, manifest.json for Figma,
  figma.* Plugin API calls, code.ts/ui.html, figma.ui.postMessage,
  clientStorage, dynamic-page / getNodeByIdAsync errors, plugin crashes or
  restarts in Figma, Dev Mode / inspect / codegen plugins, Figma REST API
  from a plugin, or publishing a plugin to Figma Community or an org — even
  if they never say "skill" or name the exact API. Also use when reviewing or
  refactoring an existing plugin repo. Not for Figma-to-code via the Figma
  MCP server, Figma widgets, or FigJam-only work.
---

# Figma plugin development

Distilled from a real, shipped, ~7k-line plugin (Design System Buddy: audit
engine + results UI + File Browser + Dev Mode support) and its post-mortems.
The recurring theme: **Figma plugins fail silently and only against real
documents**. Most rules below exist because skipping them produced a plugin
that "looked fine" in tests and froze, restarted, or showed nothing in Figma.

## Workflow

1. **Classify the task**: new plugin / feature / bug / review / publish.
   For a new plugin, copy `assets/starter/` (typechecked scaffold with the
   safety rails already in) rather than writing from scratch.
2. **Read the relevant reference** (table below) before writing code. Don't
   load them all.
3. **Build and typecheck every change** (`npm run build`). `tsc` errors are
   the cheapest bug detector you have; Figma gives you nothing at load time.
4. **Verify honestly.** Say which layer was verified: types/build, logic
   (headless), layout (screenshot), or real Figma. If you could not run the
   change in Figma, say so — the user has to restart the plugin to see it.
   See `references/testing-and-debugging.md`.
5. **Update docs in the same change** (changelog, spec, README) — stale
   specs contradicted the code in the reference repo and mislead future work.

| Need | Read |
|---|---|
| Two-context model, message protocol, state, structuring code | `references/architecture.md` |
| `dynamic-page`, async APIs, timeouts, traversal, perf, classification pitfalls | `references/plugin-api-rules.md` |
| UI iframe, build pipeline, design tokens, resize, lazy rendering | `references/ui-and-build.md` |
| clientStorage, plugin data, REST/network, tokens & secrets | `references/storage-network-security.md` |
| Dev Mode, inspect, codegen, read-only constraints | `references/dev-mode.md` |
| Debugging, test strategy, "works in tests, breaks in Figma" | `references/testing-and-debugging.md` |
| Manifest fields, publishing, review, org-private release | `references/manifest-and-publishing.md` |
| Links, libraries, what is verified vs. not | `references/resources.md` |

## The non-negotiables (and why)

1. **Declare `"documentAccess": "dynamic-page"` and use async accessors.**
   It is required for new plugins. Under it, sync `figma.getNodeById`,
   `node.mainComponent`, `figma.getStyleById`, `figma.variables.getVariableById`
   *throw*. Use `getNodeByIdAsync`, `getMainComponentAsync`,
   `getStyleByIdAsync`, `getVariableByIdAsync`. The nasty failure mode: the
   throw lands inside your own try/catch, classification falls through to a
   default ("hardcoded"/"not found"), and the plugin appears to work with
   wrong results. Grep for sync forms on every review.
   Before `findAll`/`findOne` across the document, `await figma.loadAllPagesAsync()`
   (slow on big files — prefer current-page scope).
2. **Wrap every Figma async call that can hang in a timeout** (library
   discovery, `getAvailable*Async`, `getComponentsInLibraryAsync`, REST
   fetches). A promise that never resolves leaves the UI on a spinner forever.
3. **The top-level `figma.ui.onmessage` must try/catch everything and post an
   error message back**, and the UI must have a handler that leaves the loading
   state. Fail visibly. Also catch **per node** in any loop over the
   document: one odd node (removed mid-scan, unusual type) must not abort the
   whole run. Without this, the symptom is "plugin crashes at the results
   screen" with nothing in the console.
4. **Bound work and concurrency.** Never fire unbounded `exportAsync` /
   per-node requests (hundreds at once made Figma kill and restart the
   plugin). Build rows lazily on expand, batch (e.g. 40 per
   `requestAnimationFrame`), cap server-side (e.g. first 60 children), and
   yield to the host (`await new Promise(r => setTimeout(r, 0))`) during long
   scans so the plugin isn't flagged unresponsive.
5. **The sandbox has no network and no DOM; the iframe has no Figma API.** Put
   `fetch` in the UI, scene-graph work in the sandbox, and bridge with typed
   messages. `figma.clientStorage` is sandbox-only — the UI proxies through
   messages.
6. **Edit sources, never generated output.** If `ui.html`/`code.js` are
   generated, change the parts/TS and rebuild; add a verify script that fails
   on drift. Figma only loads files on disk, so the user must rebuild *and*
   restart the plugin to see a change — say so.
7. **State that exists only during a live run is a trap.** If on-demand
   features depend on in-memory context from the last scan (e.g. a
   classification context), reopening saved results has none of it. Detect
   that and tell the user ("Re-analyze to see…") rather than silently
   showing degraded data that looks like an engine bug.
8. **Do not trust jsdom/headless DOM tests for layout.** A results header sat
   at 0px height for several releases (flex:1 inside an overflow-hidden
   column) while every jsdom test passed. Verify visual/layout changes with
   geometry checks or a real screenshot.
9. **Never put secrets in chat, source, or logs.** Personal access tokens the
   user supplies live in the UI → `clientStorage` at most; request the minimum
   REST scopes; document it. See `references/storage-network-security.md`.
10. **Treat Dev Mode as read-only and limited.** `editorType: ["figma","dev"]`
    plugins can read and classify but cannot create pages/nodes there, and
    `figma.ui.resize` doesn't resize the Inspect dock. Feature-gate on
    `figma.editorType` / `figma.mode` and explain the unavailable option in
    the UI instead of letting it fail.

## Coding conventions that paid off

- **One message protocol, documented as a table** (type, payload, direction,
  action) in the spec. Add a message type in four places: UI sender, sandbox
  `switch`, sandbox reply, UI handler — plus the doc table. Missing the
  fourth is the classic "nothing happens" bug. Remove dead duplicate `case`
  labels (first one wins; the second silently never runs).
- **Tunables in config, not scattered literals**: thresholds, whitelists
  (`VISUAL_OVERRIDE_FIELDS`), limits, timeouts, retention. Prefer a
  *whitelist* of properties you care about over a blacklist of ones you don't:
  Figma adds internal/automatic override fields constantly.
- **Read the real source of a value.** E.g. a variable bound to a paint's
  color is on `paint.boundVariables.color`, not the node's `boundVariables`.
  When a detection returns "none" for everything, suspect you're reading the
  wrong property before suspecting the data.
- **Design tokens as CSS variables, referenced everywhere.** A single wrong
  `--solid` value had mis-coloured every button/switch/radio; fixing the
  variable fixed all of them, and hardcoded hex values were the real bugs.
  Audit for hardcoded colors when theming changes.
- **Visible version stamp** in the UI footer/log. "Is my change actually
  loaded?" is the most common question when iterating in Figma.
- **Cache reset belongs at the start of a run**, not inside a per-click
  handler. Misplaced `cache.clear()` caused inconsistent counts.
- **Failure states must resolve.** Thumbnails/lookups that fail should cache
  a null and show an explicit placeholder; add a client-side timeout so
  "loading" can never be the permanent state.
- Persist heavy data split: a small index loaded at startup + bodies fetched
  on demand, with eviction and an explicit "too large" message instead of a
  silent drop. Details in `references/storage-network-security.md`.

## Review checklist (use when auditing a plugin repo)

- [ ] manifest: `documentAccess`, `editorType`, minimal `permissions`,
      `networkAccess` with scheme-qualified domains + `reasoning`,
      `capabilities` only if needed, stable `id` (not committed placeholder).
- [ ] No sync node/style/variable/mainComponent accessors (grep).
- [ ] Timeouts on hang-prone calls; top-level and per-node try/catch;
      UI error + loading-exit paths exist.
- [ ] Unbounded loops over nodes, `exportAsync` bursts, huge `postMessage`
      payloads (send ids + summaries, load detail on demand).
- [ ] Docs agree with code (spec vs manifest vs README).
- [ ] Generated files: reproducible from source, verified in CI; consider
      not committing them (or commit deliberately for "import from manifest"
      distribution).
- [ ] Repo hygiene: `.gitignore` for `node_modules`, `.DS_Store`; typings
      version pinned (not `"*"`); lint/test scripts exist.
- [ ] Dev Mode and read-only behavior handled; resize behavior verified.
- [ ] Secrets: token handling documented, least-privilege scopes.
- [ ] Publishing: description, icon, security disclosure, offline/error UX.

## Reporting back

When you finish, state: what changed, which verification layer ran
(build / headless / screenshot / real Figma), and what the user must do to see
it (rebuild, restart plugin). Don't claim a Figma-runtime behavior is
verified unless you ran it in Figma.
