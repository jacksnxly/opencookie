---
"@opencookie-dev/vanilla": patch
---

A client the site builds with an `initialRecord` now reloads the page when its first read settles to less than the record permitted. Mounted with `mountOpenCookie()`, it reloads if the read blocks a resource the starting record allowed; created in `createOpenCookieBrowserBinding()`'s `createClient`, it reloads if a script the binding started is affected. The reload runs once per browser session for each stored choice and set of purposes left out, recorded in `sessionStorage` under `opencookie.narrowed-start`. It does not run without `sessionStorage`, or in the middle of a choice made in the banner or the choices dialog. A page whose decision store rejects its read, as a store the site supplies can, now shows the launcher, not the banner, until a later read succeeds.
