---
"opencookie": patch
---

`opencookie findings` no longer mixes up two storage names. A key found in both local and session storage was listed once, for the store seen first, and so were two keys that differ only after a `?` or `#`. A decision about one of them also covered the other. Import your storage snapshot again to list a name that was missed. The operator console now records a decision for exactly the name it shows, also when a storage key contains a line break.
