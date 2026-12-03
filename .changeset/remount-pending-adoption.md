---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A browser binding mounted again after its client read while no mount existed no longer waits for the site's `broadcast` and `reconcile` before it shows anything. A stored grant it restores now waits for its broadcast as a grant restored on page load does: the mount shows at once, nothing the grant permits starts until the broadcast settles, and the storage the grant permits is kept meanwhile. If the broadcast fails, nothing the grant permits starts, as on a page load, and the mount's `ready` resolves. Before, the mount showed nothing while the site's `broadcast` was pending, never showed when it did not settle, and its `ready` rejected when it failed.

`adoptStoredDecision()` now resolves `"adopted"` once the adopted state is shown, without waiting for the site's ports. A grant that permits something new is installed as a pending grant and activates after its broadcast without writing. One that cannot activate, because another tab stored something newer or it expired first, settles to what the store holds, still without writing. A narrower decision no longer rejects when re-blocking a declared resource fails: the failed step is kept, and the next `refresh()` retries it and rejects with that failure while it still fails.
