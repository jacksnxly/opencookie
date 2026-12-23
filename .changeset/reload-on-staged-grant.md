---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

An open tab no longer reloads while another tab is still saving a choice. A choice is stored in two steps, and the second waits for your `broadcast`. A tab that read the store in between could not take the choice over and reloaded, most often when `broadcast` took longer than half a second. It now keeps what it has and takes the choice over once it is stored.

`adoptStoredDecision()` answers `"unchanged"` in that case, where it answered `"unavailable"`. It still answers `"unavailable"`, and the page still reloads, when the choice being saved refuses something this tab permits, or when it follows a decision this tab has not read yet.
