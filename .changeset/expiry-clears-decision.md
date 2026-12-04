---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A stored decision the browser runtime reads as expired is now removed from the store when it refuses no purpose, just after the expiry steps when a page is open and otherwise when the next page runs, so a server that reads the same cookie stops permitting at that point and the next load starts as a first visit. The page keeps showing the expiry and asks again. A decision that refuses any purpose stays stored, on every page, so a later page in a region the site's region profile lists as opt-out still reads the refusal and asks again. Any decision stays stored in such a region, and a withdrawal or a choice still being saved is never removed.

`adoptStoredDecision()` now answers `"unchanged"` for an empty store when the tab holds no stored decision, or only one it read as expired, where it answered `"unavailable"`.
