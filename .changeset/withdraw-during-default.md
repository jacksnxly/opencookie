---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

In a region a region profile lists as opt-out, a choice made from a `subscribe` listener while the page publishes the region's default for the first time now ends the default. A withdrawal there is stored as an objection, as one made after the publication is; before, it answered `"not-applicable"` and the default kept running. Once any choice has ended the default, its own `broadcast` and `reconcile` calls that have not run yet, there or while its `broadcast` call is still pending, no longer run: after a Reject all or a withdrawal none of the default reaches them, and after an Accept all only the grant does. Before, they ran after the choice.

A withdrawal on a page whose start could not read the stored decision now stores the objection in a listed region when the store holds no decision, because the next page load would apply the region's default. Before, it stored nothing, and the next page load ran the default.

A call the runtime rejects while a page shows a region's default, such as a save that names a purpose the policy does not have, now ends the default as any attempted choice does: the page permits what it permits without a profile, and `broadcast` and `reconcile` receive that. Before, the page kept the default.
