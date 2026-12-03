---
"@opencookie-dev/vanilla": patch
---

A browser binding whose client read its decision while no mount existed, as when an app calls `destroy()` in the same turn as `mount()` and mounts again later, now reads the stored decision on the next `mount()` before it shows anything. A stored choice is restored instead of asked again, and a new choice made on that page saves. Until that read succeeds, or until a choice made on the page is stored and read back, a destroy deletes no declared storage.
