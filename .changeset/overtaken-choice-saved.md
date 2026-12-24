---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

With a store that answers slowly, several quick choices in a row now always count as the last one, also on the next page load. Before, a refusal repeated while an acceptance was still being written could be undone by a reload, a choice that repeated an earlier one could lose to the one in between, and an acceptance right after a refusal could end unsaved.
