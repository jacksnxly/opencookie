---
"@opencookie-dev/vanilla": minor
---

When the drop-in has a Google Consent Mode mode (`data-oc-google-consent-mode`) and the page has no `gtag` function, it now defines Google's standard one (`window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);}`), queues the all-denied default through it and starts, where it used to refuse and send nothing. A Google tag or Tag Manager container loaded afterwards that reads `window.dataLayer` finds the default first, and a site's own snippet that keeps `window.dataLayer = window.dataLayer || []` keeps the same queue. A site that renames its data layer defines its own `gtag` for it before the drop-in, as before. A refusal with a mode set sends the default through the stub too. Without a mode the drop-in defines nothing, and a page's own `gtag` is used as before.
