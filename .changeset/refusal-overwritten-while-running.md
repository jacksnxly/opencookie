---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refusal, or a choice that turns something off, is no longer lost when another tab that is loading writes the older choice back while this tab still runs its `broadcast`, `reconcile` or `receipt`. The tab puts its own choice back instead of reloading into the older one. A refusal made while the first acceptance was still being saved is put back too. A choice the visitor made later in the other tab still wins.
