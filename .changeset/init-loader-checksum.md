---
"opencookie": patch
---

`opencookie init` no longer reports a plain HTML page as unchanged when the `integrity` of its OpenCookie script is not the published one of that version. Browsers do not run such a script, so the banner never appeared. `init` now stops, changes nothing and names the right value.
