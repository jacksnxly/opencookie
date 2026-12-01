---
"@opencookie-dev/vanilla": patch
---

`opencookie:change` no longer reports a purpose the visitor keeps as revoked while a new choice is stored, so a bridge does not stop and restart that vendor. A purpose the new choice drops, or whose dependency it drops, is still announced at once, and one it adds is announced once the choice is stored. If storing or signalling the choice fails, a kept purpose is announced revoked then. With `mountOpenCookie` and a client you create, purposes are announced as before.
