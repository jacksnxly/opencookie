---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

An acceptance made while a refusal is still blocking another tab's grant now reaches `reconcile`, and `pendingGrant` clears. Before, the page reported the acceptance as confirmed, but a site that starts its services from `reconcile` left them off until the next choice or page load.
