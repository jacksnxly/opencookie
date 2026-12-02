---
"@opencookie-dev/vanilla": minor
---

`bootstrapOpenCookie` and `bootstrapOpenCookieFromHead` take `regionProfile`, and the drop-in reads `data-oc-opt-out-regions` (regions separated by whitespace) and `data-oc-region` (the visitor's region from the site's server). While a listed region's opt-out default applies, the bar does not open, and the launcher or a page's own `data-oc-open-preferences` entry opens the settings, which show the named purposes on and offer Reject all. Saving the settings with no change stores nothing and the default stays; saving after a change stores the switches as shown. Any objection is an ordinary stored decision and wins. Without a listed region the banner behaves as before.
