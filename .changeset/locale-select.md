---
"@opencookie-dev/vanilla": minor
---

The banner can now speak every language a site writes copy for. `copy` on `bootstrapOpenCookie`, `bootstrapOpenCookieFromHead`, `mountOpenCookie` and the browser binding's `mount()` also takes a list of complete copies, and the banner shows the one for the page's `<html lang>`, read once when OpenCookie starts: the copy for that tag ignoring case, else for the tag without its last subtag down to its primary language, so `de-AT` shows `de`, else the first copy. The purpose texts from the policy's `translations` follow the copy shown, and with such a policy each decision records the language of that copy. A list is refused before anything is shown when it is empty, a copy leaves out or blanks a text, a `lang` is not a language tag, or two copies share a language. One copy works as before, with English for what it leaves out. The English copy is now exported as `VANILLA_COPY_EN`.
