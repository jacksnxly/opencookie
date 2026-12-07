---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": minor
---

A withdrawal or a save made on a page whose start could not read the stored decision is now saved. Each reads the store first. A withdrawal withdraws the choice the next page load would apply, a choice another page left half-saved included; when that choice grants nothing, a refusal or no choice at all, it stores nothing. A save stores what the visitor turned off over that choice and keeps off each purpose the choice does not grant, because the visitor chose without seeing it; with no choice stored, or only one past its expiry, the save is stored as chosen. Before, the withdrawal changed nothing and the save was not stored, so the next page load applied the earlier choice, an Accept all included. Accept all on such a page still never overwrites a stored decision it could not read.

After such a save, the banner names the purposes it kept off in an alert, with Settings to turn them on and Close to leave them off. Its text is the new optional copy text `keptOff`, in English and in both German copies. A site's own copy without it shows the English text, so copies written before it still load. `VANILLA_COPY_EN`, `VANILLA_COPY_DE` and `VANILLA_COPY_DE_DU` are now typed `Required<VanillaOpenCookieCopy>`.
