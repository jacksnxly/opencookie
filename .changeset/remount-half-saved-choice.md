---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A browser binding destroyed in the same turn it was mounted, then mounted again, now takes over a choice whose save was never confirmed, as a page load does: the grant waits for the broadcast port and is then saved. Before, the banner asked again, a choice made there was not saved, and the next page load completed the earlier, unconfirmed choice instead. A stored choice from a policy version the client has no history for is held without permitting anything, so a new choice made there saves over it, and a destroy of that mount deletes the declared storage it does not allow, as after a page load. In core, `adoptStoredDecision` does this only while the client's start could not read the store, no later read has succeeded, and no choice has been made on that client, before or after its start; otherwise it still leaves another tab's unconfirmed choice to that tab.
