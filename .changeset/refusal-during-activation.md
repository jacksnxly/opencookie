---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

With a store that answers slowly, a refusal or withdrawal made while an acceptance was being stored could still let that acceptance switch on until the refusal itself was stored. The page now stays blocked from the refusal on. The built-in stores answer at once and were not affected.
