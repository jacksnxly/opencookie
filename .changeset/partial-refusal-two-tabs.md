---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A save that turns off only some of the purposes this page had stored as granted is now kept at once when another tab saved a newer choice and your `broadcast` never answers during the page load. Before, it waited for `broadcast`, so the refused purposes came back on the next page load. A Reject all your `broadcast` makes itself in that situation is now stored too; before, it was dropped as `invalidated`.
