---
"@opencookie-dev/vanilla": patch
---

`bootstrapOpenCookie()` and `bootstrapOpenCookieFromHead()` now send the denied Google Consent Mode default before they check anything else. Before, a start that was refused, for example because of a blank policy version or an invalid mapping, could end with an error and no default, and Google applies no restriction to a signal nobody has set.
