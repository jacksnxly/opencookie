---
"@opencookie-dev/vanilla": patch
---

The notice after a failed save no longer says that previously saved choices remain in effect. Most failed saves also remove the earlier choice, so the notice now says that the site may ask again on the next visit. A site that passes its own `persistenceFailure` text should check it for the same claim.
