---
"@opencookie-dev/vanilla": patch
---

The consent bar no longer flashes for a returning visitor when your `broadcast` is asynchronous. While the page announces the confirmed choice it loaded, it draws nothing for up to half a second. If the announcement takes longer or fails, the bar shows as before, and opening the settings ends the wait at once.
