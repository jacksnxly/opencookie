---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

The banner's Retry button, and `retryPendingGrant()`, now try once more when they are used while the failing save is still ending. Before, such a press only shared the result of the failed save, so the visitor had to press again. A choice repeated while a stored one is being restored gets the same second try. Each press tries at most once more, and nothing is permitted before the choice is stored and read back.
