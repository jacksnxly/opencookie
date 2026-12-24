---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

With a store that answers slowly, a refusal or withdrawal made while an acceptance was being stored could be followed by a moment in which `getSnapshot()` still permitted the accepted purposes, until the refusal itself was stored. That acceptance now permits nothing once the refusal waits for it. A refusal made while an earlier refusal is still being stored can still be followed by such a moment. The built-in stores answer at once and were not affected.
