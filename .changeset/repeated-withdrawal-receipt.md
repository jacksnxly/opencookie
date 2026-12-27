---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A withdrawal that repeats an earlier one now sends its receipt when it is stored as a new decision, because another tab had stored a different choice in between. Before, the decision was saved but the receipt callback did not hear of it.
