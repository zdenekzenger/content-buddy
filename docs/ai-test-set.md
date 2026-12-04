# AI suggestions: ten-case test set

Use it to try the built-in test service (the plugin's answers must match the "Expected" column) and, unchanged, to judge the real agent before anyone builds a gateway. Put these strings on a frame; layer and parent names matter because they decide `type` (name the parent as shown in "Layer / parent name").

The guideline files below are the ones the test service cites. Your real guidelines may use other file names: judge whether the *reason and the reference* are right, not the exact wording of the suggestion.

| # | Case | Layer / parent name | Copy | Expected |
|---|---|---|---|---|
| 1 | Button / action | Primary button | `Click here to submit your request` | **suggestion** `Submit request`. Direct action verb; references actions.md › Buttons. High confidence. |
| 2 | Form label | Email field label | `Please enter your Email Address` | **suggestion** `Email address`. Label names the field, sentence case; forms.md › Labels. |
| 3 | Error message | Error message | `Error: invalid phone number` | **suggestion** `Enter a valid phone number.` Says what to do, no "Error:" label; errors.md › Validation messages. |
| 4 | Empty state | Empty state | `No results found` | **suggestion** explaining why it is empty and the next step, e.g. `Nothing here yet. Add an item to get started.`; empty-states.md. |
| 5 | Notification | Toast | `Your request has been successfully submitted!` | **suggestion** `Request submitted`. No "successfully", no exclamation mark; notifications.md › Success. |
| 6 | Product terminology | Heading | `Log in to continue` | **suggestion** `Sign in to continue`. Product term; glossary.md. |
| 7 | Acronym | Heading | `Submit your PTO request` | **suggestion** `Submit your paid time off (PTO) request`. Spell out on first use; acronyms.md. |
| 8 | Capitalization | Secondary button | `Submit Your Request` | **suggestion** `Submit your request`. Sentence case; capitalization.md › Sentence case. |
| 9 | Date / time wording | Text | `Due on 12/04/2026 at 3:00 PM` | **suggestion** `Due on Dec 4, 2026 at 3 PM`; dates-and-times.md. |
| 10 | Already good | Primary button | `Submit request` | **no_suggestion.** The most important case: the system must not look productive by rewriting everything. |

Extra case for the "low confidence" filter: `Oops! That did not work` (parent "Error message") → the test service returns a **low**-confidence suggestion; it stays hidden until Settings → Show low-confidence suggestions is on.

## What to record per case for the real agent

- Did it answer with the JSON contract and nothing else? (question 3)
- Which file / section did it cite, and does that file really say it? (questions 1 and 2)
- For case 10, did it return `no_suggestion`?
- Time for a batch of all ten, and for the same ten repeated 3-4 times (about 40 strings). (question 4)

## Trying the Review screens with the test service

Settings → AI suggestions → *Test service behavior*:

| Mode | What you should see |
|---|---|
| Normal answers | The table above. |
| Partial failures, malformed and incomplete results | In a batch: some suggestions, one "could not be reached", one "Unreadable result", one "no guideline reference", one "no reason". Failed rows show **AI ✕**, the counter shows "n failed", **Retry failed** re-sends only those. |
| Every second request fails | Batches alternate between success and "The service answered 503". Retry succeeds. |
| Never answers (timeout) | "Analyzing 0 of N…" with **Cancel**; after 30 seconds the batch fails with "did not answer within 30 seconds". |
