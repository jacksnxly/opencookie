---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refusal that cannot be saved no longer leaves an earlier acceptance behind when that acceptance is still being written. With a store of your own that answers slowly, its write could land after the refusal had cleared the store, and the next page then permitted what the visitor had refused. Such a write is now cleared as soon as it ends, and the refusal does not wait for it. The built-in browser storage writes at once and was not affected by this.

In a region you list as opt-out, a late choice that denies one of the purposes that are on by default there stays, as before: clearing it would permit that purpose on the next page.
