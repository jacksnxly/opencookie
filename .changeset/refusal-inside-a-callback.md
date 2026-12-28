---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A site's own `broadcast` or `reconcile` callback that refuses while it applies a choice no longer leaves the page without an answer. When the stored choice had changed in the meantime, because another tab saved one or because the page was cleaning up after a failed save, the choice and the refusal waited for each other. Neither was answered, and a later "Accept all" on that page had no effect until a reload. The refusal is now saved over what the store holds.
