---
"@opencookie-dev/vanilla": patch
---

While a changed choice is pending, `purposeStores` now deletes what a purpose wrote before `opencookie:change` announces it revoked when nothing permits it any more: the browser lost the write, the choice could not be confirmed or signalled, or the choice drops a purpose it requires. Before, it kept them while the choice stayed pending. With `mountOpenCookie` and a client you create, only a lost write is handled this way.
