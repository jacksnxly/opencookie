---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

When the browser had not finished saving a decision the page restored as it loaded, and Accept all was chosen again while that save was held, then both saves failed, the page permitted every purpose from the restored decision with nothing stored. The page now permits only what it already permitted. Accept all is saved as a new choice, and those purposes run only after the save is stored and read back. If that save fails too, nothing new is permitted. An empty store does not start a purpose the page had already stopped, including a purpose an opt-out region would allow when no decision is stored.
