---
"@opencookie-dev/vanilla": patch
---

A page whose decision store could not read the stored decision as it loaded now applies a choice stored later on that page at once. What the choice does not permit is deleted, `opencookie:change` announces a change to the permitted purposes with `restored: false`, and a `data-oc-open-preferences` link opens the choices. Before, none of this happened until the next page load.
