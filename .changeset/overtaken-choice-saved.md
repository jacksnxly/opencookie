---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

With a store that answers slowly, quick choices in a row now count as the last one in many more orders, also on the next page load. Before, a refusal or withdrawal made while an acceptance was still being written could be undone by a reload, a choice that repeated an earlier one could lose to the one in between, and an acceptance right after a refusal could end unsaved. The built-in stores answer at once and were not affected.
