---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

In a region you list as opt-out, a refusal that cannot be saved, for example because the browser's storage is full, no longer brings back a purpose the visitor had already turned off. Before, it could clear the older choice, and the next page then permitted the region's default: a visitor who had saved only "comfort" got analytics again. The older choice now stays. It is cleared when it denies nothing of that default, or when it allows more than the default does under Global Privacy Control and the default brings back nothing it denied. A purpose it allowed then stays allowed on the next page, until a refusal can be saved. The same goes for a choice that was still being saved when the visitor refused: the next page finishes saving it and sends its receipt.
