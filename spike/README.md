# Content Buddy spike (throwaway)

Reads facts about components, node ids and text boxes so the connected-content and design-evolution work rests on what Figma really does. Not part of the plugin; delete after the findings are recorded.

Build: `npm run spike:build`, then in Figma: Plugins → Development → Import plugin from manifest → `spike/manifest.json`. Use a **test file**.

## Test file to prepare
1. A component set **Primary Button** with variants (for example Size = Desktop / Mobile; make the Mobile one fixed width and narrow) and a text layer bound to a **text component property**.
2. About six instances on two frames or pages. Give some a changed label through the property and some a changed label by editing the text directly.
3. One component that contains another (a card with a button inside), placed twice.
4. A plain text layer, and one instance you have already detached.

## Steps
1. Select a frame with instances → **1. Probe selection** → **Copy result** and paste it to Claude.
2. Select the same frames → **2a. Stamp selection**. Then change the design: rename a layer, move a frame, detach one instance, swap one instance to a different component, duplicate a frame, delete one text layer. Press **2b. Check stamps** → copy the result.
3. Select a frame with an instance that has text → **3. Write test** (changes one label and puts it back) → copy the result.
4. Press **Clear stamps** when done.
