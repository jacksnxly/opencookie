---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refusal is now saved over a choice from another tab that this tab has not heard of yet. Until now such a "Reject all", withdrawal or empty save was not saved, and the page then took the other tab's choice over and allowed the refused purposes again. The refusal is stored as the next revision of that choice, and its receipt names that revision. A refusal that cannot read what is stored is still shown as not saved.
