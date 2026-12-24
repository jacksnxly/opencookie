---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

In a region a site lists as opt-out, an objection already stored now stays stored when a later refusal cannot be saved, for example because the browser's storage is full. Before, the failed save cleared it, and the next page load permitted the region's default again. That includes a choice that allows only some of the purposes the region's default allows. A refusal or withdrawal repeated after, or while, the first one fails is now stored as well; before, it could be answered as `unchanged` with nothing stored.

In every region, a refusal whose write the store loses once is now written again instead of ending as `degraded`. A refusal that is found stored no longer looks failed, so the drop-in's notice that the choice could not be saved goes away, and a withdrawal repeated after a failed one sends its confirmed receipt. A refusal repeated while an older acceptance is back in the store is stored again, and an acceptance made right after two refusals is no longer lost to the second one.
