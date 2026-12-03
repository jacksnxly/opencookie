---
"@opencookie-dev/vanilla": patch
---

A browser binding whose client read its decision while no mount existed, as when an app calls `destroy()` in the same turn as `mount()` and mounts again later, now reads the stored decision on the next `mount()` before it shows anything. A stored choice the client can apply is restored instead of asked again, and a new choice made after it saves. The mount shows nothing until the client's own broadcast and reconcile ports have run for that choice; if one of them fails, the mount's `ready` rejects and nothing starts. For a stored state it cannot apply, such as a grant still waiting to be confirmed, the banner asks as before, and a choice made there is still not saved. Until a mount has read a choice it can apply, or found nothing stored, a destroy deletes no declared storage, unless the latest choice made on the page has been stored and read back.
