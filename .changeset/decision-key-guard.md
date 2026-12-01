---
"@opencookie-dev/vanilla": patch
---

Declared storage can no longer delete OpenCookie's own decision. `purposeStores` and `data-oc-stores` refuse a name or pattern that targets it, including the `__Host-` and `__Secure-` cookie names, and every cleanup keeps those names, the bootstrap's `storageKey` and the drop-in's `data-oc-storage-key`, whatever pattern matches them. Broad vendor patterns such as `cookie:_*` keep working.
