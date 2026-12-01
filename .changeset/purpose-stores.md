---
"@opencookie-dev/vanilla": minor
---

`purposeStores` declares the cookies and Web Storage entries a vendor writes when the site starts it from its own code, keyed by purpose, such as `purposeStores: { analytics: ["cookie:ph_*_posthog", "local:ph_*_posthog"] }`. `bootstrapOpenCookie()`, `bootstrapOpenCookieFromHead()`, `mountOpenCookie()` and the browser binding's `mount()` take it. Whenever a purpose is not permitted, on a page load or when the visitor turns it off, OpenCookie deletes its stores where script can reach them, before `opencookie:change` reports the change, and an unknown purpose, an empty list or a malformed token is refused before anything mounts. A name that could match OpenCookie's own stored decision, one that starts with `opencookie` or matches the bootstrap's `storageKey`, is refused too. A store name in `purposeStores` or `data-oc-stores` may now contain `*` anywhere after its first character, and each `*` matches any run of characters.
