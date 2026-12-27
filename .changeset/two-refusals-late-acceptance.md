---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

An acceptance no longer stays stored when the visitor refuses twice in a row while a slow store of your own is still answering. This needed an earlier refusal that could not be saved. The acceptance was then stored after the first new refusal, the second one did not know of it, and the next page permitted what the visitor had refused. The built-in browser storage answers at once and was not affected by this.
