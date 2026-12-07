# Content Buddy

Figma plugin (experimental) for reviewing and managing product microcopy. See [SPEC.md](SPEC.md).

## Setup

```bash
npm install
npm run build     # typecheck + bundle to dist/
npm test          # pure-logic tests
npm run verify    # build + tests
```

In Figma: Plugins → Development → Import plugin from manifest → select `manifest.json`.
Figma only loads `dist/code.js` and `dist/ui.html` from disk: after any change run `npm run build` (or `npm run watch`) **and restart the plugin**. The footer shows the version.

Keyboard-first review: ↑/↓ to move, Enter to edit, Ctrl/⌘+Enter to save and go to the next item, Esc back to the list, `?` for all shortcuts.

Test checklist: [MANUAL-TESTS.md](MANUAL-TESTS.md).

## Suggestions

Suggestions are drafts: you decide what becomes a proposal, and nothing changes in the design on its own. Settings → Guidelines & AI chooses the source:

- **Content review service (AI)**: copy, layer type, component and screen names of the items you choose are sent to a service that follows [docs/CONTENT-REVIEW-SERVICE.md](docs/CONTENT-REVIEW-SERVICE.md). Without a service URL a built-in test service answers (Demo).
- **Local guideline rules**: upload your guideline Markdown (a `.zip` or `.md` files). Tables and `cb-rule` blocks become rules that run in the plugin window; prose is never turned into a rule by itself: sentences that name the wording are offered as proposals you can accept. The format is the provisional convention in [docs/guidelines-convention-provisional-v0.md](docs/guidelines-convention-provisional-v0.md). `npm run guidelines:analyze` reports how much of a guideline set is machine-checkable.
- **Local rules first, then AI**: rules check every item; only items no rule covers go to the service.

## Data handling

Review data, AI results and the uploaded rule set are stored in the Figma file as shared plugin data (namespace `contentbuddy`), so everyone who opens the file shares them. Scanning does not write to the file.

The manifest allows no network domains (`"none"`), so the plugin cannot call a real service until its domain is added to `networkAccess` in `manifest.json`. Rules and the Demo service run without any network. Content Buddy stores no credentials.
