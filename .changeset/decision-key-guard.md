---
"@opencookie-dev/vanilla": patch
---

Declared storage can no longer delete OpenCookie's own decision under a name OpenCookie knows. `purposeStores` and `data-oc-stores` refuse a name or pattern that could match one starting with `opencookie`, including the `__Host-` and `__Secure-` cookie names, and every cleanup keeps those names, the bootstrap's `storageKey`, the drop-in's `data-oc-storage-key` and the browser binding's Web Storage keys, whatever pattern matches them. OpenCookie cannot see where a `store` passed to the bootstrap or a client passed to `mountOpenCookie()` keeps the decision, nor a decision cookie under another name, so never declare those. Broad vendor patterns such as `cookie:_*` keep working.
