---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A visitor who turns a purpose off while another tab is loading keeps that choice. The loading tab stages or writes back the older choice for a moment, and the new one then ended as not saved, so the next page load permitted the purpose again. The choice is now saved over that older copy, also when the copy lands while the choice's own `broadcast` runs. This covers choices that only keep purposes the older one granted; one that adds a purpose still ends as not saved when another tab changed the store meanwhile.
