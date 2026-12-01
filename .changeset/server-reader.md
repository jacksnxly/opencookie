---
"@opencookie-dev/core": minor
---

Add `@opencookie-dev/core/server` with `createConsentCookieReader`, so a server can read the decision a visitor's browser stored in its consent cookie from the request's Cookie header and leave out what the visitor has not permitted. The reader applies the browser's rules. It checks the installed policy file once, when you create it. It counts only one confirmed decision made under that policy, and an exact `Sec-GPC: 1` removes the purposes you name. A first visit, an unconfirmed choice, a duplicate, unreadable or other-policy cookie, and an expired or withdrawn decision all permit nothing. The entry has no runtime dependencies and uses no Node.js API.
