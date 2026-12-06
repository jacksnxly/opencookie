---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

`createGoogleConsentModeBroadcaster` now sends the all-denied Consent Mode default through its `command` before it refuses its options: an `adsDataRedaction` that is not a boolean, or a `waitForUpdateMs` that is not a positive integer or is set in basic mode, the default. It then throws the same error as before. Only the default goes out, never the wait time or the ads data redaction setting, and only through a `command` function the options hold as their own plain property: one that is inherited, as a class method is, or defined by a getter gets nothing, as does a `command` that is not a function. Vanilla's `bootstrapOpenCookie` and `bootstrapOpenCookieFromHead` pass these refusals on, so their `googleConsentMode` option now sends the default first too. Core auto's `establishAutoGoogleConsentDefaults` and `create` still send exactly one default for such a refusal, and nothing through a command `establishAutoGoogleConsentDefaults` returned.
