---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A `broadcast` or `reconcile` that fails on a refusal is called again. The refusal was saved and reported as `degraded`, but the callback never heard it again before the next page load, so a tracker that only this callback stops could keep running. The next `refresh()` now repeats the refusal to the callback that failed, and rejects if it fails again. A second refusal repeats it as well and waits for the callback, unless a repeat is already under way. It saves nothing, sends no second receipt and still answers `unchanged`. Neither waits for an acceptance that is still being applied. An acceptance made during the repeat starts once the callback has answered.
