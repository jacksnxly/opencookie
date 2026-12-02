---
"@opencookie-dev/nuxt": patch
---

Nuxt 4.7 and later no longer warn `NUXT_B2013` when they build a site that uses the module: its plugin now hands `defineNuxtPlugin` a function, which Nuxt can read at build time. The plugin runs as before.
