---
"@opencookie-dev/vanilla": patch
---

A bootstrap given a `storageKey` with spaces around it now notices other tabs' decisions, a withdrawal included. It stored its decision under the trimmed key but read other tabs' under the key as given.
