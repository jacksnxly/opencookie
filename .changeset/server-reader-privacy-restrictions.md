---
"@opencookie-dev/core": patch
---

The server consent cookie reader takes the browser's `privacyRestrictions` with each read, so both restrict the same purposes. Pass the set the browser is given as `privacyRestrictions` in the options of `read`. It only restricts, and a malformed set throws a `TypeError`. It cannot be combined with the reader's `globalPrivacyControl`. A reader with a `regionProfile` can take `privacyRestrictions` with each read instead of `globalPrivacyControl`, and it then ignores `Sec-GPC`.
