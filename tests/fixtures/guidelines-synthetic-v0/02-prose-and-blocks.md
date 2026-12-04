---
title: Synthetic prose and blocks
---
<!-- SYNTHETIC FIXTURE for provisional-v0 parser tests. Invented content: not a real guideline. -->
# Voice and tone

Write in a friendly, conversational tone that sounds human.

Always say “Sign in”, not “Log in”.

- Keep sentences short and clear.
- Never use "please" in button labels.
- Capitalize "Sign in" consistently.
- Spell out PTO on first use.
- Format dates as Mon D, YYYY.
- The quarterly review happens in March.

<!--
A multi-line comment that must not count.
- Always say "x", not "y".
-->

```text
This code block is not guidance.
```

## Quarterly planning

The quarterly review happens in March.
Teams meet on Tuesdays.

## Rule blocks

```cb-rule
rule:
  id: remove-just
  type: remove
  pattern: "just"
  confidence: medium
```

```cb-rule
type: replace
pattern: "kindly"
replacement: "please"
colour: blue
```

```cb-rule
type: regex
pattern: ".*"
replacement: "x"
```

```cb-rule
type: replace
pattern: "Cancel"
replacement: "Cancel request"
```

## Mystery table

| Alpha | Beta |
|---|---|
| one | two |

## Half a table

| Don't use | Notes |
|---|---|
| Foo | bar |
