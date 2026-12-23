---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

An open tab no longer reloads while another tab is still saving a choice. A choice is stored in two steps, and the second waits for your `broadcast`. A tab that read the store in between could not take the choice over and reloaded, most often when `broadcast` took longer than half a second. It now keeps what it has, looks again every half second, and takes the choice over once it is stored.

`adoptStoredDecision()` answers `"unchanged"` in that case, where it answered `"unavailable"`. It still answers `"unavailable"`, and the page still reloads, when this tab permits something the choice being saved does not permit here, for example because it was made under a policy version this tab does not know, when this tab's own decision has ended by then, or when the choice follows a decision this tab has not read yet.
