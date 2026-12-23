---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A saved refusal no longer gets lost when another tab is loading at the same moment. That tab can still read the old choice and write it back over the refusal; the page that saved the refusal then took the old choice over and allowed the refused purposes again. Now that page puts its refusal back, as often as the old choice lands on it. This needs that page to stay open and to listen for other tabs, as `bootstrapOpenCookie` and the drop-in do.
