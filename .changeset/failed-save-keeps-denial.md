---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

In a region you list as opt-out, a choice that cannot be saved, for example because the browser's storage is full, no longer brings back a purpose that both it and the choice before it had turned off. Before, the older choice could be cleared, and the next page then permitted the region's default: a visitor who had saved only "comfort" and then only "marketing" got analytics. The older choice now stays, and what it allowed stays allowed on the next page, until a choice can be saved. A new choice that was stored although the store reported a failure is no longer cleared either when it turned off a purpose of that default: the next page applies it. The one-line drop-in has a single purpose and was not affected.
