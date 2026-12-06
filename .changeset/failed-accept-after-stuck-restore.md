---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

When the browser refused to save a decision the page restored as it loaded, and a later choice failed to save as well, an Accept all (or the same choice) that also failed permitted everything the stored decision had granted, with nothing stored. The same thing happened on a page whose decision had loaded normally, after a narrower choice failed to save: Accept all, or the same choice, also failed and put those purposes back with nothing stored. Any choice that failed to save while a Reject all was still reading the stored decision did the same with the purposes it shared with that decision. A choice that fails to save now permits only what the page already permitted, until it is stored and read back, and the next successful save permits it. When the page permits less than the stored decision, for example after a choice that failed to save or while another choice is still being saved, choosing the stored decision again is now saved again and reported committed, not unchanged.
