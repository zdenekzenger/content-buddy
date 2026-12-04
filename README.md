# Content Buddy

Figma plugin (experimental) for reviewing and managing product microcopy. See [SPEC.md](SPEC.md).

## Setup

```bash
npm install
npm run build     # typecheck + bundle to dist/
npm test          # pure-logic tests
```

In Figma: Plugins → Development → Import plugin from manifest → select `manifest.json`.
Figma only loads `dist/code.js` and `dist/ui.html` from disk: after any change run `npm run build` (or `npm run watch`) **and restart the plugin**. The footer shows the version.

Keyboard-first review: ↑/↓ to move, Enter to edit, Ctrl/⌘+Enter to save and go to the next item, Esc back to the list, `?` for all shortcuts.

Test checklist: [MANUAL-TESTS.md](MANUAL-TESTS.md).

## Data handling

No network access. Review data is stored in the Figma file as shared plugin data (namespace `contentbuddy`). Scanning does not write to the file.
