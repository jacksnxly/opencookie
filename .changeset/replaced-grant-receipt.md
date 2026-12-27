---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A choice that was saved and took effect now sends its receipt also when the visitor replaces it before its last steps have run, for example with a second choice right after the first. Until now the receipt callback never heard of the first one. What the first choice allowed is still stopped before its receipt goes out, and a choice that is replaced before it takes effect sends none, as before.
