---
"@opencookie-dev/core": patch
"@opencookie-dev/vanilla": patch
---

Code that makes several choices at once can no longer freeze the page. An acceptance replaced in the same turn, followed by two more refusals in one turn while your `broadcast` or `reconcile` still ran, waited for ever on a refusal that had already ended. A visitor's own clicks could not cause this.
