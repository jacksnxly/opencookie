---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

In a region a region profile lists as opt-out, a choice made from a `subscribe` listener while the page publishes the region's default for the first time now ends the default. A withdrawal there is stored as an objection, as one made after the publication is; before, it answered `"not-applicable"` and the default kept running. After a Reject all or a withdrawal there, the default's own `broadcast` and `reconcile` calls no longer run, and after an Accept all only the grant reaches them; before, the default's calls ran after the choice.

A withdrawal on a page whose start could not read the stored decision now stores the objection in a listed region when the store holds no decision, because the next page load would apply the region's default. Before, it stored nothing, and the next page load ran the default.
