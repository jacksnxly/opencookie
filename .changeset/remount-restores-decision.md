---
"@opencookie-dev/vanilla": patch
---

A browser binding whose client read its decision while no mount existed, as when an app calls `destroy()` in the same turn as `mount()` and mounts again later, now reads the stored decision on the next `mount()` before it shows anything. A stored choice the client can apply is restored instead of asked again, and a new choice made after it saves; for a stored state it cannot apply, such as a grant still waiting to be confirmed, the banner asks. Until a mount has read a choice it can apply, or found nothing stored, a destroy deletes no declared storage, unless the latest choice made on the page has been stored and read back.
