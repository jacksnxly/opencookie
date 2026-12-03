---
"@opencookie-dev/vanilla": patch
---

The `destroy()` of what `bootstrapOpenCookie`, `bootstrapOpenCookieFromHead` or the browser binding's `mount()` returns no longer deletes the storage an allowed resource declares in `data-oc-stores`. It still removes the scripts and frames that runtime started, and it deletes only what the visitor's current decision does not allow. A runtime destroyed after a newer mount started no longer removes the script the newer mount started, so in React's development StrictMode a granted vendor's script loads once and keeps its storage. `createBlockedScriptController()`'s `stop()` and `cleanup()` now remove only the scripts that controller inserted.
