---
"@opencookie-dev/vanilla": patch
---

While a decision is being applied, `purposeStores` keeps a purpose's storage as long as the stored decision grants the purpose and every purpose it requires: a decision the page restores as it loads, or a choice made on the page once its write was read back. When such a choice cannot be confirmed or signalled, `opencookie:change` reports the purpose revoked, but its storage stays, because the stored choice still grants it and the next page load applies it. The storage of a purpose that a privacy signal restricts is never kept. When a choice made on the page leaves a purpose without one it requires, or the browser loses the choice's write so that nothing is permitted, the purpose's storage is deleted before `opencookie:change` reports it revoked. It is deleted too when another tab changed the stored decision first, so that the choice is not written: the tab cannot tell what the other tab stored, and the vendor starts over with a new identifier.
