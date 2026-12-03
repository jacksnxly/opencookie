---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

When a decision expires, or the page adopts a narrower decision that another tab stored, and re-blocking a declared resource fails, as when a declared cookie cannot be deleted, the client now broadcasts the blocked state anyway. Before, Google Consent Mode's denied update and the `broadcast` callback were held back until the cleanup succeeded, so Google tags kept the granted signals while nothing was permitted. `refresh()` and `adoptStoredDecision()` still reject with the cleanup's failure, also when the broadcast fails too, and a later `refresh()` retries only the steps that failed.
