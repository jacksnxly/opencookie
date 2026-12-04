---
"@opencookie-dev/vanilla": patch
---

A page that builds its own client with an `initialRecord` and mounts it with `mountOpenCookie()` now reloads once when its first read, at the start or late after a failed start, blocks a resource that record allowed. It reloads at most once per browser session for the same pair of starting record and stored choice, kept in `sessionStorage` under `opencookie.narrowed-start`, and not at all where `sessionStorage` is unavailable. A page that could not read its stored choice now shows the launcher, or the page's own entry point under `launcher: false`, and never the banner, until a later read succeeds.
