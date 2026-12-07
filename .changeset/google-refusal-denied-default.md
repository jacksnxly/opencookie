---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

A refused Google Consent Mode setup now sends the all-denied default before it throws. The drop-in does so through the page's `gtag` when a mode is invalid, a resource mapping or ads data redaction is given without a mode, or a mapping names an invalid identifier. Core auto's `establishAutoGoogleConsentDefaults` and `create` do so through the input's `command`. Google treats a consent type that was never set as granted, so a Google tag the site loads itself no longer runs as if consented while the setup is broken. Nothing is sent when the page has no `gtag` and the drop-in has no mode, when a `command` or `create`'s `google` option is defined by a getter, or when the `command` is one `establishAutoGoogleConsentDefaults` returned, whose default has already gone out.
