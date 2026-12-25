---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

`createGoogleConsentModeBroadcaster`, and with it the `googleConsentMode` option of the vanilla bootstrap, now refuses a `mode` other than `basic` or `advanced` with a TypeError, after sending the all-denied default. Before, a mistyped mode was kept without a word. The drop-in script already refused one.
