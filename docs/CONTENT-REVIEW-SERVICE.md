# Content review service: contract (schema 1)

Content Buddy depends on this contract and nothing else. It does not know about Copilot Studio, the Microsoft 365 Retrieval API, SharePoint, Direct Line or any model. Whatever answers a request (the built-in test service today, a gateway later) is validated by `src/shared/aiContract.ts` before anything reaches the Review UI.

**Credentials.** The plugin holds none: no Microsoft sign-in, no Direct Line secret, no model key. A gateway keeps those on the server side. The plugin only POSTs JSON to one URL (Settings → AI suggestions → Service URL; empty = built-in test service) with `credentials: "omit"` and no authorization header. If the gateway needs caller authentication, that is a gateway decision (for example an allow-listed network or a signed URL) and a later plugin change; it must not mean a secret in the plugin.

**Network access.** Figma only allows requests to domains listed in `manifest.json` → `networkAccess.allowedDomains`. Today that is `["none"]`. Switching to the gateway means adding its domain (scheme-qualified, with `reasoning`) and pasting its URL in Settings. No code change.

## Request

`POST <service URL>`, `content-type: application/json`. One request per batch (the plugin sends 25 items; the service should accept 20-40).

```json
{
  "schema": 1,
  "requestId": "rq_7f3k2m",
  "items": [
    {
      "id": "12:34",
      "copy": "Click here to submit your request",
      "type": "button",
      "component": "Primary button",
      "screen": "Request form"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | Opaque; echoed back. The plugin uses the Figma node id. Identical copy in identical context is sent once and answers every layer that shares it. |
| `copy` | The text exactly as in the design. |
| `type` | Best-effort kind inferred from layer names: `button`, `form label`, `error`, `notification`, `empty state`, `heading`, `link`, `tooltip`, `text`. The service may use it to pick guidance (actions, forms, errors, empty states…); it may also ignore it. |
| `component` | Name of the parent layer / component the text sits in. |
| `screen` | Name of the top-level frame. |

Nothing else about the person, file or document is sent.

## Response

```json
{
  "schema": 1,
  "requestId": "rq_7f3k2m",
  "guidelineVersion": "2026-12-04T10:00:00Z",
  "results": [
    {
      "id": "12:34",
      "status": "suggestion",
      "suggestion": "Submit request",
      "reason": "Use a direct action for button labels and remove unnecessary instructional wording.",
      "guidance": [
        { "file": "actions.md", "section": "Buttons" },
        { "file": "general-guidance.md" }
      ],
      "confidence": "high"
    },
    { "id": "12:35", "status": "no_suggestion" },
    { "id": "12:36", "status": "failed", "error": "…" }
  ]
}
```

| Field | Rules |
|---|---|
| `schema`, `requestId` | Must match the request. Otherwise every item of the batch is shown as failed. |
| `guidelineVersion` | Optional string identifying the guidelines the answer used (a commit, an ETag, a modified date). When it changes, earlier suggestions are marked **outdated** and are re-analyzed on the next run. Without it, suggestions only go stale when the copy or context changes. |
| `results[].status` | `suggestion`, `no_suggestion` or `failed`. Anything else is a failure. An item with no result is a failure. |
| `suggestion` | Required, non-blank, ≤ 2,000 characters. Equal to the original copy counts as `no_suggestion`. |
| `reason` | Required, non-blank (shown, trimmed to 600 characters). |
| `guidance` | Required, at least one `{file, section?}`. This is what makes a suggestion checkable. |
| `confidence` | Optional: `high` (directly supported by retrieved guidance), `medium` (grounded but needs contextual interpretation), `low` (weak or ambiguous match). Missing = `medium`. **`low` is hidden by default** (Settings → Show low-confidence suggestions). It is not a number. |
| `ruleIds` | Optional, suggestions only: ids of the guideline rules that produced it (up to 10, each ≤ 80 characters). Sent by the built-in local-rules provider so the plugin can offer **Suppress rule**; a service may ignore it. Anything else is dropped. |
| `error` | Optional text for `failed`. |

**A suggestion is displayed only if it has text, a reason and at least one guideline reference.** Anything else is recorded as failed ("Incomplete answer: …") and can be retried. `no_suggestion` is a real, expected answer: an assistant that rewrites everything is not a good one.

HTTP: any non-2xx response, a network error or no answer within 30 seconds fails that batch only; the other batches continue.

## What the plugin does with an answer

- Shows it as **Suggestion (AI)** with the reason and references. It is never called "correct copy".
- **Use suggestion** writes it into the normal *Proposed copy* field (status Proposed, `Proposal source: AI suggestion, accepted by <current reviewer>`). It never approves or applies anything. Editing the proposal afterwards by hand clears the source.
- **Dismiss** hides it; **Show again** restores it. AI state (suggested, dismissed, used, outdated, failed) is stored separately from the review status.
- Results are cached by `copy + type + component + screen + guidelineVersion`.

## Agent instructions (starting point for Copilot Studio, or the system prompt for a Retrieval API + model gateway)

> You review product microcopy against the content guidelines in the connected knowledge source only. You receive a JSON request and answer with one JSON object and nothing else (no prose, no code fences).
>
> For each item: decide whether the copy breaks or can clearly improve under a specific guideline. If yes, return `status: "suggestion"` with the rewritten `suggestion`, a one-sentence `reason`, and `guidance` listing the guideline file (and heading) you used. If the copy already follows the guidelines, return `status: "no_suggestion"`: do not rewrite for the sake of it, and do not change meaning, product terms, placeholders such as {name}, or numbers. If you cannot ground a suggestion in a guideline you can name, return `no_suggestion`. Never invent a file or section. Set `confidence` to `high` only when the guideline directly says so, `medium` when you interpreted it for the context, `low` when the match is weak. Use `type`, `component` and `screen` to choose the relevant guidance (actions, forms, errors, navigation, notifications, empty states, mobile). Echo `schema`, `requestId` and every item `id`. Set `guidelineVersion` to the version or last-modified date of the guidelines you used, if you can tell.

## Microsoft-side proof of concept: four yes/no questions

Run `docs/ai-test-set.md` (ten strings) through the agent before building a gateway:

1. Can it ground itself on the SharePoint-hosted `.md` files?
2. Can it consistently name which guideline file and section supports an answer?
3. Can it return this structured response reliably, rather than conversational prose?
4. Is batch latency acceptable for 20-40 strings?

If any answer is no, the plugin is unaffected: replace Copilot Studio with the Retrieval API plus an approved model behind the same contract.
