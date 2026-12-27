---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A choice that was saved and took effect now sends its receipt also when the visitor replaces it before its last steps have run, for example with a second choice right after the first. Until now the receipt callback never heard of the first one. The newer choice does not wait for that receipt, so a receipt callback that fails there is not reported in the first choice's answer. A choice that is replaced before it takes effect, or that the site refuses from the choice's own callback, sends none, as before.
