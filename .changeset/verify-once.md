---
"@opencookie-dev/core": patch
---

A reader made by `createConsentCookieReader` checks the installed policy and its `policyHistory` once, when it is created. A read no longer defines the policy again or re-derives its digests. On one laptop, 1,000 reads of a decision under a 100-purpose policy took 7.6 ms each before this change and 0.9 ms after.
