---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A page now stops permitting a purpose as soon as the visitor saves a choice that turns it off while keeping others. Before, with a store that takes time to answer, the page kept permitting it until the choice was stored. Rejecting everything already did this. A second change made while the first is still being saved waits for it. The `opencookie:change` event names the purpose at once, and what its vendor stored is deleted then. The `broadcast` and `reconcile` callbacks still hear a new choice after it is stored, and a script or frame that already runs ends then too.
