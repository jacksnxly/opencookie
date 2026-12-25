---
"opencookie": patch
---

`opencookie evidence ingest` now reports a conflict when a receipt comes back under a stored idempotency key with other decisions. Before, it was counted as a duplicate and skipped, although a difference in any other field was refused.
