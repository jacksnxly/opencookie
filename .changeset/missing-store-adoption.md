---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A choice that found the store emptied while an earlier save on the page was still unsettled, by that save's failed cleanup or by another tab, applied the page's own last decision as if it were stored. For example, when a decision restored at load could not be saved again, Accept all was chosen twice before the first save finished, and both saves failed, the page permitted every purpose and reported its save status as `confirmed`, with nothing stored. Now such a choice keeps what the page already permitted and the save status it showed. Accept all is saved as a new choice, and its purposes run only after the save is stored and read back. If that save fails too, nothing new is permitted. An emptied store also never starts a purpose the page had already stopped, including one an opt-out region allows while no decision is stored.
