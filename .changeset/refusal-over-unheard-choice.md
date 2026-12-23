---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refusal is now saved over a choice from another tab that this tab has not heard of yet. Until now such a "Reject all", withdrawal or empty save was not saved, and the page then took the other tab's choice over and allowed the refused purposes again. The refusal is stored as the next revision of that choice, and its receipt names that revision. A refusal that cannot read what is stored is still shown as not saved.

This also holds when the tab already shows a refusal, or no choice yet, while another tab has stored or is saving an acceptance. A choice that keeps something on is still never written over a decision the tab has not seen.
