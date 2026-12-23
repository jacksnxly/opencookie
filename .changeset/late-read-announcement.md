---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refusal made after a failed first read is no longer lost to a reload. A page whose client starts from an `initialRecord` reloaded when its later read settled to less, also while the visitor's refusal was still being written or could not be saved, so with a slow store the next load could permit the old purposes again. Such a page now reloads once, after the refusal is stored.

On any page whose first read failed, a refusal is also the only change it reports. When a later read had found the older choice and its `reconcile` had not answered yet, a refusal and opening the settings in the same turn sent `opencookie:change` with the old purposes first. While such a refusal is being applied, the client's snapshot reports `grantActivation: "pending"` without a `pendingGrant`, as it already did for a choice made during the start.
