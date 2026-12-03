---
"@opencookie-dev/vanilla": patch
---

A page whose start rejects now applies a choice stored later on that page at once, or a decision a later read restores. The usual case is a decision store the site supplies whose `read()` rejects. What the decision does not permit is deleted, `opencookie:change` announces a change to the permitted purposes with `restored: false`, and a `data-oc-open-preferences` link opens the choices. A decision a late read restores is not sent to other tabs, and the next choice is compared against what it allowed. Until a later read succeeds, the page announces nothing. Before, none of this happened until the next page load. A built-in store reports a store it cannot read as invalid instead, and that is unchanged.
