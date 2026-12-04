---
"@opencookie-dev/vanilla": patch
---

A client the site builds with an `initialRecord` now reloads the page, or calls the hook that handles a stored decision, when its first read settles to less than the record permitted. `mountOpenCookie()` reloads if the read blocks a resource the starting record allowed; the binding's runtime reloads if a script it started is affected. The reload runs once per browser session for the same stored choice and purposes left out, recorded in `sessionStorage` under `opencookie.narrowed-start`, and does not run without `sessionStorage`. A page that could not read its stored choice now shows the launcher, never the banner or the choices, until a later read succeeds.
