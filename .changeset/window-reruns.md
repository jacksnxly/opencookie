---
"opencookie": patch
---

Keep Astro styles on client navigation and respect manual template changes on reruns. An interrupted first run can be finished by running init again, and a missing local stylesheet is restored when its bytes match the page. On a self-hosted site, init checks linked local stylesheets and loaders against the page and restores a missing starter demo script. Self-hosting ports that supply only the loader keep the built-in look when no template is specified. Supply `loadStylesheet` for a CSS template. Init uses UTF-8 text to verify local files when the port omits `readBytes`.
