---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

In a region a site lists as opt-out, an objection already stored now stays stored when a later refusal cannot be saved, for example because the browser's storage is full. Before, the failed save cleared it, and the next page load permitted the region's default again. A second refusal made before the first one has failed is now stored as well; before, it was answered as `unchanged` with nothing stored.
