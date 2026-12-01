---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": minor
---

Google Consent Mode can now ask Google to redact ad click identifiers while `ad_storage` is denied. Pass `adsDataRedaction: true` to `createGoogleConsentModeBroadcaster`, or on `googleConsentMode` for `bootstrapOpenCookie` and `bootstrapOpenCookieFromHead`, and `gtag("set", "ads_data_redaction", true)` follows the denied default. If that call fails, updates stay refused and the bootstrap stops. The option is off by default, so nothing new is sent unless you ask for it, and `command` must then also accept the set call, as `gtag` does: core types those options as the new `GoogleConsentModeRedactingBroadcasterOptions` interface, beside `GoogleConsentModeBroadcasterOptions`. `VanillaGoogleConsentModeOptions` is now a type rather than an interface, so code that extends it with `interface … extends` uses an intersection instead.
