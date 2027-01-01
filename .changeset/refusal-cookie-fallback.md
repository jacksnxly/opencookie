---
"@opencookie-dev/vanilla": patch
---

On HTTPS, when a visitor's browser storage is full, OpenCookie may save a full refusal or withdrawal in a cookie named `__Host-opencookie-refusal.<encoded storage key>`, by default `__Host-opencookie-refusal.opencookie.consent`. If the URL names a port, the port follows `refusal`. Include it in your cookie list if you use the default browser storage. The cookie can last up to 400 days, even after a later choice. Local storage takes priority while it holds a choice. If that choice disappears, the refusal applies again. Failed acceptances and partial choices follow the existing save-failure rules.

The notice after a failed save now says that the next page may not know the choice, in English and both German texts. It is plain text with a small sign instead of a coloured block, and its button says "Try saving again" after a refusal too.
