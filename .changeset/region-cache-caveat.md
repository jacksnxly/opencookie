---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

The region profile documentation now says that a page or response carrying the visitor's region must stay out of shared caches, or vary its cache key by region, because a cached page gives the region it was rendered for to every visitor it is served to. It also says that a cookie decision store used with a region profile needs a `maxAgeSeconds`: without one the decision is a session cookie, which the browser deletes when its session ends, so in a listed region the next visit reads as a first visit.
