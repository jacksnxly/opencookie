---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": minor
---

A site can now ask for Consent Mode ads data redaction from the drop-in, with `data-oc-google-ads-data-redaction="true"`, or by passing `adsDataRedaction: true` on core auto's Google input. Google then receives `gtag("set", "ads_data_redaction", true)` right after the denied default. The call stays off unless the site asks for it, and if it fails the defaults are not established. If the rest of the Google setup is valid, any value other than `"true"`, `"false"` or a blank one stops the drop-in after it sends the denied default.
