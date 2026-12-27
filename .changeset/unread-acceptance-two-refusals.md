---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

An acceptance that a store of your own had saved but could not read back no longer stays stored when the visitor refuses twice in a row. As in the case with a slow store, this needed an earlier refusal that could not be saved: the page took the acceptance for not stored, the second refusal did not look for it, and the next page permitted what the visitor had refused. The built-in browser storage answers at once and was not affected by this.
