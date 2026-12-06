---
"@opencookie-dev/core": patch
---

A reader made by `createConsentCookieReader` checks the installed policy and its `policyHistory` once, when it is created. A read no longer defines the policy again or re-derives its digests.
