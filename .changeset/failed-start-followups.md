---
"@opencookie-dev/vanilla": patch
---

A page whose client starts from an `initialRecord` now deletes the storage of the purposes its first read leaves out, and a hand-built page mounted with `mountOpenCookie()` reloads once if that read blocks a resource the starting record allowed. The binding's runtime reloads if a script it started is affected. The page judges the read on what it settles to, never reloads in the middle of a choice made in the banner or the choices dialog, and reloads once per browser session for the same stored choice and purposes left out; without `sessionStorage` it does not reload. A page that could not read its stored choice now shows the launcher, never the banner, until a later read succeeds, and the choices open only when the visitor opens them.
