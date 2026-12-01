---
"@opencookie-dev/vanilla": patch
---

`opencookie:change` no longer reports a purpose the visitor keeps as revoked while a new choice is stored, so a bridge does not stop and restart that vendor. A purpose the new choice drops, or whose dependency it drops, is still announced at once, and one it adds is announced once the choice is stored. If the choice is written but cannot be confirmed or signalled, a kept purpose is announced revoked then, and a newer choice made before the first one is stored can also announce it revoked, then permitted again. With `mountOpenCookie` and a client you create, purposes are announced as before.
