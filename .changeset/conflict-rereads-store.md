---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A choice made in a tab after another tab changed the stored decision used to leave that tab permitting nothing. When another tab's write changes the stored decision before a choice made in this tab is written, the tab reads the stored decision again. It keeps permitting what its last decision, the stored decision and the choice all grant. It starts nothing new before its own write is read back, and stops what the stored decision refuses, so `purposeStores` keeps a vendor's storage while the stored decision still grants the purpose. When it cannot read the stored decision, or finds none, it keeps nothing, as before. A retry of the choice follows the same rule.
