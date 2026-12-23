---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A page whose first read of the stored choice failed no longer announces the old purposes after the visitor refuses them. When a later read had found the older choice and its `reconcile` had not answered yet, a refusal and opening the settings in the same turn sent `opencookie:change` with the old purposes first, and `mountOpenCookie()` then reloaded the page. The refusal is now the only change such a page reports.
