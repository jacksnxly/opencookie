---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A stored refusal now stays stored on a page outside the regions a site lists as opt-out when a newer refusal cannot be saved there, for example because the browser's storage is full and the policy has changed since. Before, the failed save cleared it, and a later page in a listed region permitted that region's default again. When there was nothing to clear, the result of such a failed refusal no longer names `denial-clear-failed`.
