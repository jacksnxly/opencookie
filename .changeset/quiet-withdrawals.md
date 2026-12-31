---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

With a slow consent store, frames could keep running and Google Consent Mode could keep reporting permission until a withdrawal was saved. OpenCookie now removes the affected frames and sends the denial as soon as the visitor withdraws permission. After an acceptance that could not be saved, a refusal can still wait for the store first. New permissions still take effect after the choice is stored and verified.
