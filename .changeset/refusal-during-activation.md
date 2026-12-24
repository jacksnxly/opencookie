---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

With a store that answers slowly, a refusal or withdrawal made while an acceptance was being stored could be followed by a moment in which `getSnapshot()` still permitted the accepted purposes, until the refusal itself was stored. The state now permits nothing from the refusal on. The page's own blocked scripts did not start in that moment, and the built-in stores answer at once and were not affected.
