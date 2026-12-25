---
"opencookie": patch
---

`opencookie findings storage` now reads a snapshot that holds an empty key, which browsers allow. It lists that key as `local:` or `session:`. Before, the command refused the whole snapshot and listed none of its keys.
