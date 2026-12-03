---
"@opencookie-dev/vanilla": patch
---

A page whose decision store, supplied by the site, rejects its `read()` as the page loads now applies a choice stored later on that page at once, or a decision a later read restores. What the decision does not permit is deleted, `opencookie:change` announces a change to the permitted purposes with `restored: false`, and a `data-oc-open-preferences` link opens the choices. Until a later read succeeds, the page announces nothing, and a decision that read restores is not sent to other tabs. Before, none of this happened until the next page load. The built-in stores are unaffected: they report an unreadable store as invalid, and their start resolves.
