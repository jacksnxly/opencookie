---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

`reconcile` no longer hears an acceptance before it counts. When a callback was still busy with a refusal and the visitor accepted again, the end of that callback passed the new acceptance to `reconcile` at once, although it was still being saved. A tracker could start early, also for an acceptance that then failed to save. `reconcile` now hears it only from the acceptance's own steps, once the stored choice has been read back. Until then a `reconcile` that ends late hears what still counts, usually nothing. An acceptance that failed or was replaced while a repeated `broadcast` was still running no longer reaches `reconcile` either.
