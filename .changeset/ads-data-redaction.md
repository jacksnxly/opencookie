---
"@opencookie-dev/core": minor
"@opencookie-dev/vanilla": minor
---

Google Consent Mode can now ask Google to redact ad click identifiers while `ad_storage` is denied. Pass `adsDataRedaction: true` to `createGoogleConsentModeBroadcaster`, or on `googleConsentMode` for `bootstrapOpenCookie` and `bootstrapOpenCookieFromHead`, and `gtag("set", "ads_data_redaction", true)` follows the denied default. If that call fails, updates stay refused and the bootstrap stops. The option is off by default, so nothing new is sent unless you ask for it, and `command` must then also accept the set call, as `gtag` does. `GoogleConsentModeBroadcasterOptions` and `VanillaGoogleConsentModeOptions` are now type aliases, so an `interface … extends` of either must become an intersection type.
