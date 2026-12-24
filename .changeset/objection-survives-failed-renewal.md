---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

In a region a site lists as opt-out, an objection already stored now stays stored when a later refusal cannot be saved, for example because the browser's storage is full. Before, the failed save cleared it, and the next page load permitted the region's default again. That includes a choice that allows only some of the purposes the region's default allows. A refusal or withdrawal repeated after, or while, the first one fails is now stored as well; before, it could be answered as `unchanged` with nothing stored.
