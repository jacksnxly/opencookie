---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refusal is no longer lost when another tab is loading at the same moment. That tab can still read the old choice and write it back over the refusal; the page that saved the refusal then took the old choice over and allowed the refused purposes again. Now it puts the refusal back. This works while that page stays open and listens for other tabs, as `bootstrapOpenCookie` and the drop-in do.
