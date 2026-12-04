---
"@opencookie-dev/vanilla": patch
---

A page whose client starts from an `initialRecord` now stops what that record started when its first read permits less: the page handles the narrowing as a stored decision that revoked those purposes, once per browser session for the same pair of records, and does nothing where `sessionStorage` is unavailable. A page that could not read its stored choice now shows the launcher, never the banner, until a later read succeeds.
